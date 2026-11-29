// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { SETTINGS_AREAS, applyAreaPatch, diffKeys, previewDraft } from './settingsDraft.mjs';
import { resolveMarketConfig } from './config.mjs';

const market = () => ({
  mode: 'live',
  currencies: { silver: { precision: 0, spendable_on: ['metered'] } },
  price_sources: {
    tv_rate: { kind: 'schedule', rules: [{ days: ['sat', 'sun'], value: 2 }, { default: true, value: 1 }] },
    spy: { kind: 'feed', max_age_ms: 60000 },
  },
  products: { tv: { kind: 'metered' } },
  offers: {
    block: { product: 'tv', label: 'TV block', package: { minutes: 30 }, price: { silver: { source: 'tv_rate', factor: 1 } } },
    fund: { product: 'tv', label: 'Fund block', package: { minutes: 1 }, price: { silver: { source: 'spy' } } },
  },
});

describe('applyAreaPatch', () => {
  it('rejects keys outside the area and unknown areas', () => {
    try { applyAreaPatch(market(), 'store', { currencies: {} }); throw new Error('no throw'); } catch (e) {
      expect(e.code).toBe('WRONG_AREA'); expect(e.key).toBe('currencies');
    }
    expect(() => applyAreaPatch(market(), 'nope', { offers: {} })).toThrow(expect.objectContaining({ code: 'WRONG_AREA' }));
  });
  it('replaces keys wholesale and null deletes', () => {
    const out = applyAreaPatch(market(), 'store', { offers: { only: { product: 'tv' } }, products: null });
    expect(out.offers).toEqual({ only: { product: 'tv' } });
    expect('products' in out).toBe(false);
    expect(out.currencies).toEqual(market().currencies);
  });
  it('never mutates its input', () => {
    const m = market(); const snap = structuredClone(m);
    const out = applyAreaPatch(m, 'money', { week: { close: 'sat' } });
    out.currencies.silver.precision = 5;
    expect(m).toEqual(snap);
  });
  it('every area key is a known market key list', () => {
    expect(SETTINGS_AREAS.store).toEqual(['products', 'offers']);
    expect(Object.isFrozen(SETTINGS_AREAS)).toBe(true);
  });
});

describe('diffKeys', () => {
  it('finds deep changes as dotted paths, sorted', () => {
    const a = market(); const b = structuredClone(a);
    b.offers.block.price.silver.factor = 2;
    b.mode = 'dry-run';
    b.price_sources.tv_rate.rules = [{ default: true, value: 3 }];
    expect(diffKeys(a, b)).toEqual(['mode', 'offers.block.price.silver.factor', 'price_sources.tv_rate.rules']);
  });
  it('stops four levels below the top-level key', () => {
    expect(diffKeys({ a: { b: { c: { d: { e: { f: 1 } } } } } }, { a: { b: { c: { d: { e: { f: 2 } } } } } })).toEqual(['a.b.c.d.e']);
  });
  it('reports added and removed keys and nothing for equal trees', () => {
    expect(diffKeys(market(), market())).toEqual([]);
    const b = market(); delete b.products; b.week = { close: 'sat' };
    expect(diffKeys(market(), b)).toEqual(['products', 'week']);
  });
});

describe('previewDraft', () => {
  const nowMs = Date.parse('2026-11-25T18:00:00Z'); // Wednesday
  const saturdayMs = Date.parse('2026-11-28T18:00:00Z');
  const ctxAt = (config) => (ms) => ({
    sources: config.price_sources, now: ms,
    calendar: { weekday: new Date(ms).getUTCDay(), minutes: 18 * 60, dayType: 'school-day' },
    facts: {}, quotes: {},
  });
  it('prices schedule sources differently on Saturday, and turns failures into rows', () => {
    const { config, valid } = resolveMarketConfig(market());
    expect(valid).toBe(true);
    const p = previewDraft(config, { ctxAt: ctxAt(config), nowMs, saturdayMs });
    expect(p.rates).toEqual(expect.arrayContaining([
      { id: 'tv_rate', kind: 'schedule', value: 1, error: null },
      expect.objectContaining({ id: 'spy', kind: 'feed', value: null, error: expect.stringMatching(/no quote/) }),
    ]));
    const block = p.prices.find((r) => r.offer === 'block');
    expect(block).toEqual({ offer: 'block', label: 'TV block', currency: 'silver', today: 30, saturday: 60, error: null });
    const fund = p.prices.find((r) => r.offer === 'fund');
    expect(fund).toMatchObject({ today: null, saturday: null, error: expect.stringMatching(/no quote/) });
  });
  it('never throws when ctxAt itself fails', () => {
    const { config } = resolveMarketConfig(market());
    const p = previewDraft(config, { ctxAt: () => { throw new Error('boom'); }, nowMs, saturdayMs });
    expect(p.rates.every((r) => r.error)).toBe(true);
    expect(p.prices.every((r) => r.error)).toBe(true);
  });
});
