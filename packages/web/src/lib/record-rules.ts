/**
 * Rule changes behind the one-click decisions (links, "not a duplicate",
 * "leave as it is", quick categories). They keep the rule list short: a
 * decision that matches an existing quick rule is added to it instead of
 * creating another, and undoing one takes the record out again, deleting the
 * rule when nothing is left.
 */
import {
  ScopeType,
  createAuditInfo,
  createScopeFilter,
  createUUID,
  type EditedValues,
  type TransactionEditData,
  type Transactions,
} from '@moneyinmotion/core';
import type { RuleChange } from '../api/client.js';

/** Marks rules made by the one-click decisions; only these are extended. */
export const QUICK_RULE_SOURCE = 'review';
/** The server's limit of values in one rule condition. */
const MAX_PARAMETERS = 1000;

type QuickScope = ScopeType.TransactionId | ScopeType.EntityNameNormalized;

const setFields = (values: EditedValues | null) =>
  Object.entries(values ?? {}).filter(([, value]) => value != null);

/** The rule with other names or IDs in its first condition. */
function withParameters(rule: TransactionEditData, parameters: string[]): TransactionEditData {
  return {
    ...rule,
    scopeFilters: [
      createScopeFilter(rule.scopeFilters[0]!.type, parameters),
      ...rule.scopeFilters.slice(1),
    ],
    auditInfo: {
      ...rule.auditInfo,
      updateDate: new Date().toISOString(),
      updatedBy: QUICK_RULE_SOURCE,
    },
  };
}

/**
 * Give `values` to records (by ID) or merchants (by normalized name), reusing a
 * matching rule. With `person`, only that person's records match.
 */
export function addQuickRule(
  transactions: Transactions,
  scope: QuickScope,
  parameters: readonly string[],
  values: EditedValues,
  person: string | null = null,
): RuleChange[] {
  const extra = person ? [createScopeFilter(ScopeType.Person, [person])] : [];
  let remaining = [...new Set(parameters)];
  const signature = JSON.stringify(setFields(values));
  const changes: RuleChange[] = [];
  for (const rule of transactions.getClonedEdits()) {
    if (!remaining.length) break;
    const filter = rule.scopeFilters[0];
    if (
      rule.sourceId !== QUICK_RULE_SOURCE ||
      rule.scopeFilters.length !== 1 + extra.length ||
      filter!.type !== scope ||
      rule.scopeFilters[1]?.contentHash !== extra[0]?.contentHash ||
      JSON.stringify(setFields(rule.values)) !== signature
    )
      continue;
    const room = MAX_PARAMETERS - filter!.parameters.length;
    const added = remaining.filter((value) => !filter!.parameters.includes(value)).slice(0, room);
    remaining = remaining.filter(
      (value) => !added.includes(value) && !filter!.parameters.includes(value),
    );
    if (added.length)
      changes.push({
        previous: rule,
        next: withParameters(rule, [...filter!.parameters, ...added]),
      });
  }
  for (let start = 0; start < remaining.length; start += MAX_PARAMETERS) {
    changes.push({
      previous: null,
      next: {
        id: createUUID(),
        auditInfo: createAuditInfo(QUICK_RULE_SOURCE),
        scopeFilters: [
          createScopeFilter(scope, remaining.slice(start, start + MAX_PARAMETERS)),
          ...extra,
        ],
        values,
        sourceId: QUICK_RULE_SOURCE,
      },
    });
  }
  return changes;
}

/** Undo `field` on one record: drop it from every exact-record rule that sets it. */
export function clearRecordField(
  transactions: Transactions,
  id: string,
  field: keyof EditedValues,
): RuleChange[] {
  const changes: RuleChange[] = [];
  for (const rule of transactions.getClonedEdits()) {
    const filter = rule.scopeFilters[0];
    if (
      rule.values?.[field] == null ||
      rule.scopeFilters.length !== 1 ||
      filter!.type !== ScopeType.TransactionId ||
      !filter!.parameters.includes(id)
    )
      continue;
    const others = filter!.parameters.filter((value) => value !== id);
    if (setFields(rule.values).length > 1) {
      // The rule also changes other fields. Only one record: drop just this field.
      if (others.length) continue;
      const { [field]: _removed, ...values } = rule.values;
      changes.push({ previous: rule, next: { ...rule, values } });
    } else
      changes.push({ previous: rule, next: others.length ? withParameters(rule, others) : null });
  }
  return changes;
}

/** Replace `field` on one record, dropping the earlier rules that set it. */
export function setRecordField(
  transactions: Transactions,
  id: string,
  values: EditedValues,
): RuleChange[] {
  const field = setFields(values)[0]![0] as keyof EditedValues;
  const cleared = clearRecordField(transactions, id, field);
  const added = addQuickRule(transactions, ScopeType.TransactionId, [id], values);
  // A rule may appear once per request, and one that already says this stays.
  const wanted = JSON.stringify(setFields(values));
  const touched = new Set(added.flatMap((change) => change.previous?.id ?? []));
  return [
    ...cleared.filter(
      ({ previous }) =>
        !touched.has(previous!.id) && JSON.stringify(setFields(previous!.values)) !== wanted,
    ),
    ...added,
  ];
}
