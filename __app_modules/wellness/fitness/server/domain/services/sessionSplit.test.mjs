// @vitest-environment node
import { test } from 'vitest';
import assert from 'node:assert/strict';
import {
  isCumulativeKey, zoneToColor, splitDecodedSeries, computeSplitTick, recomputeSummaryForPart,
  allocateBucketsRedistribute
} from "./sessionSplit.mjs";

const COLORS = ['blue', 'green', 'yellow', 'orange', 'red'];
const sum = (o) => COLORS.reduce((s, c) => s + (o[c] || 0), 0);

test('isCumulativeKey: cumulative suffixes only', () => {
  assert.equal(isCumulativeKey('user_3:beats'), true);
  assert.equal(isCumulativeKey('user_3:rings'), true);
  assert.equal(isCumulativeKey('bike:10101:rotations'), true);
  assert.equal(isCumulativeKey('vib:step-platform:impacts'), true);
  assert.equal(isCumulativeKey('global:rings'), true);
  assert.equal(isCumulativeKey('user_3:hr'), false);
  assert.equal(isCumulativeKey('user_3:zone'), false);
  assert.equal(isCumulativeKey('bike:10101:rpm'), false);
  assert.equal(isCumulativeKey('device:90001:heart-rate'), false);
});

test('zoneToColor: standard mapping', () => {
  assert.equal(zoneToColor('cool'), 'blue');
  assert.equal(zoneToColor('active'), 'green');
  assert.equal(zoneToColor('warm'), 'yellow');
  assert.equal(zoneToColor('hot'), 'orange');
  assert.equal(zoneToColor('fire'), 'red');
  assert.equal(zoneToColor('bogus'), null);
});

test('computeSplitTick rounds (splitTs - startAbs)/intervalMs', () => {
  assert.equal(computeSplitTick({ splitTs: 1000 + 233 * 5000, startAbsMs: 1000, intervalMs: 5000 }), 233);
});

test('splitDecodedSeries: instantaneous sliced, cumulative re-zeroed in part2', () => {
  const decoded = {
    'user_3:hr':    [100, 110, 120, 130, 140],   // instantaneous
    'user_3:rings': [10, 20, 30, 40, 50],         // cumulative
  };
  const { part1, part2 } = splitDecodedSeries(decoded, 2); // split at tick 2

  assert.deepEqual(part1['user_3:hr'], [100, 110]);
  assert.deepEqual(part2['user_3:hr'], [120, 130, 140]);

  assert.deepEqual(part1['user_3:rings'], [10, 20]);
  // baseline = part1 last = 20 → part2 re-zeroed
  assert.deepEqual(part2['user_3:rings'], [10, 20, 30]);
});

test('splitDecodedSeries: cumulative re-zero carries nulls forward for baseline', () => {
  const decoded = { 'x:beats': [5, null, 9, 12, 15] };
  const { part2 } = splitDecodedSeries(decoded, 3); // baseline = value at idx 2 = 9
  assert.deepEqual(part2['x:beats'], [3, 6]); // 12-9, 15-9
});

test('recomputeSummaryForPart maps zone SYMBOLS (a/w/h) to color buckets + full-name minutes', () => {
  // zones stored as single-char symbols (ZONE_SYMBOL_MAP); rings cumulative.
  const series = {
    'user_3:hr': [120, 130, 140],
    'user_3:zone': ['a', 'w', 'h'],   // active, warm, hot
    'user_3:rings': [10, 25, 40],     // deltas: 10, 15, 15
  };
  const { summary } = recomputeSummaryForPart({
    series, slugs: ['user_3'], events: [], intervalMs: 5000, ringTimeUnitMs: 5000,
  });
  assert.equal(summary.rings.total, 40);
  assert.equal(summary.rings.buckets.green, 10);   // active tick delta
  assert.equal(summary.rings.buckets.yellow, 15);  // warm tick delta
  assert.equal(summary.rings.buckets.orange, 15);  // hot tick delta
  assert.deepEqual(Object.keys(summary.participants.user_3.zone_minutes).sort(), ['active', 'hot', 'warm']);
});

test('allocateBucketsRedistribute: preserves per-color totals AND per-part ring totals exactly', () => {
  const orig = { blue: 0, green: 1060, yellow: 1578, orange: 435, red: 30 };
  const est1 = { blue: 100, green: 600, yellow: 200, orange: 50, red: 0 };
  const est2 = { blue: 244, green: 1310, yellow: 473, orange: 126, red: 0 };
  const total1 = 558, total2 = 2545; // exact per-user ring sums (558+2545=3103=sum(orig))

  const { part1, part2 } = allocateBucketsRedistribute(orig, est1, est2, total1, total2);

  // Per-color totals reconcile to the original EXACTLY.
  for (const c of COLORS) {
    assert.equal((part1[c] || 0) + (part2[c] || 0), orig[c], `color ${c} reconciles`);
  }
  // Per-part bucket sums equal each part's exact ring total.
  assert.equal(sum(part1), total1);
  assert.equal(sum(part2), total2);
  // A color with zero original stays zero in both parts.
  assert.equal(part1.blue, 0);
  assert.equal(part2.blue, 0);
});

