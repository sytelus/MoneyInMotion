/**
 * Check the history against the bank's own balances: between two dates, the
 * balance must change by exactly the sum of the transactions in between. This
 * is the only independent proof that nothing is missing or counted twice.
 *
 * Balances come from OFX-type downloads (`bank-balances-service`) and from
 * statements with a running balance column. Derived on load, never stored.
 *
 * Checking and savings only: a card's stated balance includes charges still
 * pending and follows one card number, so it isn't proof either way. Cards are
 * checked through their payments instead (`card-statements`).
 */
import { AccountType, type Transaction, type Transactions } from '@moneyinmotion/core';
import type { BankBalance } from '../api/imports.js';
import { isDerivedRecord } from './card-statements.js';
import { duplicateRowsOf } from './duplicates.js';

/** A bank and a statement can date the same transaction this many days apart. */
const SHIFT_DAYS = 5;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface BalanceInterval {
  /** The two balance dates; transactions after `from` up to `to` are compared. */
  from: string;
  to: string;
  /** How much the bank's balance changed, and what the history adds up to. */
  bank: number;
  history: number;
  /** `timing`: matches once a transaction near either date counts a few days earlier or later. */
  status: 'match' | 'timing' | 'different';
  /** Bank minus history when different: positive means money in is missing, or spending is extra. */
  difference: number;
  /** A single transaction, or a duplicate left out of totals, of exactly the difference. */
  suspect: { id: string; kind: 'extra' | 'left-out' } | null;
}

export interface AccountBalanceCheck {
  accountId: string;
  title: string;
  intervals: BalanceInterval[];
}

const cents = (amount: number) => Math.round(amount * 100);
const dayNumber = (iso: string) => Math.floor(Date.parse(iso.slice(0, 10)) / DAY_MS);
const postedDay = (tx: Transaction) => dayNumber(tx.postedDate || tx.transactionDate);

/**
 * One balance per day, or none when the sources disagree. A zero next to a
 * real balance is an export for one of several cardholders.
 */
function pointsByDay(points: ReadonlyArray<{ date: string; balance: number }>) {
  const days = new Map<string, Set<number>>();
  for (const { date, balance } of points)
    days.set(date, (days.get(date) ?? new Set()).add(cents(balance)));
  return [...days]
    .flatMap(([date, values]) => {
      const real = [...values].filter((value) => value !== 0);
      const [only] = real.length ? real : [0];
      return real.length > 1 ? [] : [{ date, cents: only! }];
    })
    .sort((a, b) => a.date.localeCompare(b.date));
}

/**
 * Closing balances of the days in a running balance column. Files list a day's
 * rows in either order, so the closing balance is the one no other row of the
 * day continues from.
 */
export function runningBalances(rows: readonly Transaction[]) {
  const groups = new Map<string, Transaction[]>();
  for (const tx of rows) {
    if (tx.balance == null) continue;
    const key = `${tx.importId}\u0001${tx.transactionDate.slice(0, 10)}`;
    groups.set(key, [...(groups.get(key) ?? []), tx]);
  }
  return [...groups.values()].flatMap((day) => {
    const openings = new Set(day.map((tx) => cents(tx.balance!) - cents(tx.amount)));
    const closings = [...new Set(day.map((tx) => cents(tx.balance!)))].filter(
      (balance) => !openings.has(balance),
    );
    return closings.length === 1
      ? [{ date: day[0]!.transactionDate.slice(0, 10), balance: closings[0]! / 100 }]
      : [];
  });
}

/** Checks for every checking or savings account with at least two balance dates. */
export function checkBalances(
  transactions: Transactions,
  balances: readonly BankBalance[],
): AccountBalanceCheck[] {
  const duplicates = duplicateRowsOf(transactions).duplicateOf;
  const rowsByAccount = new Map<string, Transaction[]>();
  for (const tx of transactions.topLevelTransactions) {
    if (isDerivedRecord(tx) || tx.requiresParent) continue;
    const rows = rowsByAccount.get(tx.accountId);
    if (rows) rows.push(tx);
    else rowsByAccount.set(tx.accountId, [tx]);
  }
  const checks: AccountBalanceCheck[] = [];
  for (const [accountId, rows] of rowsByAccount) {
    const { type, title } = transactions.getAccountInfo(accountId);
    if (type !== AccountType.BankChecking && type !== AccountType.BankSavings) continue;
    const points = pointsByDay([
      ...balances.filter((item) => item.accountId === accountId),
      ...runningBalances(rows),
    ]);
    if (points.length < 2) continue;
    const counted = rows
      .filter((tx) => !duplicates.has(tx.id))
      .map((tx) => ({ tx, day: postedDay(tx), cents: cents(tx.amount) }));
    const sum = (after: number, through: number) =>
      counted.reduce(
        (total, row) => (row.day > after && row.day <= through ? total + row.cents : total),
        0,
      );
    const intervals = points.slice(1).map((end, index): BalanceInterval => {
      const start = points[index]!;
      const [from, to] = [dayNumber(start.date), dayNumber(end.date)];
      const bank = end.cents - start.cents;
      const history = sum(from, to);
      const difference = bank - history;
      let status: BalanceInterval['status'] = difference === 0 ? 'match' : 'different';
      for (let a = -SHIFT_DAYS; status === 'different' && a <= SHIFT_DAYS; a++)
        for (let b = -SHIFT_DAYS; b <= SHIFT_DAYS; b++)
          if (from + a < to + b && sum(from + a, to + b) === bank) {
            status = 'timing';
            break;
          }
      const inside = (tx: Transaction) => postedDay(tx) > from && postedDay(tx) <= to;
      const leftOut = rows.find(
        (tx) => duplicates.has(tx.id) && inside(tx) && cents(tx.amount) === difference,
      );
      const extra = counted.filter(({ tx, cents: amount }) => inside(tx) && amount === -difference);
      return {
        from: start.date,
        to: end.date,
        bank: bank / 100,
        history: history / 100,
        status,
        difference: status === 'different' ? difference / 100 : 0,
        suspect:
          status !== 'different'
            ? null
            : leftOut
              ? { id: leftOut.id, kind: 'left-out' }
              : extra.length === 1
                ? { id: extra[0]!.tx.id, kind: 'extra' }
                : null,
      };
    });
    checks.push({
      accountId,
      title: title || accountId,
      intervals,
    });
  }
  return checks.sort((a, b) => a.title.localeCompare(b.title));
}
