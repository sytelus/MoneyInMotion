/**
 * The CSV used to categorize merchants outside the app, in a spreadsheet or
 * with a helper: download the merchants, fill in the category column, load it
 * back. Columns are found by header, so extra ones are ignored.
 */
import type { LoadedSuggestion } from '../api/review.js';
import type { MerchantToCategorize } from './review-suggestions.js';

/** Split CSV text into rows of cells; quoted cells may hold commas, quotes, and line breaks. */
function csvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  const endRow = () => {
    row.push(cell);
    if (row.some((value) => value.trim())) rows.push(row);
    row = [];
    cell = '';
  };
  for (let index = 0; index < text.length; index++) {
    const char = text[index]!;
    if (quoted) {
      if (char !== '"') cell += char;
      else if (text[index + 1] === '"') {
        cell += '"';
        index++;
      } else quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === ',') {
      row.push(cell);
      cell = '';
    } else if (char === '\n') endRow();
    else if (char !== '\r') cell += char;
  }
  endRow();
  return rows;
}

const cell = (value: string | number) => {
  const text = String(value);
  // A leading quote keeps a spreadsheet from running a name as a formula.
  return `"${(/^[=+@-]/.test(text) && typeof value === 'string' ? `'${text}` : text).replaceAll('"', '""')}"`;
};

/** Merchants without a category, with any suggestion already filled in. */
export function merchantsCsv(merchants: readonly MerchantToCategorize[]): string {
  return [
    ['Merchant', 'Records', 'Spent', 'Category', 'Reason'],
    ...merchants.map((item) => [
      item.merchant,
      item.ids.length,
      Number(item.spending.toFixed(2)),
      item.suggestion?.path.join(' / ') ?? '',
      item.suggestion?.reason ?? '',
    ]),
  ]
    .map((row) => row.map(cell).join(','))
    .join('\r\n');
}

/** Read a filled-in list. Rows without a category are skipped. */
export function parseSuggestionFile(text: string): LoadedSuggestion[] {
  const [header, ...rows] = csvRows(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  const column = (name: string) =>
    (header ?? []).findIndex((title) => title.trim().toLowerCase() === name);
  const merchant = column('merchant');
  const category = column('category');
  const reason = column('reason');
  if (merchant < 0 || category < 0)
    throw new Error('The file needs a “Merchant” and a “Category” column in its first row.');
  const suggestions = rows.flatMap((row) => {
    const name = (row[merchant] ?? '').trim().replace(/^'(?=[=+@-])/, '');
    const path = (row[category] ?? '')
      .split('/')
      .map((part) => part.trim())
      .filter(Boolean);
    return name && path.length
      ? [{ merchant: name, path, reason: (reason < 0 ? '' : (row[reason] ?? '')).trim() }]
      : [];
  });
  if (!suggestions.length)
    throw new Error('No row in the file has both a merchant and a category.');
  return suggestions;
}
