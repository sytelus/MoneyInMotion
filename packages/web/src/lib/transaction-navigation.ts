/**
 * Shared, schema-free drill-down contract. URLs describe a view; they never
 * modify imported records. Source-record views include parents and children
 * and must not be totalled as financial activity.
 */
export interface TransactionScope {
  from?: string;
  to?: string;
  account?: string;
  category?: string;
  reason?: string;
  review?: string;
  search?: string;
  merchant?: string;
  /** Cardholder or buyer: a person key, or `none` when no statement says. */
  person?: string;
  min?: string;
  max?: string;
  source?: string;
  rule?: string;
  /** A card statement (`<card account>:<closing date>`): its payments, lines, and difference. */
  statement?: string;
  transaction?: string;
  ids?: string[];
  /**
   * Cash-flow subset: income, spending (net of refunds), undecided credits,
   * cashflow (income + spending), or the older recorded credits/debits/activity.
   */
  flow?:
    | 'income'
    | 'spending'
    | 'undecided'
    | 'investment'
    | 'cashflow'
    | 'credits'
    | 'debits'
    | 'activity';
  view?: 'list' | 'summary';
  basis?: 'reporting' | 'records';
}

const textKeys = [
  'account',
  'category',
  'reason',
  'search',
  'merchant',
  'person',
  'source',
  'rule',
  'statement',
  'transaction',
] as const;
const options = {
  review: ['flagged', 'unmatched', 'uncategorized', 'incomplete'],
  flow: [
    'income',
    'spending',
    'undecided',
    'investment',
    'cashflow',
    'credits',
    'debits',
    'activity',
  ],
  view: ['list', 'summary'],
  basis: ['reporting', 'records'],
} as const;

function transactionScopeParams(scope: TransactionScope): URLSearchParams {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(scope)) {
    if (key === 'ids') {
      for (const id of scope.ids ?? []) params.append('id', id);
    } else if (value) params.set(key, String(value));
  }
  return params;
}

export function transactionsHref(scope: TransactionScope = {}): string {
  const query = transactionScopeParams(scope).toString();
  return `/transactions${query ? `?${query}` : ''}`;
}

/** Ignore invalid external URL values instead of feeding them into controls. */
export function parseTransactionScope(search: string): TransactionScope {
  const params = new URLSearchParams(search);
  const result: Record<string, string | string[]> = {};
  for (const key of textKeys) {
    const value = params.get(key);
    if (value) result[key] = value;
  }
  for (const key of ['from', 'to']) {
    const value = params.get(key);
    if (
      value &&
      /^\d{4}-\d{2}-\d{2}$/.test(value) &&
      Number.isFinite(Date.parse(value)) &&
      new Date(value).toISOString().slice(0, 10) === value
    )
      result[key] = value;
  }
  for (const key of ['min', 'max']) {
    const value = params.get(key);
    if (value && Number.isFinite(Number(value))) result[key] = value;
  }
  for (const [key, allowed] of Object.entries(options)) {
    const value = params.get(key);
    if (value && (allowed as readonly string[]).includes(value)) result[key] = value;
  }
  const ids = [...new Set(params.getAll('id').filter(Boolean))];
  if (ids.length) result['ids'] = ids;
  return result as TransactionScope;
}
