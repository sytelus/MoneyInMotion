import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ScopeType, createScopeFilter } from '@moneyinmotion/core';
import { TransactionCache } from '../../src/cache/transaction-cache.js';
import { buildConfig } from '../../src/config.js';
import { stageAndPromoteFolder } from '../../src/services/folder-import-service.js';
import { readUploadManifests } from '../../src/services/import-history-service.js';
import {
  putBack,
  removeStatement,
  undoUpload,
} from '../../src/services/statement-removal-service.js';
import {
  addCategorySuggestions,
  pruneCategorySuggestions,
  readCategorySuggestions,
} from '../../src/services/category-suggestion-service.js';
import { FileRepository } from '../../src/storage/file-repository.js';

let tempDir: string;
beforeEach(() => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mim-undo-'));
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(tempDir, { recursive: true, force: true });
});

function arrange() {
  const config = buildConfig(tempDir, 'alex', 3001);
  const accountDir = path.join(config.statementsDir, 'Bank');
  for (const dir of [accountDir, config.mergedDir, config.stagingDir])
    fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(accountDir, 'AccountConfig.json'),
    JSON.stringify({ accountInfo: { id: 'bank', instituteName: 'Generic', type: 2 } }),
  );
  const cache = new TransactionCache(new FileRepository(config.userDataPath));
  const upload = async (files: Record<string, string>) => {
    const names = Object.keys(files);
    const { batchId } = stageAndPromoteFolder(
      config,
      names.map((name) => ({ buffer: Buffer.from(files[name]!) })),
      names.map((name) => `Bank/${name}`),
    );
    await cache.rebuildFromStatements();
    return batchId;
  };
  return { config, cache, accountDir, upload };
}
const row = (text: string) => `Date,Description,Amount\n${text}\n`;

it('takes out only what the upload stored and still holds a copy of, and only once', async () => {
  const { config, cache, accountDir, upload } = arrange();
  await upload({ 'jan.csv': row('01/01/2024,Coffee,-3') });
  const mistake = await upload({
    'feb.csv': row('02/01/2024,Wrong bank,-7'),
    'edited.csv': row('02/02/2024,Edited later,-8'),
    'again.csv': row('02/03/2024,Uploaded twice,-9'),
  });
  fs.appendFileSync(path.join(accountDir, 'edited.csv'), '02/05/2024,Added by hand,-1\n');
  await upload({ 'again-copy.csv': row('02/03/2024,Uploaded twice,-9') });

  const result = await undoUpload(config, cache, mistake);

  expect(result.changed).toEqual(['Bank/feb.csv']);
  expect(result.kept.map((item) => item.path)).toEqual(['Bank/edited.csv', 'Bank/again.csv']);
  expect(result.rebuild.committed).toBe(true);
  const names = [...(await cache.getTransactions()).topLevelTransactions].map((t) => t.entityName);
  expect(names).not.toContain('Wrong bank');
  expect(names).toContain('Coffee');
  expect(fs.existsSync(path.join(config.stagingDir, mistake, 'files/Bank/feb.csv'))).toBe(true);
  const receipt = readUploadManifests(config).batches.find((b) => b.batchId === mistake)!;
  expect(receipt.undoneAt).toBeTruthy();
  await expect(undoUpload(config, cache, mistake)).rejects.toMatchObject({ status: 409 });

  expect((await putBack(config, cache, mistake)).changed).toEqual(['Bank/feb.csv']);
  expect(fs.existsSync(path.join(accountDir, 'feb.csv'))).toBe(true);
  await expect(putBack(config, cache, mistake)).rejects.toMatchObject({ status: 409 });
});

it('puts the statements back when the rebuild fails', async () => {
  const { config, cache, accountDir, upload } = arrange();
  const batch = await upload({ 'jan.csv': row('01/01/2024,Coffee,-3') });
  fs.writeFileSync(path.join(accountDir, 'broken.csv'), 'not a statement');

  const result = await undoUpload(config, cache, batch);

  expect(result.rebuild.committed).toBe(false);
  expect(result.changed).toEqual([]);
  expect(fs.existsSync(path.join(accountDir, 'jan.csv'))).toBe(true);
  expect(readUploadManifests(config).batches[0]!.undoneAt).toBeUndefined();
});

it('removes a file copied in by hand and puts the same bytes back', async () => {
  const { config, cache, accountDir } = arrange();
  const file = path.join(accountDir, 'mine.csv');
  const content = row('01/01/2024,By hand,-3');
  fs.writeFileSync(file, content);
  await cache.rebuildFromStatements();

  const { batchId, rebuild } = await removeStatement(config, cache, 'Bank/mine.csv');
  expect(rebuild.totalTransactions).toBe(0);
  expect(fs.existsSync(file)).toBe(false);

  expect((await putBack(config, cache, batchId)).rebuild.totalTransactions).toBe(1);
  expect(fs.readFileSync(file, 'utf8')).toBe(content);

  for (const unsafe of ['Bank/AccountConfig.json', 'Bank', '../x.csv', 'Nowhere/a.csv'])
    await expect(removeStatement(config, cache, unsafe)).rejects.toMatchObject({ status: 400 });
});

it('keeps loaded category suggestions only while a merchant still needs one', async () => {
  const { config, cache, upload } = arrange();
  await upload({ 'jan.csv': row('01/01/2024,Coffee,-3') });
  const transactions = await cache.getTransactions();
  const suggest = (merchant: string) => ({ merchant, path: ['Food'], reason: 'a cafe' });
  expect(
    addCategorySuggestions(config, transactions, [suggest('COFFEE'), suggest('Unknown')]),
  ).toEqual({ added: 1, unknown: 1, total: 1 });
  expect(readCategorySuggestions(config, transactions)).toEqual([suggest('COFFEE')]);

  transactions.setCategory([createScopeFilter(ScopeType.All, [])], ['Food']);
  pruneCategorySuggestions(config, transactions);
  expect(
    JSON.parse(fs.readFileSync(path.join(config.mergedDir, 'CategorySuggestions.json'), 'utf8')),
  ).toEqual([]);
});
