import {
  isIncoming,
  parseDate,
  isInterAccount,
  personLabel,
  type Transaction,
  type Transactions,
  transactionReasonPluralTitleLookup,
  transactionReasonTitleLookup,
} from '@moneyinmotion/core';
import { duplicateRowsOf } from './duplicates.js';
import { formatForeign } from './utils.js';

/**
 * Same accounting grain as NetAggregator: completed children replace parents.
 * Two kinds of record are never replaced by their details, because the same
 * money is counted elsewhere:
 * - an order no payment is linked to (its items would look like purchases of
 *   their own, next to the payment that isn't known to be theirs); and
 * - one side of a transfer, such as a card charge that funded a PayPal
 *   purchase: the purchase on the other side counts.
 *
 * A second copy of a row from an overlapping file (`duplicates.ts`) is left out.
 */
export function reportingTransactions(transactions: Transactions): Transaction[] {
  const duplicates = duplicateRowsOf(transactions).duplicateOf;
  const result: Transaction[] = [];
  const visit = (tx: Transaction) => {
    const children = Object.keys(tx.children ?? {});
    const unmatchedOrder = tx.requiresParent && !tx.parentId;
    if (!children.length || tx.hasMissingChild || unmatchedOrder || tx.relatedTransferId)
      result.push(tx);
    else for (const id of children) visit(transactions.getTransaction(id)!);
  };
  for (const tx of transactions.topLevelTransactions) if (!duplicates.has(tx.id)) visit(tx);
  return result;
}
export function transactionCategory(tx: Transaction): string {
  return tx.categoryPath.join(' / ') || tx.providerCategoryName || 'Uncategorized';
}
export function transactionBucket(tx: Transaction): string {
  if (tx.requiresParent && !tx.parentId) return 'Unmatched';
  if (isIncoming(tx.correctedTransactionReason)) return 'Income';
  if (isInterAccount(tx.correctedTransactionReason)) return 'Transfers';
  return 'Expenses';
}
/**
 * What the top-level buckets are called on screen. "Income" and "Expenses"
 * are recorded credits and debits, which include refunds and credits awaiting
 * a decision; calling them "Money in/out" keeps them from looking like the
 * Overview's Income and Spending, which are net figures.
 */
export function bucketTitle(bucket: string): string {
  return bucket === 'Income' ? 'Money in' : bucket === 'Expenses' ? 'Money out' : bucket;
}

export interface ExplorerGroup {
  id: string;
  label: string;
  count: number;
  sum: number;
  depth: number;
  children: ExplorerGroup[];
  transactions: Transaction[];
}
export type ExplorerRow = { group: ExplorerGroup } | { transaction: Transaction; depth: number };

export function explorerGroups(transactions: Transaction[]): ExplorerGroup[] {
  const build = (items: Transaction[], depth: number, path: string[]): ExplorerGroup[] => {
    const buckets = new Map<string, Transaction[]>();
    for (const tx of items) {
      const label =
        depth === 0
          ? transactionBucket(tx)
          : depth === 1
            ? (transactionReasonPluralTitleLookup[String(tx.correctedTransactionReason)] ??
              'Other types')
            : depth === 2
              ? transactionCategory(tx)
              : tx.displayEntityNameNormalized;
      const bucket = buckets.get(label) ?? [];
      bucket.push(tx);
      buckets.set(label, bucket);
    }
    return [...buckets]
      .map(([label, rows]) => ({
        id: JSON.stringify([...path, label]),
        label,
        depth,
        count: rows.length,
        sum: rows.reduce((sum, tx) => sum + tx.correctedAmount, 0),
        children: depth < 3 ? build(rows, depth + 1, [...path, label]) : [],
        transactions: depth === 3 ? rows : [],
      }))
      .sort((a, b) =>
        depth === 0
          ? ['Income', 'Expenses', 'Transfers', 'Unmatched'].indexOf(a.label) -
            ['Income', 'Expenses', 'Transfers', 'Unmatched'].indexOf(b.label)
          : Math.abs(b.sum) - Math.abs(a.sum) || a.label.localeCompare(b.label),
      );
  };
  return build(transactions, 0, []);
}
export function flattenExplorer(groups: ExplorerGroup[], expanded: Set<string>): ExplorerRow[] {
  const rows: ExplorerRow[] = [];
  const visit = (group: ExplorerGroup) => {
    // A one-transaction merchant group only repeats the transaction's name.
    if (group.depth === 3 && group.transactions.length === 1) {
      rows.push({ transaction: group.transactions[0]!, depth: group.depth });
      return;
    }
    rows.push({ group });
    if (!expanded.has(group.id)) return;
    group.children.forEach(visit);
    group.transactions.forEach((transaction) => rows.push({ transaction, depth: group.depth + 1 }));
  };
  groups.forEach(visit);
  return rows;
}

/** Quote cells and neutralize spreadsheet formula injection in user/source text. */
function whoLabel(collection: Transactions | undefined, tx: Transaction): string {
  const person = collection?.personOf(tx);
  return person ? personLabel(person) : '';
}

export function transactionsCsv(
  transactions: Transaction[],
  options?: {
    collection?: Transactions;
    provenance?: boolean;
    basis?: 'reporting' | 'records';
  },
): string {
  const cell = (value: string | number) =>
    '"' +
    (typeof value === 'string' && /^[=+@\-\t\r]/.test(value)
      ? "'" + value
      : String(value)
    ).replaceAll('"', '""') +
    '"';
  return [
    [
      'Date',
      'Name',
      'Amount',
      'Account',
      'Category',
      'Note',
      'Marked for review',
      'Transaction ID',
      ...(options ? ['Export basis', 'Transaction type', 'Who', 'Foreign amount'] : []),
      ...(options?.provenance
        ? [
            'Source file',
            'Source row',
            'Institution reference',
            'Original date',
            'Original name',
            'Original amount',
            'Applied rule IDs',
            'Parent ID',
            'Related transfer ID',
          ]
        : []),
    ],
    ...transactions.map((t) => {
      const source = options?.provenance ? t.toData() : null;
      return [
        parseDate(t.correctedTransactionDate).toISOString().slice(0, 10),
        t.displayEntityNameNormalized,
        t.correctedAmount,
        t.accountId,
        transactionCategory(t),
        t.note ?? '',
        t.isUserFlagged ? 'Yes' : 'No',
        t.id,
        ...(options
          ? [
              options.basis === 'records' ? 'Source records (not additive)' : 'Reporting items',
              transactionReasonTitleLookup[String(t.correctedTransactionReason)] ??
                String(t.correctedTransactionReason),
              whoLabel(options.collection, t),
              t.foreign ? formatForeign(t.foreign) : '',
            ]
          : []),
        ...(options?.provenance
          ? [
              options.collection?.getImportInfo(t.importId)?.portableAddress ?? t.importId,
              source?.lineNumber ?? '',
              source?.instituteReference ?? '',
              source?.transactionDate ?? '',
              source?.entityName ?? '',
              source?.amount ?? '',
              (t.appliedEditIdsDescending ?? []).join(' | '),
              t.parentId ?? '',
              t.relatedTransferId ?? '',
            ]
          : []),
      ];
    }),
  ]
    .map((row) => row.map(cell).join(','))
    .join('\r\n');
}
