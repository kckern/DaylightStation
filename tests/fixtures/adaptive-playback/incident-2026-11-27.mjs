/**
 * Production incident 2026-11-27 21:54 PST (2026-11-28 05:54:41Z): a 1080p HEVC
 * Main 10 film (10474 s, re-encoded by Plex because 10-bit cannot be copied)
 * played on a screen while the host was saturated. Every ~6 s the playhead
 * starved for ~1.8 s with ~0.08 s buffered ahead and the buffer growing at
 * ~0.68x real time. Three 1 ms "nudges" spent the recovery budget; the player
 * was held as exhausted at +497 s. A fresh mint at the same caps (Retry) then
 * played clean, so lowering quality is a remedy, not a proven necessity.
 *
 * Extracted verbatim from the log store (`playback.stalled`, `playback.seek`,
 * `playback.recovery-strategy`), times in ms after the first row (the start
 * seek). Analysis: ops:docs/_wip/audits/2026-11-28-adaptive-playback-gap-analysis.md
 */
export const INCIDENT_2026_11_27 = Object.freeze({
  contentId: 'plex:778763',
  expectedConversion: 'video',
  playingHeight: 1080,
  exhaustedAtMs: 497226,
  stalls: Object.freeze([{atMs: 52051, bufferAheadSec: 0.072, growthRate: 0.533, stallDurationMs: 1786}, {atMs: 58275, bufferAheadSec: 0.083, growthRate: 0.682, stallDurationMs: 1896}, {atMs: 64402, bufferAheadSec: 0.081, growthRate: 0.682, stallDurationMs: 1899}, {atMs: 70377, bufferAheadSec: 0.084, growthRate: 0.503, stallDurationMs: 1642}, {atMs: 76721, bufferAheadSec: 0.092, growthRate: 0.681, stallDurationMs: 1898}, {atMs: 82792, bufferAheadSec: 0.09, growthRate: 0.682, stallDurationMs: 1896}, {atMs: 88897, bufferAheadSec: 0.093, growthRate: 0.68, stallDurationMs: 1899}, {atMs: 95113, bufferAheadSec: 0.096, growthRate: 0.75, stallDurationMs: 1608}, {atMs: 101497, bufferAheadSec: 0.078, growthRate: 0.682, stallDurationMs: 1878}, {atMs: 107642, bufferAheadSec: 0.082, growthRate: 0.681, stallDurationMs: 1912}, {atMs: 113726, bufferAheadSec: 0.081, growthRate: 0.681, stallDurationMs: 1915}, {atMs: 119803, bufferAheadSec: 0.085, growthRate: 0.681, stallDurationMs: 1893}, {atMs: 126193, bufferAheadSec: 0.092, growthRate: 0.678, stallDurationMs: 1987}, {atMs: 145148, bufferAheadSec: 0.075, growthRate: 0.53, stallDurationMs: 1719}, {atMs: 151441, bufferAheadSec: 0.087, growthRate: 0.681, stallDurationMs: 1867}, {atMs: 157559, bufferAheadSec: 0.091, growthRate: 0.682, stallDurationMs: 1884}, {atMs: 164793, bufferAheadSec: 0.08, growthRate: 0.674, stallDurationMs: 2026}, {atMs: 173792, bufferAheadSec: 0.092, growthRate: 0.678, stallDurationMs: 1879}, {atMs: 180539, bufferAheadSec: 0.091, growthRate: 0.672, stallDurationMs: 1906}, {atMs: 187187, bufferAheadSec: 0.099, growthRate: 0.678, stallDurationMs: 1877}, {atMs: 193439, bufferAheadSec: 0.079, growthRate: 0.748, stallDurationMs: 1643}, {atMs: 199937, bufferAheadSec: 0.082, growthRate: 0.748, stallDurationMs: 1653}, {atMs: 206427, bufferAheadSec: 0.077, growthRate: 0.749, stallDurationMs: 1653}, {atMs: 212777, bufferAheadSec: 0.085, growthRate: 0.68, stallDurationMs: 1907}, {atMs: 218855, bufferAheadSec: 0.093, growthRate: 0.682, stallDurationMs: 1884}, {atMs: 236896, bufferAheadSec: 0.087, growthRate: 0.536, stallDurationMs: 1662}, {atMs: 243228, bufferAheadSec: 0.085, growthRate: 0.68, stallDurationMs: 1865}, {atMs: 249796, bufferAheadSec: 0.086, growthRate: 0.673, stallDurationMs: 1949}, {atMs: 256398, bufferAheadSec: 0.091, growthRate: 0.68, stallDurationMs: 1962}, {atMs: 262418, bufferAheadSec: 0.098, growthRate: 0.682, stallDurationMs: 1868}, {atMs: 268591, bufferAheadSec: 0.09, growthRate: 0.678, stallDurationMs: 1909}, {atMs: 274861, bufferAheadSec: 0.078, growthRate: 0.747, stallDurationMs: 1650}, {atMs: 281235, bufferAheadSec: 0.077, growthRate: 0.682, stallDurationMs: 1883}, {atMs: 287329, bufferAheadSec: 0.085, growthRate: 0.739, stallDurationMs: 1637}, {atMs: 293577, bufferAheadSec: 0.085, growthRate: 0.75, stallDurationMs: 1633}, {atMs: 300257, bufferAheadSec: 0.089, growthRate: 0.676, stallDurationMs: 1955}, {atMs: 306599, bufferAheadSec: 0.085, growthRate: 0.681, stallDurationMs: 1834}, {atMs: 325050, bufferAheadSec: 0.077, growthRate: 0.536, stallDurationMs: 1750}, {atMs: 331872, bufferAheadSec: 0.084, growthRate: 0.682, stallDurationMs: 1884}, {atMs: 339355, bufferAheadSec: 0.083, growthRate: 0.682, stallDurationMs: 1947}, {atMs: 345385, bufferAheadSec: 0.09, growthRate: 0.682, stallDurationMs: 1882}, {atMs: 351540, bufferAheadSec: 0.089, growthRate: 0.682, stallDurationMs: 1928}, {atMs: 357587, bufferAheadSec: 0.092, growthRate: 0.682, stallDurationMs: 1895}, {atMs: 363698, bufferAheadSec: 0.078, growthRate: 0.682, stallDurationMs: 1904}, {atMs: 369774, bufferAheadSec: 0.074, growthRate: 0.682, stallDurationMs: 1920}, {atMs: 375841, bufferAheadSec: 0.081, growthRate: 0.682, stallDurationMs: 1886}, {atMs: 394145, bufferAheadSec: 0.09, growthRate: 0.682, stallDurationMs: 1905}, {atMs: 412883, bufferAheadSec: 0.085, growthRate: 0.534, stallDurationMs: 1953}, {atMs: 434025, bufferAheadSec: 0.089, growthRate: 0.742, stallDurationMs: 1632}, {atMs: 456065, bufferAheadSec: 0.072, growthRate: 0.744, stallDurationMs: 1675}, {atMs: 476117, bufferAheadSec: 0.048, growthRate: 0.735, stallDurationMs: 1641}]
),
  seeks: Object.freeze([{atMs: 296, source: 'programmatic'}, {atMs: 133031, source: 'programmatic'}, {atMs: 225664, source: 'programmatic'}, {atMs: 313408, source: 'programmatic'}]
),
  nudges: Object.freeze([132999,225657,313402]
),
});

export default INCIDENT_2026_11_27;
