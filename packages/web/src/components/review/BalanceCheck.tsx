import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, CheckCircle2 } from 'lucide-react';
import type { Transactions } from '@moneyinmotion/core';
import { useBankBalances } from '../../api/hooks.js';
import { checkBalances, type BalanceInterval } from '../../lib/balance-check.js';
import { transactionsHref } from '../../lib/transaction-navigation.js';
import { countLabel, formatCurrency, formatDate } from '../../lib/utils.js';
import { ReportPanel } from '../reports/ReportPanel.js';

function Difference({
  interval,
  transactions,
}: {
  interval: BalanceInterval;
  transactions: Transactions;
}) {
  const suspect = interval.suspect && transactions.getTransaction(interval.suspect.id);
  return (
    <>
      The bank’s balance changed by {formatCurrency(interval.bank)}, but your transactions add up to{' '}
      {formatCurrency(interval.history)}: {formatCurrency(Math.abs(interval.difference))} too{' '}
      {interval.difference > 0 ? 'low' : 'high'}.{' '}
      {suspect ? (
        <>
          That is exactly{' '}
          <Link
            className="font-medium text-primary underline underline-offset-2"
            to={transactionsHref({ ids: [suspect.id], basis: 'records', view: 'list' })}
          >
            {suspect.displayEntityNameNormalized}, {formatDate(suspect.transactionDate)}
          </Link>
          {interval.suspect!.kind === 'left-out'
            ? ', which is left out as a duplicate. It may be a purchase of its own.'
            : ', which may be there twice or belong to another account.'}
        </>
      ) : interval.difference > 0 ? (
        'Money in may be missing, or a purchase may be counted twice.'
      ) : (
        'Purchases may be missing, or money in may be counted twice.'
      )}
    </>
  );
}

/** Whether the history agrees with the balances the bank stated, account by account. */
export function BalanceCheck({ transactions }: { transactions: Transactions }) {
  const balances = useBankBalances().data;
  const checks = useMemo(
    () => (balances ? checkBalances(transactions, balances) : []),
    [transactions, balances],
  );
  if (!checks.length) return null;
  return (
    <ReportPanel
      title="Your bank’s balance"
      description="Between two balances the bank stated, your transactions must add up to the change. When they do, nothing in between is missing or counted twice. Balances come from OFX, QFX, and QBO files next to your statements, and from statements with a running balance. A balance can include charges or deposits that post later; they count once they post."
    >
      <ul className="space-y-3" aria-label="Balance checks">
        {checks.map(({ accountId, title, intervals }) => {
          const different = intervals.filter((item) => item.status === 'different');
          const open = intervals.at(-1)!.status === 'open';
          const ok = intervals.length - different.length - Number(open);
          const Icon = different.length ? AlertTriangle : CheckCircle2;
          return (
            <li key={accountId} className="rounded-lg border border-border p-3 text-sm">
              <p className="flex items-start gap-2 font-medium">
                <Icon
                  aria-hidden
                  className={`mt-0.5 h-4 w-4 shrink-0 ${different.length ? 'text-warning-foreground' : 'text-success-foreground'}`}
                />
                <span>
                  {title}:{' '}
                  {different.length === 0
                    ? `matches from ${formatDate(intervals[0]!.from)} to ${formatDate(open ? intervals.at(-1)!.from : intervals.at(-1)!.to)}`
                    : `${ok} of ${countLabel(intervals.length, 'period')} ${ok === 1 ? 'matches' : 'match'}`}
                  {open &&
                    `. Since then it differs by ${formatCurrency(Math.abs(intervals.at(-1)!.difference))}, which may still be pending; the next download will tell.`}
                </span>
              </p>
              {different.length > 0 && (
                <ul className="mt-2 space-y-2 pl-6 text-xs leading-5">
                  {different.map((interval) => (
                    <li key={interval.from}>
                      <Link
                        className="font-medium text-primary underline underline-offset-2"
                        to={transactionsHref({
                          account: accountId,
                          from: interval.from,
                          to: interval.to,
                          basis: 'records',
                          view: 'list',
                        })}
                      >
                        {formatDate(interval.from)} to {formatDate(interval.to)}
                      </Link>
                      : <Difference interval={interval} transactions={transactions} />
                    </li>
                  ))}
                </ul>
              )}
              <details className="mt-2 pl-6 text-xs text-muted-foreground">
                <summary className="cursor-pointer">All periods checked</summary>
                <ul className="mt-1 space-y-0.5 tabular-nums">
                  {intervals.map((interval) => (
                    <li key={interval.from}>
                      {formatDate(interval.from)} to {formatDate(interval.to)}:{' '}
                      {interval.status === 'match'
                        ? `matches (${formatCurrency(interval.bank)})`
                        : interval.status === 'timing'
                          ? `matches (${formatCurrency(interval.bank)}), counting a few days’ delay around a balance date`
                          : interval.status === 'settles'
                            ? 'matches together with the periods around it: a balance included transactions that posted later'
                            : interval.status === 'open'
                              ? `differs by ${formatCurrency(Math.abs(interval.difference))}, perhaps still pending`
                              : `differs by ${formatCurrency(Math.abs(interval.difference))}`}
                    </li>
                  ))}
                </ul>
              </details>
            </li>
          );
        })}
      </ul>
    </ReportPanel>
  );
}
