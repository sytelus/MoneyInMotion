/**
 * Balances the bank itself reported: OFX, QFX, and QBO downloads state the
 * account's balance on a date. The app doesn't import transactions from these
 * files, but a balance is independent evidence that the imported ones are
 * complete. Files are only read.
 *
 * @module
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import type { ServerConfig } from '../config.js';
import { decodeStatement } from '../parsers/file-format/index.js';
import { discoverAccountConfigs } from '../storage/account-config-repository.js';
import { readStatementInventory } from './statement-inventory-service.js';

export interface BankBalance {
  accountId: string;
  /** YYYY-MM-DD */
  date: string;
  /** Negative when you owe it, as on a credit card. */
  balance: number;
  /** Path below `Statements/`. */
  file: string;
}

const BALANCE_FILES = new Set(['.ofx', '.qfx', '.qbo']);
const MAX_BYTES = 20 * 1024 * 1024;

/** The ledger balance in an OFX document (SGML or XML style), or null. */
export function ledgerBalance(text: string): { date: string; balance: number } | null {
  const block = /<LEDGERBAL>([\s\S]{0,400}?)(?:<\/LEDGERBAL>|<AVAILBAL>|<\/(?:CC)?STMTRS>|$)/i.exec(
    text,
  )?.[1];
  const value = (tag: string) =>
    new RegExp(`<${tag}>\\s*([^<\\r\\n]+)`, 'i').exec(block ?? '')?.[1]?.trim() ?? '';
  const amount = value('BALAMT').replace(/,/g, '');
  const day = /^(\d{4})(\d{2})(\d{2})/.exec(value('DTASOF'));
  if (!/^[-+]?\d+(\.\d+)?$/.test(amount) || !day) return null;
  return { date: `${day[1]}-${day[2]}-${day[3]}`, balance: Number(amount) };
}

/** Every balance in the statement folders, oldest first. A file that can't be read is skipped. */
export function readBankBalances(config: ServerConfig): BankBalance[] {
  const configured = new Set(
    discoverAccountConfigs(config.statementsDir).map((item) => item.config.accountInfo.id),
  );
  const balances: BankBalance[] = [];
  for (const entry of readStatementInventory(config).entries) {
    if (
      entry.kind !== 'file' ||
      !entry.accountId ||
      !configured.has(entry.accountId) ||
      !BALANCE_FILES.has(path.extname(entry.name).toLowerCase()) ||
      (entry.sizeBytes ?? Infinity) > MAX_BYTES
    )
      continue;
    try {
      const file = path.join(config.statementsDir, ...entry.path.split('/'));
      const found = ledgerBalance(decodeStatement(fs.readFileSync(file)));
      if (found) balances.push({ accountId: entry.accountId, ...found, file: entry.path });
    } catch {
      // Evidence only: a missing balance means one fewer check, not an error.
    }
  }
  return balances.sort((a, b) => a.date.localeCompare(b.date) || a.file.localeCompare(b.file));
}
