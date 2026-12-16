/**
 * Linking records by hand: an order to the charge that paid for it, or the two
 * sides of a transfer. Saved as rules (`link`, `adjustDetails`,
 * `notDuplicate`) that the server uses instead of automatic matching.
 */
import { AccountType, editValue, type Transaction, type Transactions } from '@moneyinmotion/core';
import type { RuleChange } from '../api/client.js';
import { isDerivedRecord } from './card-statements.js';
import { duplicateRowsOf } from './duplicates.js';
import { clearRecordField, setRecordField } from './record-rules.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const cents = (amount: number) => Math.round(amount * 100);

export function daysApart(a: Transaction, b: Transaction): number {
  return Math.abs(
    Math.round(
      (Date.parse(a.transactionDate.slice(0, 10)) - Date.parse(b.transactionDate.slice(0, 10))) /
        DAY_MS,
    ),
  );
}

/** An order record (not one of its items), which belongs under a charge. */
export function isOrder(tx: Transaction): boolean {
  return tx.requiresParent && !tx.lineItemType && !tx.importId.startsWith('CreatedBy.');
}

export interface LinkCandidate {
  record: Transaction;
  days: number;
  /** Charge minus order, in dollars: what an adjustment would have to cover. */
  gap: number;
}

/** Every unused charge (or, for a refund, credit) that could belong to an order from each order account. */
export class ChargeFinder {
  private readonly charges = new Map<string, Transaction[]>();

  constructor(private readonly transactions: Transactions) {}

  private chargesFor(accountId: string): Transaction[] {
    let list = this.charges.get(accountId);
    if (!list) {
      const tags = (this.transactions.getAccountInfo(accountId).interAccountNameTags ?? []).map(
        (tag) => tag.toLowerCase(),
      );
      // A store's tag names the charge, or the service it was paid through (PayPal).
      const isTagged = (tx: Transaction) => {
        const { instituteName } = this.transactions.getAccountInfo(tx.accountId);
        return tags.some(
          (tag) =>
            tx.entityName.toLowerCase().includes(tag) || instituteName.toLowerCase().includes(tag),
        );
      };
      const duplicates = duplicateRowsOf(this.transactions).duplicateOf;
      list = [...this.transactions.topLevelTransactions].filter(
        (tx) =>
          !tx.requiresParent &&
          !isDerivedRecord(tx) &&
          !duplicates.has(tx.id) &&
          // One side of a transfer isn't the purchase itself; the other side is.
          !tx.relatedTransferId &&
          !Object.keys(tx.children ?? {}).length &&
          isTagged(tx),
      );
      this.charges.set(accountId, list);
    }
    return list;
  }

  /** Closest amount first, then closest date. */
  candidates(order: Transaction, maxDays: number, maxGap: number): LinkCandidate[] {
    return this.chargesFor(order.accountId)
      .filter((record) => (order.amount > 0 ? record.amount > 0 : record.amount < 0))
      .map((record) => ({
        record,
        days: daysApart(record, order),
        gap: (cents(record.amount) - cents(order.amount)) / 100,
      }))
      .filter(({ days, gap }) => days <= maxDays && Math.abs(gap) <= maxGap)
      .sort(
        (a, b) =>
          Math.abs(a.gap) - Math.abs(b.gap) ||
          a.days - b.days ||
          a.record.id.localeCompare(b.record.id),
      );
  }
}

/** Unpaired records in other accounts with exactly the opposite amount, closest date first. */
export function transferCandidates(
  transactions: Transactions,
  tx: Transaction,
  maxDays = 60,
): LinkCandidate[] {
  return [...transactions.topLevelTransactions]
    .filter(
      (other) =>
        other.accountId !== tx.accountId &&
        !other.requiresParent &&
        !other.relatedTransferId &&
        !isDerivedRecord(other) &&
        other.amount === -tx.amount &&
        daysApart(other, tx) <= maxDays,
    )
    .map((record) => ({ record, days: daysApart(record, tx), gap: 0 }))
    .sort((a, b) => a.days - b.days || a.record.id.localeCompare(b.record.id));
}

/** Accounts whose records can be one side of a transfer. */
export function canBeTransfer(transactions: Transactions, tx: Transaction): boolean {
  return (
    !tx.requiresParent &&
    !tx.parentId &&
    !isDerivedRecord(tx) &&
    transactions.getAccountInfo(tx.accountId).type !== AccountType.OrderHistory
  );
}

/** Link `tx` to the record the user chose, with an adjustment when the amounts differ. */
export function linkChange(
  transactions: Transactions,
  tx: Transaction,
  target: Transaction,
): RuleChange[] {
  const changes = setRecordField(transactions, tx.id, {
    link: editValue({ transactionId: target.id }),
  });
  if (isOrder(tx) && cents(tx.amount) !== cents(target.amount))
    changes.push(...adjustChange(transactions, target));
  return changes;
}

/** Keep `tx` out of automatic matching, and drop a link the other side made to it. */
export function unlinkChange(transactions: Transactions, tx: Transaction): RuleChange[] {
  const other = tx.relatedTransferId ? transactions.getTransaction(tx.relatedTransferId) : null;
  const cleared =
    other?.manualLink?.transactionId === tx.id
      ? clearRecordField(transactions, other.id, 'link')
      : [];
  return [
    ...cleared,
    ...setRecordField(transactions, tx.id, { link: editValue({ transactionId: null }) }),
  ];
}

/** Close whatever gap is left between a charge and its order details. */
export function adjustChange(transactions: Transactions, charge: Transaction): RuleChange[] {
  return charge.adjustsDetails
    ? []
    : setRecordField(transactions, charge.id, { adjustDetails: editValue(true) });
}
