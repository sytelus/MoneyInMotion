/**
 * Recognize a statement by what is in it, for files whose name says nothing
 * useful ("export.csv.1", "Download.tsv"). A `.csv`, `.json`, or `.iif`
 * ending is always trusted, so this never changes how those files are read.
 *
 * @module
 */

import { ContentType } from './types.js';

/** Text of a statement: UTF-8, or the Windows encoding older bank exports use. */
export function decodeStatement(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

/** Formats people keep next to statements that no parser reads. */
const OTHER_FORMATS: Array<[pattern: RegExp, name: string]> = [
  [/^%PDF/, 'a PDF'],
  [/^PK[^\x20-\x7e]/, 'an Excel workbook or ZIP'],
  [/^(OFXHEADER|<\?OFX|<OFX)/i, 'an OFX, QFX, or QBO export'],
  [/^!(Type|Account|Option)\b/i, 'a QIF export'],
  [/^</, 'a web page or XML'],
];

/** The format of a statement's text; throws, saying what it is, when no parser reads it. */
export function detectContentType(text: string): ContentType {
  const start = text.trimStart().slice(0, 4096);
  const other = OTHER_FORMATS.find(([pattern]) => pattern.test(start));
  const advice = 'Export the statement as CSV, JSON, or IIF.';
  if (other) throw new Error(`This file is ${other[1]}, which can’t be read. ${advice}`);
  if (start.includes('\0')) throw new Error(`This file isn’t text. ${advice}`);
  if (/^!(TRNS|SPL|ACCNT|HDR)\b/i.test(start)) return ContentType.QuickBooksIif;
  if (/^[[{]/.test(start)) return ContentType.Json;
  // Rows of at least three cells; prose rarely has that on each of its first lines.
  const lines = start.split(/\r?\n/).filter((line) => line.trim());
  if (lines.length && /[,\t;].*[,\t;]/.test(lines[0]!)) return ContentType.Csv;
  throw new Error(`This file doesn’t look like a statement. ${advice}`);
}
