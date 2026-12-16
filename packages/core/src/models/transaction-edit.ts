/**
 * Transaction edit types, ported from C# `TransactionEdit` and
 * `TransactionEdit.SubClasses`.
 *
 * A *transaction edit* captures a user's intent to change one or more field
 * values on transactions matched by a set of scope filters. Edits are
 * persisted independently and merged at runtime so that the original imported
 * data is never mutated.
 *
 * @module
 */

import type { AuditInfo } from './audit-info.js';
import { personKey } from '../normalization/person.js';
import { getMD5HashString } from '../utils/hash.js';

// ---------------------------------------------------------------------------
// ScopeType enum
// ---------------------------------------------------------------------------

/**
 * Discriminator for the different ways an edit can target transactions.
 *
 * Numeric values match the legacy C# enum.
 */
export enum ScopeType {
  /** No scope -- placeholder / default. */
  None = 0,
  /** Apply to every transaction. */
  All = 1,
  /** Match one or more specific transaction IDs. */
  TransactionId = 2,
  /** Match by exact entity name(s). */
  EntityName = 3,
  /** Match by normalised entity name(s). */
  EntityNameNormalized = 4,
  /** Match when *any* of the given tokens appear in the entity name. */
  EntityNameAnyTokens = 5,
  /** Match when *all* of the given tokens appear in the entity name. */
  EntityNameAllTokens = 6,
  /** Match by account ID(s). */
  AccountId = 7,
  /** Match by transaction reason value(s). */
  TransactionReason = 8,
  /** Match by amount range: min, max, and optional `isNegative`. */
  AmountRange = 9,
  /** Match by who a record belongs to (cardholder or buyer): first and last name. */
  Person = 10,
}

// ---------------------------------------------------------------------------
// ScopeFilter
// ---------------------------------------------------------------------------

/**
 * Minimum and maximum parameter counts per {@link ScopeType}.
 *
 * The tuple is `[minimum, maximum]`.
 */
const scopeParameterRules: Readonly<
  Record<ScopeType, readonly [minimum: number, maximum: number]>
> = {
  [ScopeType.None]: [0, 0],
  [ScopeType.All]: [0, 0],
  [ScopeType.TransactionId]: [1, Number.MAX_SAFE_INTEGER],
  [ScopeType.EntityName]: [1, Number.MAX_SAFE_INTEGER],
  [ScopeType.EntityNameNormalized]: [1, Number.MAX_SAFE_INTEGER],
  [ScopeType.EntityNameAnyTokens]: [1, Number.MAX_SAFE_INTEGER],
  [ScopeType.EntityNameAllTokens]: [1, Number.MAX_SAFE_INTEGER],
  [ScopeType.AccountId]: [1, Number.MAX_SAFE_INTEGER],
  [ScopeType.TransactionReason]: [1, Number.MAX_SAFE_INTEGER],
  [ScopeType.AmountRange]: [2, 3],
  [ScopeType.Person]: [1, Number.MAX_SAFE_INTEGER],
};

/**
 * Validate that the given parameters are acceptable for the specified
 * {@link ScopeType}.
 *
 * @param type   - The scope type to validate against.
 * @param params - The parameter array to check.
 * @returns An error message string, or an empty string when valid.
 */
export function validateScopeFilter(type: ScopeType, params: readonly string[]): string {
  const rule = scopeParameterRules[type];
  if (rule === undefined) {
    return `Unknown ScopeType: ${type}`;
  }
  const [min, max] = rule;
  if (params.length < min || params.length > max) {
    return (
      `ScopeType ${ScopeType[type]} must have at least ${min} parameter(s) ` +
      `and no more than ${max} but it has ${params.length}`
    );
  }

  if (params.some((parameter) => !parameter.trim())) {
    return 'Scope parameters cannot be empty or whitespace.';
  }
  if (
    type === ScopeType.TransactionReason &&
    params.some((parameter) => !/^\d+$/.test(parameter) || !Number.isSafeInteger(Number(parameter)))
  ) {
    return 'Transaction-reason parameters must be non-negative integers.';
  }
  if (type === ScopeType.Person && params.some((parameter) => !personKey(parameter))) {
    return 'A person needs a first and a last name.';
  }
  if (type === ScopeType.AmountRange) {
    const minimum = Number(params[0]);
    const maximum = Number(params[1]);
    if (!Number.isFinite(minimum) || !Number.isFinite(maximum)) {
      return 'Amount-range bounds must be finite numbers.';
    }
    if (minimum < 0 || maximum < 0) {
      return 'Amount-range bounds must be non-negative magnitudes.';
    }
    if (minimum > maximum) {
      return 'Amount-range minimum cannot exceed its maximum.';
    }
    const direction = params[2]?.toLowerCase();
    if (direction != null && direction !== 'true' && direction !== 'false') {
      return 'Amount-range direction must be "true" or "false".';
    }
  }
  return '';
}

