/**
 * Rule changes are validated as a batch and replayed against the imported
 * baseline on a copy of the graph, so previews and commits share one path.
 *
 * @module
 */
import {
  ScopeType,
  TransactionEdits,
  affectsMatching,
  type TransactionEditData,
  type Transactions,
  type Transaction,
} from '@moneyinmotion/core';
import { isDeepStrictEqual } from 'node:util';
import { createHash } from 'node:crypto';

export interface RuleChange {
  previous: TransactionEditData | null;
  next: TransactionEditData | null;
}

/** The request conflicts with the saved rules or transactions (HTTP 409). */
export class RuleConflictError extends Error {
  readonly status = 409;
}

/** Fingerprint of the whole graph; a rule preview is committed only if it still matches. */
export function snapshotRevision(current: Transactions): string {
  return createHash('sha256').update(JSON.stringify(current.serialize())).digest('hex');
}

function effectiveValues(tx: Transaction) {
  return {
    name: tx.displayEntityNameNormalized,
    amount: tx.correctedAmount,
    date: tx.correctedTransactionDate,
    reason: tx.correctedTransactionReason,
    category: tx.categoryPath,
    note: tx.note,
    flagged: tx.isUserFlagged,
    statementCheck: tx.statementCheck,
    linkedTo: tx.parentId ?? tx.relatedTransferId ?? null,
    notDuplicate: tx.isNotDuplicate,
    reviewed: tx.isReviewed,
  };
}

/** A link the user asked for must exist afterwards; matching skips impossible ones silently. */
function assertLinksApplied(candidate: Transactions, changes: RuleChange[]): void {
  for (const { next } of changes) {
    const target = next?.values?.link?.value?.transactionId;
    if (!target) continue;
    for (const { id } of candidate.filterTransactions(next)) {
      const tx = candidate.getTransaction(id)!;
      if (tx.parentId !== target && tx.relatedTransferId !== target) {
        throw new RuleConflictError(
          'These two records can’t be linked. An order links to a payment that isn’t an order itself; a transfer links two accounts with exactly opposite amounts, neither already linked. Unlink the other record first if it is.',
        );
      }
    }
  }
}

/**
 * Validate the whole batch, then replay off to the side (also used for previews).
 * Changes to links alter how records are matched, which `rebuild` does from the
 * statements; every other change replays over the records already matched.
 */
export function prepareRuleChanges(
  current: Transactions,
  changes: RuleChange[],
  rebuild: (edits: TransactionEdits) => Transactions,
) {
  const old = current.getClonedEdits();
  for (const tx of current.allParentChildTransactions) {
    if (
      Object.values(tx.mergedEdit ?? {}).some((value) => value != null) &&
      (!tx.appliedEditIdsDescending?.length ||
        tx.appliedEditIdsDescending.some((id) => !old.get(id)))
    ) {
      throw new RuleConflictError(
        'This snapshot contains corrections without their full rule history. Restore the complete snapshot and rules before modifying rules; no values have been changed.',
      );
    }
  }
  const replacements = new Map<string, TransactionEditData | null>();
  for (const { previous, next } of changes) {
    const id = previous?.id ?? next?.id;
    if (!id || (previous && next && previous.id !== next.id) || replacements.has(id)) {
      throw new RuleConflictError('Each rule must appear once, with an unchanged rule ID.');
    }
    if (!isDeepStrictEqual(old.get(id) ?? null, previous)) {
      throw new RuleConflictError(
        'A rule changed since you opened it. Refresh Rules and try again.',
      );
    }
    if (next) {
      for (const scope of next.scopeFilters) {
        if (scope.type !== ScopeType.TransactionId) continue;
        const priorIds = new Set(
          previous?.scopeFilters
            .filter((s) => s.type === ScopeType.TransactionId)
            .flatMap((s) => [...s.parameters]),
        );
        if (scope.parameters.some((id) => !current.getTransaction(id) && !priorIds.has(id))) {
          throw new RuleConflictError(
            'A selected transaction no longer exists. Refresh and select it again.',
          );
        }
      }
    }
    replacements.set(id, next);
  }
  const edits = new TransactionEdits('rules-ui');
  for (const edit of old) {
    const replacement = replacements.has(edit.id) ? replacements.get(edit.id) : edit;
    if (replacement) edits.add(replacement);
  }
  for (const { previous, next } of changes) if (!previous && next) edits.add(next);
  const relink = changes.some(
    ({ previous, next }) => affectsMatching(previous) || affectsMatching(next),
  );
  const candidate = relink ? rebuild(edits) : current.withReplayedEdits(edits);
  if (relink) assertLinksApplied(candidate, changes);
  let affectedTransactionsCount = 0;
  const samples: Array<{
    id: string;
    before: ReturnType<typeof effectiveValues>;
    after: ReturnType<typeof effectiveValues>;
  }> = [];
  for (const tx of current.allParentChildTransactions) {
    const before = effectiveValues(tx);
    const changed = candidate.getTransaction(tx.id);
    // Adjustment lines made by matching can come and go with a link.
    if (!changed) continue;
    const after = effectiveValues(changed);
    if (!isDeepStrictEqual(before, after)) {
      affectedTransactionsCount++;
      if (samples.length < 10) samples.push({ id: tx.id, before, after });
    }
  }
  return {
    candidate,
    result: {
      affectedTransactionsCount,
      totalRules: edits.count,
      samples,
      missingTargets: [...edits].reduce(
        (count, edit) =>
          count +
          edit.scopeFilters
            .filter((s) => s.type === ScopeType.TransactionId)
            .flatMap((s) => [...s.parameters])
            .filter((id) => !candidate.getTransaction(id)).length,
        0,
      ),
    },
  };
}
