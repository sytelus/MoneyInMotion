import React, { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, CheckCircle2, CreditCard, History } from 'lucide-react';
import { editValue, type Transactions } from '@moneyinmotion/core';
import { useTransactions } from '../api/hooks.js';
import { Header } from '../components/layout/Header.js';
import { ReportPanel } from '../components/reports/ReportPanel.js';
import { ReviewQueue } from '../components/reports/ReviewQueue.js';
import { SkippedFiles } from '../components/importing/SkippedFiles.js';
import { BalanceCheck } from '../components/review/BalanceCheck.js';
import { CategoryReview } from '../components/review/CategoryReview.js';
import {
  CreditReview,
  DetailGapReview,
  MarkReview,
  OrderReview,
} from '../components/review/RecordReview.js';
import { useReviewActions, type ReviewActions } from '../components/review/useReviewActions.js';
import { StatementCheck } from '../components/transactions/StatementCheck.js';
import { BackupReminder } from '../components/settings/BackupReminder.js';
import { Button, buttonClassName } from '../components/ui/button.js';
import { Notice } from '../components/ui/notice.js';
import { Pagination } from '../components/ui/pagination.js';
import {
  ESTIMATED_CATEGORY,
  cardStatementsOf,
  loadTransactions,
  statementStatusText,
  type CardStatement,
} from '../lib/card-statements.js';
import { duplicateRowsOf } from '../lib/duplicates.js';
import { buildFinancialReport, statementsToReview } from '../lib/financial-reports.js';
import { setRecordField } from '../lib/record-rules.js';
import { acceptAsIs } from '../lib/review-suggestions.js';
import { diagnoseRules } from '../lib/rule-diagnostics.js';
import { transactionsHref } from '../lib/transaction-navigation.js';
import { countLabel, formatCurrency } from '../lib/utils.js';

const PAGE_SIZE = 25;

/** Everything that needs a look after an import, in one place, each with a way to act on it. */
export function ReviewPage() {
  const { data, isLoading, error, refetch } = useTransactions();
  const transactions = useMemo(() => (data ? loadTransactions(data) : null), [data]);
  return (
    <div className="min-h-screen bg-muted/20">
      <Header />
      <main className="workspace">
        <div className="workspace-heading">
          <div>
            <h1>Review</h1>
            <p className="mt-2 max-w-2xl text-sm leading-6 text-muted-foreground">
              What MoneyInMotion couldn’t settle on its own. Totals already account for each item;
              reviewing makes them more precise.
            </p>
          </div>
        </div>
        <BackupReminder />
        {isLoading && <p role="status">Checking your transactions…</p>}
        {error && (
          <Notice
            tone="error"
            title="Your transactions could not be loaded"
            actions={<Button onClick={() => void refetch()}>Try again</Button>}
          >
            Nothing was changed.
          </Notice>
        )}
        {transactions && <ReviewContent transactions={transactions} />}
      </main>
    </div>
  );
}