test('recomputeSummaryForPart excludes participants below the HR-sample threshold (no-HR ghosts)', () => {
  const series = {
    'ghost:hr': [95, null, null, null],          // 1 sample — a blip, not a participant
    'real:hr':  [120, 121, 122, 123],            // 4 samples — genuinely present
    'ghost:zone': ['a', null, null, null], 'real:zone': ['a', 'a', 'w', 'w'],
    'ghost:rings': [0, 0, 0, 0], 'real:rings': [1, 2, 3, 4],
  };
  const { summary } = recomputeSummaryForPart({
    series, slugs: ['ghost', 'real'], events: [], intervalMs: 5000, ringTimeUnitMs: 5000, minHrSamples: 3,
  });
  assert.deepEqual(Object.keys(summary.participants), ['real']);
});

test('recomputeSummaryForPart still counts rings a below-threshold participant earned', () => {
  // A strap that connects a few ticks before the split earns rings in part 1.
  // Leaving them out of the total breaks the split's ring reconciliation even
  // though the per-participant series reconcile (2026-10-09, 381 vs 383).
  const series = {
    'late:hr':  [null, null, 110, 112],          // 2 samples — below threshold
    'real:hr':  [120, 121, 122, 123],
    'late:zone': [null, null, 'w', 'w'], 'real:zone': ['a', 'a', 'w', 'w'],
    'late:rings': [null, null, 1, 2], 'real:rings': [1, 2, 3, 4],
  };
  const { summary, treasureBox } = recomputeSummaryForPart({
    series, slugs: ['late', 'real'], events: [], intervalMs: 5000, ringTimeUnitMs: 5000, minHrSamples: 3,
  });
  assert.deepEqual(Object.keys(summary.participants), ['real']);
  assert.equal(treasureBox.totalRings, 6);
  assert.equal(summary.rings.total, 6);
});

test('recomputeSummaryForPart marks the longest media as primary (so the part stands alone)', () => {
  const series = { 'user_3:hr': [120, 130], 'user_3:zone': ['a', 'w'], 'user_3:rings': [5, 10] };
  const events = [
    { type: 'media', timestamp: 1, data: { contentId: 'plex:1', grandparentTitle: 'Short Show', start: 0, end: 60000 } },
    { type: 'media', timestamp: 2, data: { contentId: 'plex:2', grandparentTitle: 'Long Show', start: 60000, end: 600000 } },
  ];
  const { summary } = recomputeSummaryForPart({ series, slugs: ['user_3'], events, intervalMs: 5000, ringTimeUnitMs: 5000 });
  const primaries = summary.media.filter(m => m.primary === true);
  assert.equal(primaries.length, 1, 'exactly one primary');
  assert.equal(primaries[0].contentId, 'plex:2', 'longest-duration media is primary');
});

test('allocateBucketsRedistribute: zero-weight color falls back to ring-share', () => {
  const orig = { blue: 0, green: 0, yellow: 0, orange: 0, red: 30 };
  const est1 = { red: 0 }, est2 = { red: 0 }; // no activity signal for red
  const { part1, part2 } = allocateBucketsRedistribute(orig, est1, est2, 10, 20);
  assert.equal(part1.red + part2.red, 30);   // total preserved
  assert.equal(sum(part1), 10);              // part totals exact
  assert.equal(sum(part2), 20);
});

test('allocateBucketsRedistribute: preserves custom bonus-ring buckets', () => {
  const colors = ['blue', 'green', 'yellow', 'orange', 'red', '#e0a85b'];
  const orig = { blue: 0, green: 4, yellow: 0, orange: 0, red: 0, '#e0a85b': 1 };
  const { part1, part2 } = allocateBucketsRedistribute(orig, { green: 2 }, { green: 2 }, 2, 3);

  for (const color of colors) {
    assert.equal((part1[color] || 0) + (part2[color] || 0), orig[color] || 0);
  }
  assert.equal(colors.reduce((total, color) => total + (part1[color] || 0), 0), 2);
  assert.equal(colors.reduce((total, color) => total + (part2[color] || 0), 0), 3);
});

test('recomputeSummaryForPart counts only success and failed challenges alongside neutral ones', () => {
  const series = { 'user_3:hr': [120, 130], 'user_3:zone': ['a', 'w'], 'user_3:rings': [5, 10] };
  const events = [
    { type: 'challenge', data: { result: 'success' } },
    { type: 'challenge', data: { result: 'failed' } },
    { type: 'challenge', data: { result: 'abandoned' } },
  ];
  const { summary } = recomputeSummaryForPart({ series, slugs: ['user_3'], events, intervalMs: 5000, ringTimeUnitMs: 5000 });
  assert.deepEqual(summary.challenges, { total: 2, succeeded: 1, failed: 1 });
});
