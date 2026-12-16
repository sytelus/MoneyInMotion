/**
 * Suggested answers for what the Review page lists. Everything is worked out
 * from fixed rules each time the page loads and nothing about a suggestion is
 * stored: accepting one saves an ordinary rule, "leave as it is" saves a
 * `reviewed` rule, and either way the item is no longer pending, so it and its
 * suggestion disappear.
 */
import {
  AccountType,
  ScopeType,
  editValue,
  type Transaction,
  type Transactions,
} from '@moneyinmotion/core';
import type { RuleChange } from '../api/client.js';
import { INCOME_DECISION_REASON, SPENDING_DECISION_REASON } from './cash-flow.js';
import { cardStatementsOf, isDerivedRecord, type CardStatement } from './card-statements.js';
import {
  categorySuggesterOf,
  merchantName,
  type CategorySuggestion,
} from './category-suggestions.js';
import { cashFlowContext, reviewTests } from './financial-reports.js';
import { ChargeFinder, daysApart, isOrder, type LinkCandidate } from './links.js';
import { peopleOf } from './people.js';
import { addQuickRule } from './record-rules.js';
import { reportingTransactions } from './transaction-explorer.js';
import { formatCurrency, formatDate } from './utils.js';

const cents = (amount: number) => Math.round(amount * 100);

/** Accept records as they are: they leave the review lists, and totals don't change. */
export function acceptAsIs(transactions: Transactions, ids: readonly string[]): RuleChange[] {
  return addQuickRule(transactions, ScopeType.TransactionId, ids, { reviewed: editValue(true) });
}

// ---------------------------------------------------------------------------
// Categories

export interface MerchantToCategorize {
  key: string;
  /** Imported normalized name: what the rule matches. */
  merchant: string;
  /** Set when this person's records of the merchant belong in a category of their own. */
  person: string | null;
  /** Uncategorized records of this merchant. */
  ids: string[];
  /** Their net spending, in dollars. */
  spending: number;
  /** True when other records of this merchant already have a category of yours. */
  mixed: boolean;
  suggestion: CategorySuggestion | null;
}

/**
 * Merchants with uncategorized spending: suggestions first, then by amount.
 * Suggestions loaded from a file win over the ones worked out here.
 */
export function merchantsToCategorize(
  transactions: Transactions,
  loaded: ReadonlyArray<CategorySuggestion & { merchant: string }> = [],
): MerchantToCategorize[] {
  const fromFile = new Map(loaded.map((item) => [item.merchant.toLowerCase(), item]));
  const { uncategorized } = reviewTests(transactions);
  const suggester = categorySuggesterOf(transactions);
  const people = peopleOf(transactions);
  const categorized = new Set<string>();
  for (const tx of transactions.allParentChildTransactions)
    if (tx.categoryPath.length) categorized.add(merchantName(tx).toLowerCase());
  const merchants = new Map<string, MerchantToCategorize>();
  for (const tx of reportingTransactions(transactions)) {
    if (!uncategorized(tx)) continue;
    const name = merchantName(tx).toLowerCase();
    const person = tx.requiresParent ? null : transactions.personOf(tx);
    // An order's items are products; their names say nothing about a merchant.
    let suggestion =
      fromFile.get(name) ??
      (tx.requiresParent
        ? null
        : (suggester.suggest(merchantName(tx)) ??
          (tx.merchantName ? suggester.suggest(tx.merchantName) : null)));
    let owner: string | null = null;
    if (suggestion && person) {
      const path = people.categoryFor(suggestion.path, person);
      if (path.join(' / ') !== suggestion.path.join(' / ')) {
        owner = person;
        const reason = [suggestion.reason, `these are ${people.label(person)}’s`];
        suggestion = { path, reason: reason.filter(Boolean).join('; ') };
      }
    }
    const key = owner ? `${name}\u0001${owner}` : name;
    let merchant = merchants.get(key);
    if (!merchant) {
      merchant = {
        key,
        merchant: merchantName(tx),
        person: owner,
        ids: [],
        spending: 0,
        mixed: categorized.has(name),
        suggestion,
      };
      merchants.set(key, merchant);
    }
    merchant.ids.push(tx.id);
    merchant.spending -= tx.correctedAmount;
  }
  return [...merchants.values()].sort(
    (a, b) =>
      Number(b.suggestion != null) - Number(a.suggestion != null) ||
      b.spending - a.spending ||
      a.merchant.localeCompare(b.merchant),
  );
}

/**
 * Categorize merchants now and in future imports. One rule per category holds
 * all its merchants. A merchant with categories of its own keeps them: only
 * its uncategorized records are set.
 */
