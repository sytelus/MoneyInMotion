/**
 * Take statements out of the account folders, or put them back, whether they
 * were uploaded in the browser or copied in by hand. The history is rebuilt
 * each time, so their transactions leave and return with them.
 *
 * Every file taken out has a copy in `staging/<batch>/files`, described by the
 * batch's manifest: an upload already has one, and removing a hand-copied file
 * makes one first. `undoneAt` in the manifest means "currently taken out".
 * A file is only ever removed while it is byte for byte the same as its copy.
 *
 * @module
 */

import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { SnapshotBuildResult, TransactionCache } from '../cache/transaction-cache.js';
import type { ServerConfig } from '../config.js';
import {
  discoverAccountConfigs,
  isAccountConfigFileName,
} from '../storage/account-config-repository.js';
import { writeTextFileAtomically } from '../storage/atomic-file.js';
import { isPortableName } from '../storage/path-names.js';
import { createBatchId } from './folder-import-service.js';
import { readUploadManifests, type UploadManifest } from './import-history-service.js';

export interface StatementChangeResult {
  batchId: string;
  /** Statement paths (below `Statements/`) that were taken out or put back. */
  changed: string[];
  /** Statements left as they were, and why. */
  kept: Array<{ path: string; reason: string }>;
  rebuild: SnapshotBuildResult;
}

interface FilePair {
  portablePath: string;
  /** In the account folder. */
  stored: string;
  /** In the staging batch. */
  copy: string;
}

function problem(message: string, status: number): Error {
  return Object.assign(new Error(message), { status });
}

/** Resolve a portable path under `root`, refusing unsafe names and links on the way. */
function resolveUnder(root: string, portablePath: string): string | null {
  const parts = portablePath.split('/');
  if (!parts.every(isPortableName)) return null;
  let current = root;
  for (const part of parts) {
    current = path.join(current, part);
    if (fs.lstatSync(current, { throwIfNoEntry: false })?.isSymbolicLink()) return null;
  }
  return current;
}

