import { describe, expect, it } from 'vitest';
import {
  AccountType,
  ScopeType,
  Transaction,
  TransactionEdits,
  TransactionReason,
  Transactions,
  createScopeFilter,
  editValue,
  type AccountInfo,
} from '@moneyinmotion/core';
import type { RuleChange } from '../../src/api/client.js';
import { loadTransactions } from '../../src/lib/card-statements.js';
import { duplicateRowsOf } from '../../src/lib/duplicates.js';
import { buildFinancialReport, spendingCategory } from '../../src/lib/financial-reports.js';
import { checkBalances, runningBalances } from '../../src/lib/balance-check.js';
import { categoryNames, renameChanges } from '../../src/lib/category-rename.js';
import { linkChange, transferCandidates, unlinkChange } from '../../src/lib/links.js';
import { addQuickRule, clearRecordField, setRecordField } from '../../src/lib/record-rules.js';
import {
  acceptAsIs,
  categorizeChanges,
  creditsToDecide,
  decideCredits,
  detailGaps,
  merchantsToCategorize,
  unmatchedOrders,
} from '../../src/lib/review-suggestions.js';
import { backupDue } from '../../src/components/settings/BackupReminder.js';
import { statementCoverage } from '../../src/lib/statement-coverage.js';
import { merchantsCsv, parseSuggestionFile } from '../../src/lib/suggestion-file.js';

const account = (id: string, type: AccountType, tags: string[] = []): AccountInfo => ({
  id,
  instituteName: type === AccountType.OrderHistory ? 'Amazon' : 'Generic',
  title: id,
  type,
  requiresParent: type === AccountType.OrderHistory,
  interAccountNameTags: tags,
});
const accounts = {
  checking: account('checking', AccountType.BankChecking),
  savings: account('savings', AccountType.BankSavings),
  card: account('card', AccountType.CreditCard, ['visa']),
  orders: account('orders', AccountType.OrderHistory, ['amazon']),
};
type AccountId = keyof typeof accounts;

interface Row {
  account?: AccountId;
  date: string;
  amount: number;
  name: string;
  reason?: number;
  category?: string[];
  file?: string;
  order?: string;
  attributes?: Record<string, string>;
  who?: string;
  balance?: number;
  check?: string;
}

/** A saved snapshot, as the website loads it: matched, with the given categories. */
function snapshot(rows: Row[]) {
  const txns = new Transactions('review');
  const edits = new TransactionEdits('review');
  rows.forEach((row, index) => {
    const info = accounts[row.account ?? 'card'];
    const file = row.file ?? `${info.id}.csv`;
    const tx = Transaction.create(file, info.id, info.requiresParent, {
      amount: row.amount,
      transactionDate: `${row.date}T00:00:00.000Z`,
      entityName: row.name,
      entityNameNormalized: row.name,
      transactionReason: row.reason ?? TransactionReason.Purchase,
      lineNumber: index,
      lineItemType: row.name.startsWith('Item') ? 1 : 0,
      parentChildMatchFilter: row.order,
      providerAttributes: row.attributes,
      subAccountName: row.who,
      balance: row.balance,
      checkReference: row.check,
    });
    txns.addNew(tx, info, { id: file, portableAddress: file, contentHash: file }, true);
    if (row.category)
      edits.createEditCategory([createScopeFilter(ScopeType.TransactionId, [tx.id])], row.category);
  });
  txns.matchTransactions();
  txns.applyEdits(edits);
  return loadTransactions(txns.serialize());
}

/** The snapshot after the server saves `changes` (without links, which it matches again). */
function saved(transactions: Transactions, changes: RuleChange[]) {
  const edits = new TransactionEdits('review');
  const replaced = new Map(changes.map(({ previous, next }) => [previous?.id, next]));
  for (const rule of transactions.getClonedEdits()) {
    const next = replaced.has(rule.id) ? replaced.get(rule.id) : rule;
    if (next) edits.add(next);
  }
  for (const { previous, next } of changes) if (!previous && next) edits.add(next);
  return transactions.withReplayedEdits(edits);
}