/**
 * A single filter that determines which transactions an edit applies to.
 *
 * Persisted JSON shape:
 * ```json
 * {
 *   "type": 2,
 *   "parameters": ["txn-id-1"],
 *   "referenceParameters": null,
 *   "contentHash": "abc123..."
 * }
 * ```
 */
export interface ScopeFilter {
  /** The kind of match this filter performs. */
  readonly type: ScopeType;

  /** Scope-specific parameter values (e.g. transaction IDs, entity names). */
  readonly parameters: readonly string[];

  /**
   * Optional reference parameters used by some scope types for secondary
   * matching. May be `null` or `undefined`.
   */
  readonly referenceParameters?: readonly string[] | null;

  /** Content-based hash used for deduplication of scope filters. */
  readonly contentHash: string;
}

/**
 * Create a new {@link ScopeFilter} with parameter validation.
 *
 * @param type      - The scope type.
 * @param params    - The scope parameters.
 * @param refParams - Optional reference parameters.
 * @returns A validated `ScopeFilter`.
 * @throws {Error} When parameter counts are invalid for the given scope type.
 */
export function createScopeFilter(
  type: ScopeType,
  params: string[],
  refParams?: string[] | null,
): ScopeFilter {
  const error = validateScopeFilter(type, params);
  if (error) {
    throw new Error(`EditScope parameters are invalid: ${error}`);
  }

  // Replicate the C# content-hash logic:
  // Hash = MD5( join("\t", [...parameters, String(scopeType)]) )
  const hashInput = [...params, String(type as number)].join('\t');

  return {
    type,
    parameters: [...params],
    referenceParameters: refParams ?? null,
    contentHash: getMD5HashString(hashInput, true),
  };
}

// ---------------------------------------------------------------------------
// EditValue<T>
// ---------------------------------------------------------------------------

/**
 * A wrapper that carries either a replacement value or a "voided" marker.
 *
 * The three-state semantics enable the 3-way merge used by
 * {@link mergeEditedValues}:
 *
 * | `EditValue` state    | Merge behaviour                         |
 * |----------------------|-----------------------------------------|
 * | Present, not voided  | Apply the contained value               |
 * | `null` / `undefined` | Leave the target field unchanged        |
 * | Present, voided      | Revert the target field to `null`       |
 *
 * Persisted JSON shape:
 * ```json
 * { "value": "Groceries", "isVoided": false }
 * ```
 */
export type EditValue<T> =
  | { readonly value: T; readonly isVoided: false }
  | { readonly value: null; readonly isVoided: true };

/**
 * Convenience factory: create an {@link EditValue} that carries a real value.
 *
 * @param value - The replacement value.
 */
export function editValue<T>(value: T): EditValue<T> {
  return { value, isVoided: false };
}

/**
 * Convenience factory: create a voided {@link EditValue}.
 *
 * The `value` field is set to `null` (matching the C# `default(T)` behaviour
 * for reference types).
 */
export function voidedEditValue<T>(): EditValue<T> {
  return { value: null, isVoided: true };
}

// ---------------------------------------------------------------------------
// EditedValues
// ---------------------------------------------------------------------------

/**
 * The set of field-level edits that can be applied to a transaction.
 *
 * Every field is nullable: a `null` field means "no change to that field".
 * A non-null field carries an {@link EditValue} whose `isVoided` flag
 * determines whether to apply or revert.
 *
 * Persisted JSON shape.
 */
export interface EditedValues {
  /** Override for the transaction reason. */
  transactionReason?: EditValue<number> | null;

  /** Override for the transaction date (ISO-8601 string). */
  transactionDate?: EditValue<string> | null;

  /** Override for the amount. */
  amount?: EditValue<number> | null;

  /** Override for the entity (merchant / payee) name. */
  entityName?: EditValue<string> | null;

  /** Override for the user-flagged state. */
  isFlagged?: EditValue<boolean> | null;

  /** Override for the free-text note. */
  note?: EditValue<string> | null;

