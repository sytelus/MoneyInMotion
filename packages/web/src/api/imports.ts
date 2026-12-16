/** Read-only import evidence and explicit reconnection of preserved account folders. */
import type { AccountConfig, AccountInfo } from '@moneyinmotion/core';
import {
  ApiError,
  type AccountSummary,
  type SnapshotBuildResponse,
  type StagedFileResult,
} from './client.js';

export interface UploadBatch {
  batchId: string;
  stagedAt: string;
  sourceFileCount: number;
  files: StagedFileResult[];
  /** An upload, or one file the user removed in the app. */
  source?: 'upload' | 'removal';
  /** Set while its statements are taken out of the account folders. */
  undoneAt?: string;
}
export interface UploadHistory {
  entries: UploadBatch[];
  total: number;
  totalRecorded: number;
  unreadableCount: number;
  page: number;
  pageSize: number;
}
export interface UploadHistoryFilters {
  page: number;
  search: string;
  status: 'all' | 'promoted' | 'duplicate' | 'rejected';
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as { error?: string };
    throw new ApiError(
      response.status,
      body.error ?? `The server could not finish this request (${response.status}).`,
      url,
    );
  }
  return response.json() as Promise<T>;
}

/** Kept under this name for the import screens; the same error as every API call. */
export { ApiError as ImportApiError };

export function getUploadHistory(filters: UploadHistoryFilters): Promise<UploadHistory> {
  return request(
    `/api/import/history?${new URLSearchParams({ ...filters, page: String(filters.page) })}`,
  );
}

export interface StatementChangeResult {
  batchId: string;
  /** Statements taken out or put back. */
  changed: string[];
  kept: Array<{ path: string; reason: string }>;
  rebuild: SnapshotBuildResponse;
}

/** A balance the bank stated in an OFX-type download next to the statements. */
export interface BankBalance {
  accountId: string;
  date: string;
  balance: number;
  file: string;
}

export function getBankBalances(): Promise<BankBalance[]> {
  return request('/api/import/balances');
}

/** A stored file of an unknown type, read to see what it holds. Dates and sums are of new rows. */
export interface SkippedFile {
  path: string;
  /** Why it can't be read, or null. */
  error: string | null;
  rows: number;
  newRows: number;
  /** Rows already imported that this file adds a cardholder, merchant, phone… to. */
  detailRows: number;
  from: string | null;
  to: string | null;
  charges: number;
  credits: number;
}

export function getSkippedFiles(): Promise<SkippedFile[]> {
  return request('/api/import/files/skipped');
}

/** Import a skipped file as it is, by adding its name to the account's file filters. */
export function includeSkippedFile(
  path: string,
): Promise<{ filter: string; rebuild: SnapshotBuildResponse }> {
  return request('/api/import/files/include', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path }),
  });
}

export type StatementChange =
  | { action: 'undo' | 'put-back'; batchId: string }
  /** `path` is below `Statements/`, as the explorer lists it. */
  | { action: 'remove'; path: string };

/** Take statements out of the account folders, or put them back, and rebuild. */
export function changeStatements(change: StatementChange): Promise<StatementChangeResult> {
  return change.action === 'remove'
    ? request('/api/import/files/remove', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: change.path }),
      })
    : request(`/api/import/history/${encodeURIComponent(change.batchId)}/${change.action}`, {
        method: 'POST',
      });
}

export interface DisconnectedAccountFolder {
  relativeDirectory: string;
  originalAccount: AccountInfo | null;
  identityStatus: 'known' | 'unknown' | 'ambiguous';
}

export function getDisconnectedFolders(): Promise<DisconnectedAccountFolder[]> {
  return request('/api/accounts/disconnected');
}

export interface StatementEntry {
  path: string;
  name: string;
  kind: 'folder' | 'file' | 'symlink';
  accountId: string | null;
  status:
    | 'eligible'
    | 'ignored'
    | 'unsupported'
    | 'unrecognized'
    | 'unconfigured'
    | 'configuration'
    | 'symlink'
    | 'unreadable';
  reason: string;
  sizeBytes: number | null;
  modifiedAt: string | null;
  fileCount: number;
  eligibleCount: number;
}
export interface StatementInventory {
  entries: StatementEntry[];
  truncated: boolean;
  unreadableFolders: number;
}
/** Current on-disk inventory, including files absent from the transaction snapshot. */
export function getStatementInventory(): Promise<StatementInventory> {
  return request('/api/import/files');
}

export function reconnectAccount(folder: string, config: AccountConfig): Promise<AccountSummary> {
  return request(`/api/accounts/${encodeURIComponent(folder)}/reconnect`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(config),
  });
}