const byName = (transactions: Transactions, name: string) =>
  [...transactions.allParentChildTransactions].find((tx) => tx.entityName === name)!;
const review = (transactions: Transactions) =>
  buildFinancialReport(transactions, { from: '', to: '', account: '' }).review;

describe('category suggestions', () => {
  const dining = ['Food', 'Eating Out'];
  const rows: Row[] = [
    { date: '2024-01-02', amount: -9, name: 'Texaco', category: ['Car', 'Gas'] },
    { date: '2024-01-03', amount: -9, name: 'Lakeside Bites', category: [...dining, 'Me'] },
    { date: '2024-01-04', amount: -9, name: 'Harbor Bites', category: dining },
    { date: '2024-01-05', amount: -9, name: 'Corner Bites', category: dining },
    { date: '2024-01-06', amount: -9, name: 'Mixed Goods', category: ['Gifts'] },
    { date: '2024-01-07', amount: -20, name: 'Sq *Texaco Issaquah' },
    { date: '2024-01-08', amount: -21, name: 'Uptown Bites' },
    { date: '2024-01-09', amount: -22, name: 'Tandoori Grill' },
    { date: '2024-01-10', amount: -23, name: 'Amazon.com' },
    { date: '2024-01-11', amount: -24, name: 'Mixed Goods' },
    {
      date: '2024-01-12',
      amount: -50,
      name: 'VISA payment',
      reason: TransactionReason.CashAdvance,
    },
  ];

  it('uses the same merchant, then a word you agree on, then the word list', () => {
    const merchants = merchantsToCategorize(snapshot(rows));
    const suggested = Object.fromEntries(
      merchants.map((item) => [item.merchant, item.suggestion?.path.join(' / ') ?? null]),
    );
    expect(suggested).toMatchObject({
      'Sq *Texaco Issaquah': 'Car / Gas',
      // Two of three "Bites" are for anyone, one is mine: the shared category.
      'Uptown Bites': 'Food / Eating Out',
      'Tandoori Grill': 'Food / Eating Out',
      'Amazon.com': null,
    });
    expect(merchants.at(-1)!.suggestion).toBeNull();
  });

  it('saves one rule per category, keeps categories you chose, and adds to it next time', () => {
    const before = snapshot(rows);
    const merchants = merchantsToCategorize(before);
    const pick = (...names: string[]) =>
      merchants
        .filter((item) => names.includes(item.merchant))
        .map((merchant) => ({ merchant, path: dining }));
    const first = categorizeChanges(before, pick('Uptown Bites', 'Mixed Goods'));
    expect(first.map(({ next }) => next!.scopeFilters[0]!.type)).toEqual([
      ScopeType.EntityNameNormalized,
      ScopeType.TransactionId,
    ]);
    const after = saved(before, first);
    expect(byName(after, 'Uptown Bites').categoryPath).toEqual(dining);
    expect(
      [...after.topLevelTransactions]
        .filter((tx) => tx.entityName === 'Mixed Goods')
        .map((tx) => tx.categoryPath),
    ).toEqual([['Gifts'], dining]);

    const second = categorizeChanges(after, pick('Tandoori Grill'));
    expect(second).toHaveLength(1);
    expect(second[0]!.previous!.id).toBe(first[0]!.next!.id);
    expect(saved(after, second).editsCount).toBe(after.editsCount);
  });
});

