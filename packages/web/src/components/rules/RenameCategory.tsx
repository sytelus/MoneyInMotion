import { useMemo, useState } from 'react';
import type { Transactions } from '@moneyinmotion/core';
import type { RuleChange } from '../../api/client.js';
import {
  categoryNames,
  renameChanges,
  renamedPath,
  type CategoryRename,
} from '../../lib/category-rename.js';
import { countLabel } from '../../lib/utils.js';
import { parseCategoryPath } from '../editing/QuickCategoryDialog.js';
import { Button } from '../ui/button.js';
import { Dialog, DialogContent, DialogFooter } from '../ui/dialog.js';
import { Input } from '../ui/input.js';
import { Select } from '../ui/select.js';

/** The server takes this many rule changes at once. */
const MAX_CHANGES = 1000;

/** Choose a category, or a name used in several, and what to call it instead. */
export function RenameCategory({
  transactions,
  onClose,
  onPreview,
}: {
  transactions: Transactions;
  onClose: () => void;
  onPreview: (changes: RuleChange[], rename: CategoryRename) => void;
}) {
  const { categories, names } = useMemo(() => categoryNames(transactions), [transactions]);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const byName = from.startsWith('name:');
  const oldName = from.slice(from.indexOf(':') + 1);
  const target = byName ? to.trim() : parseCategoryPath(to).join(' / ');
  const rename: CategoryRename | null =
    !from || !target
      ? null
      : byName
        ? { kind: 'name', from: oldName, to: target }
        : { kind: 'category', from: oldName.split(' / '), to: target.split(' / ') };
  const changes = useMemo(
    () => (rename ? renameChanges(transactions, rename) : []),
    // The rename object is rebuilt on each render; its parts are what matter.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [transactions, from, target],
  );
  const known = new Set(categories.map(({ path }) => path.join(' / ').toLowerCase()));
  const merges = rename
    ? [
        ...new Set(
          categories
            .map(({ path }) => [path.join(' / '), renamedPath(path, rename).join(' / ')] as const)
            .filter(([before, after]) => before !== after && known.has(after.toLowerCase()))
            .filter(([before, after]) => before.toLowerCase() !== after.toLowerCase())
            .map(([, after]) => after),
        ),
      ]
    : [];
  const problem = byName && to.includes('/') ? 'A single name can’t contain “/”.' : '';

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        title="Rename a category"
        description="Changes the name in every rule that uses it. Each rule keeps its conditions and its place in the order."
      >
        <div className="space-y-4">
          <label className="block text-sm font-medium">
            What to rename
            <Select
              className="mt-1"
              value={from}
              placeholder="Choose a category or a name"
              options={[
                ...names.map((item) => ({
                  value: `name:${item.name}`,
                  label: `“${item.name}” in ${countLabel(item.categories, 'category', 'categories')}`,
                })),
                ...categories.map(({ path, rules }) => ({
                  value: `category:${path.join(' / ')}`,
                  label: `${path.join(' / ')} (${countLabel(rules, 'rule')})`,
                })),
              ]}
              onChange={(event) => {
                const value = event.target.value;
                setFrom(value);
                setTo(value.slice(value.indexOf(':') + 1));
              }}
            />
          </label>
          <label className="block text-sm font-medium">
            New name
            <Input
              className="mt-1"
              value={to}
              disabled={!from}
              placeholder={byName ? 'Roberta' : 'Food / Dining'}
              onChange={(event) => setTo(event.target.value)}
            />
          </label>
          <p role="status" className="text-sm text-muted-foreground">
            {problem ||
              (rename && changes.length > 0
                ? `${countLabel(changes.length, 'rule')} will change.`
                : 'Categories that come from a statement, not from your rules, can’t be renamed here.')}
          </p>
          {!problem && merges.length > 0 && (
            <p className="text-sm">
              You already use {merges.join(', ')}. The two become one category, and renaming it back
              won’t separate them.
            </p>
          )}
          {changes.length > MAX_CHANGES && (
            <p role="alert" className="text-sm text-destructive">
              That is more than {MAX_CHANGES.toLocaleString()} rules. Rename one category at a time.
            </p>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={!rename || !changes.length || !!problem || changes.length > MAX_CHANGES}
            onClick={() => rename && onPreview(changes, rename)}
          >
            Preview changes
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
