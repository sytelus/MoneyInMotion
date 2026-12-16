/**
 * Undo a browser upload: take the statements it stored back out of the
 * account folders, then rebuild. Nothing is lost, because the upload's own
 * copy stays in `staging/<batch>/files`. A file is removed only when it is
 * still exactly what was uploaded and that copy is intact.
 *
 * @module
 */

import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { SnapshotBuildResult, TransactionCache } from '../cache/transaction-cache.js';
import type { ServerConfig } from '../config.js';
import { writeTextFileAtomically } from '../storage/atomic-file.js';
import { isPortableName } from '../storage/path-names.js';
import { readUploadManifests } from './import-history-service.js';

export interface UploadUndoResult {
  /** Statement paths (below `Statements/`) taken out of the account folders. */
  removed: string[];
  /** Statements left in place, and why. */
  kept: Array<{ path: string; reason: string }>;
  rebuild: SnapshotBuildResult;
}

function problem(message: string, status: number): Error {
  return Object.assign(new Error(message), { status });
}

/** Resolve a manifest path under `root`, refusing anything that could leave it. */
function resolveUnder(root: string, relativePath: string): string | null {
  const parts = relativePath.split('/');
  return parts.every(isPortableName) ? path.join(root, ...parts) : null;
}

/** SHA-256 of a regular file, or null when it is missing or not a regular file. */
function digest(file: string | null): string | null {
  if (!file || !fs.lstatSync(file, { throwIfNoEntry: false })?.isFile()) return null;
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

export async function undoUpload(
  config: ServerConfig,
  cache: TransactionCache,
  batchId: string,
): Promise<UploadUndoResult> {
  const { batches } = readUploadManifests(config);
  const batch = batches.find((item) => item.batchId === batchId);
  if (!batch) throw problem('This upload’s receipt was not found.', 404);
  if (batch.undoneAt) throw problem('This upload was already undone.', 409);

  const uploadedAgain = new Set(
    batches
      .filter((other) => other !== batch && !other.undoneAt)
      .flatMap((other) => other.files.map((file) => file.duplicateOf)),
  );
  const kept: UploadUndoResult['kept'] = [];
  const removable: Array<{ portablePath: string; stored: string; copy: string }> = [];
  for (const file of batch.files) {
    if (file.status !== 'promoted' || !file.destinationPath) continue;
    const portablePath = file.destinationPath;
    const stored = resolveUnder(config.statementsDir, portablePath);
    const copy = resolveUnder(path.join(config.stagingDir, batchId, 'files'), file.relativePath);
    const storedDigest = digest(stored);
    const keep = (reason: string) => kept.push({ path: portablePath, reason });
    if (!stored || !copy || storedDigest === null) keep('It is no longer in the account folder.');
    else if (storedDigest !== file.sha256) keep('It was changed after the upload.');
    else if (digest(copy) !== file.sha256) keep('The upload’s own copy is missing or damaged.');
    else if (uploadedAgain.has(portablePath)) keep('Another upload contains the same file.');
    else removable.push({ portablePath, stored, copy });
  }
  if (removable.length === 0) {
    throw problem(
      kept.length
        ? `Nothing to undo: ${kept.map((item) => `${item.path}: ${item.reason}`).join(' ')}`
        : 'Nothing to undo: this upload stored no new files.',
      409,
    );
  }

  const removed: typeof removable = [];
  const putBack = () => {
    for (const { stored, copy } of removed) {
      if (!fs.existsSync(stored)) fs.copyFileSync(copy, stored);
    }
  };
  let rebuild: SnapshotBuildResult;
  try {
    for (const item of removable) {
      fs.unlinkSync(item.stored);
      removed.push(item);
    }
    rebuild = await cache.rebuildFromStatements();
  } catch (error) {
    putBack();
    throw error;
  }
  if (!rebuild.committed) {
    putBack();
    return { removed: [], kept, rebuild };
  }
  const manifestPath = path.join(config.stagingDir, batchId, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as object;
  writeTextFileAtomically(
    manifestPath,
    JSON.stringify({ ...manifest, undoneAt: new Date().toISOString() }, null, 2),
  );
  return { removed: removed.map((item) => item.portablePath), kept, rebuild };
}
