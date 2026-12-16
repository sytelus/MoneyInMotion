import { describe, expect, it } from 'vitest';
import {
  AccountType,
  LineItemType,
  ScopeType,
  Transaction,
  TransactionEdits,
  TransactionReason,
  Transactions,
  createAuditInfo,
  createScopeFilter,
  createUUID,
  editValue,
  migrateEditTargets,
  voidedEditValue,
  type AccountInfo,
  type EditedValues,
  type TransactionEditData,
} from '../../src/index.js';

const account = (id: string, type: AccountType, tags: string[]): AccountInfo => ({
  id,
  instituteName: type === AccountType.OrderHistory ? 'Amazon' : 'Generic',
  title: id,
  type,
  requiresParent: type === AccountType.OrderHistory,
  interAccountNameTags: tags,
});
const accounts = {
  checking: account('checking', AccountType.BankChecking, []),
  savings: account('savings', AccountType.BankSavings, []),
  card: account('card', AccountType.CreditCard, []),
  orders: account('orders', AccountType.OrderHistory, ['amazon']),
};

type Row = [
  account: keyof typeof accounts,
  date: string,
  amount: number,
  name: string,
  order?: string,
];

/** Records as parsed, before matching; `rows` with an order ID and no line item are orders. */
function parsed(rows: Row[]) {
  const txns = new Transactions('test');
  const ids: Record<string, string> = {};
  rows.forEach(([accountId, date, amount, name, order], index) => {
    const info = accounts[accountId];
    const importInfo = {
      id: `import-${accountId}`,
      portableAddress: `${accountId}/a.csv`,
      contentHash: accountId,
      format: 'csv',
    };
    const tx = Transaction.create(importInfo.id, info.id, info.requiresParent, {
      amount,
      entityName: name,
      transactionDate: `${date}T00:00:00.000Z`,
      transactionReason: name.includes('Transfer')
        ? TransactionReason.InterAccountTransfer
        : TransactionReason.Purchase,
      lineNumber: index,
      lineItemType: name.startsWith('Item') ? LineItemType.LineItem : LineItemType.None,
      parentChildMatchFilter: order,
    });
    txns.addNew(tx, info, importInfo, true);
    ids[name] = tx.id;
  });
  return { txns, ids };
}

function rule(id: string, values: EditedValues): TransactionEditData {
  return {
    id: createUUID(),
    auditInfo: createAuditInfo('test'),
    scopeFilters: [createScopeFilter(ScopeType.TransactionId, [id])],
    values,
    sourceId: 'test',
  };
}

describe('manual links', () => {
  const orderRows: Row[] = [
    ['card', '2024-03-01', -20, 'Amazon near'],
    ['card', '2024-03-09', -23, 'Amazon far'],
    ['orders', '2024-03-01', -20, 'Order A', 'a'],
    ['orders', '2024-03-01', -20, 'Item A', 'a'],
  ];

  it('links an order to the chosen charge, unlinks it, and goes back to automatic', () => {
    const automatic = parsed(orderRows);
    automatic.txns.matchTransactions();
    const parentOf = ({ txns, ids }: ReturnType<typeof parsed>) =>
      txns.getTransaction(ids['Order A']!)!.parentId ?? null;
    expect(parentOf(automatic)).toBe(automatic.ids['Amazon near']);

    const { ids } = automatic;
    const chosen = rule(ids['Order A']!, {
      link: editValue({ transactionId: ids['Amazon far']! }),
    });
    const linked = parsed(orderRows);
    linked.txns.matchTransactions([chosen]);
    expect(parentOf(linked)).toBe(ids['Amazon far']);
    // $23 charge, $20 of details: counted as one payment until the user asks for an adjustment.
    expect(linked.txns.getTransaction(ids['Amazon far']!)!.hasMissingChild).toBe(true);

    const adjusted = parsed(orderRows);
    adjusted.txns.matchTransactions([
      chosen,
      rule(ids['Amazon far']!, { adjustDetails: editValue(true) }),
    ]);
    const charge = adjusted.txns.getTransaction(ids['Amazon far']!)!;
    expect(charge.hasMissingChild).toBe(false);
    expect(Object.values(charge.children!).map((child) => child.amount)).toEqual([-20, -3]);

    const unlinked = parsed(orderRows);
    unlinked.txns.matchTransactions([
      rule(ids['Order A']!, { link: editValue({ transactionId: null }) }),
    ]);
    expect(parentOf(unlinked)).toBeNull();

    const reset = parsed(orderRows);
    reset.txns.matchTransactions([chosen, rule(ids['Order A']!, { link: voidedEditValue() })]);
    expect(parentOf(reset)).toBe(ids['Amazon near']);
  });

  it('pairs the transfer the user chose and ignores one that cannot be a pair', () => {
    const rows: Row[] = [
      ['checking', '2024-03-01', -50, 'Transfer out'],
      ['savings', '2024-03-01', 50, 'Transfer near'],
      ['savings', '2024-03-20', 50, 'Transfer far'],
      ['savings', '2024-03-20', 51, 'Transfer other amount'],
    ];
    const { ids } = parsed(rows);
    const pairedWith = (target: string | null) => {
      const { txns } = parsed(rows);
      txns.matchTransactions([
        rule(ids['Transfer out']!, { link: editValue({ transactionId: target }) }),
      ]);
      return txns.getTransaction(ids['Transfer out']!)!.relatedTransferId ?? null;
    };
    expect(pairedWith(ids['Transfer far']!)).toBe(ids['Transfer far']);
    expect(pairedWith(null)).toBeNull();
    expect(pairedWith(ids['Transfer other amount']!)).toBe(ids['Transfer near']);
    expect(pairedWith('gone')).toBe(ids['Transfer near']);
  });

  it('closes a small gap between a charge and its order with one adjustment', () => {
    const { txns, ids } = parsed([
      ['card', '2024-03-01', -19.8, 'Amazon near'],
      ['orders', '2024-03-01', -20, 'Order A', 'a'],
      ['orders', '2024-03-01', -20, 'Item A', 'a'],
    ]);
    txns.matchTransactions();
    const charge = txns.getTransaction(ids['Amazon near']!)!;
    expect(charge.hasMissingChild).toBe(false);
    expect(Object.values(charge.children!).map((child) => child.amount)).toEqual([-20, 0.2]);
  });

  it('moves a link to the new ID of the record it points at', () => {
    const before = parsed(orderRows);
    const after = parsed([['card', '2023-01-01', -1, 'Earlier row'], ...orderRows]);
    const edits = new TransactionEdits('test');
    edits.add(
      rule(before.ids['Order A']!, {
        link: editValue({ transactionId: before.ids['Amazon far']! }),
      }),
    );
    const { edits: moved } = migrateEditTargets(edits, before.txns, after.txns);
    after.txns.matchTransactions(moved);
    expect(after.txns.getTransaction(after.ids['Order A']!)!.parentId).toBe(
      after.ids['Amazon far'],
    );
  });
});

