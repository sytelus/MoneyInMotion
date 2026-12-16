/**
 * In-memory cache of the active transaction snapshot.
 *
 * The server is the only supported writer, so the cache changes only through
 * explicit edits and rebuilds. After statement files are added or deleted on
 * disk, **Rebuild transactions** (Imports or Settings) rereads them.
 *
 * @module
 */

import * as fs from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import {
  Transactions,
  Transaction,
  TransactionEdits,
  migrateEditTargets,
  type TransactionEditData,
  type AccountInfo,
} from '@moneyinmotion/core';
import { FileRepository } from '../storage/file-repository.js';
import { InvalidAccountConfigError } from '../storage/account-config-repository.js';
import { TransactionsStorage } from '../storage/transactions-storage.js';
import { TransactionEditsStorage } from '../storage/transaction-edits-storage.js';
import { decodeStatement, detectContentType } from '../parsers/file-format/index.js';
import { getStatementParser } from '../parsers/statement/index.js';
import { FileLocation } from '../storage/file-location.js';
import { writeTextFileAtomically } from '../storage/atomic-file.js';
import { StoredDataError } from '../storage/stored-data-error.js';
import {
  prepareRuleChanges,
  snapshotRevision,
  RuleConflictError,
  type RuleChange,
} from './rule-management.js';

export interface SnapshotBuildResult {
  /** True only when every statement parsed and the new snapshot was saved. */
  committed: boolean;
  previousTransactionCount: number;
  newTransactions: number;
  totalTransactions: number;
  importedFiles: string[];
  failedFiles: Array<{ path: string; error: string }>;
  appliedEdits: number;
  /** Exact-ID rule targets retargeted after their transaction ID changed. */
  migratedEditTargets: number;
  /** Missing/ambiguous exact-ID targets retained for manual investigation. */
  unresolvedEditTargets: number;
}

/** What a file that isn't imported holds; dates and sums are of its new rows. */
export interface StatementTrial {
  /** Why it can't be read, or null. */
  error: string | null;
  rows: number;
  newRows: number;
  /** Rows already imported that this file adds something to: cardholder, merchant, phone… */
  detailRows: number;
  from: string | null;
  to: string | null;
  charges: number;
  credits: number;
}

// ---------------------------------------------------------------------------
// TransactionCache
// ---------------------------------------------------------------------------

export class TransactionCache {
  private transactions: Transactions | null = null;
  /** Serializes edit and rebuild mutations to prevent lost updates. */
  private mutationPromise: Promise<void> = Promise.resolve();

  private readonly transactionsStorage = new TransactionsStorage();
  private readonly editsStorage = new TransactionEditsStorage();

  constructor(private readonly repo: FileRepository) {}

  /** Maintenance drains earlier edits/rebuilds before copying or replacing disk state. */
  async whenIdle(): Promise<void> {
    await this.mutationPromise;
  }

  /** Discard old references after a validated restore; never rebuild or rewrite restored bytes. */
  invalidate(): void {
    this.transactions = null;
  }

  // -----------------------------------------------------------------------
  // Public API
  // -----------------------------------------------------------------------

  /**
   * Get the cached Transactions instance.
   * Lazy-loads from disk on first call.
   */
  async getTransactions(): Promise<Transactions> {
    if (this.transactions == null) {
      await this.loadFromDisk();
    }
    return this.transactions!;
  }

  /**
   * Add new rules. Resubmitting a saved rule unchanged is a no-op; reusing its
   * ID with different content, or targeting a missing transaction, is a conflict.
   */
  async applyEdits(edits: TransactionEditData[]): Promise<{ affectedTransactionsCount: number }> {
    return this.enqueueMutation(async () => {
      const current = await this.getTransactions();
      const saved = current.getClonedEdits();
      const added = new Map<string, TransactionEditData>();
      for (const edit of edits) {
        const existing = added.get(edit.id) ?? saved.get(edit.id);
        if (existing == null) added.set(edit.id, edit);
        else if (!isDeepStrictEqual(existing, edit)) {
          throw new RuleConflictError(
            `Rule "${edit.id}" already exists with different content. Refresh and try again.`,
          );
        }
      }
      if (added.size === 0) return { affectedTransactionsCount: 0 };
      const changes = [...added.values()].map((next) => ({ previous: null, next }));
      const { candidate, result } = prepareRuleChanges(current, changes, (rules) =>
        this.rebuildWithRules(current, rules),
      );
      await this.saveSnapshot(candidate);
      this.transactions = candidate;
      return { affectedTransactionsCount: result.affectedTransactionsCount };
    });
  }

  /** Preview and commit share the same validation and replay logic. */
  async manageRules(changes: RuleChange[], preview: boolean, expectedRevision?: string) {
    return this.enqueueMutation(async () => {
      const current = await this.getTransactions();
      const revision = snapshotRevision(current);
      if (expectedRevision && revision !== expectedRevision) {
        throw new RuleConflictError(
          'Transactions or rules changed after this preview. Cancel and preview again before saving.',
        );
      }
      const { candidate, result } = prepareRuleChanges(current, changes, (rules) =>
        this.rebuildWithRules(current, rules),
      );
      if (!preview) {
        await this.saveSnapshot(candidate);
        this.transactions = candidate;
      }
      return { revision, ...result };
    });
  }

