import { describe, it, expect } from 'vitest';
import { periodInterest, maxPromisedInterest, earlyBreak, unitsFor, positionValue, sellPlan, poolShares, refundByShare, spendApproved, periodsBetween } from './savings.mjs';
import { openIntent, applyScan, nextParty, startCode } from './intents.mjs';
import { instrumentToken, parseInstrumentToken, redeemable, certificateLines } from './instruments.mjs';
import { quoteOffer, quoteAll, entitlementExpiry, durationMs } from './offers.mjs';

describe('deposits', () => {
  it('weekly interest on a weekly rate, compounding', () => {
    expect(periodInterest({ principal: 100, balance: 100, rate: 0.01, ratePeriod: 'week' })).toBe(1);
    expect(maxPromisedInterest({ amount: 100, rate: 0.01, ratePeriod: 'week', every: 'week', compound: true, termPeriods: 4 })).toBeCloseTo(4.060401, 5);
    expect(periodsBetween(0, 604800000 * 2 + 5)).toBe(2);
  });
  it('early break rules', () => {
    expect(earlyBreak({ principal: 100, interestPaid: 3, rule: { mode: 'forbidden' } })).toBeNull();
    expect(earlyBreak({ principal: 100, interestPaid: 3, rule: { mode: 'penalty', forfeit: 'interest' } })).toEqual({ principal: 100, interestKept: 0, penalty: 3 });
    expect(earlyBreak({ principal: 100, interestPaid: 3, rule: { mode: 'penalty', percent: 5 } })).toEqual({ principal: 95, interestKept: 3, penalty: 5 });
  });
});

describe('positions', () => {
  it('buy, value, sell part and all', () => {
    const units = unitsFor(20, 400);
    expect(units).toBe(0.05);
    expect(positionValue({ units, costBasis: 20, price: 460 })).toEqual({ value: 23, gain: 3 });
    const half = sellPlan({ units, costBasis: 20 }, 0.025, 360);
    expect(half).toMatchObject({ proceeds: 9, costReleased: 10, gain: -1, unitsLeft: 0.025, costLeft: 10 });
    expect(sellPlan({ units, costBasis: 20 }, 0.05, 400).gain).toBe(0);
    expect(() => sellPlan({ units, costBasis: 20 }, 1, 400)).toThrow();
  });
});

describe('pools', () => {
  it('shares, refunds exactly, spend rules', () => {
    const s = poolShares([{ person: 'a', amount: 10 }, { person: 'b', amount: 5 }, { person: 'a', amount: -10 }, { person: 'c', amount: 5 }]);
    expect(s).toEqual({ b: 5, c: 5 });
    const r = refundByShare({ a: 1, b: 1, c: 1 }, 10, 0);
    expect(Object.values(r).reduce((x, y) => x + y, 0)).toBe(10);
    expect(spendApproved({ rule: 'unanimous', members: ['a', 'b'], approvals: ['a'] })).toBe(false);
    expect(spendApproved({ rule: 'majority', members: ['a', 'b', 'c'], approvals: ['a', 'b'] })).toBe(true);
    expect(spendApproved({ rule: 'creator-decides', members: ['a', 'b'], creator: 'a', approvals: ['a'] })).toBe(true);
    expect(spendApproved({ rule: 'parent-approves', members: ['a'], parentApproved: true })).toBe(true);
  });
});

describe('intents', () => {
  const now = 1_000_000;
  it('confirms in party order, tolerates a wrong finger, expires', () => {
    let i = openIntent({ id: 'i1', owner: 'a', action: 'transfer', parties: ['a', 'b'], nowMs: now });
    let r = applyScan(i, { person: 'b', nowMs: now + 1 });
    expect(r.result).toBe('mismatch');
    r = applyScan(r.intent, { person: 'a', nowMs: now + 2 });
    expect(r.result).toBe('progress');
    expect(nextParty(r.intent)).toBe('b');
    r = applyScan(r.intent, { person: 'b', nowMs: now + 3 });
    expect(r.result).toBe('confirmed');
    expect(applyScan(r.intent, { person: 'b', nowMs: now + 4 }).result).toBe('closed');
    expect(applyScan(openIntent({ id: 'i2', owner: 'a', action: 'x', nowMs: now }), { person: 'a', nowMs: now + 61000 }).result).toBe('expired');
  });
  it('a parent may confirm on a child\'s behalf when allowed', () => {
    const i = openIntent({ id: 'i3', owner: 'a', action: 'purchase', nowMs: now });
    expect(applyScan(i, { person: 'p', nowMs: now, parentIds: ['p'] }).result).toBe('mismatch');
    expect(applyScan(i, { person: 'p', nowMs: now, parentIds: ['p'], allowParent: true }).result).toBe('confirmed');
    expect(startCode('x')).toMatch(/^\d{4}$/);
  });
});