describe('one-click decisions', () => {
  it('matches a credit to the charge it pays back, and leaves the list once decided', () => {
    const before = snapshot([
      { date: '2024-01-02', amount: -54.29, name: 'Norton Renewal' },
      { date: '2024-02-02', amount: 54.29, name: 'Norton', reason: TransactionReason.OtherCredit },
    ]);
    const [item] = creditsToDecide(before);
    expect(item).toMatchObject({
      suggestion: 'spending',
      reason: expect.stringContaining('Norton Renewal'),
    });
    const after = saved(before, decideCredits(before, [item!.credit.id], 'spending'));
    expect(creditsToDecide(after)).toEqual([]);
    expect(review(after).undecided).toBe(0);
  });

  it('keeps accepted records in one rule, and takes one out again', () => {
    const before = snapshot([
      { date: '2024-01-02', amount: -1, name: 'Plain A' },
      { date: '2024-01-03', amount: -2, name: 'Plain B' },
    ]);
    const [a, b] = ['Plain A', 'Plain B'].map((name) => byName(before, name).id) as [
      string,
      string,
    ];
    const first = saved(before, acceptAsIs(before, [a]));
    const both = saved(first, acceptAsIs(first, [b]));
    expect(both.editsCount).toBe(1);
    expect(review(both).uncategorized).toBe(0);
    const one = saved(both, clearRecordField(both, a, 'reviewed'));
    expect([one.getTransaction(a)!.isReviewed, one.getTransaction(b)!.isReviewed]).toEqual([
      false,
      true,
    ]);
    expect(saved(one, clearRecordField(one, b, 'reviewed')).editsCount).toBe(0);
    expect(setRecordField(both, a, { reviewed: editValue(true) })).toEqual([]);
  });

  it('splits more records than one rule can hold', () => {
    const before = snapshot([{ date: '2024-01-02', amount: -1, name: 'Plain A' }]);
    const ids = Array.from({ length: 1001 }, (_, index) => `id-${index}`);
    const changes = addQuickRule(before, ScopeType.TransactionId, ids, {
      reviewed: editValue(true),
    });
    expect(changes.map(({ next }) => next!.scopeFilters[0]!.parameters.length)).toEqual([1000, 1]);
  });

  it('counts both rows once the user says they are two purchases', () => {
    const before = snapshot([
      { date: '2024-01-02', amount: -45, name: 'SHELL OIL 574', file: 'a.csv' },
      { date: '2024-01-02', amount: -45, name: 'SHELL OIL 574 SEATTLE', file: 'b.csv' },
    ]);
    const [dropped] = duplicateRowsOf(before).duplicateOf.keys();
    const after = saved(
      before,
      setRecordField(before, dropped!, { notDuplicate: editValue(true) }),
    );
    expect(duplicateRowsOf(after).duplicateOf.size).toBe(0);
  });

  it('settles certain duplicates without asking, and never pairs different checks', () => {
    const pair = (a: Partial<Row>, b: Partial<Row>) => {
      const row = { date: '2024-01-02', amount: -45, name: 'CHECK' };
      const transactions = snapshot([
        { ...row, file: 'a.csv', ...a },
        { ...row, file: 'b.csv', ...b },
      ]);
      const { duplicateOf, settled } = duplicateRowsOf(transactions);
      return [duplicateOf.size, settled.size];
    };
    expect(pair({ name: 'INS PREM 66 ,SAM' }, { name: 'INS PREM 66  SAM' })).toEqual([1, 1]);
    expect(pair({ check: '2137' }, { check: '02137', name: 'Draft' })).toEqual([1, 1]);
    expect(pair({ check: '2137' }, { check: '2138', name: 'CHECK PAID' })).toEqual([0, 0]);
    expect(pair({ name: 'SHELL OIL' }, { name: 'SHELL OIL SEATTLE' })).toEqual([1, 0]);
  });
});