  /** Persist a candidate inside the mutation queue; never save a stale cache reference. */
  private async saveSnapshot(transactions: Transactions): Promise<void> {
    const targets = [this.repo.latestMergedPath, this.repo.latestMergedEditsPath];
    const previous = targets.map((file) =>
      fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null,
    );
    try {
      this.transactionsStorage.save(this.repo.latestMergedPath, transactions);
      this.editsStorage.save(this.repo.latestMergedEditsPath, transactions.getClonedEdits());
    } catch (error) {
      // Especially important for deleted rules: a failed second write must
      // not leave an old aggregate that resurrects them on the next restart.
      for (let index = 0; index < targets.length; index++) {
        const file = targets[index]!;
        const content = previous[index]!;
        if (content == null) {
          if (fs.existsSync(file)) fs.unlinkSync(file);
        } else if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== content)
          writeTextFileAtomically(file, content);
      }
      throw error;
    }
  }

  /** Run one state-changing operation at a time, and keep the queue usable. */
  private async enqueueMutation<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.mutationPromise.then(operation);
    this.mutationPromise = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  /**
   * Deterministically rebuild the financial snapshot from all statements.
   *
   * A rebuild is assembled off to the side and becomes authoritative only
   * after every source file parses successfully. This avoids replacing a
   * good snapshot with a partial one. The saved edit aggregate (or embedded
   * edits from the previous snapshot) is replayed before an atomic save.
   */
  async rebuildFromStatements(): Promise<SnapshotBuildResult> {
    return this.enqueueMutation(() => this.rebuildFromStatementsInternal());
  }

  private async rebuildFromStatementsInternal(): Promise<SnapshotBuildResult> {
    const previous = await this.getTransactions();
    const previousTransactionCount = previous.allTransactionCount;
    const { txns, importedFiles, failedFiles } = this.parseStatements();
    if (failedFiles.length > 0) {
      return {
        committed: false,
        previousTransactionCount,
        newTransactions: 0,
        totalTransactions: previousTransactionCount,
        importedFiles,
        failedFiles,
        appliedEdits: 0,
        migratedEditTargets: 0,
        unresolvedEditTargets: 0,
      };
    }

    const edits = previous.getClonedEdits();
    edits.merge(this.loadAdditionalEdits(edits));
    const editMigration = matchAndApply(txns, edits, previous);
    // Persist the candidate before swapping it into live memory. A disk error
    // therefore leaves callers on the last known-good in-memory snapshot.
    await this.saveSnapshot(txns);
    this.transactions = txns;
    const totalTransactions = txns.allTransactionCount;
    return {
      committed: true,
      previousTransactionCount,
      newTransactions: totalTransactions - previousTransactionCount,
      totalTransactions,
      importedFiles,
      failedFiles,
      appliedEdits: editMigration.edits.count,
      migratedEditTargets: editMigration.migratedTargetCount,
      unresolvedEditTargets: editMigration.unresolvedTargetCount,
    };
  }

  // -----------------------------------------------------------------------
  // Private helpers
  // -----------------------------------------------------------------------

  /** Parse every statement, even after a failure, so one rebuild names all bad files. */
  private parseStatements(): {
    txns: Transactions;
    importedFiles: string[];
    failedFiles: SnapshotBuildResult['failedFiles'];
  } {
    const txns = new Transactions('LatestMerged');
    const importedFiles: string[] = [];
    const failedFiles: SnapshotBuildResult['failedFiles'] = [];
    let statementLocations: FileLocation[];
    try {
      statementLocations = this.repo
        .getStatementLocations()
        // Files recognized by their contents come last: where they repeat a row
        // of an ordinary export, the ordinary one stays in the history.
        .sort(
          (left, right) =>
            Number(left.contentType == null) - Number(right.contentType == null) ||
            left.portableAddress.localeCompare(right.portableAddress),
        );
    } catch (err) {
      const failedPath = err instanceof InvalidAccountConfigError ? err.portablePath : 'Statements';
      failedFiles.push({ path: failedPath, error: errorMessage(err) });
      return { txns, importedFiles, failedFiles };
    }
    for (const loc of statementLocations) {
      try {
        txns.merge(this.loadStatementFile(loc), false);
        importedFiles.push(loc.portableAddress);
      } catch (err) {
        const error = errorMessage(err).split(loc.address).join(loc.portableAddress);
        console.error(`Error parsing statement "${loc.portableAddress}": ${error}`);
        failedFiles.push({ path: loc.portableAddress, error });
      }
    }
    return { txns, importedFiles, failedFiles };
  }

  /**
   * Read files that aren't part of the history and say what each would add.
   * Nothing is saved. Rows count as new when no imported file has them.
   */
  tryStatements(locations: readonly FileLocation[]): StatementTrial[] {
    const { txns, failedFiles } = this.parseStatements();
    return locations.map((location) => {
      const trial: StatementTrial = {
        error: null,
        rows: 0,
        newRows: 0,
        detailRows: 0,
        from: null,
        to: null,
        charges: 0,
        credits: 0,
      };
      try {
        if (failedFiles.length)
          throw new Error(`Fix ${failedFiles[0]!.path} first: ${failedFiles[0]!.error}`);
        const file = this.loadStatementFile(location);
        const repeated = txns.repeatedRows(file);
        for (const tx of file.topLevelTransactions) {
          trial.rows++;
          const known = repeated.get(tx.id);
          if (known && txns.getTransaction(known)!.missingDetails(tx)) trial.detailRows++;
          if (known !== undefined) continue;
          const day = tx.transactionDate.slice(0, 10);
          trial.newRows++;
          if (!trial.from || day < trial.from) trial.from = day;
          if (!trial.to || day > trial.to) trial.to = day;
          if (tx.amount < 0) trial.charges -= tx.amount;
          else trial.credits += tx.amount;
        }
      } catch (error) {
        trial.error = errorMessage(error).split(location.address).join(location.portableAddress);
      }
      return trial;
    });
  }

  /** The history as it would be with `rules`, matched again from the statements. */
  private rebuildWithRules(previous: Transactions, rules: TransactionEdits): Transactions {
    const { txns, failedFiles } = this.parseStatements();
    if (failedFiles.length > 0) {
      throw new RuleConflictError(
        `Links are matched again from your statements, and ${failedFiles[0]!.path} can’t be read: ${failedFiles[0]!.error} Fix or remove that file, then try again. Nothing was changed.`,
      );
    }
    matchAndApply(txns, rules, previous);
    return txns;
  }

  /**
   * Load transactions from disk (LatestMerged.json + edits).
   */
  private async loadFromDisk(): Promise<void> {
    const candidate = this.repo.latestMergedExists()
      ? this.transactionsStorage.load(this.repo.latestMergedPath)
      : new Transactions('LatestMerged');

    // Rules are durable data in their own right, even before a snapshot exists.
    // Validate the separate aggregate on every load, and apply only new rules:
    // replaying embedded rules against already-corrected values changes scopes.
    candidate.applyEdits(this.loadAdditionalEdits(candidate.getClonedEdits()), true);
    // Publish only after all disk inputs validate, so a failed read cannot leave
    // a partially loaded cache that appears successful on the next request.
    this.transactions = candidate;
  }

  /** Parse one statement file into its own collection; throws on any problem. */
  private loadStatementFile(loc: FileLocation): Transactions {
    const { accountConfig, importInfo, contentType } = loc;
    if (accountConfig == null || importInfo == null) {
      throw new Error('Statement location is missing its account or import metadata.');
    }
    const bytes = fs.readFileSync(loc.address);
    const content = contentType ? bytes.toString('utf-8') : decodeStatement(bytes);
    const format = contentType ?? detectContentType(content);
    const accountInfo: AccountInfo = accountConfig.accountInfo;
    const parser = getStatementParser(accountInfo.instituteName, accountInfo.type, content, format);
    const source = contentType ? importInfo : { ...importInfo, format };
    const txns = new Transactions(loc.portableAddress);
    for (const importedValues of parser.getTransactionImportedValues()) {
      const tx = Transaction.create(
        importInfo.id,
        accountInfo.id,
        accountInfo.requiresParent,
        importedValues,
      );
      // Identical rows inside one statement are separate real purchases (two
      // $2.16 bus fares on one day), so keep them all. Duplicates are only
      // removed later, when overlapping files are merged (as the C# app did).
      txns.addNew(tx, accountInfo, source, true);
    }
    return txns;
  }

  /** Merge histories by rule identity, independent of JSON object key order. */
  private loadAdditionalEdits(embedded: TransactionEdits): TransactionEdits {
    const missing = new TransactionEdits('saved-rules');
    if (!this.repo.latestMergedEditsExists()) return missing;
    const saved = this.editsStorage.load(this.repo.latestMergedEditsPath);
    for (const edit of saved) {
      const existing = embedded.get(edit.id);
      if (existing == null) missing.add(edit);
      else if (!isDeepStrictEqual(existing, edit)) {
        throw new StoredDataError(
          `Conflicting saved rule "${edit.id}" in snapshot and rules file.`,
        );
      }
    }
    return missing;
  }
}

/**
 * Match freshly parsed records and replay the rules over them. Rules are
 * retargeted twice: links are needed before matching, and matching itself
 * adds records (adjustments) that a rule may name.
 */
function matchAndApply(txns: Transactions, edits: TransactionEdits, previous: Transactions) {
  txns.matchTransactions(migrateEditTargets(edits, previous, txns).edits);
  const migration = migrateEditTargets(edits, previous, txns);
  txns.applyEdits(migration.edits, true);
  return migration;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