describe('instruments', () => {
  it('tokens round-trip and redemption states', () => {
    const inst = { id: 'c1', kind: 'certificate', state: 'issued', issuedAt: '2026-11-28T00:00:00Z', expiresAt: '2027-01-27T00:00:00Z', amount: { coins: 10, usd: 5, currency: 'gold' } };
    expect(parseInstrumentToken(instrumentToken(inst))).toEqual({ kind: 'certificate', id: 'c1' });
    expect(parseInstrumentToken('junk')).toBeNull();
    expect(redeemable(inst, Date.parse('2026-12-01'))).toEqual({ ok: true });
    expect(redeemable(inst, Date.parse('2027-02-01')).code).toBe('EXPIRED');
    expect(redeemable({ ...inst, state: 'redeemed' }, 0).code).toBe('ALREADY_REDEEMED');
    expect(certificateLines(inst, { personName: 'Kid', coinName: 'gold' }).find((l) => l.style === 'qr').text).toBe('dsx:certificate:c1');
  });
});

describe('offers', () => {
  const config = {
    price_rounding: 'up', quote_ttl_ms: 120000,
    currencies: { silver: { precision: 0, spendable_on: ['metered'] }, gold: { precision: 6, spendable_on: ['metered'] }, gems: { precision: 0, spendable_on: [] } },
    price_sources: { gt: { kind: 'schedule', rules: [{ days: ['sat', 'sun'], value: 0.7 }, { default: true, value: 1 }] } },
    products: { 'game-time': { kind: 'metered' } },
    offers: { block: { product: 'game-time', package: { minutes: 15 }, price: { silver: { source: 'gt', factor: 1.3 }, gold: { source: 'gt', factor: 0.13 }, gems: { amount: 1 } } } },
  };
  const ctx = { sources: config.price_sources, now: 0, calendar: { weekday: 2, minutes: 0 } };
  it('prices from the source, rounds up on the grid', () => {
    const q = quoteOffer({ offerId: 'block', currency: 'silver', config, ctx, nowMs: 0 });
    expect(q).toMatchObject({ amount: 20, units: 15, currency: 'silver', kind: 'metered' });
    expect(q.reading.value).toBe(1);
    expect(quoteOffer({ offerId: 'block', currency: 'gold', config, ctx, nowMs: 0 }).amount).toBe(1.95);
    expect(quoteOffer({ offerId: 'block', currency: 'silver', config, ctx: { ...ctx, calendar: { weekday: 6, minutes: 0 } }, nowMs: 0 }).amount).toBe(14);
  });
  it('refuses currencies that cannot buy the product', () => {
    const { quotes, errors } = quoteAll({ offerId: 'block', config, ctx, nowMs: 0 });
    expect(quotes.map((q) => q.currency)).toEqual(['silver', 'gold']);
    expect(errors[0]).toMatchObject({ currency: 'gems', code: 'NOT_SOLD' });
  });
  it('expiry rules and durations', () => {
    expect(entitlementExpiry({ at: 'week-close' }, { nowMs: 0, weekCloseMs: 5000 })).toBe(new Date(5000).toISOString());
    expect(entitlementExpiry({ after: '2d' }, { nowMs: 0 })).toBe(new Date(172800000).toISOString());
    expect(entitlementExpiry('none', { nowMs: 0 })).toBeNull();
    expect(durationMs('90s')).toBe(90000);
    expect(durationMs('bad', 7)).toBe(7);
  });
});