describe('orders and links', () => {
  const rows: Row[] = [
    { date: '2024-03-01', amount: -10, name: 'First row' },
    { date: '2024-03-04', amount: -21.5, name: 'Amazon near' },
    { account: 'orders', date: '2024-03-01', amount: -20, name: 'Order near', order: 'a' },
    { account: 'orders', date: '2024-03-01', amount: -20, name: 'Item near', order: 'a' },
    { account: 'orders', date: '2024-03-01', amount: -90, name: 'Order none', order: 'b' },
    { account: 'orders', date: '2020-01-01', amount: -5, name: 'Order early', order: 'c' },
    {
      account: 'orders',
      date: '2024-03-01',
      amount: -70,
      name: 'Order gift',
      order: 'd',
      attributes: { payment: 'Gift Certificate/Card' },
    },
  ];

  it('suggests a close charge and explains the orders that have none', () => {
    const transactions = snapshot(rows);
    const { links, without } = unmatchedOrders(transactions);
    expect(links).toHaveLength(1);
    expect(links[0]!.order.entityName).toBe('Order near');
    expect(links[0]!.candidate).toMatchObject({ days: 3, gap: -1.5 });
    expect(without.map(({ key, orders }) => [key, orders.map((o) => o.entityName)])).toEqual([
      ['before', ['Order early']],
      ['gift', ['Order gift']],
      ['none', ['Order none']],
    ]);

    // The charges count; items of orders without one must not count again.
    const { cashFlow } = buildFinancialReport(transactions, { from: '', to: '', account: '' });
    expect(cashFlow.spending).toBeCloseTo(10 + 21.5);

    const order = links[0]!.order;
    const charge = links[0]!.candidate.record;
    expect(linkChange(transactions, order, charge).map(({ next }) => next!.values)).toEqual([
      { link: editValue({ transactionId: charge.id }) },
      { adjustDetails: editValue(true) },
    ]);
  });

  it('lists details that don’t add up, and gives shipping the items’ category', () => {
    const transactions = snapshot([
      { date: '2024-03-01', amount: -20, name: 'Amazon gap' },
      { account: 'orders', date: '2024-03-01', amount: -20, name: 'Order A', order: 'a' },
      { account: 'orders', date: '2024-03-01', amount: -12, name: 'Item A', order: 'a' },
      { date: '2024-04-01', amount: -20, name: 'Amazon whole' },
      {
        account: 'orders',
        date: '2024-04-01',
        amount: -20,
        name: 'Order B',
        order: 'b',
        attributes: { 'shipping charge': '-3' },
      },
      {
        account: 'orders',
        date: '2024-04-01',
        amount: -17,
        name: 'Item B',
        order: 'b',
        category: ['Books'],
      },
    ]);
    expect(detailGaps(transactions).map(({ record, gap }) => [record.entityName, gap])).toEqual([
      ['Order A', -8],
    ]);
    const shipping = byName(transactions, 'Shipping - Order B');
    expect(spendingCategory(transactions, shipping)).toBe('Books');
  });

  it('offers opposite amounts for a transfer, and unlinking drops the other side’s link', () => {
    const transactions = snapshot([
      { account: 'checking', date: '2024-03-01', amount: -50, name: 'Moved out' },
      { account: 'savings', date: '2024-03-20', amount: 50, name: 'Moved in' },
      { account: 'savings', date: '2024-03-02', amount: 51, name: 'Other' },
    ]);
    const out = byName(transactions, 'Moved out');
    const into = byName(transactions, 'Moved in');
    expect(transferCandidates(transactions, out).map(({ record }) => record.id)).toEqual([into.id]);

    const linked = saved(transactions, linkChange(transactions, into, out));
    linked.getTransaction(out.id)!.matchInterAccount(linked.getTransaction(into.id)!);
    const changes = unlinkChange(linked, linked.getTransaction(out.id)!);
    expect(changes.map(({ next }) => next?.values ?? null)).toEqual([
      null,
      { link: editValue({ transactionId: null }) },
    ]);
  });
});

describe('statement coverage', () => {
  it('joins missing card statements into one range and finds empty bank months', () => {
    const transactions = snapshot([
      { date: '2024-05-03', amount: -100, name: 'Bought' },
      { date: '2024-05-20', amount: -50, name: 'Bought again' },
      { account: 'checking', date: '2024-01-10', amount: -300, name: 'VISA PAY 1' },
      { account: 'checking', date: '2024-02-10', amount: -200, name: 'VISA PAY 2' },
      { account: 'checking', date: '2024-06-10', amount: -150, name: 'VISA PAY 3' },
    ]);
    const [card, checking] = statementCoverage(transactions);
    expect(card!.missing).toHaveLength(1);
    expect(card!.missing[0]).toMatchObject({ periods: 2, estimated: 500, partial: false });
    expect(checking!.missing).toEqual([
      expect.objectContaining({ from: '2024-03-01', to: '2024-05-31', periods: 3 }),
    ]);
  });

  it('flags an empty month on a card in regular use, even when no payment shows the gap', () => {
    const month = (number: number, records: number) =>
      Array.from({ length: records }, (_, index) => ({
        date: `2024-0${number}-${String(index + 10)}`,
        amount: -1 - index,
        name: `Shop ${index}`,
      }));
    const missing = (records: number) =>
      statementCoverage(snapshot([...month(1, records), ...month(3, records)]))[0]!.missing;
    expect(missing(6)).toEqual([
      expect.objectContaining({ from: '2024-02-01', to: '2024-02-29', unit: 'month' }),
    ]);
    expect(missing(2)).toEqual([]);
  });
});