function ReviewContent({ transactions }: { transactions: Transactions }) {
  const report = useMemo(
    () => buildFinancialReport(transactions, { from: '', to: '', account: '' }),
    [transactions],
  );
  const rules = useMemo(() => diagnoseRules(transactions), [transactions]);
  const { actions, status } = useReviewActions();
  const accepted = [...transactions.getClonedEdits()].filter(
    (rule) => rule.values?.reviewed?.value,
  );
  const ruleIssues =
    rules.counts.unmatched +
    rules.counts.overridden +
    rules.counts.duplicate +
    rules.counts.missing +
    rules.counts.conflict;
  return (
    <div className="space-y-5">
      {status}
      <ReviewQueue
        report={report}
        hide={['statements']}
        title="What is left"
        description="All dates and accounts. The sections below suggest answers; each number opens its records in Transactions."
      />
      <SkippedFiles onlyNew />
      <CreditReview transactions={transactions} actions={actions} />
      <CardStatements transactions={transactions} />
      <BalanceCheck transactions={transactions} />
      <DuplicateRows transactions={transactions} actions={actions} />
      <DetailGapReview transactions={transactions} actions={actions} />
      <OrderReview transactions={transactions} actions={actions} />
      <MarkReview transactions={transactions} actions={actions} />
      <CategoryReview transactions={transactions} actions={actions} />
      <ReportPanel
        title="Rules"
        description="Saved rules that do nothing, repeat another, point at records that aren’t loaded, or disagree about a category."
      >
        <Link
          to="/rules"
          className="group flex items-center gap-3 rounded-xl border border-slate-200 p-3 hover:border-indigo-300 hover:bg-indigo-50/40"
        >
          <span className="rounded-lg bg-amber-50 p-2 text-amber-800">
            <History aria-hidden className="h-4 w-4" />
          </span>
          <span className="flex-1 text-sm">
            <span className="block text-xl font-semibold tabular-nums">
              {ruleIssues.toLocaleString()}
            </span>
            rule issues in Rule Studio
          </span>
          <ArrowRight aria-hidden className="h-4 w-4 text-slate-500" />
        </Link>
      </ReportPanel>
      {accepted.length > 0 && (
        <p className="text-xs text-muted-foreground">
          Items you left as they are stay off these lists. To bring some back, open{' '}
          {accepted.map((rule, index) => (
            <React.Fragment key={rule.id}>
              {index > 0 && ', '}
              <Link
                className="text-primary underline underline-offset-2"
                to={`/rules?rule=${encodeURIComponent(rule.id)}`}
              >
                the rule for {countLabel(rule.scopeFilters[0]?.parameters.length ?? 0, 'item')}
              </Link>
            </React.Fragment>
          ))}{' '}
          in Rule Studio.
        </p>
      )}
    </div>
  );
}

const STATUS_COLUMNS: Array<{ label: string; statuses: CardStatement['status'][] }> = [
  { label: 'Adds up', statuses: ['reconciled', 'timing'] },
  { label: statementStatusText.shortfall.label, statuses: ['shortfall'] },
  { label: statementStatusText.excess.label, statuses: ['excess', 'missing-payment'] },
  { label: statementStatusText['no-lines'].label, statuses: ['no-lines'] },
  { label: statementStatusText.unpaid.label, statuses: ['unpaid'] },
];

