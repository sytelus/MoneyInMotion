/** The smaller review lists: credits to decide, orders to link, gaps, and marks. */
import { useMemo, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { editValue, type Transaction, type Transactions } from '@moneyinmotion/core';
import { adjustChange, linkChange } from '../../lib/links.js';
import { clearRecordField, setRecordField } from '../../lib/record-rules.js';
import {
  acceptAsIs,
  creditsToDecide,
  decideCredits,
  detailGaps,
  unmatchedOrders,
} from '../../lib/review-suggestions.js';
import { transactionsHref } from '../../lib/transaction-navigation.js';
import { countLabel, formatCurrency, formatDate } from '../../lib/utils.js';
import { ReportPanel } from '../reports/ReportPanel.js';
import { Button } from '../ui/button.js';
import type { ReviewActions } from './useReviewActions.js';

interface SectionProps {
  transactions: Transactions;
  actions: ReviewActions;
}

/** The largest gap, as a share of the payment, worth suggesting an adjustment for. */
const SMALL_GAP_SHARE = 0.1;

function RecordLink({ tx, ids }: { tx: Transaction; ids?: string[] }) {
  return (
    <Link
      className="break-words font-medium text-primary underline underline-offset-2"
      to={transactionsHref({ ids: ids ?? [tx.id], basis: 'records', view: 'list' })}
    >
      {tx.displayEntityNameNormalized}
    </Link>
  );
}

/** One item: what it is on the left, the answers on the right. */
function Item({ children, answers }: { children: ReactNode; answers: ReactNode }) {
  return (
    <li className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border p-3 text-sm">
      <div className="min-w-0 flex-1 basis-80">{children}</div>
      <div className="flex flex-wrap gap-2">{answers}</div>
    </li>
  );
}

export function CreditReview({ transactions, actions }: SectionProps) {
  const credits = useMemo(() => creditsToDecide(transactions), [transactions]);
  if (!credits.length) return null;
  const likely = credits.filter((item) => item.suggestion === 'spending');
  const decide = (ids: string[], decision: 'income' | 'spending') =>
    actions.apply(
      decideCredits(transactions, ids, decision),
      `${countLabel(ids.length, 'credit')} counted ${decision === 'income' ? 'as income' : 'against spending'}.`,
    );
  return (
    <ReportPanel
      title="Income or refund?"
      description="These credits are left out of income and spending until you decide. The suggested answer is highlighted."
      action={
        likely.length > 1 && (
          <Button
            size="sm"
            disabled={actions.pending}
            onClick={() =>
              decide(
                likely.map((item) => item.credit.id),
                'spending',
              )
            }
          >
            Count all {likely.length} suggested against spending
          </Button>
        )
      }
    >
      <ul className="space-y-2" aria-label="Credits to decide">
        {credits.map(({ credit, suggestion, reason }) => (
          <Item
            key={credit.id}
            answers={(['spending', 'income'] as const).map((decision) => (
              <Button
                key={decision}
                size="sm"
                variant={suggestion === decision ? 'default' : 'outline'}
                disabled={actions.pending}
                aria-label={`Count ${credit.displayEntityNameNormalized} ${decision === 'income' ? 'as income' : 'against spending'}`}
                onClick={() => decide([credit.id], decision)}
              >
                {decision === 'income' ? 'Income' : 'Against spending'}
              </Button>
            ))}
          >
            <RecordLink tx={credit} /> ·{' '}
            <span className="tabular-nums">{formatCurrency(credit.correctedAmount)}</span> ·{' '}
            {formatDate(credit.correctedTransactionDate)}
            <span className="block text-xs text-muted-foreground">{reason}</span>
          </Item>
        ))}
      </ul>
    </ReportPanel>
  );
}

export function OrderReview({ transactions, actions }: SectionProps) {
  const { links, without } = useMemo(() => unmatchedOrders(transactions), [transactions]);
  if (!links.length && !without.length) return null;
  return (
    <ReportPanel
      title="Orders without a charge"
      description="Amazon and Etsy orders and refunds that no imported payment or credit explains. They aren’t counted."
    >
      {links.length > 0 && (
        <>
          <h3 className="text-sm font-semibold">
            {countLabel(links.length, 'order')} with a possible charge
          </h3>
          <p className="mt-1 text-xs text-muted-foreground">
            The amounts differ, so check the names first. Linking counts the order’s items in place
            of the charge and adds an adjustment for the difference.
          </p>
          <ul className="mt-2 space-y-2" aria-label="Possible charges">
            {links.map(({ order, candidate }) => (
              <Item
                key={order.id}
                answers={
                  <>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={actions.pending}
                      aria-label={`Link ${order.displayEntityNameNormalized}`}
                      onClick={() =>
                        actions.apply(
                          linkChange(transactions, order, candidate.record),
                          'Order linked to its charge.',
                        )
                      }
                    >
                      Link
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={actions.pending}
                      aria-label={`Leave ${order.displayEntityNameNormalized} unmatched`}
                      onClick={() =>
                        actions.apply(acceptAsIs(transactions, [order.id]), 'Order left unmatched.')
                      }
                    >
                      Leave unmatched
                    </Button>
                  </>
                }
              >
                <RecordLink tx={order} ids={[order.id, candidate.record.id]} /> ·{' '}
                <span className="tabular-nums">{formatCurrency(order.amount)}</span> ·{' '}
                {formatDate(order.transactionDate)}
                <span className="block text-xs text-muted-foreground">
                  Charge: {candidate.record.displayEntityNameNormalized},{' '}
                  {formatCurrency(candidate.record.amount)} on{' '}
                  {formatDate(candidate.record.transactionDate)} (differs by{' '}
                  {formatCurrency(Math.abs(candidate.gap))})
                </span>
              </Item>
            ))}
          </ul>
        </>
      )}
      {without.length > 0 && (
        <>
          <h3 className="mt-5 text-sm font-semibold">Nothing to link</h3>
          <p className="mt-1 text-xs text-muted-foreground">
            “Leave unmatched” clears the whole group from your review lists and changes no totals.
          </p>
          <ul className="mt-2 space-y-2" aria-label="Orders with nothing to link">
            {without.map(({ key, title, explanation, orders }) => (
              <Item
                key={key}
                answers={
                  <Button
                    size="sm"
                    disabled={actions.pending}
                    aria-label={`Leave unmatched: ${title}`}
                    onClick={() =>
                      actions.apply(
                        acceptAsIs(
                          transactions,
                          orders.map((order) => order.id),
                        ),
                        `${countLabel(orders.length, 'order')} left unmatched.`,
                      )
                    }
                  >
                    Leave unmatched
                  </Button>
                }
              >
                <span className="font-medium">
                  {title}: {countLabel(orders.length, 'order')}
                </span>
                <span className="block text-xs leading-5 text-muted-foreground">{explanation}</span>
              </Item>
            ))}
          </ul>
        </>
      )}
    </ReportPanel>
  );
}

export function DetailGapReview({ transactions, actions }: SectionProps) {
  const gaps = useMemo(() => detailGaps(transactions), [transactions]);
  if (!gaps.length) return null;
  return (
    <ReportPanel
      title="Order details that don’t add up to the payment"
      description="Until they add up, the payment is counted as one amount without its items. An adjustment line closes the difference, so the items and their categories count."
    >
      <ul className="space-y-2" aria-label="Details that don’t add up">
        {gaps.map(({ record, details, gap }) => {
          const small = Math.abs(gap) <= Math.abs(record.correctedAmount) * SMALL_GAP_SHARE;
          return (
            <Item
              key={record.id}
              answers={
                <>
                  <Button
                    size="sm"
                    variant={small ? 'default' : 'outline'}
                    disabled={actions.pending}
                    aria-label={`Add an adjustment to ${record.displayEntityNameNormalized}`}
                    onClick={() =>
                      actions.apply(
                        adjustChange(transactions, record),
                        `${formatCurrency(gap)} adjustment added.`,
                      )
                    }
                  >
                    Add {formatCurrency(gap)} adjustment
                  </Button>
                  <Button
                    size="sm"
                    variant={small ? 'outline' : 'default'}
                    disabled={actions.pending}
                    aria-label={`Leave ${record.displayEntityNameNormalized} as one payment`}
                    onClick={() =>
                      actions.apply(
                        acceptAsIs(transactions, [record.id]),
                        'Counted as one payment, without its items.',
                      )
                    }
                  >
                    Leave as one payment
                  </Button>
                </>
              }
            >
              <RecordLink tx={record} /> · {formatDate(record.correctedTransactionDate)}
              <span className="block text-xs text-muted-foreground">
                Payment {formatCurrency(record.correctedAmount)}, items {formatCurrency(details)}
              </span>
            </Item>
          );
        })}
      </ul>
    </ReportPanel>
  );
}

export function MarkReview({ transactions, actions }: SectionProps) {
  const marked = useMemo(
    () =>
      [...transactions.allParentChildTransactions]
        .filter((tx) => tx.isUserFlagged)
        .sort((a, b) => a.transactionDate.localeCompare(b.transactionDate)),
    [transactions],
  );
  if (!marked.length) return null;
  const clear = (tx: Transaction) => {
    const cleared = clearRecordField(transactions, tx.id, 'isFlagged');
    // A mark set by a broader rule is switched off for this record only.
    return cleared.length
      ? cleared
      : setRecordField(transactions, tx.id, { isFlagged: editValue(false) });
  };
  return (
    <ReportPanel
      title="Marked for review"
      description="Your own reminders. They never change totals."
    >
      <ul className="space-y-2" aria-label="Marked records">
        {marked.map((tx) => (
          <Item
            key={tx.id}
            answers={
              <Button
                size="sm"
                variant="outline"
                disabled={actions.pending}
                aria-label={`Done with ${tx.displayEntityNameNormalized}`}
                onClick={() => actions.apply(clear(tx), 'Review mark removed.')}
              >
                Done
              </Button>
            }
          >
            <RecordLink tx={tx} /> ·{' '}
            <span className="tabular-nums">{formatCurrency(tx.correctedAmount)}</span> ·{' '}
            {formatDate(tx.correctedTransactionDate)}
            {tx.note && <span className="block text-xs text-muted-foreground">{tx.note}</span>}
          </Item>
        ))}
      </ul>
    </ReportPanel>
  );
}
