import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import { CheckCircle2 } from 'lucide-react';
import type { Transactions } from '@moneyinmotion/core';
import { ESTIMATED_CATEGORY } from '../../lib/card-statements.js';
import {
  coversMonth,
  monthsBetween,
  statementCoverage,
  type AccountCoverage,
} from '../../lib/statement-coverage.js';
import { transactionsHref } from '../../lib/transaction-navigation.js';
import { countLabel, formatCurrency, formatDate } from '../../lib/utils.js';
import { ReportPanel } from '../reports/ReportPanel.js';

const MONTHS = ['J', 'F', 'M', 'A', 'M', 'J', 'J', 'A', 'S', 'O', 'N', 'D'];

/** Which statements to download next, and the months each account already has. */
export function MissingStatements({ transactions }: { transactions: Transactions }) {
  const accounts = useMemo(() => statementCoverage(transactions), [transactions]);
  const ranges = accounts
    .flatMap((account) => account.missing.map((range) => ({ account, range })))
    .sort((a, b) => b.range.estimated - a.range.estimated || b.range.periods - a.range.periods);
  const estimated = ranges.reduce((sum, { range }) => sum + range.estimated, 0);
  if (!accounts.length)
    return (
      <p className="text-sm text-muted-foreground">
        No bank or card statements are imported yet, so there is nothing to compare.
      </p>
    );
  return (
    <div className="space-y-5">
      <ReportPanel
        title="Statements to download"
        description="Download these dates from your bank as CSV, then import them. A card payment without any lines shows that a statement is missing, and so does a month without a single record on an account you use regularly. Card dates are the app’s best estimate of the billing periods. “Not counted” means nothing stands in for that spending yet."
      >
        {ranges.length === 0 ? (
          <p className="flex items-center gap-2 text-sm text-emerald-800">
            <CheckCircle2 aria-hidden className="h-4 w-4" />
            No gaps between your first and last statements.
          </p>
        ) : (
          <>
            {estimated > 0 && (
              <p className="mb-3 text-sm">
                Importing the card statements below replaces{' '}
                <strong className="tabular-nums">{formatCurrency(estimated)}</strong> of estimated
                spending with real purchases.
              </p>
            )}
            <div className="overflow-x-auto">
              <table className="data-table" aria-label="Statements to download">
                <thead>
                  <tr>
                    <th>Account</th>
                    <th>Dates</th>
                    <th className="text-right">Missing</th>
                    <th className="text-right">Estimated now</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {ranges.map(({ account, range }) => (
                    <tr key={`${range.accountId}:${range.from}`}>
                      <td className="font-medium">{account.title}</td>
                      <td>
                        {formatDate(range.from)} to {formatDate(range.to)}
                      </td>
                      <td className="text-right">
                        {range.partial ? 'some lines' : countLabel(range.periods, range.unit)}
                      </td>
                      <td className="text-right tabular-nums">
                        {range.estimated ? formatCurrency(range.estimated) : 'Not counted'}
                      </td>
                      <td>
                        {range.estimated > 0 && (
                          <Link
                            className="text-primary underline underline-offset-2"
                            aria-label={`View estimates for ${account.title} from ${range.from}`}
                            to={transactionsHref({
                              account: range.accountId,
                              category: ESTIMATED_CATEGORY,
                              from: range.from,
                              to: range.to,
                              view: 'list',
                            })}
                          >
                            View estimates
                          </Link>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </ReportPanel>
      <ReportPanel
        title="Months with records"
        description="Each box is a month: the number is how many records it has, “!” means its statement is missing, and a dash means no records and no sign of a missing statement."
      >
        <div className="grid gap-6 lg:grid-cols-2">
          {accounts.map((account) => (
            <AccountMonths key={account.accountId} account={account} />
          ))}
        </div>
      </ReportPanel>
    </div>
  );
}

function AccountMonths({ account }: { account: AccountCoverage }) {
  const from = [account.from, ...account.missing.map((range) => range.from)].sort()[0]!;
  const to = [account.to, ...account.missing.map((range) => range.to)].sort().at(-1)!;
  const months = new Set(monthsBetween(from, to));
  const years = [...new Set([...months].map((month) => month.slice(0, 4)))];
  return (
    <div>
      <h3 className="text-sm font-semibold">{account.title}</h3>
      <p className="text-xs text-muted-foreground">
        Records from {formatDate(account.from)} to {formatDate(account.to)}. Nothing newer is
        imported.
      </p>
      <div className="mt-2 overflow-x-auto">
        <table className="text-xs tabular-nums" aria-label={`Months imported for ${account.title}`}>
          <thead>
            <tr>
              <th className="pr-2 text-left font-medium">Year</th>
              {MONTHS.map((label, index) => (
                <th key={index} className="w-9 font-medium text-muted-foreground">
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {years.map((year) => (
              <tr key={year}>
                <th className="pr-2 text-left font-medium">{year}</th>
                {MONTHS.map((_, index) => {
                  const month = `${year}-${String(index + 1).padStart(2, '0')}`;
                  if (!months.has(month)) return <td key={month} />;
                  const missing = coversMonth(account.missing, month);
                  const count = account.months.get(month) ?? 0;
                  return (
                    <td key={month} className="p-0.5">
                      <span
                        className={`block rounded px-1 py-1 text-center ${
                          missing
                            ? 'bg-warning text-warning-foreground'
                            : count
                              ? 'bg-success text-success-foreground'
                              : 'bg-muted text-muted-foreground'
                        }`}
                      >
                        {missing ? '!' : count || '–'}
                        <span className="sr-only">{missing ? ' missing' : ' records'}</span>
                      </span>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
