// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { planAdjust, planClawback, planReprice } from './corrections.mjs';

describe('planAdjust', () => {
  it('makes one line with an earned default', () => {
    expect(planAdjust({ person: 'kid-one', currency: 'silver', delta: 5, reason: 'fix' })).toEqual({
      lines: [{ person: 'kid-one', currency: 'silver', delta: 5, tranche: 'earned', reason: 'fix' }],
    });
  });
  it('keeps a named tranche', () => {
    expect(planAdjust({ person: 'kid-one', currency: 'gold', delta: -0.5, tranche: 'gift', reason: 'r' }).lines[0].tranche).toBe('gift');
  });
  it.each([0, NaN, Infinity, '3', undefined])('refuses delta %s', (delta) => {
    expect(() => planAdjust({ person: 'kid-one', currency: 'silver', delta, reason: 'r' })).toThrow(expect.objectContaining({ code: 'BAD_AMOUNT' }));
  });
});

describe('planClawback', () => {
  it('takes silver, then gold at the close rate, and writes off the rest', () => {
    expect(planClawback({ amount: 30, balances: { silver: 10, gold: 1.5 }, closeRate: 0.1 })).toEqual({ take: { silver: 10, gold: 1.5 }, writtenOff: 5 });
  });
  it('is covered by silver alone when there is enough', () => {
    expect(planClawback({ amount: 8, balances: { silver: 10, gold: 1.5 }, closeRate: 0.1 })).toEqual({ take: { silver: 8, gold: 0 }, writtenOff: 0 });
  });
  it('takes only the gold it needs, on the gold grid', () => {
    expect(planClawback({ amount: 13, balances: { silver: 10, gold: 5 }, closeRate: 0.1 })).toEqual({ take: { silver: 10, gold: 0.3 }, writtenOff: 0 });
  });
  it('never takes from a negative or fractional silver balance below zero', () => {
    expect(planClawback({ amount: 4, balances: { silver: -2, gold: 0 }, closeRate: 0.1 })).toEqual({ take: { silver: 0, gold: 0 }, writtenOff: 4 });
    expect(planClawback({ amount: 4, balances: { silver: 2.7, gold: 0 }, closeRate: 0.1 }).take.silver).toBe(2);
  });
  it('takes whole silver only and covers a fraction in gold', () => {
    expect(planClawback({ amount: 2.5, balances: { silver: 10, gold: 1 }, closeRate: 0.1 })).toEqual({ take: { silver: 2, gold: 0.05 }, writtenOff: 0 });
  });
  it('refuses a non-positive amount or close rate', () => {
    expect(() => planClawback({ amount: 0, balances: {}, closeRate: 0.1 })).toThrow(expect.objectContaining({ code: 'BAD_AMOUNT' }));
    expect(() => planClawback({ amount: 3, balances: {}, closeRate: 0 })).toThrow(expect.objectContaining({ code: 'BAD_RATE' }));
  });
});

describe('planReprice (the clawback side)', () => {
  const rows = [
    { person: 'kid-one', week: '2026-W46', paid: { silver: 10 }, owed: { silver: 14 } },
    { person: 'kid-one', week: '2026-W47', paid: { silver: 10 }, owed: { silver: 11 } },
    { person: 'kid-two', week: '2026-W46', paid: { silver: 20 }, owed: { silver: 10 } },
    { person: 'kid-two', week: '2026-W47', paid: { silver: 30 }, owed: { silver: 10 } },
    { person: 'grown-up', week: '2026-W47', paid: { silver: 5 }, owed: { silver: 5 } },
  ];
  const balances = { 'kid-one': { silver: 0, gold: 0 }, 'kid-two': { silver: 10, gold: 1.5 }, 'grown-up': { silver: 3, gold: 0 } };

  it('claws back the overpaid weeks together, keeps the overpayment per week, and omits the rest', () => {
    const r = planReprice({ rows, balances, closeRate: 0.1, reason: 'reprice' });
    expect(r.people).toEqual([{
      person: 'kid-two',
      lines: [
        { person: 'kid-two', currency: 'silver', delta: -10, tranche: 'earned', reason: 'reprice' },
        { person: 'kid-two', currency: 'gold', delta: -1.5, tranche: 'earned', reason: 'reprice' },
      ],
      writtenOff: 5,
      clawback: { '2026-W46': 10, '2026-W47': 20 },
    }]);
  });

  it('counts what the payout is about to pay as paid', () => {
    const r = planReprice({ rows: [{ person: 'kid-one', week: 'w', paid: { silver: 4 }, paying: { silver: 3 }, owed: { silver: 5 } }], balances: { 'kid-one': { silver: 7 } }, closeRate: 0.1, reason: 'r' });
    expect(r.people).toEqual([{ person: 'kid-one', lines: [{ person: 'kid-one', currency: 'silver', delta: -2, tranche: 'earned', reason: 'r' }], writtenOff: 0, clawback: { w: 2 } }]);
  });

  it('sums on the silver grid', () => {
    const r = planReprice({ rows: [{ person: 'kid-one', week: 'a', paid: { silver: 0.4 }, owed: { silver: 0 } }], balances: {}, closeRate: 0.1, reason: 'r' });
    expect(r.people).toEqual([]);
  });

  it('a clawback with nothing to take still lists the write-off', () => {
    const r = planReprice({ rows: [{ person: 'kid-one', week: 'w', paid: { silver: 9 }, owed: { silver: 4 } }], balances: {}, closeRate: 0.1, reason: 'r' });
    expect(r.people).toEqual([{ person: 'kid-one', lines: [], writtenOff: 5, clawback: { w: 5 } }]);
  });
});
