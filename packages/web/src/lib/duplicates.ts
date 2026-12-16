/**
 * The same row exported in two overlapping statement files with different
 * text, such as "SHELL OIL 57443276605" in a bank download and "SHELL OIL
 * 57443276605 SNOQUALMIE WA" in a hand-made file. The core already merges
 * rows whose content is identical; these differ only in text, so they are
 * found here, on load, and one copy is left out of every total. Nothing is
 * stored, and the statement files are never changed.
 *
 * Two rows are one purchase when they are in the same account but in
 * different files, have the same transaction date and amount, and either
 * - have the same check number, or names that are equal ignoring case, spacing,
 *   and punctuation: certain, so the user isn't asked (`settled`); or
 * - one name starts with the other: likely, so the Review page asks.
 * Different check numbers are always two payments. Certain pairs are made
 * first. Each row pairs with at most one other, so two real purchases on one
 * day stay two whenever both files list both. The counted copy is the one with a real post date (one
 * that differs from its transaction date), else the one with details below
 * it, else the earlier-imported one. A row the user marked "not a duplicate"
 * (`notDuplicate`) is never paired.
 */
import type { Transaction, Transactions } from '@moneyinmotion/core';

export interface DuplicateRows {
  /** Left-out copy ID → the counted copy's ID. */
  duplicateOf: Map<string, string>;
  /** Left-out copies that are certainly the same purchase: nothing to ask. */
  settled: Set<string>;
}

const nameKey = (name: string) =>
  name
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, ' ')
    .trim();
const cents = (amount: number) => Math.round(amount * 100);
const hasPostDate = (tx: Transaction) =>
  !!tx.postedDate && tx.postedDate.slice(0, 10) !== tx.transactionDate.slice(0, 10);
const hasChildren = (tx: Transaction) => Object.keys(tx.children ?? {}).length > 0;

/** "02137" and "2137" are the same check. */
const checkKey = (tx: Transaction) => (tx.checkReference ?? '').trim().replace(/^0+/, '');

function likeness(a: Transaction, b: Transaction): 'certain' | 'likely' | null {
  const [checkA, checkB] = [checkKey(a), checkKey(b)];
  if (checkA && checkB) return checkA === checkB ? 'certain' : null;
  const [short, long] = [nameKey(a.entityName), nameKey(b.entityName)].sort(
    (x, y) => x.length - y.length,
  ) as [string, string];
  if (short.length < 4 || !long.startsWith(short)) return null;
  return short === long ? 'certain' : 'likely';
}

/** Which copy to count: real post date, then details, then the earlier import. */
function preferred(a: Transaction, b: Transaction): [keep: Transaction, drop: Transaction] {
  if (hasPostDate(a) !== hasPostDate(b)) return hasPostDate(a) ? [a, b] : [b, a];
  if (hasChildren(a) !== hasChildren(b)) return hasChildren(a) ? [a, b] : [b, a];
  return a.importId <= b.importId ? [a, b] : [b, a];
}

export function findDuplicateRows(transactions: Transactions): DuplicateRows {
  const groups = new Map<string, Transaction[]>();
  for (const tx of transactions.topLevelTransactions) {
    if (tx.isNotDuplicate) continue;
    const key = `${tx.accountId}\u0001${tx.transactionDate.slice(0, 10)}\u0001${cents(tx.amount)}`;
    const group = groups.get(key);
    if (group) group.push(tx);
    else groups.set(key, [tx]);
  }
  const duplicateOf = new Map<string, string>();
  const settled = new Set<string>();
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    group.sort((a, b) => a.importId.localeCompare(b.importId) || a.id.localeCompare(b.id));
    const paired = new Set<string>();
    for (const wanted of ['certain', 'likely'] as const) {
      for (const [i, a] of group.entries()) {
        if (paired.has(a.id)) continue;
        const b = group.slice(i + 1).find(
          (other) =>
            !paired.has(other.id) &&
            a.importId !== other.importId &&
            // Both copies carry order details: they aren't simply the same row.
            !(hasChildren(a) && hasChildren(other)) &&
            likeness(a, other) === wanted,
        );
        if (!b) continue;
        const [keep, drop] = preferred(a, b);
        duplicateOf.set(drop.id, keep.id);
        if (wanted === 'certain') settled.add(drop.id);
        paired.add(a.id).add(b.id);
      }
    }
  }
  return { duplicateOf, settled };
}

const cache = new WeakMap<Transactions, DuplicateRows>();

/** Duplicate rows of a snapshot; computed once per Transactions object. */
export function duplicateRowsOf(transactions: Transactions): DuplicateRows {
  let result = cache.get(transactions);
  if (!result) {
    result = findDuplicateRows(transactions);
    cache.set(transactions, result);
  }
  return result;
}

/** Reuse duplicate rows found on another load of the same snapshot. */
export function rememberDuplicateRows(transactions: Transactions, rows: DuplicateRows): void {
  cache.set(transactions, rows);
}
