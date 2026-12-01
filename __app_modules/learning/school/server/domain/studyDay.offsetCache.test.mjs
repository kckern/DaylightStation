import { describe, expect, it } from 'vitest';
import { offsetMinutesFor } from './studyDay.mjs';

// 2026-11-30 perf: offsets are kept per timezone and UTC minute. The kept
// answer must equal a fresh one for every instant, DST transitions included.
function fresh(timezone, epochMs) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: timezone, hour12: false, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date(epochMs)).map((p) => [p.type, p.value]));
  const asUTC = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day),
    Number(parts.hour) % 24, Number(parts.minute), Number(parts.second));
  return Math.round((asUTC - epochMs) / 60000);
}

describe('offsetMinutesFor (kept per minute)', () => {
  it('equals a fresh computation on both sides of each DST transition, asked in any order', () => {
    const zones = ['America/Los_Angeles', 'Europe/London', 'Australia/Lord_Howe', 'Asia/Kolkata'];
    const springLA = Date.parse('2026-03-08T10:00:00Z'); // 02:00 PST -> 03:00 PDT
    const fallLA = Date.parse('2026-11-01T09:00:00Z'); // 02:00 PDT -> 01:00 PST
    const instants = [];
    for (const edge of [springLA, fallLA, Date.parse('2026-10-25T01:00:00Z'), Date.parse('2026-04-04T15:00:00Z')]) {
      for (let s = -180; s <= 180; s += 7) instants.push(edge + s * 1000 + (s % 3) * 333);
    }
    for (const zone of zones) {
      // Ask late-in-minute first, then early, then again: the kept answer must not depend on order.
      // `===`: a zero offset may come back as -0 or +0 (Math.round of a few
      // negative milliseconds), with or without the cache; arithmetic cannot tell.
      for (const t of [...instants].reverse()) expect(offsetMinutesFor(zone, t) === fresh(zone, t)).toBe(true);
      for (const t of instants) expect(offsetMinutesFor(zone, t) === fresh(zone, t)).toBe(true);
    }
    expect(offsetMinutesFor('America/Los_Angeles', springLA - 1)).toBe(-480);
    expect(offsetMinutesFor('America/Los_Angeles', springLA)).toBe(-420);
    expect(offsetMinutesFor(null, springLA)).toBe(0);
    expect(offsetMinutesFor('Not/AZone', springLA)).toBe(0);
  });
});