describe('rows repeated in another file', () => {
  const file = (
    info: AccountInfo,
    name: string,
    rows: Array<[date: string, amount: number, text: string, reference: string]>,
  ) => {
    const txns = new Transactions(name);
    rows.forEach(([date, amount, text, instituteReference], index) =>
      txns.addNew(
        Transaction.create(name, info.id, info.requiresParent, {
          amount,
          entityName: text,
          transactionDate: `${date}T00:00:00.000Z`,
          transactionReason: TransactionReason.Purchase,
          lineNumber: index,
          instituteReference,
        }),
        info,
        { id: name, portableAddress: name, contentHash: name, format: 'csv' },
        true,
      ),
    );
    return txns;
  };
  const merged = (info: AccountInfo, first: Parameters<typeof file>[2], second: typeof first) => {
    const txns = new Transactions('all');
    txns.merge(file(info, 'a', first), false);
    const other = file(info, 'b', second);
    txns.merge(other, false);
    return { txns, other };
  };

  it('keeps one copy of a row with the same reference, and points rules at it', () => {
    const { txns, other } = merged(
      accounts.card,
      [['2024-01-05', -10, 'CAFE    TOWN', 'r1']],
      [
        ['2024-01-06', -10, 'CAFE TOWN', 'r1'],
        ['2024-01-06', -12, 'CAFE TOWN', 'r1'],
        ['2024-03-06', -10, 'OTHER', 'r2'],
      ],
    );
    expect([...txns.topLevelTransactions].map((tx) => [tx.entityName, tx.amount])).toEqual([
      ['CAFE    TOWN', -10],
      ['CAFE TOWN', -12],
      ['OTHER', -10],
    ]);
    const [kept] = txns.topLevelTransactions;
    const [dropped] = other.topLevelTransactions;
    const edits = new TransactionEdits('test');
    edits.add(rule(dropped!.id, { isFlagged: editValue(true) }));
    const { edits: moved } = migrateEditTargets(edits, new Transactions('none'), txns);
    expect([...moved][0]!.scopeFilters[0]!.parameters).toEqual([kept!.id]);
  });

  it('never merges orders, repeated references, or dates far apart', () => {
    const count = (
      info: AccountInfo,
      ...rows: Parameters<typeof merged> extends [unknown, ...infer R] ? R : never
    ) => merged(info, ...rows).txns.topLevelTransactionCount;
    expect(
      count(
        accounts.orders,
        [['2024-01-05', -10, 'One', 'o1']],
        [['2024-01-05', -10, 'Two', 'o1']],
      ),
    ).toBe(2);
    expect(
      count(
        accounts.card,
        [['2024-01-05', -10, 'One', 'same']],
        [
          ['2024-01-05', -10, 'Two', 'same'],
          ['2024-01-05', -10, 'Three', 'same'],
        ],
      ),
    ).toBe(3);
    expect(
      count(accounts.card, [['2024-01-05', -10, 'One', 'r']], [['2024-02-05', -10, 'Two', 'r']]),
    ).toBe(2);
  });
});
