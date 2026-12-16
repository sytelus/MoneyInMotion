import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { TransactionCache } from '../../src/cache/transaction-cache.js';
import { buildConfig } from '../../src/config.js';
import { stageAndPromoteFolder } from '../../src/services/folder-import-service.js';
import { readUploadManifests } from '../../src/services/import-history-service.js';
import { undoUpload } from '../../src/services/import-undo-service.js';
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

  expect(result.removed).toEqual(['Bank/feb.csv']);
  expect(result.kept.map((item) => item.path)).toEqual(['Bank/edited.csv', 'Bank/again.csv']);
  expect(result.rebuild.committed).toBe(true);
  const names = [...(await cache.getTransactions()).topLevelTransactions].map((t) => t.entityName);
  expect(names).not.toContain('Wrong bank');
  expect(names).toContain('Coffee');
  expect(fs.existsSync(path.join(config.stagingDir, mistake, 'files/Bank/feb.csv'))).toBe(true);
  const receipt = readUploadManifests(config).batches.find((b) => b.batchId === mistake)!;
  expect(receipt.undoneAt).toBeTruthy();
  await expect(undoUpload(config, cache, mistake)).rejects.toMatchObject({ status: 409 });
});

it('puts the statements back when the rebuild fails', async () => {
  const { config, cache, accountDir, upload } = arrange();
  const batch = await upload({ 'jan.csv': row('01/01/2024,Coffee,-3') });
  fs.writeFileSync(path.join(accountDir, 'broken.csv'), 'not a statement');

  const result = await undoUpload(config, cache, batch);

  expect(result.rebuild.committed).toBe(false);
  expect(result.removed).toEqual([]);
  expect(fs.existsSync(path.join(accountDir, 'jan.csv'))).toBe(true);
  expect(readUploadManifests(config).batches[0]!.undoneAt).toBeUndefined();
});
