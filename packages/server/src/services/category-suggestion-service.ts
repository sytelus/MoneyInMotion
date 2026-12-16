/**
 * Category suggestions the user loaded from a file: merchant → category. They
 * are only proposals shown on the Review page; accepting one saves a rule.
 *
 * Stored in `Merged/CategorySuggestions.json`. Nothing has to be cleaned up by
 * hand: a merchant with no uncategorized record left is not returned, and a
 * rebuild drops it from the file.
 *
 * @module
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Transactions } from '@moneyinmotion/core';
import { z } from 'zod';
import type { ServerConfig } from '../config.js';
import { writeTextFileAtomically } from '../storage/atomic-file.js';
import { StoredDataError } from '../storage/stored-data-error.js';

const text = (max: number) => z.string().trim().min(1).max(max);
export const categorySuggestionsSchema = z
  .array(
    z
      .object({
        /** Normalized merchant name, as the Review page lists it. */
        merchant: text(500),
        path: z.array(text(200)).min(1).max(20),
        reason: z.string().trim().max(500).default(''),
      })
      .strict(),
  )
  .max(20_000);
export type LoadedSuggestion = z.infer<typeof categorySuggestionsSchema>[number];

const fileOf = (config: ServerConfig) => path.join(config.mergedDir, 'CategorySuggestions.json');

function read(config: ServerConfig): LoadedSuggestion[] {
  const file = fileOf(config);
  if (!fs.existsSync(file)) return [];
  try {
    return categorySuggestionsSchema.parse(JSON.parse(fs.readFileSync(file, 'utf8')));
  } catch (error) {
    throw new StoredDataError(
      `Cannot read ${file}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

function write(config: ServerConfig, suggestions: LoadedSuggestion[]): void {
  if (suggestions.length || fs.existsSync(fileOf(config)))
    writeTextFileAtomically(fileOf(config), JSON.stringify(suggestions, null, 1));
}

/** The suggestions whose merchant still has a record without a category. */
function stillUseful(suggestions: LoadedSuggestion[], transactions: Transactions) {
  const pending = new Set<string>();
  for (const tx of transactions.allParentChildTransactions)
    if (!tx.categoryPath.length && !tx.isReviewed)
      pending.add((tx.entityNameNormalized || tx.entityName).toLowerCase());
  return suggestions.filter(({ merchant }) => pending.has(merchant.toLowerCase()));
}

export function readCategorySuggestions(config: ServerConfig, transactions: Transactions) {
  return stillUseful(read(config), transactions);
}

/** Add suggestions, replacing earlier ones for the same merchants. */
export function addCategorySuggestions(
  config: ServerConfig,
  transactions: Transactions,
  added: LoadedSuggestion[],
): { added: number; unknown: number; total: number } {
  const useful = stillUseful(added, transactions);
  const merged = new Map(
    [...read(config), ...useful].map((item) => [item.merchant.toLowerCase(), item]),
  );
  write(config, [...merged.values()]);
  return { added: useful.length, unknown: added.length - useful.length, total: merged.size };
}

export function clearCategorySuggestions(config: ServerConfig): void {
  write(config, []);
}

/** Drop what is no longer needed; called after a rebuild. */
export function pruneCategorySuggestions(config: ServerConfig, transactions: Transactions): void {
  const saved = read(config);
  const useful = stillUseful(saved, transactions);
  if (useful.length < saved.length) write(config, useful);
}