/** SHA-256 of a regular file, or null when it is missing or not a regular file. */
function digest(file: string | null): string | null {
  if (!file || !fs.lstatSync(file, { throwIfNoEntry: false })?.isFile()) return null;
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

const batchFolder = (config: ServerConfig, batchId: string) =>
  path.join(config.stagingDir, batchId, 'files');

function findBatch(config: ServerConfig, batchId: string) {
  const { batches } = readUploadManifests(config);
  const batch = batches.find((item) => item.batchId === batchId);
  if (!batch) throw problem('This receipt was not found.', 404);
  return { batch, batches };
}

function setUndoneAt(config: ServerConfig, batchId: string, undoneAt: string | undefined): void {
  const manifestPath = path.join(config.stagingDir, batchId, 'manifest.json');
  const { undoneAt: _previous, ...manifest } = JSON.parse(
    fs.readFileSync(manifestPath, 'utf8'),
  ) as UploadManifest;
  writeTextFileAtomically(
    manifestPath,
    JSON.stringify(undoneAt ? { ...manifest, undoneAt } : manifest, null, 2),
  );
}

function nothingToDo(kept: StatementChangeResult['kept'], fallback: string): Error {
  return problem(
    kept.length
      ? `Nothing was changed. ${kept.map((item) => `${item.path}: ${item.reason}`).join(' ')}`
      : fallback,
    409,
  );
}

/**
 * Apply `change` to each file and rebuild. When anything fails, or a statement
 * no longer parses, `revert` restores the files already changed.
 */
async function changeAndRebuild(
  cache: TransactionCache,
  files: readonly FilePair[],
  change: (file: FilePair) => void,
  revert: (file: FilePair) => void,
): Promise<{ changed: string[]; rebuild: SnapshotBuildResult }> {
  const done: FilePair[] = [];
  let rebuild: SnapshotBuildResult;
  try {
    for (const file of files) {
      change(file);
      done.push(file);
    }
    rebuild = await cache.rebuildFromStatements();
  } catch (error) {
    done.forEach(revert);
    throw error;
  }
  if (!rebuild.committed) {
    done.forEach(revert);
    return { changed: [], rebuild };
  }
  return { changed: done.map((file) => file.portablePath), rebuild };
}

const takeOut = ({ stored }: FilePair) => fs.unlinkSync(stored);
const putIn = ({ stored, copy }: FilePair) => {
  fs.mkdirSync(path.dirname(stored), { recursive: true });
  fs.copyFileSync(copy, stored, fs.constants.COPYFILE_EXCL);
};

/** Undo an upload: take out the statements it stored. */
export async function undoUpload(
  config: ServerConfig,
  cache: TransactionCache,
  batchId: string,
): Promise<StatementChangeResult> {
  const { batch, batches } = findBatch(config, batchId);
  if (batch.undoneAt) throw problem('These statements are already taken out.', 409);
  const uploadedAgain = new Set(
    batches
      .filter((other) => other !== batch && !other.undoneAt)
      .flatMap((other) => other.files.map((file) => file.duplicateOf)),
  );
  const kept: StatementChangeResult['kept'] = [];
  const files: FilePair[] = [];
  for (const file of batch.files) {
    if (file.status !== 'promoted' || !file.destinationPath) continue;
    const portablePath = file.destinationPath;
    const stored = resolveUnder(config.statementsDir, portablePath);
    const copy = resolveUnder(batchFolder(config, batchId), file.relativePath);
    const storedDigest = digest(stored);
    const keep = (reason: string) => kept.push({ path: portablePath, reason });
    if (!stored || !copy || storedDigest === null) keep('It is no longer in the account folder.');
    else if (storedDigest !== file.sha256) keep('It was changed after the upload.');
    else if (digest(copy) !== file.sha256) keep('The upload’s own copy is missing or damaged.');
    else if (uploadedAgain.has(portablePath)) keep('Another upload contains the same file.');
    else files.push({ portablePath, stored, copy });
  }
  if (!files.length) throw nothingToDo(kept, 'This upload stored no new files.');
  const result = await changeAndRebuild(cache, files, takeOut, putIn);
  if (result.rebuild.committed) setUndoneAt(config, batchId, new Date().toISOString());
  return { batchId, kept, ...result };
}

/** Remove one stored statement, however it got there, keeping a copy to put back. */
export async function removeStatement(
  config: ServerConfig,
  cache: TransactionCache,
  portablePath: string,
): Promise<StatementChangeResult> {
  const stored = resolveUnder(config.statementsDir, portablePath);
  const account = discoverAccountConfigs(config.statementsDir).find(
    (item) => item.relativeDirectory === portablePath.split('/')[0],
  );
  const name = portablePath.split('/').at(-1)!;
  if (!stored || !account || !portablePath.includes('/') || isAccountConfigFileName(name)) {
    throw problem(
      'Only a statement file inside a configured account folder can be removed here.',
      400,
    );
  }
  const sha256 = digest(stored);
  if (sha256 === null) throw problem('This file is no longer there. Refresh the list.', 404);

  const batchId = createBatchId();
  const copy = path.join(batchFolder(config, batchId), ...portablePath.split('/'));
  const batchDir = path.join(config.stagingDir, batchId);
  const file: FilePair = { portablePath, stored, copy };
  fs.mkdirSync(path.dirname(copy), { recursive: true });
  fs.copyFileSync(stored, copy, fs.constants.COPYFILE_EXCL);
  if (digest(copy) !== sha256)
    throw problem('The file changed while it was copied. Try again.', 409);
  const now = new Date().toISOString();
  const manifest: UploadManifest = {
    batchId,
    stagedAt: now,
    source: 'removal',
    sourceFileCount: 1,
    files: [
      {
        relativePath: portablePath,
        accountId: account.config.accountInfo.id,
        status: 'promoted',
        sha256,
        destinationPath: portablePath,
        duplicateOf: null,
        message: 'Removed in the app; this copy can be put back.',
        sizeBytes: fs.statSync(copy).size,
      },
    ],
  };
  const discardBatch = () => {
    // The statement is back in its folder, so this fresh copy has no purpose.
    if (digest(stored) === sha256) fs.rmSync(batchDir, { recursive: true, force: true });
  };
  try {
    writeTextFileAtomically(
      path.join(batchDir, 'manifest.json'),
      JSON.stringify({ ...manifest, undoneAt: now }, null, 2),
    );
    const result = await changeAndRebuild(cache, [file], takeOut, putIn);
    if (!result.rebuild.committed) discardBatch();
    return { batchId, kept: [], ...result };
  } catch (error) {
    discardBatch();
    throw error;
  }
}

/** Put the statements of an undone upload, or a removed file, back where they were. */
export async function putBack(
  config: ServerConfig,
  cache: TransactionCache,
  batchId: string,
): Promise<StatementChangeResult> {
  const { batch } = findBatch(config, batchId);
  if (!batch.undoneAt) throw problem('These statements are already in place.', 409);
  const kept: StatementChangeResult['kept'] = [];
  const files: FilePair[] = [];
  for (const file of batch.files) {
    if (file.status !== 'promoted' || !file.destinationPath) continue;
    const portablePath = file.destinationPath;
    const stored = resolveUnder(config.statementsDir, portablePath);
    const copy = resolveUnder(batchFolder(config, batchId), file.relativePath);
    const keep = (reason: string) => kept.push({ path: portablePath, reason });
    if (!stored || !copy || digest(copy) !== file.sha256)
      keep('Its saved copy is missing or damaged.');
    else if (fs.existsSync(stored))
      keep(
        digest(stored) === file.sha256
          ? 'It is already in the account folder.'
          : 'Another file with this name is in the account folder.',
      );
    else files.push({ portablePath, stored, copy });
  }
  if (!files.length) throw nothingToDo(kept, 'This receipt has no files to put back.');
  const result = await changeAndRebuild(cache, files, putIn, takeOut);
  if (result.rebuild.committed) setUndoneAt(config, batchId, undefined);
  return { batchId, kept, ...result };
}
