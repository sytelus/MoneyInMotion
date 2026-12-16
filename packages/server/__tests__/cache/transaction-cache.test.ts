import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { FileRepository } from '../../src/storage/file-repository.js';
import { TransactionCache } from '../../src/cache/transaction-cache.js';
import { RuleConflictError } from '../../src/cache/rule-management.js';
import {
  ScopeType,
  Transactions,
  TransactionEdits,
  createAuditInfo,
  createScopeFilter,
  editValue,
} from '@moneyinmotion/core';
import { TransactionsStorage } from '../../src/storage/transactions-storage.js';
import { TransactionEditsStorage } from '../../src/storage/transaction-edits-storage.js';

describe('TransactionCache', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'moneyai-cache-'));
    fs.mkdirSync(path.join(tempDir, 'Statements'), { recursive: true });
    fs.mkdirSync(path.join(tempDir, 'Merged'), { recursive: true });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('loads an empty collection when no merged file exists', async () => {
    const repo = new FileRepository(tempDir);
    const cache = new TransactionCache(repo);

    const txns = await cache.getTransactions();
    expect(txns.allTransactionCount).toBe(0);
  });

  it('loads standalone rules without a snapshot and replays them when existing statements are built', async () => {
    const repo = new FileRepository(tempDir);
    const edits = new TransactionEdits('test');
    edits.createEditCategory([createScopeFilter(ScopeType.All, [])], ['Existing rule']);
    new TransactionEditsStorage().save(repo.latestMergedEditsPath, edits);
    const originalRules = fs.readFileSync(repo.latestMergedEditsPath, 'utf-8');
    const accountDir = path.join(tempDir, 'Statements', 'Bank');
    fs.mkdirSync(accountDir);
    fs.writeFileSync(
      path.join(accountDir, 'AccountConfig.json'),
      JSON.stringify({
        accountInfo: { id: 'bank', instituteName: 'Generic', type: 2, requiresParent: false },
        fileFilters: ['*.csv'],
        scanSubFolders: true,
      }),
    );
    fs.writeFileSync(
      path.join(accountDir, 'statement.csv'),
      'Date,Description,Amount\n01/01/2024,Purchase,-10\n',
    );
    const cache = new TransactionCache(repo);
    const before = await cache.getTransactions();
    expect(before.allTransactionCount).toBe(0);
    expect(before.editsCount).toBe(1);
    expect(repo.latestMergedExists()).toBe(false);
    expect(fs.readFileSync(repo.latestMergedEditsPath, 'utf-8')).toBe(originalRules);

    expect(await cache.rebuildFromStatements()).toMatchObject({
      committed: true,
      totalTransactions: 1,
      appliedEdits: 1,
    });
    const restored = await new TransactionCache(repo).getTransactions();
    expect(restored.editsCount).toBe(1);
    expect([...restored.topLevelTransactions][0]?.categoryPath).toEqual(['Existing rule']);
  });

  it('keeps identical rows within one statement but merges overlapping statements', async () => {
    const repo = new FileRepository(tempDir);
    const accountDir = path.join(tempDir, 'Statements', 'Bank');
    fs.mkdirSync(accountDir);
    fs.writeFileSync(
      path.join(accountDir, 'AccountConfig.json'),
      JSON.stringify({
        accountInfo: { id: 'bank', instituteName: 'Generic', type: 2, requiresParent: false },
        fileFilters: ['*.csv'],
        scanSubFolders: true,
      }),
    );
    // Two bus fares on the same day are two real purchases.
    const rows = 'Date,Description,Amount\n08/14/2014,Bus fare,-2.16\n08/14/2014,Bus fare,-2.16\n';
    fs.writeFileSync(path.join(accountDir, 'august.csv'), rows);
    // A later export covering the same days repeats them; they must not double.
    fs.writeFileSync(
      path.join(accountDir, 'august-and-september.csv'),
      `${rows}09/01/2014,Coffee,-4.50\n`,
    );
    const cache = new TransactionCache(repo);
    expect(await cache.rebuildFromStatements()).toMatchObject({
      committed: true,
      totalTransactions: 3,
    });
  });

  it('includes rules from both snapshot and separate aggregate', async () => {
    const repo = new FileRepository(tempDir);
    const embedded = new TransactionEdits('snapshot');
    embedded.createEditCategory([createScopeFilter(ScopeType.All, [])], ['Embedded']);
    const snapshot = new Transactions('snapshot');
    snapshot.applyEdits(embedded, true);
    new TransactionsStorage().save(repo.latestMergedPath, snapshot);
    const separate = new TransactionEdits('standalone');
    const sameRule = [...embedded][0]!;
    separate.add({
      sourceId: sameRule.sourceId,
      values: sameRule.values,
      scopeFilters: sameRule.scopeFilters,
      auditInfo: sameRule.auditInfo,
      id: sameRule.id,
    });
    separate.createEditCategory([createScopeFilter(ScopeType.All, [])], ['Separate']);
    new TransactionEditsStorage().save(repo.latestMergedEditsPath, separate);
    const cache = new TransactionCache(repo);
    expect((await cache.getTransactions()).editsCount).toBe(2);
    expect(await cache.rebuildFromStatements()).toMatchObject({ committed: true, appliedEdits: 2 });
    expect((await new TransactionCache(repo).getTransactions()).editsCount).toBe(2);
  });

  it('does not expose a partially loaded snapshot after an invalid rules file', async () => {
    const repo = new FileRepository(tempDir);
    new TransactionsStorage().save(repo.latestMergedPath, new Transactions('snapshot'));
    fs.writeFileSync(repo.latestMergedEditsPath, '{broken');
    const cache = new TransactionCache(repo);
    await expect(cache.getTransactions()).rejects.toThrow('Failed to load transaction edits');
    await expect(cache.getTransactions()).rejects.toThrow('Failed to load transaction edits');
  });

  it('persists concurrent edits in order without losing either rule', async () => {
    const repo = new FileRepository(tempDir);
    const cache = new TransactionCache(repo);

    const edits = new TransactionEdits('test');
    edits.createEditCategory([createScopeFilter(ScopeType.All, [])], ['First']);
    edits.createEditCategory([createScopeFilter(ScopeType.All, [])], ['Second']);
    await Promise.all([...edits].map((edit) => cache.applyEdits([edit])));
    expect((await cache.getTransactions()).editsCount).toBe(2);
    expect((await new TransactionCache(repo).getTransactions()).serialize()).toEqual(
      (await cache.getTransactions()).serialize(),
    );
  });

  it('rebuildFromStatements surfaces parse errors as failedFiles', async () => {
    // Write an AccountConfig with a file that the parser will reject.
    const statementsDir = path.join(tempDir, 'Statements', 'MyBank');
    fs.mkdirSync(statementsDir, { recursive: true });
    fs.writeFileSync(
      path.join(statementsDir, 'AccountConfig.json'),
      JSON.stringify({
        accountInfo: {
          id: 'my-bank',
          instituteName: 'TestBank',
          type: 1,
          requiresParent: false,
        },
        fileFilters: ['*.csv'],
        scanSubFolders: false,
      }),
    );
    fs.writeFileSync(path.join(statementsDir, 'bad.csv'), 'Date,Description,Amount\n"unterminated');

    const repo = new FileRepository(tempDir);
    const cache = new TransactionCache(repo);

    const result = await cache.rebuildFromStatements();
    expect(result.committed).toBe(false);
    expect(result.failedFiles).toHaveLength(1);
    expect(result.failedFiles[0]).toMatchObject({ path: 'MyBank/bad.csv' });
    expect(result.failedFiles[0]!.error).toMatch(/CSV parsing failed/i);
  });

  it('names every statement with an unreadable format instead of failing discovery', async () => {
    const accountDir = path.join(tempDir, 'Statements', 'MyBank');
    fs.mkdirSync(accountDir, { recursive: true });
    fs.writeFileSync(
      path.join(accountDir, 'AccountConfig.json'),
      JSON.stringify({
        accountInfo: { id: 'my-bank', instituteName: 'TestBank', type: 1, requiresParent: false },
        fileFilters: ['*'],
        scanSubFolders: true,
      }),
    );
    fs.writeFileSync(
      path.join(accountDir, 'good.csv'),
      'Date,Description,Amount\n01/01/2024,A,-1\n',
    );
    fs.writeFileSync(path.join(accountDir, 'notes.txt'), 'notes');
    fs.writeFileSync(path.join(accountDir, 'scan.pdf'), 'pdf');

    const result = await new TransactionCache(new FileRepository(tempDir)).rebuildFromStatements();

    expect(result.committed).toBe(false);
    expect(result.importedFiles).toEqual(['MyBank/good.csv']);
    expect(result.failedFiles.map((failure) => failure.path)).toEqual([
      'MyBank/notes.txt',
      'MyBank/scan.pdf',
    ]);
    expect(result.failedFiles[0]!.error).toMatch(/doesn’t look like a statement/);
  });

  it('rejects an edit that reuses a saved rule ID with different content as a conflict', async () => {
    const cache = new TransactionCache(new FileRepository(tempDir));
    const edits = new TransactionEdits('test');
    const saved = edits.createEditCategory([createScopeFilter(ScopeType.All, [])], ['First']);
    await cache.applyEdits([saved]);
    const changed = { ...saved, values: { note: editValue('different') } };

    await expect(cache.applyEdits([changed])).rejects.toBeInstanceOf(RuleConflictError);
    await expect(cache.applyEdits([changed, { ...changed, sourceId: 'x' }])).rejects.toBeInstanceOf(
      RuleConflictError,
    );
    expect(await cache.applyEdits([saved])).toEqual({ affectedTransactionsCount: 0 });
  });

  it('reports unreadable saved data with a client-visible status', async () => {
    const repo = new FileRepository(tempDir);
    fs.writeFileSync(repo.latestMergedPath, '{broken');
    await expect(new TransactionCache(repo).getTransactions()).rejects.toMatchObject({
      status: 422,
    });
  });

  it('keeps the previous snapshot when statement discovery finds a corrupt account config', async () => {
    const accountDir = path.join(tempDir, 'Statements', 'MyBank');
    fs.mkdirSync(accountDir, { recursive: true });
    fs.writeFileSync(path.join(accountDir, 'AccountConfig.json'), '{bad json');
    fs.writeFileSync(path.join(accountDir, 'statement.csv'), 'Date,Description,Amount\n');
    const cache = new TransactionCache(new FileRepository(tempDir));

    const result = await cache.rebuildFromStatements();

    expect(result).toMatchObject({
      committed: false,
      previousTransactionCount: 0,
      totalTransactions: 0,
      failedFiles: [
        {
          path: 'MyBank/AccountConfig.json',
        },
      ],
    });
    expect(result.failedFiles[0]!.error).toMatch(/Invalid account config/i);
    expect(fs.existsSync(path.join(tempDir, 'Merged', 'LatestMerged.json'))).toBe(false);
  });

  it.each(['malformed statement', 'duplicate account'])(
    'preserves the last complete rebuild after a %s',
    async (failure) => {
      const statementsDir = path.join(tempDir, 'Statements', 'MyBank');
      fs.mkdirSync(statementsDir, { recursive: true });
      fs.writeFileSync(
        path.join(statementsDir, 'AccountConfig.json'),
        JSON.stringify({
          accountInfo: {
            id: 'my-bank',
            instituteName: 'TestBank',
            type: 1,
            requiresParent: false,
          },
          fileFilters: ['*.csv'],
          scanSubFolders: false,
        }),
      );
      fs.writeFileSync(
        path.join(statementsDir, 'good.csv'),
        'Date,Description,Amount\n01/01/2024,Example,-10\n',
      );
      const cache = new TransactionCache(new FileRepository(tempDir));

      const firstBuild = await cache.rebuildFromStatements();
      const savedSnapshot = fs.readFileSync(
        path.join(tempDir, 'Merged', 'LatestMerged.json'),
        'utf-8',
      );
      expect(firstBuild).toMatchObject({
        committed: true,
        previousTransactionCount: 0,
        totalTransactions: 1,
        failedFiles: [],
      });

      if (failure === 'duplicate account') {
        fs.cpSync(statementsDir, path.join(tempDir, 'Statements', 'OtherBank'), {
          recursive: true,
        });
      } else {
        fs.writeFileSync(
          path.join(statementsDir, 'bad.csv'),
          'Date,Description,Amount,Type\n01/02/2024,Broken,-20,NotAType\n',
        );
      }
      const failedBuild = await cache.rebuildFromStatements();

      expect(failedBuild.committed).toBe(false);
      expect(failedBuild.previousTransactionCount).toBe(1);
      expect(failedBuild.totalTransactions).toBe(1);
      expect(failedBuild.failedFiles).toHaveLength(1);
      expect((await cache.getTransactions()).allTransactionCount).toBe(1);
      expect(fs.readFileSync(path.join(tempDir, 'Merged', 'LatestMerged.json'), 'utf-8')).toBe(
        savedSnapshot,
      );
    },
  );

  it('keeps the active snapshot unchanged when a rebuild cannot be persisted', async () => {
    const statementsDir = path.join(tempDir, 'Statements', 'MyBank');
    fs.mkdirSync(statementsDir, { recursive: true });
    fs.writeFileSync(
      path.join(statementsDir, 'AccountConfig.json'),
      JSON.stringify({
        accountInfo: {
          id: 'my-bank',
          instituteName: 'TestBank',
          type: 1,
          requiresParent: false,
        },
        fileFilters: ['*.csv'],
        scanSubFolders: false,
      }),
    );
    fs.writeFileSync(
      path.join(statementsDir, 'first.csv'),
      'Date,Description,Amount\n01/01/2024,First,-10\n',
    );
    const cache = new TransactionCache(new FileRepository(tempDir));
    await cache.rebuildFromStatements();
    expect((await cache.getTransactions()).allTransactionCount).toBe(1);

    fs.writeFileSync(
      path.join(statementsDir, 'second.csv'),
      'Date,Description,Amount\n01/02/2024,Second,-20\n',
    );
    const storage = (cache as unknown as { transactionsStorage: { save: () => void } })
      .transactionsStorage;
    vi.spyOn(storage, 'save').mockImplementation(() => {
      throw new Error('disk full');
    });

    await expect(cache.rebuildFromStatements()).rejects.toThrow('disk full');
    expect((await cache.getTransactions()).allTransactionCount).toBe(1);
  });

  it('keeps edits out of live memory when their snapshot save fails', async () => {
    const statementsDir = path.join(tempDir, 'Statements', 'MyBank');
    fs.mkdirSync(statementsDir, { recursive: true });
    fs.writeFileSync(
      path.join(statementsDir, 'AccountConfig.json'),
      JSON.stringify({
        accountInfo: {
          id: 'my-bank',
          instituteName: 'TestBank',
          type: 1,
          requiresParent: false,
        },
        fileFilters: ['*.csv'],
        scanSubFolders: false,
      }),
    );
    fs.writeFileSync(
      path.join(statementsDir, 'statement.csv'),
      'Date,Description,Amount\n01/01/2024,First,-10\n',
    );
    const cache = new TransactionCache(new FileRepository(tempDir));
    await cache.rebuildFromStatements();
    const before = await cache.getTransactions();
    const transaction = [...before.topLevelTransactions][0]!;

    const storage = (cache as unknown as { transactionsStorage: { save: () => void } })
      .transactionsStorage;
    vi.spyOn(storage, 'save').mockImplementation(() => {
      throw new Error('disk full');
    });

    await expect(
      cache.applyEdits([
        {
          id: 'edit-note',
          auditInfo: createAuditInfo('test'),
          scopeFilters: [createScopeFilter(ScopeType.TransactionId, [transaction.id])],
          values: { note: editValue('must not leak') },
          sourceId: 'test',
        },
      ]),
    ).rejects.toThrow('disk full');

    const after = await cache.getTransactions();
    expect(after.getTransaction(transaction.id)?.note).toBeNull();
    expect(after.editsCount).toBe(0);
  });
});