describe('suggestion file', () => {
  it('reads back the list it writes, skipping rows left empty', () => {
    const merchants = merchantsToCategorize(
      snapshot([
        { date: '2024-01-02', amount: -9, name: 'Say "Hi", Ltd' },
        { date: '2024-01-03', amount: -8, name: 'Plain' },
      ]),
      [{ merchant: 'say "hi", ltd', path: ['Gifts', 'Cards'], reason: 'a card shop' }],
    );
    expect(parseSuggestionFile(merchantsCsv(merchants))).toEqual([
      { merchant: 'Say "Hi", Ltd', path: ['Gifts', 'Cards'], reason: 'a card shop' },
    ]);
    expect(() => parseSuggestionFile('Name,Amount\nA,1')).toThrow('“Merchant”');
  });
});

describe('backup reminder', () => {
  it('reminds only when the last backup is old and something changed since', () => {
    const now = Date.parse('2024-06-30T00:00:00Z');
    const due = (backedUp: string | null, changed: string | null) =>
      backupDue(
        {
          directory: '',
          username: '',
          destination: '',
          defaultName: '',
          maxArchiveBytes: 0,
          dataChangedAt: changed && `${changed}T00:00:00Z`,
          backups: backedUp
            ? [{ name: 'a.zip', sizeBytes: 1, modifiedAt: `${backedUp}T00:00:00Z` }]
            : [],
        },
        now,
      );
    expect(due('2024-05-01', '2024-06-01')).toBe(60);
    expect(due(null, '2024-06-01')).toBeNull();
    expect(due('2024-05-01', '2024-04-01')).toBeUndefined();
    expect(due('2024-06-20', '2024-06-25')).toBeUndefined();
    expect(due(null, null)).toBeUndefined();
  });
});

describe('people', () => {
  const eatingOut = ['Food', 'Eating Out'];
  const rows: Row[] = [
    // "Mum" ends categories of two kinds, always on Ann's records.
    ...['Books', 'Coat', 'Boots', 'Hat', 'Scarf'].map((name, index) => ({
      date: `2024-01-0${index + 1}`,
      amount: -5,
      name,
      who: 'ANN M REED',
      category: [index ? 'Clothing' : 'Learning', 'Mum'],
    })),
    {
      date: '2024-01-08',
      amount: -9,
      name: 'Lunch',
      who: 'Ann Reed',
      category: [...eatingOut, 'Mum'],
    },
    {
      date: '2024-01-09',
      amount: -9,
      name: 'Cafe Uno',
      who: 'Sam Reed',
      category: [...eatingOut, 'Sam'],
    },
    { date: '2024-01-10', amount: -9, name: 'Tape', who: 'Sam Reed', category: ['Music', 'Sam'] },
    { date: '2024-01-11', amount: -9, name: 'Any Grill', category: eatingOut },
    { date: '2024-02-01', amount: -10, name: 'Cafe Uno Downtown', who: 'ANN REED' },
    { date: '2024-02-02', amount: -11, name: 'Cafe Uno Downtown', who: 'SAM J REED' },
    { date: '2024-02-03', amount: -12, name: 'Cafe Uno Downtown' },
    { date: '2024-02-04', amount: -13, name: 'Cafe Uno Downtown', who: 'Lee Park' },
  ];

  it('suggests each person’s own category and saves it for that person only', () => {
    const before = snapshot(rows);
    const merchants = merchantsToCategorize(before);
    expect(
      merchants.map((item) => [item.person, item.spending, item.suggestion?.path.join(' / ')]),
    ).toEqual(
      [
        ['lee park', 13, 'Food / Eating Out'],
        ['ann reed', 10, 'Food / Eating Out / Mum'],
        // Sam's, and the one nobody is named on, follow the same merchant as before.
        [null, 23, 'Food / Eating Out / Sam'],
      ].sort((a, b) => Number(b[1]) - Number(a[1])),
    );

    const changes = categorizeChanges(
      before,
      merchants.map((merchant) => ({ merchant, path: merchant.suggestion!.path })),
    );
    const after = saved(before, changes);
    const categories = [...after.topLevelTransactions]
      .filter((tx) => tx.entityName === 'Cafe Uno Downtown')
      .map((tx) => tx.categoryPath.at(-1));
    expect(categories).toEqual(['Mum', 'Sam', 'Sam', 'Eating Out']);
  });

  it('reports spending by person, across spellings of a name', () => {
    const report = buildFinancialReport(snapshot(rows), { from: '', to: '', account: '' });
    expect(report.people.map((row) => [row.label, row.spending])).toEqual([
      ['Ann Reed', 44],
      ['Sam Reed', 29],
      ['Lee Park', 13],
      ['Not recorded', 21],
    ]);
  });
});

