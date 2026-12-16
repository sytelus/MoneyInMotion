import {
  ScopeType,
  personKey,
  personLabel,
  transactionReasonTitleLookup,
  createScopeFilter,
  type EditedValues,
  type ScopeFilter,
  type TransactionEditData,
} from '@moneyinmotion/core';
import { formatCurrency, formatDate } from './utils.js';

/**
 * Every field a rule can set. `readOnly` fields are set elsewhere (a statement
 * check on the Review page, a link in the transaction details) and only shown
 * in the rule editor.
 */
export const ruleFields: Array<{ key: keyof EditedValues; label: string; readOnly?: true }> = [
  { key: 'categoryPath', label: 'Category' },
  { key: 'note', label: 'Note' },
  { key: 'isFlagged', label: 'Mark for review' },
  { key: 'entityName', label: 'Merchant / name' },
  { key: 'amount', label: 'Amount' },
  { key: 'transactionDate', label: 'Date' },
  { key: 'transactionReason', label: 'Transaction type' },
  { key: 'statementCheck', label: 'Card statement checked', readOnly: true },
  { key: 'link', label: 'Link', readOnly: true },
  { key: 'adjustDetails', label: 'Order details adjusted', readOnly: true },
  { key: 'notDuplicate', label: 'Not a duplicate', readOnly: true },
  { key: 'reviewed', label: 'Accepted as it is', readOnly: true },
];
export const scopeNames: Record<ScopeType, string> = {
  [ScopeType.None]: 'No transactions',
  [ScopeType.All]: 'All transactions',
  [ScopeType.TransactionId]: 'Specific transaction IDs',
  [ScopeType.EntityName]: 'Exact imported name',
  [ScopeType.EntityNameNormalized]: 'Normalized merchant name',
  [ScopeType.EntityNameAnyTokens]: 'Name contains any word',
  [ScopeType.EntityNameAllTokens]: 'Name contains all words',
  [ScopeType.AccountId]: 'Account',
  [ScopeType.TransactionReason]: 'Transaction type',
  [ScopeType.AmountRange]: 'Amount range',
  [ScopeType.Person]: 'Who: cardholder or buyer',
};
/** Conditions on single words of the name. */
export const isWordCondition = (type: ScopeType) =>
  type === ScopeType.EntityNameAllTokens || type === ScopeType.EntityNameAnyTokens;

/**
 * Values as a condition stores them. Names are matched word by word, so "shell
 * oil" typed on one line must become two words; as one it would match nothing.
 */
export function conditionValues(type: ScopeType, entered: readonly string[]): string[] {
  if (!isWordCondition(type)) return [...entered];
  const words = entered.join(' ').split(/\s+/).filter(Boolean);
  return words.length ? words : [''];
}

export function scopeLabel(scope: ScopeFilter): string {
  if (scope.type === ScopeType.TransactionId)
    return `${scope.parameters.length} specific transaction${scope.parameters.length === 1 ? '' : 's'}`;
  if (scope.type === ScopeType.AmountRange)
    return `${scope.parameters[2] === 'true' ? 'Outgoing' : 'Incoming'} amount ${scope.parameters[0]}–${scope.parameters[1]}`;
  const params = scope.parameters
    .map((p) =>
      scope.type === ScopeType.TransactionReason
        ? (transactionReasonTitleLookup[p] ?? p)
        : scope.type === ScopeType.Person
          ? personLabel(personKey(p) ?? p)
          : p,
    )
    .join(', ');
  return `${scopeNames[scope.type]}${params ? ': ' + params : ''}`;
}
export function ruleChangesLabel(values: EditedValues | null): string {
  return (
    ruleFields
      .filter((f) => values?.[f.key] != null)
      .map(({ key, label }) => {
        const field = values![key]!;
        if (field.isVoided) return `${label}: restore imported value`;
        let value = String(field.value);
        if (key === 'categoryPath') value = (field.value as string[]).join(' / ');
        if (key === 'isFlagged') value = field.value ? 'Yes' : 'No';
        if (key === 'amount') value = formatCurrency(field.value as number);
        if (key === 'transactionDate') value = formatDate(field.value as string);
        if (key === 'statementCheck') {
          const check = field.value as { difference: number; note: string };
          value = `${formatCurrency(check.difference)} difference accepted${check.note ? ` (${check.note})` : ''}`;
        }
        if (key === 'link')
          value = (field.value as { transactionId: string | null }).transactionId
            ? 'to the record you chose'
            : 'to nothing';
        if (key === 'adjustDetails' || key === 'notDuplicate' || key === 'reviewed')
          value = field.value ? 'Yes' : 'No';
        if (key === 'transactionReason')
          value = transactionReasonTitleLookup[String(field.value)] ?? value;
        if (value === '') return `${label}: clear value`;
        return `${label}: ${value}`;
      })
      .join(' · ') || 'No field changes'
  );
}
/** Recompute scope hashes and stamp the update when a rule is edited. */
export function editableRule(rule: TransactionEditData): TransactionEditData {
  return {
    ...rule,
    scopeFilters: rule.scopeFilters.map((s) =>
      createScopeFilter(
        s.type,
        [...s.parameters],
        s.referenceParameters ? [...s.referenceParameters] : null,
      ),
    ),
    auditInfo: { ...rule.auditInfo, updateDate: new Date().toISOString(), updatedBy: 'rules-ui' },
  };
}
