/**
 * American Express statement parser, ported from C# AmexParser.
 *
 * Amex has offered three CSV layouts, told apart row by row:
 *
 * - **Simple:** no header; date, "Reference: …", amount, description, other
 *   info. Charges are negative.
 * - **Detailed:** no header; 16 or 17 columns with the weekday after the date,
 *   cardmember, extended details, merchant and address. Charges are positive.
 * - **With a header** (current exports): "Date", "Description", "Amount", and
 *   optionally "Reference", "Category", "Card Member"… Charges are positive.
 *
 * All become the same named columns, so a purchase reads the same whichever
 * export it came from. Phone, category, and reference number are taken from
 * the "other info" and "amex reference" columns.
 *
 * @module
 */

import Papa from 'papaparse';
import { cleanMerchantName, type ForeignAmount, type ImportedValues } from '@moneyinmotion/core';
import type { ParsedRow } from '../file-format/types.js';
import { StatementParserBase } from './statement-parser-base.js';

/** Fixed Amex column layout (no header row in the CSV). */
const AMEX_COLUMNS = ['transaction date', 'amex reference', 'amount', 'description', 'other info'];

/** Columns of the detailed layout: from the start, and (negative) from the end. */
const DETAILED_WIDTHS = [16, 17];
const DETAILED_COLUMNS: Array<[name: string, index: number]> = [
  ['card member', 3],
  ['account number', 4],
  ['extended details', -7],
  ['merchant', -6],
  ['merchant address', -5],
  ['merchant region', -4],
];

/** Headers of current exports whose meaning matches a simple column. */
const HEADER_NAMES: Record<string, string> = {
  date: 'transaction date',
  reference: 'amex reference',
  'account #': 'account number',
};

/** Keep the lines of a multi-line cell, without Amex's padding. */
const detailText = (value: string) =>
  value
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join('\n');

/** "12.34" (a charge in the detailed layouts) → "-12.34", and the reverse. */
const negated = (amount: string) =>
  amount.trim().startsWith('-') ? amount.trim().slice(1) : `-${amount.trim()}`;
/** `'320140160072036507'` → `Reference: 320140160072036507`, as in the simple layout. */
const referenceText = (value: string) => `Reference: ${value.trim().replace(/^'|'$/g, '')}`;

/** The date and weekday, amount, and reference must be where the layout has them. */
const isDetailedRow = (columns: readonly string[]) =>
  DETAILED_WIDTHS.includes(columns.length) &&
  /^\d{2}\/\d{2}\/\d{4}\s+[a-z]{3}$/i.test(columns[0]!.trim()) &&
  /^-?[\d,]+\.\d{2}$/.test(columns[7]!.trim()) &&
  /^'?\w{8,}'?$/.test(columns.at(-3)!.trim());

function detailedRow(columns: readonly string[]): ParsedRow {
  const row: ParsedRow = {
    'transaction date': columns[0]!.trim().split(/\s+/)[0]!,
    'amex reference': referenceText(columns.at(-3)!),
    amount: negated(columns[7]!),
    description: columns[2]!,
  };
  for (const [name, index] of DETAILED_COLUMNS) {
    const value = detailText(columns.at(index)!);
    if (value) row[name] = value;
  }
  return row;
}

function headerRow(header: readonly string[], columns: readonly string[]): ParsedRow {
  const row: ParsedRow = {};
  header.forEach((title, index) => {
    const name = HEADER_NAMES[title] ?? title;
    const value = columns[index] ?? '';
    if (name === 'amount') row[name] = negated(value);
    else if (name === 'amex reference') row[name] = referenceText(value);
    else if (value.trim()) row[name] = detailText(value);
  });
  return row;
}

/** "Foreign Spend Amount: 5,794.00 Indian Rupees", sometimes with fees after it. */
function foreignAmountIn(details: string | undefined): ForeignAmount | null {
  const match =
    /Foreign Spend Amount:\s*([\d,]+(?:\.\d+)?)\s+(\p{L}[\p{L} .]*?)(?=\s*(?:Commission|Currency|$))/imu.exec(
      details ?? '',
    );
  const amount = Number(match?.[1]?.replace(/,/g, ''));
  return match && amount > 0 ? { amount, currency: match[2]!.trim() } : null;
}