export function categorizeChanges(
  transactions: Transactions,
  choices: ReadonlyArray<{ merchant: MerchantToCategorize; path: string[] }>,
): RuleChange[] {
  const byCategory = new Map<
    string,
    { path: string[]; person: string | null; names: string[]; ids: string[] }
  >();
  // A later rule wins, so a person's own category comes after the merchant's.
  const ordered = [...choices].sort(
    (a, b) => Number(a.merchant.person != null) - Number(b.merchant.person != null),
  );
  for (const { merchant, path } of ordered) {
    const { person } = merchant;
    const key = `${path.join(' / ')}\u0001${person ?? ''}`;
    const group = byCategory.get(key) ?? { path, person, names: [], ids: [] };
    if (merchant.mixed) group.ids.push(...merchant.ids);
    else group.names.push(merchant.merchant);
    byCategory.set(key, group);
  }
  return [...byCategory.values()].flatMap(({ path, person, names, ids }) => {
    const values = { categoryPath: editValue(path) };
    return [
      ...addQuickRule(transactions, ScopeType.EntityNameNormalized, names, values, person),
      ...addQuickRule(transactions, ScopeType.TransactionId, ids, values),
    ];
  });
}

// ---------------------------------------------------------------------------
// Credits that may be income or refunds

export interface CreditToDecide {
  credit: Transaction;
  suggestion: 'income' | 'spending' | null;
  reason: string;
}

/** A charge older than this isn't offered as the one a credit pays back. */
const REFUND_DAYS = 120;

export function creditsToDecide(transactions: Transactions): CreditToDecide[] {
  const { kindOf } = cashFlowContext(transactions);
  const rows = reportingTransactions(transactions);
  return rows
    .filter((tx) => kindOf(tx) === 'undecided' && !tx.isReviewed)
    .map((credit): CreditToDecide => {
      const charge = rows
        .filter(
          (tx) =>
            tx.accountId === credit.accountId &&
            cents(tx.correctedAmount) === -cents(credit.correctedAmount) &&
            tx.transactionDate <= credit.transactionDate &&
            daysApart(tx, credit) <= REFUND_DAYS,
        )
        .sort((a, b) => daysApart(a, credit) - daysApart(b, credit))[0];
      if (charge)
        return {
          credit,
          suggestion: 'spending',
          reason: `Pays back the ${formatCurrency(-charge.correctedAmount)} charge from ${charge.displayEntityNameNormalized} on ${formatDate(charge.correctedTransactionDate)}`,
        };
      if (transactions.getAccountInfo(credit.accountId).type === AccountType.CreditCard)
        return {
          credit,
          suggestion: 'spending',
          reason: 'A credit on a card is usually a refund, reward, or statement credit',
        };
      return { credit, suggestion: null, reason: 'Nothing in your records explains it' };
    });
}

export function decideCredits(
  transactions: Transactions,
  ids: readonly string[],
  decision: 'income' | 'spending',
): RuleChange[] {
  return addQuickRule(transactions, ScopeType.TransactionId, ids, {
    transactionReason: editValue(
      decision === 'income' ? INCOME_DECISION_REASON : SPENDING_DECISION_REASON,
    ),
  });
}

// ---------------------------------------------------------------------------
// Orders without a charge

export interface OrderLinkSuggestion {
  order: Transaction;
  candidate: LinkCandidate;
}
export interface OrdersWithoutCharge {
  key: 'before' | 'missing-lines' | 'gift' | 'none';
  title: string;
  explanation: string;
  orders: Transaction[];
}

/** How far a charge may be from an order to be suggested. */
const LINK_DAYS = 5;
/** Largest gap suggested: tax or a promotion the order file left out. */
const LINK_GAP_SHARE = 0.1;

