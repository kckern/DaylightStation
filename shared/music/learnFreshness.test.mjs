import { describe, expect, it } from 'vitest';
import { FRESH_INTERVALS, FRESHNESS_DEFAULTS, freshnessOf, lapsed, normalizeFreshness, refreshed } from './learnFreshness.mjs';

// Stage 3 (freshness): ops:docs/superpowers/plans/2026-12-01-learn-coach-regression-reinforcement.md
const cert = { at: '2026-12-01T16:13:00Z' };
const EARLY = '2026-11-01';

describe('freshness', () => {
  it('intervals are 1, 3, 7, 16, 35 days', () => { expect(FRESH_INTERVALS).toEqual([1, 3, 7, 16, 35]); });

  it('a new certificate is fresh until a day later', () => {
    expect(freshnessOf({ certificate: cert, entry: null, dayKey: '2026-12-01', id: 'a', rolloutDay: EARLY })).toMatchObject({ due: false, level: 0, dueDay: '2026-12-02', lapses: 0 });
    expect(freshnessOf({ certificate: cert, entry: null, dayKey: '2026-12-02', id: 'a', rolloutDay: EARLY }).due).toBe(true);
  });

  it('reads the household day of the certificate when it has one, not the UTC date', () => {
    const late = { at: '2026-12-02T03:00:00Z', dayKey: '2026-12-01' };
    expect(freshnessOf({ certificate: late, entry: null, dayKey: '2026-12-02', id: 'a', rolloutDay: EARLY })).toMatchObject({ dueDay: '2026-12-02', due: true });
  });

  it('no certificate, no freshness', () => {
    expect(freshnessOf({ certificate: null, entry: null, dayKey: '2026-12-02', id: 'a' })).toBeNull();
  });

  it('a saved entry wins over the certificate', () => {
    expect(freshnessOf({ certificate: cert, entry: { level: 2, dueDay: '2026-12-20', lapses: 1, lastDay: '2026-12-13' }, dayKey: '2026-12-19', id: 'a', rolloutDay: EARLY }))
      .toMatchObject({ level: 2, dueDay: '2026-12-20', lapses: 1, due: false });
  });

  it('a pass moves up one level and pushes the due day out; the top level stays', () => {
    let entry = refreshed(null, '2026-12-02');
    expect(entry).toMatchObject({ level: 1, dueDay: '2026-12-05', lapses: 0, lastDay: '2026-12-02' });
    entry = refreshed(entry, '2026-12-05');
    expect(entry).toMatchObject({ level: 2, dueDay: '2026-12-12' });
    for (let i = 0; i < 8; i += 1) entry = refreshed(entry, '2026-12-12');
    expect(entry).toMatchObject({ level: 4, dueDay: '2027-01-16' });
  });

  it('a miss resets to level 0, due tomorrow, and counts a lapse', () => {
    expect(lapsed({ level: 3, dueDay: '2026-12-10', lapses: 1 }, '2026-12-10')).toMatchObject({ level: 0, dueDay: '2026-12-11', lapses: 2, lastDay: '2026-12-10' });
    expect(lapsed(null, '2026-12-10')).toMatchObject({ level: 0, dueDay: '2026-12-11', lapses: 1 });
  });

  it('old certificates are seeded across a week from the rollout day, never all due at once', () => {
    const old = { at: '2026-10-01T00:00:00Z' };
    const ids = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'join:a:b', 'join:c:d'];
    const days = ids.map((id) => freshnessOf({ certificate: old, entry: null, dayKey: '2026-12-15', id, rolloutDay: '2026-12-15' }).dueDay);
    expect(days.every((d) => d >= '2026-12-15' && d <= '2026-12-21')).toBe(true);
    expect(new Set(days).size).toBeGreaterThan(1);
    // Stable: the same unit lands on the same day every time.
    expect(freshnessOf({ certificate: old, entry: null, dayKey: '2026-12-15', id: 'c', rolloutDay: '2026-12-15' }).dueDay).toBe(days[2]);
  });

  it('nothing is due before the rollout day, and the default rollout day is 2026-12-08', () => {
    expect(FRESHNESS_DEFAULTS.rolloutDay).toBe('2026-12-08');
    const old = { at: '2026-10-01T00:00:00Z' };
    const f = freshnessOf({ certificate: old, entry: null, dayKey: '2026-12-07', id: 'a' });
    expect(f.due).toBe(false);
    expect(f.dueDay >= '2026-12-08' && f.dueDay <= '2026-12-14').toBe(true);
    // A certificate earned before the rollout whose natural day falls before it is seeded too.
    expect(freshnessOf({ certificate: cert, entry: null, dayKey: '2026-12-02', id: 'a' }).due).toBe(false);
    // One earned after the rollout keeps its natural day.
    expect(freshnessOf({ certificate: { at: '2026-12-09T10:00:00Z' }, entry: null, dayKey: '2026-12-10', id: 'a' })).toMatchObject({ dueDay: '2026-12-10', due: true });
  });

  it('a legacy certificate with no date is seeded like an old one', () => {
    const f = freshnessOf({ certificate: { at: null, provenance: 'legacy' }, entry: null, dayKey: '2026-12-08', id: 'a' });
    expect(f.dueDay >= '2026-12-08' && f.dueDay <= '2026-12-14').toBe(true);
  });

  it('normalizeFreshness reads the day of a YAML date and of a full timestamp', () => {
    // js-yaml reads an unquoted `rolloutDay: 2026-12-09` as a Date; the kiosk then receives it as a timestamp string.
    expect(normalizeFreshness({ rolloutDay: new Date('2026-12-09T00:00:00Z') })).toEqual({ rolloutDay: '2026-12-09' });
    expect(normalizeFreshness({ rolloutDay: '2026-12-09T00:00:00.000Z' })).toEqual({ rolloutDay: '2026-12-09' });
    expect(normalizeFreshness({ rolloutDay: new Date('nope') })).toEqual({ rolloutDay: '2026-12-08' });
  });

  it('normalizeFreshness keeps a valid day and replaces anything else with the default', () => {
    expect(normalizeFreshness({ rolloutDay: '2027-01-04' })).toEqual({ rolloutDay: '2027-01-04' });
    expect(normalizeFreshness(undefined)).toEqual({ rolloutDay: '2026-12-08' });
    expect(normalizeFreshness({ rolloutDay: 'soon' })).toEqual({ rolloutDay: '2026-12-08' });
    expect(normalizeFreshness({ rolloutDay: '2026-13-40' })).toEqual({ rolloutDay: '2026-12-08' });
  });
});