/** A phone number standing on its own line of the details. */
const phoneIn = (details: string | undefined) =>
  details?.split('\n').find((line) => /^\(?\d{3}\)?[-. ]\d{3}[-. ]\d{4}$/.test(line)) ?? null;

export class AmexParser extends StatementParserBase {
  private parsedRows: ParsedRow[];

  constructor(content: string) {
    super();
    this.parsedRows = this.parseAmexCsv(content);
  }

  /**
   * Turn each row of any of the layouts into the simple layout's columns.
   */
  private parseAmexCsv(content: string): ParsedRow[] {
    if (content.trim().length === 0) return [];

    const parsed = Papa.parse<string[]>(content, {
      header: false,
      skipEmptyLines: true,
    });

    if (parsed.errors.length > 0) {
      const error = parsed.errors[0]!;
      throw new Error(
        `Amex CSV parsing failed${error.row == null ? '' : ` on row ${error.row + 1}`}: ${error.message}`,
      );
    }

    const results: ParsedRow[] = [];
    const titles = (parsed.data[0] ?? []).map((title) =>
      title
        .replace(/^\uFEFF/, '')
        .trim()
        .toLowerCase(),
    );
    const header =
      titles[0] === 'date' && titles.includes('description') && titles.includes('amount')
        ? titles
        : null;

    for (const columns of parsed.data) {
      if (columns.length === 0 || (columns.length === 1 && columns[0]!.trim() === '')) {
        continue;
      }
      if (header) {
        if (columns !== parsed.data[0]) results.push(headerRow(header, columns));
        continue;
      }
      if (isDetailedRow(columns)) {
        results.push(detailedRow(columns));
        continue;
      }
      if (columns.length < 4 || columns.length > AMEX_COLUMNS.length) {
        throw new Error(
          `Amex CSV row must contain four or five fields, or the ${DETAILED_WIDTHS.join(' or ')} of a detailed export, but contains ${columns.length}.`,
        );
      }

      const row: ParsedRow = {};
      for (let i = 0; i < AMEX_COLUMNS.length && i < columns.length; i++) {
        row[AMEX_COLUMNS[i]!] = columns[i]!;
      }
      results.push(row);
    }

    return results;
  }

  protected getTransactionProperties(): ParsedRow[] {
    return this.parsedRows;
  }

  protected override setCalculatedAttributes(importedValues: ImportedValues): void {
    super.setCalculatedAttributes(importedValues);

    const otherInfo = importedValues.providerAttributes?.['other info'] ?? null;
    const { phoneNumber, categoryName } = extractOtherInfo(otherInfo);

    const attributes = importedValues.providerAttributes ?? {};
    importedValues.phoneNumber = phoneNumber ?? phoneIn(attributes['extended details']);
    importedValues.providerCategoryName =
      categoryName ?? importedValues.providerCategoryName ?? null;
    importedValues.foreign = foreignAmountIn(attributes['extended details']);
    importedValues.merchantName = cleanMerchantName(
      attributes['merchant'],
      importedValues.entityName,
    );
    importedValues.address = null; // ExtractAddress returns null in C#
    importedValues.instituteReference = extractReferenceNumber(
      importedValues.providerAttributes?.['amex reference'] ?? null,
    );
  }
}

/**
 * Extract phone number and category name from the "other info" column.
 * The field contains two-space separated parts. If the second part contains
 * letters it is a category; if it contains digits/dashes it is a phone number.
 */
function extractOtherInfo(columnValue: string | null): {
  phoneNumber: string | null;
  categoryName: string | null;
} {
  let phoneNumber: string | null = null;
  let categoryName: string | null = null;

  if (columnValue != null) {
    const parts = columnValue.split(/\s{2,}/).filter((s) => s.trim().length > 0);

    if (parts.length === 2) {
      const secondPart = parts[1]!;
      if (/[a-zA-Z]/.test(secondPart)) {
        categoryName = secondPart;
      } else if (/[\d-]/.test(secondPart)) {
        phoneNumber = secondPart;
      }
    }
  }

  return { phoneNumber, categoryName };
}

/**
 * Extract the reference number from the "amex reference" column.
 * Expected format: "Reference: XXXXXXX"
 */
function extractReferenceNumber(columnValue: string | null): string | null {
  if (columnValue != null) {
    const parts = columnValue.split('Reference: ');
    if (parts.length === 2) {
      return parts[1]!;
    }
  }
  return null;
}
