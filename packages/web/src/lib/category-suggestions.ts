/**
 * Suggest categories for merchants that have none, from fixed rules only: no
 * machine learning and nothing sent anywhere. Evidence, strongest first:
 *
 * 1. **The same merchant under another spelling** that you already
 *    categorized ("Sq *Corner Bakery" → "Corner Bakery Redmond").
 * 2. **A word** that your own categories nearly always agree on ("parking").
 * 3. **A built-in word list** ("grill", "airlines"), translated to the
 *    closest category you already use.
 *
 * When the evidence agrees only on a broader category ("Food / Eating Out"
 * but not for whom), the broader one is suggested if you use it.
 */
import type { Transaction, Transactions } from '@moneyinmotion/core';

export interface CategorySuggestion {
  path: string[];
  /** Why, in a few words, for the user. */
  reason: string;
}

/** Payment processors and store prefixes in front of the real name. */
const PREFIXES = new Set(['sq', 'tst', 'sp', 'pp', 'paypal', 'the', 'inst', 'xfer', 'apl', 'pos']);
/** Words that say nothing about what was bought. */
const NOISE = new Set(
  'inc llc ltd corp com www http bill online store shop pmts pmt payment web purchase and of at in to for wa ca ny or us usa'.split(
    ' ',
  ),
);

/** Names that sell everything: what was bought can't be told from the name. */
const GENERAL =
  /^(amazon|amzn|amz|paypal|ebay|etsy|check|target|costco|walmart|wal mart|visa check|purchase|usps)\b/;

/** Word list, checked in order. `names` are matched against your category names. */
const KEYWORDS: Array<{ words: RegExp; names: string[]; fallback: string[]; label: string }> = [
  {
    label: 'home insurance',
    words: /\bhomeowners\b/,
    names: ['home insurance', 'housing'],
    fallback: ['Home', 'Insurance'],
  },
  {
    label: 'car insurance',
    words: /\b(geico|progressive|prog max|allstate|auto insurance)\b/,
    names: ['insurance', 'insurence'],
    fallback: ['Transportation', 'Insurance'],
  },
  {
    label: 'children’s clothing',
    words: /\b(gymboree|hanna andersson|carter s?|children s place|stride rite|osh ?kosh)\b/,
    names: ['kids / clothing'],
    fallback: ['Kids', 'Clothing'],
  },
  {
    label: 'parking',
    words: /\b(parking|park n|garage|parkmobile|diamond parking|republic parking)\b/,
    names: ['parking'],
    fallback: ['Transportation', 'Parking'],
  },
  {
    label: 'fuel',
    words: /\b(shell oil|chevron|arco|exxon|exxonmobil|texaco|conoco|fuel|gas station|bp)\b/,
    names: ['gas', 'fuel'],
    fallback: ['Transportation', 'Fuel'],
  },
  {
    label: 'travel',
    words:
      /\b(airlines?|alaska air|delta air|hotels?|inn|resort|marriott|hilton|hyatt|westin|sheraton|expedia|airbnb|hertz|avis|rent a car|lodge)\b/,
    names: ['travel', 'travel & shows'],
    fallback: ['Travel'],
  },
  {
    label: 'groceries',
    words:
      /\b(grocery|groceries|supermarket|supermark|safeway|qfc|trader joe s?|whole foods|foods market|amazonfresh|farmers market|fred meyer|pcc)\b/,
    names: ['grocery', 'groceries'],
    fallback: ['Groceries'],
  },
  {
    label: 'a restaurant or cafe',
    words:
      /\b(restaurants?|restrant|cafe|caffe|coffee|coffees|espresso|bistro|grill|pizza|pizzeria|taco|tacos|taqueria|thai|teriyaki|sushi|noodles?|ramen|pho|curry|masala|tandoori|biryani|chaat|dosa|burger|burgers|bbq|deli|bakery|bagels?|donuts?|yogurt|ice cream|gelato|creamery|kitchen|diner|eatery|cuisine|cookery|brewery|brewing|pub|starbucks|mcdonald s?|subway|chipotle|panera|wendys?|cheesecake|smoothie|tea house|steakhouse|buffet|rockets|schlotzsky s?|mexican|mexica)\b/,
    names: ['eating out', 'dining', 'restaurants'],
    fallback: ['Dining'],
  },
  {
    label: 'a pharmacy or medical office',
    words:
      /\b(pharmacy|walgreens?|rite aid|cvs|hospital|clinic|medical|dental|dentist|dds|pediatrics?|physicians?|eyeworks|optical|optometry|orthodont\w*|dermatology)\b/,
    names: ['medical', 'health'],
    fallback: ['Health'],
  },
  {
    label: 'hair care',
    words: /\b(hair|salon|barber|barbers|haircut|great clips|supercuts)\b/,
    names: ['hair cut', 'haircut', 'personal maint', 'personal care'],
    fallback: ['Personal care'],
  },
  {
    label: 'phone service',
    words: /\b(t mobile|tmobile|verizon|at t|att|sprint|wireless)\b/,
    names: ['phone', 'monthly bills'],
    fallback: ['Phone'],
  },
  {
    label: 'energy',
    words: /\b(pse|puget sound energy|electric|energy|utilities)\b/,
    names: ['electricity', 'utilities'],
    fallback: ['Utilities'],
  },
  {
    label: 'movies and shows',
    words:
      /\b(cinemas?|cinemark|amc|imax|theatres?|theaters?|regal|movies?|netflix|hulu|video on demand)\b/,
    names: ['entertainment', 'tv'],
    fallback: ['Entertainment'],
  },
  {
    label: 'music',
    words: /\b(google music|spotify|pandora|itunes)\b/,
    names: ['entertainment', 'music'],
    fallback: ['Entertainment'],
  },
  {
    label: 'clothing',
    words:
      /\b(clothing|apparel|old navy|gap|nordstrom|zappos|shoes?|macy s?|athleta|lululemon|h m|zara|j crew)\b/,
    names: ['clothing'],
    fallback: ['Clothing'],
  },
  {
    label: 'home supplies',
    words: /\b(home depot|lowe s|lowes|ikea|ace hardware|hardware|bed bath)\b/,
    names: ['housing', 'supllies', 'supplies', 'tools'],
    fallback: ['Home'],
  },
  {
    label: 'toys',
    words: /\b(?<!car )(toys?|lego)\b/,
    names: ['toys'],
    fallback: ['Kids'],
  },
];

