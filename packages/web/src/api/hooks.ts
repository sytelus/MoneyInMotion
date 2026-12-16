/**
 * React Query hooks for the MoneyInMotion API.
 *
 * Each hook wraps one of the API client functions with either `useQuery`
 * (for reads) or `useMutation` (for writes), providing automatic caching,
 * refetching, and loading/error state management.
 *
 * @module
 */

import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  fetchTransactions,
  getAccounts,
  getConfig,
  manageRules,
  rebuildSnapshot,
  uploadStatementFolder,
} from './client.js';
import type { FolderUploadItem, RuleChange } from './client.js';
import {
  changeStatements,
  getBankBalances,
  getSkippedFiles,
  getStatementInventory,
  includeSkippedFile,
} from './imports.js';

/** Query key constants for cache management. */
export const queryKeys = {
  transactions: ['transactions'] as const,
  accounts: ['accounts'] as const,
  config: ['config'] as const,
  statementInventory: ['statement-inventory'] as const,
  /** Under the inventory's key, so every refresh of the files refreshes this too. */
  skippedFiles: ['statement-inventory', 'skipped'] as const,
  bankBalances: ['statement-inventory', 'balances'] as const,
} as const;

/**
 * Fetch all transactions. Automatically caches and re-fetches as needed.
 */
export function useTransactions() {
  return useQuery({
    queryKey: queryKeys.transactions,
    queryFn: fetchTransactions,
  });
}

/**
 * Fetch all configured accounts.
 */
export function useAccounts() {
  return useQuery({
    queryKey: queryKeys.accounts,
    queryFn: getAccounts,
  });
}

/** Files in the statement folders and whether a rebuild reads each one (metadata only). */
export function useStatementInventory() {
  return useQuery({ queryKey: queryKeys.statementInventory, queryFn: getStatementInventory });
}

/** Fetch the saved and active app configuration. */
export function useConfig() {
  return useQuery({ queryKey: queryKeys.config, queryFn: getConfig });
}

/**
 * Save rule changes (add, replace, or delete with `next: null`) without a
 * preview, then refresh transactions.
 */
export function useManageRules() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (changes: RuleChange[]) => manageRules(changes, false),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.transactions }),
  });
}

/**
 * Rebuild the snapshot from server-side statements, then refresh transactions
 * and account statistics.
 */
export function useRebuildSnapshot() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: rebuildSnapshot,
    onSuccess: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.transactions }),
        queryClient.invalidateQueries({ queryKey: queryKeys.accounts }),
        queryClient.invalidateQueries({ queryKey: queryKeys.statementInventory }),
      ]),
  });
}

/** Balances the bank stated, to check the history against. */
export function useBankBalances() {
  return useQuery({ queryKey: queryKeys.bankBalances, queryFn: getBankBalances });
}

/** Stored files that rebuilds skip, and what each would add. */
export function useSkippedFiles() {
  return useQuery({ queryKey: queryKeys.skippedFiles, queryFn: getSkippedFiles });
}

/** Import a skipped file, then refresh everything that depends on the statements. */
export function useIncludeSkippedFile() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: includeSkippedFile,
    onSuccess: () => queryClient.invalidateQueries(),
  });
}

/** Take statements out or put them back, then refresh everything that depends on them. */
export function useChangeStatements() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: changeStatements,
    onSettled: () => queryClient.invalidateQueries(),
  });
}

/**
 * Upload a browser-selected statement folder. The server performs staging,
 * content deduplication, rebuild, edit replay, and persistence as one flow.
 */
export function useUploadStatementFolder() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (items: FolderUploadItem[]) => uploadStatementFolder(items),
    onSuccess: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.transactions }),
        queryClient.invalidateQueries({ queryKey: queryKeys.accounts }),
        queryClient.invalidateQueries({ queryKey: queryKeys.statementInventory }),
      ]),
  });
}