function CardStatements({ transactions }: { transactions: Transactions }) {
  const index = cardStatementsOf(transactions);
  const [page, setPage] = useState(0);
  const [checking, setChecking] = useState<string | null>(null);
  const review = useMemo(
    () =>
      statementsToReview(transactions).sort(
        (a, b) => Math.abs(b.unresolved) - Math.abs(a.unresolved) || a.id.localeCompare(b.id),
      ),
    [transactions],
  );
  const cards = useMemo(() => {
    const result = new Map<string, CardStatement[]>();
    for (const statement of index.statements)
      result.set(statement.accountId, [...(result.get(statement.accountId) ?? []), statement]);
    return [...result];
  }, [index]);
  const checked = index.statements.filter((statement) => statement.check?.current);
  const estimated = index.statements.filter((statement) => statement.estimated > 0);
  const estimatedTotal = estimated.reduce((sum, statement) => sum + statement.estimated, 0);
  const timing = index.statements.filter((statement) => statement.status === 'timing').length;
  const title = (id: string) => transactions.getAccountInfo(id).title || id;
  if (!index.statements.length) return null;
  return (
    <ReportPanel
      title="Card statements"
      description="Card lines give the dates and categories of spending; payments check that the lines are complete. Statements are reconciled with a running balance, as your card issuer does, so refunds that reduce an autopay and lines that land in a neighbouring period aren’t errors. Where lines are missing, the missing amount is spread evenly over the billing period as estimated spending."
    >
      <div className="overflow-x-auto">
        <table className="data-table" aria-label="Statements by card">
          <thead>
            <tr>
              <th>Card</th>
              {STATUS_COLUMNS.map((column) => (
                <th key={column.label} className="text-right">
                  {column.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {cards.map(([accountId, statements]) => (
              <tr key={accountId}>
                <td>{title(accountId)}</td>
                {STATUS_COLUMNS.map((column) => (
                  <td key={column.label} className="text-right tabular-nums">
                    {statements.filter((s) => column.statuses.includes(s.status)).length}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ul className="mt-3 list-disc space-y-1 pl-5 text-sm text-muted-foreground">
        {timing > 0 && (
          <li>
            {countLabel(timing, 'statement')} add up only together with the next one: a refund, a
            line, or an extra payment landed in a neighbouring period. Nothing to do.
          </li>
        )}
        {estimated.length > 0 && (
          <li>
            {formatCurrency(estimatedTotal)} paid to cards over{' '}
            {countLabel(estimated.length, 'billing period')} has no statement lines; it is spread
            evenly over each period as estimated spending. Importing those statements replaces the
            estimates.{' '}
            <Link
              className="font-medium text-primary underline underline-offset-2"
              to={transactionsHref({ category: ESTIMATED_CATEGORY, view: 'summary' })}
            >
              View estimated spending
            </Link>{' '}
            or{' '}
            <Link
              className="font-medium text-primary underline underline-offset-2"
              to="/imports?tab=missing"
            >
              see which statements to download
            </Link>
          </li>
        )}
      </ul>
      {review.length === 0 ? (
        <p className="mt-4 flex items-center gap-2 text-sm text-emerald-800">
          <CheckCircle2 aria-hidden className="h-4 w-4" />
          {checked.length
            ? 'Nothing left to look at: every statement adds up or is checked.'
            : 'Every statement adds up.'}
        </p>
      ) : (
        <>
          <h3 className="mt-5 text-sm font-semibold">
            {countLabel(review.length, 'statement')} to look at
          </h3>
          <p className="mt-1 text-xs text-muted-foreground">
            Differences that the following statements don’t make up for, largest first. Lines
            missing: import the statement, or check that the file covers the whole period. More
            lines than paid: look for a duplicate line, or a payment from an account you don’t
            import.
          </p>
          <div className="mt-3 overflow-x-auto">
            <table className="data-table" aria-label="Statements to look at">
              <thead>
                <tr>
                  <th>Statement</th>
                  <th>Status</th>
                  <th className="text-right">Lines</th>
                  <th className="text-right">Paid</th>
                  <th className="text-right">Difference</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {review.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE).map((statement) => (
                  <React.Fragment key={statement.id}>
                    <tr>
                      <td>
                        <CreditCard aria-hidden className="mr-1 inline h-4 w-4 text-primary" />
                        {title(statement.accountId)}, {statement.opening} to {statement.closing}
                      </td>
                      <td title={statementStatusText[statement.status].help}>
                        {statementStatusText[statement.status].label}
                      </td>
                      <td className="text-right tabular-nums">
                        {formatCurrency(statement.charges)} ({statement.itemIds.length})
                      </td>
                      <td className="text-right tabular-nums">
                        {statement.paymentIds.length ? formatCurrency(statement.paid) : '—'}
                      </td>
                      <td className="text-right tabular-nums">
                        {formatCurrency(statement.unresolved)}
                      </td>
                      <td>
                        <Link
                          className={buttonClassName({ variant: 'outline', size: 'sm' })}
                          to={transactionsHref({
                            statement: statement.id,
                            basis: 'records',
                            view: 'list',
                          })}
                          aria-label={`View ${title(statement.accountId)} statement closing ${statement.closing}`}
                        >
                          View
                        </Link>{' '}
                        <Button
                          size="sm"
                          variant="outline"
                          aria-expanded={checking === statement.id}
                          aria-label={`Mark ${title(statement.accountId)} statement closing ${statement.closing} as checked`}
                          onClick={() =>
                            setChecking(checking === statement.id ? null : statement.id)
                          }
                        >
                          Checked…
                        </Button>
                      </td>
                    </tr>
                    {(checking === statement.id || statement.check) && (
                      <tr>
                        <td colSpan={6} className="border-t-0 pt-0">
                          <StatementCheck
                            key={`${statement.id}:${checking === statement.id}`}
                            statement={statement}
                            transactions={transactions}
                            startEditing={checking === statement.id}
                            onClose={() => setChecking(null)}
                          />
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                ))}
              </tbody>
            </table>
          </div>
          <Pagination
            page={page}
            pageSize={PAGE_SIZE}
            total={review.length}
            noun="statements"
            onChange={setPage}
          />
        </>
      )}
      {checked.length > 0 && (
        <>
          <h3 className="mt-5 text-sm font-semibold">
            {countLabel(checked.length, 'checked statement')}
          </h3>
          <p className="mt-1 text-xs text-muted-foreground">
            Differences you looked at and accepted. A statement comes back to the list above if a
            later import changes its difference.
          </p>
          <ul className="mt-2 space-y-3" aria-label="Checked statements">
            {checked.map((statement) => (
              <li key={statement.id} className="rounded-lg border border-border p-3 text-sm">
                <CreditCard aria-hidden className="mr-1 inline h-4 w-4 text-primary" />
                {title(statement.accountId)}, {statement.opening} to {statement.closing} ·{' '}
                {statementStatusText[statement.status].label} ·{' '}
                <span className="tabular-nums">{formatCurrency(statement.unresolved)}</span>{' '}
                <Link
                  className="text-xs font-medium text-primary underline underline-offset-2"
                  to={transactionsHref({ statement: statement.id, basis: 'records', view: 'list' })}
                >
                  View
                </Link>
                <StatementCheck statement={statement} transactions={transactions} />
              </li>
            ))}
          </ul>
        </>
      )}
    </ReportPanel>
  );
}

function DuplicateRows({
  transactions,
  actions,
}: {
  transactions: Transactions;
  actions: ReviewActions;
}) {
  const { duplicateOf, settled } = duplicateRowsOf(transactions);
  const pairs = [...duplicateOf].flatMap(([dropId, keepId]) => {
    const drop = transactions.getTransaction(dropId);
    const keep = transactions.getTransaction(keepId);
    return drop && keep && !drop.isReviewed && !settled.has(dropId) ? [{ drop, keep }] : [];
  });
  if (!pairs.length) return null;
  const file = (importId: string) =>
    transactions.getImportInfo(importId).portableAddress.split('/').at(-1) ?? importId;
  return (
    <ReportPanel
      title="Rows in two files"
      description="The same row appears in two overlapping statement files with slightly different text. One copy is counted; the other is left out of every total. Your files aren’t changed."
    >
      <ul className="space-y-2 text-sm">
        {pairs.map(({ drop, keep }) => (
          <li key={drop.id} className="flex flex-wrap items-center gap-x-2">
            <span className="font-medium">
              {drop.transactionDate.slice(0, 10)} · {formatCurrency(drop.amount)} ·{' '}
              {keep.displayEntityNameNormalized}
            </span>
            <span className="text-muted-foreground">
              counted from {file(keep.importId)}, left out of {file(drop.importId)}
            </span>
            <Link
              className="font-medium text-primary underline underline-offset-2"
              to={transactionsHref({ ids: [keep.id, drop.id], basis: 'records', view: 'list' })}
            >
              View both
            </Link>
            <Button
              size="sm"
              disabled={actions.pending}
              aria-label={`Keep one copy of ${keep.displayEntityNameNormalized}`}
              onClick={() =>
                actions.apply(acceptAsIs(transactions, [drop.id]), 'One copy stays counted.')
              }
            >
              Same purchase
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={actions.pending}
              aria-label={`Count both copies of ${keep.displayEntityNameNormalized}`}
              onClick={() =>
                actions.apply(
                  setRecordField(transactions, drop.id, { notDuplicate: editValue(true) }),
                  'Both rows are counted.',
                )
              }
            >
              Two purchases: count both
            </Button>
          </li>
        ))}
      </ul>
    </ReportPanel>
  );
}