/** Words of a merchant name without processor prefixes, digits, and single letters. */
export function merchantWords(name: string): string[] {
  const words = name
    .toLowerCase()
    .replace(/\*/g, ' ')
    .replace(/[^a-z\s]+/g, ' ')
    .split(/\s+/)
    .filter((word) => word.length > 1);
  let start = 0;
  while (start < words.length - 1 && PREFIXES.has(words[start]!)) start++;
  return words.slice(start);
}

const pathKey = (path: readonly string[]) => path.join(' / ');

/** The deepest category (that you use) holding at least `share` of the votes. */
function agreedPath(
  votes: ReadonlyMap<string, number>,
  used: ReadonlyMap<string, number>,
  share: number,
): string[] | null {
  const total = [...votes.values()].reduce((sum, count) => sum + count, 0);
  const byPath = new Map<string, number>();
  for (const [key, count] of votes) {
    const path = key.split(' / ');
    for (let depth = 1; depth <= path.length; depth++) {
      const prefix = pathKey(path.slice(0, depth));
      byPath.set(prefix, (byPath.get(prefix) ?? 0) + count);
    }
  }
  const agreed = [...byPath]
    .filter(([key, count]) => count >= total * share && used.has(key))
    .sort((a, b) => b[0].split(' / ').length - a[0].split(' / ').length || b[1] - a[1])[0];
  return agreed ? agreed[0].split(' / ') : null;
}

interface KnownMerchant {
  name: string;
  words: string[];
  votes: Map<string, number>;
}

/** Suggests from the categories you chose so far. Build one per snapshot. */
export class CategorySuggester {
  private readonly used = new Map<string, number>();
  private readonly known = new Map<string, KnownMerchant>();
  private readonly byFirstWord = new Map<string, KnownMerchant[]>();
  private readonly byWord = new Map<string, KnownMerchant[]>();

  constructor(transactions: Iterable<Transaction>) {
    for (const tx of transactions) {
      // Order items and their shipping or tax lines name products, not merchants.
      if (!tx.categoryPath.length || tx.lineItemType || tx.requiresParent) continue;
      if (/^void/i.test(tx.categoryPath[0]!)) continue;
      const name = merchantName(tx);
      const key = pathKey(tx.categoryPath);
      this.used.set(key, (this.used.get(key) ?? 0) + 1);
      let merchant = this.known.get(name);
      if (!merchant) {
        merchant = { name, words: merchantWords(name), votes: new Map() };
        this.known.set(name, merchant);
      }
      merchant.votes.set(key, (merchant.votes.get(key) ?? 0) + 1);
    }
    const add = (index: Map<string, KnownMerchant[]>, key: string, merchant: KnownMerchant) => {
      const list = index.get(key);
      if (list) list.push(merchant);
      else index.set(key, [merchant]);
    };
    for (const merchant of this.known.values()) {
      if (GENERAL.test(merchant.words.join(' '))) continue;
      if (merchant.words[0]) add(this.byFirstWord, merchant.words[0], merchant);
      for (const word of new Set(merchant.words))
        if (!NOISE.has(word)) add(this.byWord, word, merchant);
    }
  }

