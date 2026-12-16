import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ScopeType, editValue, personLabel, type Transactions } from '@moneyinmotion/core';
import { useLoadedSuggestions } from '../../api/review.js';
import { addQuickRule } from '../../lib/record-rules.js';
import {
  acceptAsIs,
  categorizeChanges,
  merchantsToCategorize,
  type MerchantToCategorize,
} from '../../lib/review-suggestions.js';
import { transactionsHref } from '../../lib/transaction-navigation.js';
import { countLabel, formatCurrency } from '../../lib/utils.js';
import { parseCategoryPath } from '../editing/QuickCategoryDialog.js';
import { ReportPanel } from '../reports/ReportPanel.js';
import { Button } from '../ui/button.js';
import { Input } from '../ui/input.js';
import { Pagination } from '../ui/pagination.js';
import { SuggestionFile } from './SuggestionFile.js';
import type { ReviewActions } from './useReviewActions.js';

const PAGE_SIZE = 25;
const rowLabel = (item: MerchantToCategorize) =>
  item.person ? `${item.merchant}, ${personLabel(item.person)}` : item.merchant;

/** Categorize a page of merchants at a time, starting from the suggested categories. */
export function CategoryReview({
  transactions,
  actions,
}: {
  transactions: Transactions;
  actions: ReviewActions;
}) {
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(0);
  /** What the user typed or unticked, by merchant; everything else follows the suggestion. */
  const [edits, setEdits] = useState<Record<string, { text?: string; checked?: boolean }>>({});
  const loaded = useLoadedSuggestions().data;
  const merchants = useMemo(
    () => merchantsToCategorize(transactions, loaded),
    [transactions, loaded],
  );
  const categories = useMemo(
    () =>
      [
        ...new Set(
          [...transactions.allParentChildTransactions]
            .filter((tx) => tx.categoryPath.length)
            .map((tx) => tx.categoryPath.join(' / ')),
        ),
      ].sort(),
    [transactions],
  );
  if (!merchants.length) return null;

  const found = merchants.filter((item) =>
    item.merchant.toLowerCase().includes(search.trim().toLowerCase()),
  );
  const current = Math.min(page, Math.max(0, Math.ceil(found.length / PAGE_SIZE) - 1));
  const shown = found.slice(current * PAGE_SIZE, (current + 1) * PAGE_SIZE).map((item) => {
    const edit = edits[item.key] ?? {};
    const text = edit.text ?? item.suggestion?.path.join(' / ') ?? '';
    return { item, text, checked: edit.checked ?? text.trim() !== '' };
  });
  const chosen = shown.filter((row) => row.checked && parseCategoryPath(row.text).length > 0);
  const suggested = merchants.filter((item) => item.suggestion).length;
  const update = (merchant: string, change: { text?: string; checked?: boolean }) =>
    setEdits((previous) => ({
      ...previous,
      [merchant]: { ...previous[merchant], ...change },
    }));
  const leave = (item: MerchantToCategorize) =>
    actions.apply(
      item.mixed || item.person
        ? acceptAsIs(transactions, item.ids)
        : addQuickRule(transactions, ScopeType.EntityNameNormalized, [item.merchant], {
            reviewed: editValue(true),
          }),
      `${item.merchant} stays uncategorized.`,
    );

  return (
    <ReportPanel
      title="Merchants without a category"
      description={`${countLabel(merchants.length, 'merchant')}, ${suggested.toLocaleString()} with a suggestion. Suggestions come first, then the largest amounts. Saving covers each merchant’s future imports too.`}
      action={
        <Input
          aria-label="Find a merchant"
          className="w-56"
          placeholder="Find a merchant…"
          value={search}
          onChange={(event) => {
            setSearch(event.target.value);
            setPage(0);
          }}
        />
      }
    >
      <SuggestionFile merchants={merchants} loadedCount={loaded?.length ?? 0} />
      <datalist id="review-categories">
        {categories.map((category) => (
          <option key={category} value={category} />
        ))}
      </datalist>
      <div className="overflow-x-auto">
        <table className="data-table" aria-label="Merchants without a category">
          <thead>
            <tr>
              <th>
                <span className="sr-only">Include</span>
              </th>
              <th>Merchant</th>
              <th className="text-right">Spent</th>
              <th>Category</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {shown.map(({ item, text, checked }) => (
              <tr key={item.key}>
                <td>
                  <input
                    type="checkbox"
                    aria-label={`Include ${rowLabel(item)}`}
                    checked={checked}
                    onChange={(event) => update(item.key, { checked: event.target.checked })}
                  />
                </td>
                <td>
                  <Link
                    className="font-medium text-primary underline underline-offset-2"
                    to={transactionsHref({ ids: item.ids.slice(0, 50), view: 'list' })}
                  >
                    {item.merchant}
                  </Link>
                  <span className="block text-xs text-muted-foreground">
                    {countLabel(item.ids.length, 'record')}
                    {item.mixed && ' without a category; the others keep theirs'}
                    {item.person && ` of ${personLabel(item.person)}`}
                  </span>
                </td>
                <td className="text-right tabular-nums">{formatCurrency(item.spending)}</td>
                <td className="min-w-64">
                  <Input
                    aria-label={`Category for ${rowLabel(item)}`}
                    list="review-categories"
                    placeholder="Type or pick a category"
                    value={text}
                    onChange={(event) =>
                      update(item.key, {
                        text: event.target.value,
                        checked: event.target.value.trim() !== '',
                      })
                    }
                  />
                  {item.suggestion && (
                    <span className="mt-1 block text-xs text-muted-foreground">
                      Suggested{item.suggestion.reason && `: ${item.suggestion.reason}`}
                    </span>
                  )}
                </td>
                <td>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={actions.pending}
                    aria-label={`Leave ${rowLabel(item)} uncategorized`}
                    onClick={() => leave(item)}
                  >
                    Leave
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <Button
          disabled={!chosen.length || actions.pending}
          onClick={() =>
            actions.apply(
              categorizeChanges(
                transactions,
                chosen.map(({ item, text }) => ({
                  merchant: item,
                  path: parseCategoryPath(text),
                })),
              ),
              `${countLabel(chosen.length, 'merchant')} categorized.`,
            )
          }
        >
          Categorize {countLabel(chosen.length, 'merchant')}
        </Button>
        <span className="text-xs text-muted-foreground">
          Only the ticked merchants on this page. Change any category first, or untick it.
        </span>
      </div>
      <Pagination
        page={current}
        pageSize={PAGE_SIZE}
        total={found.length}
        noun="merchants"
        onChange={setPage}
      />
    </ReportPanel>
  );
}