describe('renaming a category', () => {
  it('renames a name wherever it appears, or one category and what is under it', () => {
    const before = snapshot([
      { date: '2024-01-02', amount: -1, name: 'A', category: ['Clothing', 'Mum'] },
      { date: '2024-01-03', amount: -2, name: 'B', category: ['Food', 'Out', 'Mum'] },
      { date: '2024-01-04', amount: -3, name: 'C', category: ['Gifts', 'To Mum'] },
    ]);
    expect(categoryNames(before).names).toEqual([{ name: 'Mum', categories: 2 }]);
    const paths = (transactions: Transactions) =>
      [...transactions.topLevelTransactions].map((tx) => tx.categoryPath.join(' / '));
    const named = saved(before, renameChanges(before, { kind: 'name', from: 'mum', to: 'Ann' }));
    expect(paths(named)).toEqual(['Clothing / Ann', 'Food / Out / Ann', 'Gifts / To Mum']);
    expect(named.editsCount).toBe(before.editsCount);
    const moved = renameChanges(named, { kind: 'category', from: ['Food', 'Out'], to: ['Dining'] });
    expect(paths(saved(named, moved))[1]).toBe('Dining / Ann');
  });
});

describe('bank balance check', () => {
  const balance = (date: string, amount: number) => ({
    accountId: 'checking',
    date,
    balance: amount,
    file: 'a.ofx',
  });
  const rows: Row[] = [
    { account: 'checking', date: '2024-01-10', amount: -40, name: 'Rent' },
    { account: 'checking', date: '2024-02-02', amount: -25, name: 'SHOP 12', file: 'a.csv' },
    { account: 'checking', date: '2024-02-02', amount: -25, name: 'SHOP 12 TOWN', file: 'b.csv' },
    { account: 'checking', date: '2024-03-01', amount: -7, name: 'Late' },
    { account: 'checking', date: '2024-04-10', amount: -60, name: 'Extra' },
  ];

  it('finds what matches, what is only timing, and the transaction behind a difference', () => {
    const [check] = checkBalances(snapshot(rows), [
      balance('2024-01-01', 500),
      balance('2024-01-31', 460),
      balance('2024-01-31', 0),
      // One $25 purchase, as counted: the duplicate row is left out.
      balance('2024-02-28', 428),
      balance('2024-03-31', 428),
      balance('2024-04-30', 428),
      // A later balance confirms the difference: it isn't pending.
      balance('2024-05-31', 428),
    ]);
    expect(
      check!.intervals.map(({ status, difference, suspect }) => [
        status,
        difference,
        suspect?.kind,
      ]),
    ).toEqual([
      ['match', 0, undefined],
      ['timing', 0, undefined],
      ['timing', 0, undefined],
      ['different', 60, 'extra'],
      ['match', 0, undefined],
    ]);
  });

  it('points at a duplicate that the bank’s balance says is real', () => {
    const [check] = checkBalances(snapshot(rows), [
      balance('2024-01-20', 460),
      balance('2024-02-20', 410),
    ]);
    expect(check!.intervals[0]).toMatchObject({ difference: -25, suspect: { kind: 'left-out' } });
  });

  it('lets a card balance include charges that post later, and leaves the newest period open', () => {
    const card = (date: string, amount: number) => ({
      account: 'card' as const,
      date,
      amount,
      name: 'Shop',
    });
    const balance = (date: string, amount: number) => ({
      accountId: 'card',
      date,
      balance: amount,
      file: 'a.qfx',
    });
    const [check] = checkBalances(
      snapshot([card('2024-01-10', -100), card('2024-02-10', -30), card('2024-03-10', -5)]),
      // On Jan 31 the bank already counted the $30 that posts on Feb 10.
      [
        balance('2024-01-01', 0.01),
        balance('2024-01-31', -129.99),
        balance('2024-02-29', -129.99),
        balance('2024-03-31', -140.99),
      ],
    );
    expect(check!.intervals.map(({ status, difference }) => [status, difference])).toEqual([
      ['settles', 0],
      ['settles', 0],
      ['open', -6],
    ]);
  });

  it('takes a day’s closing balance from a running balance in either order', () => {
    const day = [
      { account: 'checking' as const, date: '2024-01-10', amount: -10, name: 'A', balance: 90 },
      { account: 'checking' as const, date: '2024-01-10', amount: -20, name: 'B', balance: 70 },
    ];
    for (const order of [day, [...day].reverse()])
      expect(runningBalances([...snapshot(order).topLevelTransactions])).toEqual([
        { date: '2024-01-10', balance: 70 },
      ]);
  });
});

