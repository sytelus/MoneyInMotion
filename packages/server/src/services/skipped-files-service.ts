/**
 * Stored files that rebuilds skip because their type isn't recognized by
 * name: read each one to see what it would add, and import one when the user
 * asks. Importing changes the account's settings (its file filters), never the
 * statement file.
 *
 * @module
 */

import * as path from 'node:path';
import type {
  SnapshotBuildResult,
  StatementTrial,
  TransactionCache,
} from '../cache/transaction-cache.js';
import type { ServerConfig } from '../config.js';
import { writeAccountConfig } from '../storage/account-config-codec.js';
import { discoverAccountConfigs } from '../storage/account-config-repository.js';
import { FileLocation } from '../storage/file-location.js';
import { isPortableName } from '../storage/path-names.js';
import { readStatementInventory } from './statement-inventory-service.js';

/** Reading is quick, but a folder full of unrelated files shouldn't hold up the page. */
const MAX_CHECKED = 50;

export type SkippedFile = { path: string } & StatementTrial;

/** Checked files, remembered for as long as the history they were compared with is current. */
const checked = new WeakMap<object, { key: string; files: SkippedFile[] }>();

function locate(config: ServerConfig, portablePath: string) {
  const parts = portablePath.split('/');
  const account = discoverAccountConfigs(config.statementsDir).find(
    (item) => item.relativeDirectory === parts[0],
  );
  if (!account || parts.length < 2 || !parts.every(isPortableName)) {
    throw Object.assign(new Error('Choose a statement file inside a configured account folder.'), {
      status: 400,
    });
  }
  return {
    account,
    location: new FileLocation(config.statementsDir, path.join(...parts), {
      accountConfig: account.config,
      isImportInfo: true,
    }),
  };
}

/** What each skipped file holds and how much of it isn't in the history yet. */
export async function readSkippedFiles(
  config: ServerConfig,
  cache: TransactionCache,
): Promise<SkippedFile[]> {
  const history = await cache.getTransactions();
  const entries = readStatementInventory(config)
    .entries.filter((entry) => entry.status === 'unrecognized')
    .slice(0, MAX_CHECKED);
  const key = JSON.stringify(entries.map((entry) => [entry.path, entry.modifiedAt]));
  const known = checked.get(history);
  if (known?.key === key) return known.files;
  const results = entries.length
    ? cache.tryStatements(entries.map((entry) => locate(config, entry.path).location))
    : [];
  const files = entries.map((entry, index) => ({ path: entry.path, ...results[index]! }));
  checked.set(history, { key, files });
  return files;
}

/** Add one file to its account's filters by name and rebuild; a failed rebuild undoes that. */
export async function includeSkippedFile(
  config: ServerConfig,
  cache: TransactionCache,
  portablePath: string,
): Promise<{ filter: string; rebuild: SnapshotBuildResult }> {
  const { account, location } = locate(config, portablePath);
  const [trial] = cache.tryStatements([location]);
  if (trial!.error) throw Object.assign(new Error(trial!.error), { status: 409 });
  const filter = path.basename(location.address);
  const before = account.config;
  const fileFilters = [...new Set([...before.fileFilters, filter])];
  const restore = () => writeAccountConfig(account.configPath, before);
  writeAccountConfig(account.configPath, { ...before, fileFilters });
  try {
    const rebuild = await cache.rebuildFromStatements();
    if (!rebuild.committed) restore();
    return { filter, rebuild };
  } catch (error) {
    restore();
    throw error;
  }
}