  /** `except` leaves one merchant out of the evidence (used to measure accuracy). */
  suggest(name: string, except?: string): CategorySuggestion | null {
    const words = merchantWords(name);
    const text = words.join(' ');
    if (!words.length || GENERAL.test(text)) return null;
    return this.sameMerchant(words, except) ?? this.sharedWord(words, except) ?? this.keyword(text);
  }

  private sameMerchant(words: string[], except?: string): CategorySuggestion | null {
    let best: KnownMerchant[] = [];
    let bestLength = 0;
    for (const merchant of this.byFirstWord.get(words[0]!) ?? []) {
      if (merchant.name === except) continue;
      let shared = 0;
      while (shared < words.length && words[shared] === merchant.words[shared]) shared++;
      // They share at least two words, or the known name is that one word:
      // "Texaco" explains "Texaco Issaquah", but "Seattle" isn't "Seattle Symphony".
      if (shared < 2 && shared !== merchant.words.length) continue;
      if (shared === 1 && (NOISE.has(words[0]!) || words[0]!.length < 4)) continue;
      if (shared > bestLength) {
        best = [merchant];
        bestLength = shared;
      } else if (shared === bestLength) best.push(merchant);
    }
    if (!best.length) return null;
    const path = agreedPath(mergeVotes(best), this.used, 0.8);
    return path && { path, reason: `you use it for ${best[0]!.name}` };
  }

  private sharedWord(words: string[], except?: string): CategorySuggestion | null {
    let best: { path: string[]; word: string; merchants: number } | null = null;
    for (const word of new Set(words)) {
      // One vote per first word, so spellings of one merchant ("Lake View …",
      // thirty times) can't decide what "view" means.
      const byStart = new Map<string, KnownMerchant>();
      for (const merchant of this.byWord.get(word) ?? [])
        if (merchant.name !== except && !byStart.has(merchant.words[0]!))
          byStart.set(merchant.words[0]!, merchant);
      const merchants = [...byStart.values()];
      if (merchants.length < 3) continue;
      const votes = new Map<string, number>();
      for (const merchant of merchants) {
        const top = [...merchant.votes].sort((a, b) => b[1] - a[1])[0]![0];
        votes.set(top, (votes.get(top) ?? 0) + 1);
      }
      const path = agreedPath(votes, this.used, 0.9);
      if (path && (!best || merchants.length > best.merchants))
        best = { path, word, merchants: merchants.length };
    }
    return (
      best && {
        path: best.path,
        reason: `you use it for ${best.merchants} merchants with “${best.word}” in the name`,
      }
    );
  }

  private keyword(text: string): CategorySuggestion | null {
    const entry = KEYWORDS.find(({ words }) => words.test(text));
    if (!entry) return null;
    for (const name of entry.names) {
      const reason = `the name suggests ${entry.label}`;
      const top = [...this.used.keys()].find((key) => key.split(' / ')[0]!.toLowerCase() === name);
      if (top) return { path: [top.split(' / ')[0]!], reason };
      const match = [...this.used]
        .filter(([key]) => [key, key.split(' / ').at(-1)!].some((k) => k.toLowerCase() === name))
        .sort((a, b) => b[1] - a[1])[0];
      if (match) return { path: match[0].split(' / '), reason };
    }
    return { path: entry.fallback, reason: `the name suggests ${entry.label}` };
  }
}

function mergeVotes(merchants: readonly KnownMerchant[]): Map<string, number> {
  const votes = new Map<string, number>();
  for (const merchant of merchants)
    for (const [key, count] of merchant.votes) votes.set(key, (votes.get(key) ?? 0) + count);
  return votes;
}

/** The imported normalized name: what a merchant rule matches. */
export function merchantName(tx: Transaction): string {
  return tx.entityNameNormalized || tx.entityName;
}

const cache = new WeakMap<Transactions, CategorySuggester>();
export function categorySuggesterOf(transactions: Transactions): CategorySuggester {
  let suggester = cache.get(transactions);
  if (!suggester) {
    suggester = new CategorySuggester(transactions.allParentChildTransactions);
    cache.set(transactions, suggester);
  }
  return suggester;
}
