import { describe, it, expect } from 'vitest';
import { wholeCoins, priceCoins, coinsMissing, unitsText, minutesText, currencyList, amountText, usdText } from './bankFormat.js';
import { termText } from './screens/Save.jsx';
import { makeNamer, giveTargets } from './people.js';

describe('bankFormat', () => {
  it('floors balances and rounds prices up (a child never sees a decimal)', () => {
    expect(wholeCoins(262.7)).toBe(262);
    expect(wholeCoins(undefined)).toBe(0);
    expect(priceCoins(1.95)).toBe(2);
    expect(priceCoins(20)).toBe(20);
    expect(coinsMissing(2.4, 1.9)).toBe(1);
  });
  it('words for packages, minutes and amounts', () => {
    expect(unitsText({ minutes: 15 })).toBe('15 minutes');
    expect(unitsText({ uses: 1 })).toBe('1 use');
    expect(minutesText(1)).toBe('1 minute');
    expect(amountText({ currencies: { gems: { name: 'Gems' } } }, 'gems', 1)).toBe('1 gem');
    expect(usdText(2.5)).toBe('$2.50');
    expect(termText('4w')).toBe('4 weeks');
    expect(termText('1d')).toBe('1 day');
  });
  it('orders currencies silver, gold, gems, then the rest', () => {
    expect(currencyList({ balances: { tickets: 1, gems: 2, silver: 3, gold: 4 } })).toEqual(['silver', 'gold', 'gems', 'tickets']);
  });
});

describe('people', () => {
  it('names from config, then the roster, then the id', () => {
    const nameOf = makeNamer({ people: [{ id: 'a', name: 'Ann' }] }, { userCollections: { all: [{ id: 'b', displayName: 'Bo' }] } });
    expect(nameOf('a')).toBe('Ann');
    expect(nameOf('b')).toBe('Bo');
    expect(nameOf('cy')).toBe('Cy');
  });
  it('never offers a gift to yourself', () => {
    expect(giveTargets({ people: ['a', 'b'] }, null, 'a')).toEqual(['b']);
    expect(giveTargets({}, { userCollections: { all: [{ id: 'a' }, { id: 'c' }] } }, 'a')).toEqual(['c']);
  });
});
