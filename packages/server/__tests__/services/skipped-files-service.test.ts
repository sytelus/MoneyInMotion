import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { TransactionCache } from '../../src/cache/transaction-cache.js';
import { buildConfig } from '../../src/config.js';
import { decodeStatement, detectContentType } from '../../src/parsers/file-format/index.js';
import { ledgerBalance, readBankBalances } from '../../src/services/bank-balances-service.js';
import { includeSkippedFile, readSkippedFiles } from '../../src/services/skipped-files-service.js';
import { FileRepository } from '../../src/storage/file-repository.js';

let tempDir: string;
beforeEach(() => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mim-skipped-'));
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(tempDir, { recursive: true, force: true });
});

function arrange(files: Record<string, string | Buffer>) {
  const config = buildConfig(tempDir, 'alex', 3001);
  const accountDir = path.join(config.statementsDir, 'Amex');
  for (const dir of [accountDir, config.mergedDir, config.stagingDir])
    fs.mkdirSync(dir, { recursive: true });
  const configPath = path.join(accountDir, 'AccountConfig.json');
  fs.writeFileSync(
    configPath,
    JSON.stringify({
      accountInfo: { id: 'amex', instituteName: 'AmericanExpress', title: 'Amex', type: 1 },
      fileFilters: ['*.csv'],
      scanSubFolders: true,
    }),
  );
  for (const [name, content] of Object.entries(files))
    fs.writeFileSync(path.join(accountDir, name), content);
  const filters = () =>
    (JSON.parse(fs.readFileSync(configPath, 'utf8')) as { fileFilters: string[] }).fileFilters;
  return {
    config,
    accountDir,
    filters,
    cache: new TransactionCache(new FileRepository(config.userDataPath)),
  };
}

const simple = (date: string, reference: string, amount: string, name: string) =>
  `${date},"Reference: ${reference}",${amount},"${name}","info"\n`;
const detailed = (date: string, reference: string, amount: string, name: string) =>
  `${date}  Mon,,"${name}","A MEMBER","XXXX-1",,,${amount},," TRAVEL® \n  note","SHOP INC","1 MAIN ST\nTOWN","12345","'${reference}'",,\n`;

it('reads a detailed export by its contents, and imports only the rows that are new', async () => {
  // The detailed file sorts first and is Windows-encoded, with another ending.
  const name = 'Activity 2024.csv-old';
  const bytes = Buffer.from(
    detailed('01/05/2024', '320240050001', '12.50', 'CAFE ONE TOWN') +
      detailed('01/09/2024', '320240090002', '-40.00', 'AUTOPAY PAYMENT RECEIVED') +
      detailed('01/12/2024', '320240120003', '"1,007.25"', 'NEW SHOP'),
    'latin1',
  );
  const { config, cache, accountDir, filters } = arrange({
    'ofx.csv':
      simple('01/05/2024', '320240050001', '-12.50', 'CAFE ONE      TOWN') +
      simple('01/10/2024', '320240090002', '40.00', 'AUTOPAY PAYMENT'),
    [name]: bytes,
    'photo.raw': 'not rows',
  });
  await cache.rebuildFromStatements();
  const before = [...(await cache.getTransactions()).topLevelTransactions].map((tx) => tx.id);

  const [activity, photo] = await readSkippedFiles(config, cache);
  expect(activity).toEqual({
    path: `Amex/${name}`,
    error: null,
    rows: 3,
    newRows: 1,
    detailRows: 2,
    from: '2024-01-12',
    to: '2024-01-12',
    charges: 1007.25,
    credits: 0,
  });
  expect(photo!.error).toContain('doesn’t look like a statement');
  await expect(includeSkippedFile(config, cache, photo!.path)).rejects.toMatchObject({
    status: 409,
  });

  const { rebuild } = await includeSkippedFile(config, cache, activity!.path);
  expect(rebuild).toMatchObject({ committed: true, newTransactions: 1 });
  expect(filters()).toEqual(['*.csv', name]);
  expect(fs.readFileSync(path.join(accountDir, name))).toEqual(bytes);
  const after = [...(await cache.getTransactions()).topLevelTransactions];
  // Records you already had keep their identity, so rules about them still apply.
  expect(after.map((tx) => tx.id)).toEqual(expect.arrayContaining(before));
  // The other rows gain what the detailed export knows; their own text stays.
  expect(after.find((tx) => tx.entityName === 'CAFE ONE      TOWN')).toMatchObject({
    subAccountName: 'A MEMBER',
    providerAttributes: {
      'other info': 'info',
      merchant: 'SHOP INC',
      'extended details': 'TRAVEL®\nnote',
    },
  });
  expect(after.find((tx) => tx.entityName === 'NEW SHOP')).toMatchObject({
    amount: -1007.25,
    instituteReference: '320240120003',
    subAccountName: 'A MEMBER',
  });
});

it('leaves the account settings as they were when the rebuild fails', async () => {
  const { config, cache, accountDir, filters } = arrange({
    'more.exp': detailed('01/05/2024', '320240050001', '12.50', 'CAFE'),
  });
  await cache.rebuildFromStatements();
  vi.spyOn(cache, 'rebuildFromStatements').mockRejectedValue(new Error('disk full'));
  await expect(includeSkippedFile(config, cache, 'Amex/more.exp')).rejects.toThrow('disk full');
  expect(filters()).toEqual(['*.csv']);
  expect(fs.existsSync(path.join(accountDir, 'more.exp'))).toBe(true);
});

it('recognizes formats and encodings by content', () => {
  expect(detectContentType('Date\tName\tAmount\n1\tA\t2')).toBe('csv');
  expect(detectContentType(' [{"a":1}]')).toBe('json');
  expect(detectContentType('!TRNS\tTRNSID\nTRNS\t1')).toBe('iif');
  for (const [text, kind] of [
    ['%PDF-1.4', 'a PDF'],
    ['OFXHEADER:100', 'an OFX'],
    ['!Type:CCard\nD1/1/24', 'a QIF'],
    ['<html>', 'a web page'],
  ])
    expect(() => detectContentType(text!)).toThrow(kind);
  expect(decodeStatement(Buffer.from('Café', 'utf8'))).toBe('Café');
  expect(decodeStatement(Buffer.from('Café', 'latin1'))).toBe('Café');
});

it('reads the balances banks state in OFX files, and nothing else from them', () => {
  const ofx = (balance: string) =>
    `OFXHEADER:100\n<OFX><LEDGERBAL><BALAMT>${balance}<DTASOF>20240131120000[0:GMT]</LEDGERBAL><AVAILBAL><BALAMT>9<DTASOF>20240201</AVAILBAL></OFX>`;
  const { config } = arrange({ 'a.qfx': ofx('-1,250.75'), 'b.ofx': ofx('N/A'), 'c.qif': 'x' });
  expect(readBankBalances(config)).toEqual([
    { accountId: 'amex', date: '2024-01-31', balance: -1250.75, file: 'Amex/a.qfx' },
  ]);
  expect(
    ledgerBalance('<LEDGERBAL><BALAMT>5.00</BALAMT><DTASOF>20240102</DTASOF></LEDGERBAL>'),
  ).toEqual({ date: '2024-01-02', balance: 5 });
});
