/**
 * Some statements name the merchant separately from the statement text
 * ("WALGREENS 06357" next to "WALGREENS #6357 0000ISSAQUAH WA"). That name is
 * usually cleaner, but sometimes it is a billing company or a city, so it is
 * used only when it starts like the statement text does.
 *
 * @module
 */

import { normalize } from './entity-name-normalizer.js';

const COMPANY_SUFFIX = /[\s,]+(inc|llc|ltd|corp|co|pllc)\.?$/i;
const words = (text: string) =>
  text
    .toLowerCase()
    .replace(/['’`]/g, '')
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);

/**
 * The name to show for a record, or null to keep the statement text: the two
 * must share their first word, and the merchant's name must be plain words.
 */
export function cleanMerchantName(
  merchant: string | null | undefined,
  statementText: string,
): string | null {
  const name = (merchant ?? '').trim().replace(COMPANY_SUFFIX, '');
  const [first] = words(name);
  if (!first || first.length < 3 || first !== words(statementText)[0]) return null;
  // Digits run into a word ("SHOP.COM8005550100") come from a phone number.
  if (/\p{L}\d{4,}/u.test(name)) return null;
  const plain = name.replace(/\s+#?\d+$/, '').trim();
  return plain ? normalize(plain) : null;
}