  /** Override for the category path (array of path segments). */
  categoryPath?: EditValue<string[]> | null;

  /**
   * The user checked a card statement that doesn't add up and accepts its
   * difference. Set on one line of the statement; see {@link StatementCheck}.
   */
  statementCheck?: EditValue<StatementCheck> | null;

  /**
   * The user's own link, used instead of automatic matching; see
   * {@link ManualLink}. Only rules on exact records may set it.
   */
  link?: EditValue<ManualLink> | null;

  /** Add an adjustment so an order's details add up to this charge, whatever the gap. */
  adjustDetails?: EditValue<boolean> | null;

  /** This row and the similar one in another file are two real records: count both. */
  notDuplicate?: EditValue<boolean> | null;

  /** The user accepts this record as it is: leave it off the review lists. */
  reviewed?: EditValue<boolean> | null;
}

/**
 * A relationship chosen by the user: the charge an order was paid with, or
 * the other side of a transfer. `null` means "not linked to anything".
 */
export interface ManualLink {
  transactionId: string | null;
}

/**
 * Fields that change how records are matched to each other. Matching runs on
 * the parsed statements, so saving one of these rebuilds the history.
 */
export const MATCHING_FIELDS = ['link', 'adjustDetails'] as const;

/** True when a rule takes part in matching (see {@link MATCHING_FIELDS}). */
export function affectsMatching(edit: Pick<TransactionEditData, 'values'> | null): boolean {
  return MATCHING_FIELDS.some((field) => edit?.values?.[field] != null);
}

/**
 * A card statement difference the user has checked. It holds only while the
 * statement's difference is still `difference`; a new import that changes it
 * flags the statement again.
 */
export interface StatementCheck {
  /** The accepted difference: paid minus lines, in currency units. */
  difference: number;
  /** What the user found. */
  note: string;
}

/**
 * Merge `source` edits into `target` using the 3-way merge semantics from
 * the legacy C# `EditedValues.Merge` method.
 *
 * For each field in `source`:
 *
 * 1. **`source` field is non-null and not voided** -- apply the source value
 *    to `target`.
 * 2. **`source` field is `null` / `undefined`** -- leave the `target` field
 *    unchanged (no-op).
 * 3. **`source` field is non-null and voided** -- set the `target` field to
 *    `null` (revert to original imported value).
 *
 * @param target - The accumulated edits so far (mutated in place).
 * @param source - The new edits to merge in.
 * @returns The mutated `target` for convenience.
 */
export function mergeEditedValues(
  target: EditedValues,
  source: Readonly<EditedValues>,
): EditedValues {
  // Helper that implements the 3-way rule for a single field.
  function mergeField<K extends keyof EditedValues>(key: K): void {
    const srcField = source[key];
    if (srcField != null) {
      // srcField is present
      if (srcField.isVoided) {
        // Case 3: revert -- clear the field on the target
        target[key] = null;
      } else {
        // Case 1: apply the new value
        target[key] = srcField;
      }
    }
    // Case 2 (srcField is null/undefined): leave target[key] as-is
  }

  mergeField('transactionReason');
  mergeField('transactionDate');
  mergeField('amount');
  mergeField('entityName');
  mergeField('isFlagged');
  mergeField('note');
  mergeField('categoryPath');
  mergeField('statementCheck');
  mergeField('link');
  mergeField('adjustDetails');
  mergeField('notDuplicate');
  mergeField('reviewed');

  return target;
}

// ---------------------------------------------------------------------------
// TransactionEditData (the full persisted edit object)
// ---------------------------------------------------------------------------

/**
 * The full persisted representation of a transaction edit.
 *
 * Persisted JSON shape:
 * ```json
 * {
 *   "id": "base64-guid",
 *   "auditInfo": { ... },
 *   "scopeFilters": [ ... ],
 *   "values": { ... },
 *   "sourceId": "some-source"
 * }
 * ```
 */
export interface TransactionEditData {
  /** Unique identifier for this edit (base-64 encoded GUID in legacy). */
  readonly id: string;

  /** Audit trail for this edit. */
  readonly auditInfo: AuditInfo;

  /** One or more filters determining which transactions this edit targets. */
  readonly scopeFilters: readonly ScopeFilter[];

  /** The field-level changes to apply. May be `null` if the edit is empty. */
  readonly values: EditedValues | null;

  /**
   * Identifier of the source that produced this edit (e.g. the UI session
   * or import job that created it).
   */
  readonly sourceId: string;
}
