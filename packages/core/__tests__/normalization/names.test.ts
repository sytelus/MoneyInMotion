import { describe, expect, it } from 'vitest';
import { cleanMerchantName, personKey, personLabel } from '../../src/index.js';

describe('person names', () => {
  it('reads the spellings of one person as the same', () => {
    for (const name of ['JANE B CLARK', 'Jane Clark', 'jane  o’neil clark jr.'])
      expect(personKey(name)).toBe('jane clark');
    for (const name of [null, '', '9390372', 'Jane', 'XXXX-1234', 'Any Gift Cards'])
      expect(personKey(name)).toBeNull();
    expect(personLabel('mary-ann o’neil')).toBe('Mary-Ann O’Neil');
  });
});

describe('clean merchant names', () => {
  it('uses the merchant’s name only when it agrees with the statement text', () => {
    const clean = (merchant: string, text: string) => cleanMerchantName(merchant, text);
    expect(clean('WALGREENS 06357', 'WALGREENS #6357 0000ISSAQUAH WA')).toBe('Walgreens');
    expect(clean('VIVID LAMPS, INC.', 'VIVID LAMPS 800-233-6011 CA')).toBe('Vivid Lamps');
    expect(clean("DENNY'S 7536", 'DENNY`S #7536 000000BELLEVUE WA')).toBe("Denny's");
    // A city, a billing company, and a name with a phone number run into it.
    expect(clean('ANCHORAGE', 'USPS 0241750802')).toBeNull();
    expect(clean('BP FDMS CAT', 'ARCO#00836 3022')).toBeNull();
    expect(clean('SHOPLY.COM8005550100', 'SHOPLY 1800555 NY')).toBeNull();
    expect(clean('', 'ANY')).toBeNull();
  });
});