/** For each unmatched order, a likely charge; otherwise why there is none, in groups. */
export function unmatchedOrders(transactions: Transactions): {
  links: OrderLinkSuggestion[];
  without: OrdersWithoutCharge[];
} {
  const { unmatched } = reviewTests(transactions);
  const finder = new ChargeFinder(transactions);
  const firstDay = [...transactions.topLevelTransactions]
    .filter((tx) => {
      const { type } = transactions.getAccountInfo(tx.accountId);
      return (
        !isDerivedRecord(tx) &&
        (type === AccountType.CreditCard ||
          type === AccountType.BankChecking ||
          type === AccountType.BankSavings)
      );
    })
    .reduce((first, tx) => {
      const day = tx.transactionDate.slice(0, 10);
      return !first || day < first ? day : first;
    }, '');
  const gaps = cardStatementsOf(transactions).statements.filter((s) => s.estimated > 0);
  const orders = [...transactions.allParentChildTransactions]
    .filter((tx) => unmatched(tx) && isOrder(tx))
    .sort((a, b) => a.transactionDate.localeCompare(b.transactionDate) || a.id.localeCompare(b.id));

  const pairs = orders.flatMap((order) =>
    finder
      .candidates(order, LINK_DAYS, Math.max(0.5, Math.abs(order.amount) * LINK_GAP_SHARE))
      .map((candidate) => ({ order, candidate })),
  );
  // Best pair first, each order and charge once.
  pairs.sort(
    (a, b) =>
      Math.abs(a.candidate.gap) - Math.abs(b.candidate.gap) || a.candidate.days - b.candidate.days,
  );
  const used = new Set<string>();
  const links: OrderLinkSuggestion[] = [];
  for (const pair of pairs) {
    if (used.has(pair.order.id) || used.has(pair.candidate.record.id)) continue;
    used.add(pair.order.id).add(pair.candidate.record.id);
    links.push(pair);
  }

  const groups: Record<OrdersWithoutCharge['key'], Transaction[]> = {
    before: [],
    'missing-lines': [],
    gift: [],
    none: [],
  };
  for (const order of orders) {
    if (used.has(order.id)) continue;
    const day = order.transactionDate.slice(0, 10);
    const gift = Object.values(order.providerAttributes ?? {}).some((value) =>
      /gift (certificate|card)/i.test(value),
    );
    if (day < firstDay) groups.before.push(order);
    else if (gift) groups.gift.push(order);
    else if (gaps.some((s) => s.opening <= day && day <= s.closing))
      groups['missing-lines'].push(order);
    else groups.none.push(order);
  }
  const text: Record<OrdersWithoutCharge['key'], [title: string, explanation: string]> = {
    before: [
      'Before your first bank or card statement',
      `Your earliest bank or card record is from ${firstDay ? formatDate(firstDay) : 'later'}, so their charges aren’t imported.`,
    ],
    'missing-lines': [
      'Card lines are missing for those dates',
      'The charge is probably in a statement you haven’t imported; that money is already counted as estimated card spending. If you import the statement later, these orders link by themselves, even after you leave them unmatched.',
    ],
    gift: ['Paid with a gift card', 'A gift card leaves no charge on a card or bank statement.'],
    none: [
      'No charge with a similar amount',
      'The dates are covered, but no charge is close in amount and date. They may have been paid with a card you don’t import, or split over several charges.',
    ],
  };
  return {
    links,
    without: (Object.keys(groups) as OrdersWithoutCharge['key'][])
      .filter((key) => groups[key].length)
      .map((key) => ({
        key,
        title: text[key][0],
        explanation: text[key][1],
        orders: groups[key],
      })),
  };
}

// ---------------------------------------------------------------------------
// Payments whose order details don't add up

export interface DetailGap {
  record: Transaction;
  details: number;
  /** Record minus details, in dollars: the adjustment that would close it. */
  gap: number;
}

/** Incomplete details, except on orders that have no charge at all (listed above). */
export function detailGaps(transactions: Transactions): DetailGap[] {
  const { incomplete } = reviewTests(transactions);
  return [...transactions.allParentChildTransactions]
    .filter((tx) => incomplete(tx) && !(isOrder(tx) && !tx.parentId))
    .map((record) => {
      const details = Object.keys(record.children ?? {}).reduce(
        (sum, id) => sum + (transactions.getTransaction(id)?.correctedAmount ?? 0),
        0,
      );
      return { record, details, gap: (cents(record.correctedAmount) - cents(details)) / 100 };
    })
    .sort((a, b) => Math.abs(a.gap) - Math.abs(b.gap) || a.record.id.localeCompare(b.record.id));
}

// ---------------------------------------------------------------------------
// Card statements

/** A starting note for a statement's check, from what the difference looks like. */
export function suggestedCheckNote(
  statement: CardStatement,
  statements: readonly CardStatement[],
): string {
  const amount = formatCurrency(Math.abs(statement.unresolved));
  const repeated = statements.some(
    (other) =>
      other !== statement &&
      other.accountId === statement.accountId &&
      cents(other.unresolved) === cents(statement.unresolved),
  );
  if (statement.status === 'missing-payment') return 'Paid from an account that isn’t imported.';
  if (statement.status === 'shortfall') return `${amount} of lines missing from the export.`;
  return repeated
    ? `Paid ${amount} less than the lines, as on another statement: probably a statement credit missing from the export.`
    : `Paid ${amount} less than the lines: probably a credit missing from the export.`;
}
