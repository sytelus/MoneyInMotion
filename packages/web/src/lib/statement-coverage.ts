/**
 * Which statements are missing: for each account, the months with records and
 * the date ranges to download. A card's gaps come from its payments (a payment
 * without lines means a statement wasn't imported). Whole months without a
 * single record count too, for a bank account and for a card in regular use.
 * Derived on load, never stored.
 */
import { AccountType, type Transactions } from '@moneyinmotion/core';
import { cardStatementsOf, isDerivedRecord } from './card-statements.js';

export interface MissingRange {
  accountId: string;
  /** First and last missing day, YYYY-MM-DD. */
  from: string;
  to: string;
  /** Statements or months in the range. */
  periods: number;
  /** What showed the gap: payments without lines, or months without records. */
  unit: 'statement' | 'month';
  /** Card payments without lines, in dollars: what the range adds as estimates. */
  estimated: number;
  /** The card has lines for the period, but they add up to less than was paid. */
  partial: boolean;
}

export interface AccountCoverage {
  accountId: string;
  title: string;
  isCard: boolean;
  /** First and last day with an imported record. */
  from: string;
  to: string;
  /** YYYY-MM → imported records. */
  months: Map<string, number>;
  /** Oldest first. */
  missing: MissingRange[];
}

/** A card with at least this many records in a typical month is in regular use. */
const REGULAR_USE = 5;

/** The middle record count of the months that have any. */
function typicalMonth(months: ReadonlyMap<string, number>): number {
  const counts = [...months.values()].sort((a, b) => a - b);
  return counts[Math.floor(counts.length / 2)] ?? 0;
}

const monthOf = (day: string) => day.slice(0, 7);
const DAY_MS = 24 * 60 * 60 * 1000;
const nextDay = (day: string) => new Date(Date.parse(day) + DAY_MS).toISOString().slice(0, 10);

/** Every month from `from` to `to`, both included (YYYY-MM). */
export function monthsBetween(from: string, to: string): string[] {
  const result: string[] = [];
  let [year, month] = from.split('-').map(Number) as [number, number];
  for (;;) {
    const key = `${year}-${String(month).padStart(2, '0')}`;
    if (key > monthOf(to)) return result;
    result.push(key);
    if (++month > 12) {
      month = 1;
      year++;
    }
  }
}

const lastDayOf = (month: string) => {
  const [year, value] = month.split('-').map(Number);
  return new Date(Date.UTC(year!, value!, 0)).toISOString().slice(0, 10);
};

/** Whether most of a month (its 15th) is in a range with no records. */
export function coversMonth(ranges: readonly MissingRange[], month: string): boolean {
  return ranges.some(
    (range) => !range.partial && range.from <= `${month}-15` && `${month}-15` <= range.to,
  );
}

/** Bank and card accounts. Orders and payment services have no regular statements to miss. */
export function statementCoverage(transactions: Transactions): AccountCoverage[] {
  const accounts = new Map<string, AccountCoverage>();
  for (const tx of transactions.topLevelTransactions) {
    if (isDerivedRecord(tx)) continue;
    const info = transactions.getAccountInfo(tx.accountId);
    const isCard = info.type === AccountType.CreditCard;
    if (!isCard && info.type !== AccountType.BankChecking && info.type !== AccountType.BankSavings)
      continue;
    const day = tx.transactionDate.slice(0, 10);
    let account = accounts.get(tx.accountId);
    if (!account) {
      account = {
        accountId: tx.accountId,
        title: info.title || tx.accountId,
        isCard,
        from: day,
        to: day,
        months: new Map(),
        missing: [],
      };
      accounts.set(tx.accountId, account);
    }
    if (day < account.from) account.from = day;
    if (day > account.to) account.to = day;
    account.months.set(monthOf(day), (account.months.get(monthOf(day)) ?? 0) + 1);
  }

  for (const statement of cardStatementsOf(transactions).statements) {
    const partial = statement.status === 'shortfall' && !statement.check?.current;
    if (statement.status !== 'no-lines' && !partial) continue;
    const missing = accounts.get(statement.accountId)!.missing;
    const last = missing.at(-1);
    if (last && !partial && !last.partial && statement.opening <= nextDay(last.to)) {
      last.to = statement.closing > last.to ? statement.closing : last.to;
      last.periods++;
      last.estimated += statement.estimated;
    } else
      missing.push({
        accountId: statement.accountId,
        from: statement.opening,
        to: statement.closing,
        periods: 1,
        unit: 'statement',
        estimated: statement.estimated,
        partial,
      });
  }
  for (const account of accounts.values()) {
    if (account.isCard && typicalMonth(account.months) < REGULAR_USE) continue;
    const empty: MissingRange[] = [];
    for (const month of monthsBetween(account.from, account.to)) {
      if (account.months.has(month) || coversMonth(account.missing, month)) continue;
      const last = empty.at(-1);
      if (last && nextDay(last.to) === `${month}-01`) {
        last.to = lastDayOf(month);
        last.periods++;
      } else
        empty.push({
          accountId: account.accountId,
          from: `${month}-01`,
          to: lastDayOf(month),
          periods: 1,
          unit: 'month',
          estimated: 0,
          partial: false,
        });
    }
    account.missing.push(...empty);
    account.missing.sort((a, b) => a.from.localeCompare(b.from));
  }
  return [...accounts.values()].sort((a, b) => a.title.localeCompare(b.title));
}
