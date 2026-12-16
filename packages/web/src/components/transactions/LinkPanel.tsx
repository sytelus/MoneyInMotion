import { useMemo, useState } from 'react';
import { Link2 } from 'lucide-react';
import { isInterAccount, type Transaction, type Transactions } from '@moneyinmotion/core';
import {
  ChargeFinder,
  adjustChange,
  canBeTransfer,
  isOrder,
  linkChange,
  transferCandidates,
  unlinkChange,
} from '../../lib/links.js';
import { clearRecordField } from '../../lib/record-rules.js';
import { formatCurrency, formatDate } from '../../lib/utils.js';
import { useReviewActions } from '../review/useReviewActions.js';
import { Button } from '../ui/button.js';

const SHOWN = 10;
/** Charges offered for an order: further away than automatic matching looks. */
const CHARGE_DAYS = 45;

/**
 * Correct an automatic link by hand: the charge an order belongs to, or the
 * other side of a transfer. Also closes a gap between a charge and its items.
 */
export function LinkPanel({
  transaction,
  transactions,
}: {
  transaction: Transaction;
  transactions: Transactions;
}) {
  const { actions, status } = useReviewActions();
  const [choosing, setChoosing] = useState(false);
  const order = isOrder(transaction);
  const [item, target] =
    order && transaction.amount > 0 ? ['refund', 'credit'] : ['order', 'charge'];
  const transfer = !order && canBeTransfer(transactions, transaction);
  const candidates = useMemo(() => {
    if (!choosing) return [];
    const found = order
      ? new ChargeFinder(transactions).candidates(
          transaction,
          CHARGE_DAYS,
          Math.max(5, Math.abs(transaction.amount) * 0.25),
        )
      : transferCandidates(transactions, transaction);
    return found.slice(0, SHOWN);
  }, [choosing, order, transaction, transactions]);
  if (!order && !transfer) return null;

  const linkedId = order ? transaction.parentId : transaction.relatedTransferId;
  const linked = linkedId ? transactions.getTransaction(linkedId) : undefined;
  const manual = transaction.manualLink;
  const gap = transaction.hasMissingChild && Object.keys(transaction.children ?? {}).length > 0;
  const describe = (tx: Transaction) =>
    `${tx.displayEntityNameNormalized}, ${formatCurrency(tx.amount)}, ${formatDate(tx.transactionDate)}, ${
      transactions.getAccountInfo(tx.accountId).title || tx.accountId
    }`;

  // An ordinary purchase only gets the button, not a panel about transfers.
  const relevant =
    order ||
    linked != null ||
    manual != null ||
    gap ||
    choosing ||
    isInterAccount(transaction.correctedTransactionReason);
  if (!relevant)
    return (
      <div className="border-t border-border pt-3">
        <Button size="sm" variant="link" className="px-0" onClick={() => setChoosing(true)}>
          Link as a transfer between accounts…
        </Button>
        {status}
      </div>
    );

  return (
    <section
      aria-label={order ? `Card ${target} for this ${item}` : 'Transfer link'}
      className="space-y-2 border-t border-border pt-3 text-xs"
    >
      <h3 className="flex items-center gap-2 font-semibold">
        <Link2 aria-hidden className="h-4 w-4 text-primary" />
        {order ? `Card ${target} for this ${item}` : 'Transfer between accounts'}
      </h3>
      <p>
        {linked
          ? `Linked to ${describe(linked)}.`
          : order
            ? `No ${target} is linked, so this ${item} isn’t counted.`
            : 'Not linked to another account.'}
        {manual && (manual.transactionId === null ? ' You unlinked it.' : ' You chose this link.')}
      </p>
      <div className="flex flex-wrap gap-2">
        {linked && (
          <Button
            size="sm"
            variant="outline"
            disabled={actions.pending}
            onClick={() => actions.apply(unlinkChange(transactions, transaction), 'Unlinked.')}
          >
            Unlink
          </Button>
        )}
        {!linked && !choosing && (
          <Button size="sm" variant="outline" onClick={() => setChoosing(true)}>
            Link to {order ? `a ${target}` : 'the other side'}…
          </Button>
        )}
        {manual && (
          <Button
            size="sm"
            variant="ghost"
            disabled={actions.pending}
            onClick={() =>
              actions.apply(
                clearRecordField(transactions, transaction.id, 'link'),
                'Matched automatically again.',
              )
            }
          >
            Match automatically
          </Button>
        )}
        {gap && (
          <Button
            size="sm"
            variant="outline"
            disabled={actions.pending}
            onClick={() =>
              actions.apply(adjustChange(transactions, transaction), 'Adjustment added.')
            }
          >
            Add an adjustment so the items count
          </Button>
        )}
      </div>
      {choosing && !linked && (
        <div className="space-y-2 rounded-lg border border-border p-3">
          <p className="font-medium">
            {candidates.length
              ? `Choose the ${order ? 'charge' : 'other side'}, closest first`
              : order
                ? 'No possible charge was found. It needs an unused charge from this store, close in amount and date.'
                : 'No match was found. It needs a record in another account with exactly the opposite amount, within 60 days.'}
          </p>
          <ul className="space-y-2">
            {candidates.map(({ record, gap: difference }) => (
              <li key={record.id} className="flex items-start justify-between gap-2">
                <span className="min-w-0 break-words">
                  {describe(record)}
                  {difference !== 0 && (
                    <span className="block text-muted-foreground">
                      Differs by {formatCurrency(Math.abs(difference))}; an adjustment covers it.
                    </span>
                  )}
                </span>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={actions.pending}
                  aria-label={`Link to ${describe(record)}`}
                  onClick={() => {
                    actions.apply(linkChange(transactions, transaction, record), 'Linked.');
                    setChoosing(false);
                  }}
                >
                  Link
                </Button>
              </li>
            ))}
          </ul>
          <Button size="sm" variant="ghost" onClick={() => setChoosing(false)}>
            Cancel
          </Button>
        </div>
      )}
      {status}
    </section>
  );
}
