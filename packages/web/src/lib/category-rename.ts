/**
 * Rename a category everywhere: in every rule that sets it, keeping each
 * rule's conditions, ID, and place in the order, and in loaded suggestions.
 * Renaming to a category that exists merges the two.
 */
import { editValue, type Transactions } from '@moneyinmotion/core';
import type { RuleChange } from '../api/client.js';

export type CategoryRename =
  /** A category and everything under it: "Food / Eating Out" → "Dining". */
  | { kind: 'category'; from: string[]; to: string[] }
  /** One name wherever it appears: "Mum" in "Clothing / Mum" and "Medical / Mum". */
  | { kind: 'name'; from: string; to: string };

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** The renamed path, or the same array when the rename doesn't apply to it. */
export function renamedPath(path: readonly string[], rename: CategoryRename): readonly string[] {
  if (rename.kind === 'name')
    return path.some((name) => same(name, rename.from))
      ? path.map((name) => (same(name, rename.from) ? rename.to : name))
      : path;
  const applies =
    rename.from.length <= path.length && rename.from.every((name, i) => same(name, path[i]!));
  return applies ? [...rename.to, ...path.slice(rename.from.length)] : path;
}

export function renameChanges(transactions: Transactions, rename: CategoryRename): RuleChange[] {
  return [...transactions.getClonedEdits()].flatMap((rule) => {
    const field = rule.values?.categoryPath;
    if (!field || field.isVoided) return [];
    const path = renamedPath(field.value, rename);
    if (path.join('\u0001') === field.value.join('\u0001')) return [];
    return [
      {
        previous: rule,
        next: {
          ...rule,
          values: { ...rule.values, categoryPath: editValue([...path]) },
          auditInfo: {
            ...rule.auditInfo,
            updateDate: new Date().toISOString(),
            updatedBy: 'web-ui',
          },
        },
      },
    ];
  });
}

export interface CategoryNames {
  /** Full categories set by your rules, A–Z, with the rules that set each. */
  categories: Array<{ path: string[]; rules: number }>;
  /** Names used under more than one category, with how many use them. */
  names: Array<{ name: string; categories: number }>;
}

export function categoryNames(transactions: Transactions): CategoryNames {
  const categories = new Map<string, { path: string[]; rules: number }>();
  for (const rule of transactions.getClonedEdits()) {
    const path = rule.values?.categoryPath?.value;
    if (!path?.length) continue;
    const key = path.join(' / ').toLowerCase();
    const known = categories.get(key);
    if (known) known.rules++;
    else categories.set(key, { path, rules: 1 });
  }
  const names = new Map<string, { name: string; parents: Set<string> }>();
  for (const { path } of categories.values())
    path.forEach((name, depth) => {
      if (!depth) return;
      const entry = names.get(name.toLowerCase()) ?? { name, parents: new Set<string>() };
      entry.parents.add(path.slice(0, depth).join(' / ').toLowerCase());
      names.set(name.toLowerCase(), entry);
    });
  return {
    categories: [...categories.values()].sort((a, b) =>
      a.path.join(' / ').localeCompare(b.path.join(' / ')),
    ),
    names: [...names.values()]
      .filter((entry) => entry.parents.size > 1)
      .map((entry) => ({ name: entry.name, categories: entry.parents.size }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  };
}
