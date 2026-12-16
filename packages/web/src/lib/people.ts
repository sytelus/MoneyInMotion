/**
 * The people whose names appear on statements and orders, and which of the
 * user's categories belong to one of them ("Eating Out / Sam"). Learned from
 * the categories already chosen; derived on load, never stored.
 */
import { personLabel, type Transactions } from '@moneyinmotion/core';

export interface Person {
  key: string;
  label: string;
  records: number;
}

/** A category ending belongs to a person when nearly all records that say who are theirs. */
const OWNER_SHARE = 0.9;
const OWNER_RECORDS = 5;

export class People {
  /** Most records first. A name on a single record isn't listed. */
  readonly list: Person[];
  /** Category ending, lower case → person. */
  private readonly endingOwner = new Map<string, string>();
  private readonly usedPaths = new Map<string, string[]>();

  constructor(transactions: Transactions) {
    const records = new Map<string, number>();
    const endings = new Map<string, { parents: Set<string>; people: Map<string, number> }>();
    for (const tx of transactions.allParentChildTransactions) {
      const person = transactions.personOf(tx);
      if (person) records.set(person, (records.get(person) ?? 0) + 1);
      const path = tx.categoryPath;
      if (!path.length) continue;
      this.usedPaths.set(path.join(' / ').toLowerCase(), path);
      if (path.length < 2) continue;
      const key = path.at(-1)!.toLowerCase();
      const ending = endings.get(key) ?? { parents: new Set(), people: new Map() };
      ending.parents.add(path.slice(0, -1).join(' / ').toLowerCase());
      if (person) ending.people.set(person, (ending.people.get(person) ?? 0) + 1);
      endings.set(key, ending);
    }
    this.list = [...records]
      .filter(([, count]) => count > 1)
      .map(([key, count]) => ({ key, label: personLabel(key), records: count }))
      .sort((a, b) => b.records - a.records || a.key.localeCompare(b.key));
    for (const [ending, { parents, people }] of endings) {
      // "Sam" ends several categories; "Toys" ends one and is a thing, not a person.
      if (parents.size < 2) continue;
      const named = this.list.filter((person) => person.key.split(' ')[0] === ending);
      const total = [...people.values()].reduce((sum, count) => sum + count, 0);
      const top = [...people].sort((a, b) => b[1] - a[1])[0];
      if (named.length === 1) this.endingOwner.set(ending, named[0]!.key);
      else if (top && total >= OWNER_RECORDS && top[1] >= total * OWNER_SHARE)
        this.endingOwner.set(ending, top[0]);
    }
  }

  label(key: string): string {
    return personLabel(key);
  }

  /**
   * The category to use for this person instead of `path`: their own version
   * when you have one, and never somebody else's.
   */
  categoryFor(path: readonly string[], person: string): string[] {
    const owner = path.length > 1 ? this.endingOwner.get(path.at(-1)!.toLowerCase()) : undefined;
    if (owner === person) return [...path];
    const shared = owner ? path.slice(0, -1) : [...path];
    for (const [ending, endingOwner] of this.endingOwner) {
      if (endingOwner !== person) continue;
      const own = this.usedPaths.get([...shared, ending].join(' / ').toLowerCase());
      if (own) return [...own];
    }
    return shared;
  }
}

const cache = new WeakMap<Transactions, People>();
export function peopleOf(transactions: Transactions): People {
  let people = cache.get(transactions);
  if (!people) {
    people = new People(transactions);
    cache.set(transactions, people);
  }
  return people;
}
