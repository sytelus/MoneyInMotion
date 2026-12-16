/**
 * Who a record belongs to, from the name a statement prints for a cardholder
 * or buyer. Institutions write the same person differently ("JANE B CLARK",
 * "Jane Clark"), so a person is identified by first and last name.
 *
 * @module
 */

const SUFFIXES = new Set(['jr', 'sr', 'ii', 'iii', 'iv']);

/** A buyer field can hold a product or a store instead of a person. */
const NOT_A_PERSON = /\b(gift|cards?|store|shop|order)\b/i;

/** "JO ANN B. CLARK" → "jo clark"; null for an account number or a single word. */
export function personKey(name: string | null | undefined): string | null {
  if (!name || NOT_A_PERSON.test(name)) return null;
  const words = name
    .toLowerCase()
    .split(/[\s,.]+/)
    .filter((word) => /^\p{L}[\p{L}'’-]*$/u.test(word) && !SUFFIXES.has(word));
  return words.length < 2 ? null : `${words[0]} ${words.at(-1)}`;
}

/** "jo clark" → "Jo Clark". */
export function personLabel(key: string): string {
  return key.replace(/(^|[\s'’-])\p{L}/gu, (letter) => letter.toUpperCase());
}
