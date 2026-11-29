import { describe, it, expect } from 'vitest';
import { evaluateSource, parseFormula, PriceError, feedsOf, ruleMatches } from './prices.mjs';

const now = Date.parse('2026-11-28T20:00:00Z');
const sources = {
  base: { kind: 'fixed', value: 1, unit: 'silver/min' },
  sched: { kind: 'schedule', rules: [{ days: ['sat', 'sun'], value: 0.7 }, { day_type: 'holiday', value: 0.5 }, { default: true, value: 1 }] },
  late: { kind: 'schedule', rules: [{ time_after: '20:00', value: 2 }, { default: true, value: 1 }] },
  spy: { kind: 'feed', max_age_ms: 60000, hours: 'market' },
  pegged: { kind: 'peg', of: 'spy', factor: 0.01 },
  rel: { kind: 'formula', expr: '0.02 * earnings.median_weekly_silver', clamp: [0.5, 2] },
  fund: { kind: 'formula', expr: '0.6 * spy + 0.4 * base' },
  loopA: { kind: 'peg', of: 'loopB' }, loopB: { kind: 'peg', of: 'loopA' },
};
const ctx = (o = {}) => ({ sources, now, calendar: { weekday: 6, minutes: 13 * 60, dayType: 'weekend' }, facts: { earnings: { median_weekly_silver: 60 } }, quotes: { spy: { value: 500, at: now - 1000, open: true } }, ...o });

describe('price sources', () => {
  it('fixed and schedule', () => {
    expect(evaluateSource('base', ctx())).toMatchObject({ value: 1, unit: 'silver/min', source: 'base' });
    expect(evaluateSource('sched', ctx()).value).toBe(0.7);
    expect(evaluateSource('sched', ctx({ calendar: { weekday: 2, minutes: 0, dayType: 'holiday' } })).value).toBe(0.5);
    expect(evaluateSource('sched', ctx({ calendar: { weekday: 2, minutes: 0, dayType: 'school-day' } })).value).toBe(1);
    expect(evaluateSource('late', ctx({ calendar: { weekday: 2, minutes: 20 * 60 } })).value).toBe(2);
  });
  it('feeds go stale and pegs follow them', () => {
    expect(evaluateSource('pegged', ctx()).value).toBe(5);
    expect(() => evaluateSource('spy', ctx({ quotes: { spy: { value: 1, at: now - 120000 } } }))).toThrow(/stale/);
    try { evaluateSource('pegged', ctx({ quotes: {} })); } catch (e) { expect(e.code).toBe('FEED_STALE'); }
    expect(() => evaluateSource('spy', ctx({ requireOpen: true, quotes: { spy: { value: 1, at: now, open: false } } }))).toThrow(/closed/);
  });
  it('formulas combine sources and facts, and clamp', () => {
    expect(evaluateSource('rel', ctx()).value).toBe(1.2);
    expect(evaluateSource('rel', ctx({ facts: { earnings: { median_weekly_silver: 500 } } })).value).toBe(2);
    const f = evaluateSource('fund', ctx());
    expect(f.value).toBeCloseTo(300.4);
    expect(f.inputs).toEqual({ spy: 500, base: 1 });
    expect(feedsOf('fund', sources)).toEqual(['spy']);
  });
  it('a one-sided clamp bounds only its side', () => {
    const one = (clamp, median) => evaluateSource('x', ctx({
      sources: { x: { kind: 'formula', expr: '0.02 * earnings.median_weekly_silver', clamp } },
      facts: { earnings: { median_weekly_silver: median } },
    })).value;
    expect(one([0.5, null], 10)).toBe(0.5);
    expect(one([0.5, null], 500)).toBe(10);
    expect(one([null, 2], 10)).toBe(0.2);
    expect(one([null, 2], 500)).toBe(2);
    expect(one([null, null], 500)).toBe(10);
  });
  it('rejects loops, unknowns and bad syntax', () => {
    expect(() => evaluateSource('loopA', ctx())).toThrow(PriceError);
    expect(() => evaluateSource('nope', ctx())).toThrow(/unknown price source/);
    expect(() => parseFormula('1 +')).toThrow(PriceError);
    expect(() => parseFormula('evil(1)')).toThrow(/unknown function/);
    expect(parseFormula('max(1, 2) * (3 - -1)')).toBeTruthy();
  });
  it('rule matching', () => {
    expect(ruleMatches({ days: ['MON'] }, { weekday: 1, minutes: 0 })).toBe(true);
    expect(ruleMatches({ time_before: '09:00' }, { weekday: 1, minutes: 9 * 60 })).toBe(false);
  });
});
