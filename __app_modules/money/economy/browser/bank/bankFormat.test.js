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
    expect(amountText({ currencies: { silver: { name: 'Silver' } } }, 'silver', 20)).toBe('20 silver coins');
    expect(amountText({ currencies: { gold: { name: 'Gold' } } }, 'gold', 1)).toBe('1 gold coin');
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
    const nameOf = makeNamer({ people: [{ id: 'a', name: 'Ann' }] }, [{ id: 'b', name: 'Bo' }]);
    expect(nameOf('a')).toBe('Ann');
    expect(nameOf('b')).toBe('Bo');
    expect(nameOf('cy')).toBe('Cy');
  });
  it('never offers a gift to yourself', () => {
    expect(giveTargets({ people: ['a', 'b'] }, null, 'a')).toEqual(['b']);
    expect(giveTargets({}, [{ id: 'a' }, { id: 'c' }], 'a')).toEqual(['c']);
  });
});

describe('save wording', async () => {
  const { planText, leastForExtra } = await import('./screens/Save.jsx');
  it('names a plan once when its label already says the term', () => {
    expect(planText({ label: 'Savings, 4 weeks', term: '4w' })).toBe('Savings, 4 weeks');
    expect(planText({ label: 'Rainy day', term: '2w' })).toBe('Rainy day · 2 weeks');
  });
  it('never offers an amount whose extra rounds to nothing', () => {
    expect(leastForExtra(0.0406, 5)).toBe(25);   // 4 weeks at 1% a week
    expect(leastForExtra(0.0829, 10)).toBe(13);  // 8 weeks
    expect(leastForExtra(0.5, 5)).toBe(5);       // the plan's own minimum still holds
    expect(leastForExtra(undefined, 5)).toBe(5); // before the first preview
  });
});

describe('home tile grid', async () => {
  const { tileSpans } = await import('./screens/Home.jsx');
  it('never leaves an empty slot: every row of tiles fills the 6-column grid', () => {
    for (let n = 1; n <= 7; n++) {
      const spans = tileSpans(n);
      let row = 0;
      for (const s of spans) { row += s; if (row > 6) throw new Error(`overflow at n=${n}`); if (row === 6) row = 0; }
      expect(row).toBe(0);
    }
    expect(tileSpans(5)).toEqual([2, 2, 2, 3, 3]);
    expect(tileSpans(4)).toEqual([3, 3, 3, 3]);
  });
});
