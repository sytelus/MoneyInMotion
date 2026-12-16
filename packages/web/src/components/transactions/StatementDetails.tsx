import type { Transaction } from '@moneyinmotion/core';

/** Attributes that detailed exports add, in the order shown. */
const FIELDS: Array<[key: string, label: string]> = [
  ['merchant', 'Merchant on the statement'],
  ['merchant address', 'Address'],
  ['merchant region', 'ZIP and country'],
  ['extended details', 'Details'],
];

/** What a detailed export says about a purchase: merchant, address, route, rental dates. */
export function StatementDetails({ transaction }: { transaction: Transaction }) {
  const attributes = transaction.providerAttributes ?? {};
  const rows = FIELDS.filter(([key]) => attributes[key]?.trim());
  if (!rows.length) return null;
  return (
    <section
      aria-label="Details from the statement"
      className="border-t border-border pt-3 text-xs"
    >
      <h3 className="font-semibold">Details from the statement</h3>
      <dl className="mt-2 space-y-2">
        {transaction.phoneNumber && (
          <div>
            <dt className="text-muted-foreground">Phone</dt>
            <dd>{transaction.phoneNumber}</dd>
          </div>
        )}
        {rows.map(([key, label]) => (
          <div key={key}>
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="whitespace-pre-line break-words">{attributes[key]}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