describe('store type', () => {
  it('suggests from the type the card company printed when the name says nothing', () => {
    const details = { 'extended details': '425-555-0100\nSHOE STORE\nREF 1' };
    const [item] = merchantsToCategorize(
      snapshot([{ date: '2024-01-02', amount: -9, name: 'Zandu', attributes: details }]),
    );
    expect(item!.suggestion).toEqual({
      path: ['Clothing'],
      reason: 'your card lists it under “shoe store”',
    });
  });
});

it('gives a card credit the item and category of the store refund behind it', () => {
  const item = { 'order id': 'O1', 'asin/isbn': 'B1' };
  const refund = { account: 'orders' as const, reason: TransactionReason.Return, attributes: item };
  const transactions = snapshot([
    { date: '2024-01-02', amount: -22, name: 'AMAZON 1' },
    { account: 'orders', date: '2024-01-02', amount: -22, name: 'Order 1', order: 'o1' },
    {
      account: 'orders',
      date: '2024-01-02',
      amount: -22,
      name: 'Item lamp',
      order: 'o1',
      attributes: item,
      category: ['Home'],
    },
    // Tax makes the refund larger than the item; the card posts it days later.
    { date: '2024-01-26', amount: 24, name: 'AMAZON REFUND', reason: TransactionReason.Return },
    { ...refund, date: '2024-01-20', amount: 24, name: 'Lamp' },
    // Too far from the credit to match: offered as a possible link, never counted.
    { date: '2024-03-14', amount: 10, name: 'AMAZON CREDIT', reason: TransactionReason.Return },
    { ...refund, date: '2024-03-10', amount: 9.5, name: 'Lamp part' },
  ]);
  const lamp = [...transactions.allParentChildTransactions].find((tx) => tx.entityName === 'Lamp')!;
  expect(transactions.getTransaction(lamp.parentId!)!.entityName).toBe('AMAZON REFUND');
  expect(spendingCategory(transactions, lamp)).toBe('Home');
  expect(
    buildFinancialReport(transactions, { from: '', to: '', account: '' }).cashFlow.spending,
  ).toBe(22 - 24 - 10);
  expect(unmatchedOrders(transactions).links).toMatchObject([
    { order: { entityName: 'Lamp part' }, candidate: { record: { entityName: 'AMAZON CREDIT' } } },
  ]);
});
