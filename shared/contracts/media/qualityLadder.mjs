/**
 * qualityLadder — automatic quality step-down for a video that cannot be
 * delivered at real time.
 *
 * 2026-11-27: a 1080p HEVC Main 10 film (re-encoded, 10-bit cannot be copied)
 * starved every ~6 s on a saturated host; the buffer grew at ~0.68x real time.
 * The player measured that on every stall and only logged it: three 1 ms
 * nudges spent the recovery budget and the film was held as exhausted after
 * eight minutes. Nothing ever asked for a cheaper rendition.
 *
 * This module is the decision, nothing else (pure, clock injected, shared by
 * the browser and the server so the rung table means the same on both):
 * - `normalizeQualityLadder` — the household policy (player config
 *   `adaptive_quality`), default OFF, never throws on bad config.
 * - `ladderApplies` — may the ladder run for this display and this stream?
 *   Only for a video re-encode (copy and direct play cannot get cheaper by
 *   asking), never when the person said `adaptive=false`.
 * - `decideDeliveryDeficit` — recurring starvation with the buffer growing
 *   below real time (a slow encoder or link), as opposed to a link that is
 *   dead (growth ~0: the jolt ladder's job) or one that keeps up.
 * - `classifyDeliveryLimit` — from the Player's fragment timings, is the
 *   encoder behind (long wait for the first byte) or the link slow (quick first
 *   byte, long transfer)? 2026-11-27: every 3 s segment waited ~6 s for its
 *   first byte and transferred in ~50 ms — the encoder.
 * - `nextRung` — the next lower rung in the provider-neutral quality
 *   vocabulary (`maxResolution`, `maxVideoBitrate` kbps), with dwell, floor
 *   and a per-visit step cap so it can never loop. An encoder limit (or an
 *   unknown one) lowers resolution — encoder work scales with pixels; a link
 *   limit lowers bitrate first, keeping resolution (`when: link` rungs).
 *
 * Reference: __docs/reference/player/playback-quality.md (Automatic step-down).
 */

const RESOLUTIONS = ['240', '360', '480', '720', '1080', '1440', '2160'];

const DEFAULT_RUNGS = Object.freeze([
  Object.freeze({ maxResolution: '1080', maxVideoBitrate: 8000 }),
  // Taken only for a link limit: half the bytes at the same picture size.
  Object.freeze({ maxResolution: '1080', maxVideoBitrate: 4000, when: 'link' }),
  Object.freeze({ maxResolution: '720', maxVideoBitrate: 4000 }),
  Object.freeze({ maxResolution: '480', maxVideoBitrate: 2000 }),
]);

export const DEFAULT_QUALITY_LADDER = Object.freeze({
  enabled: false,
  // Display ids (`?device=` / screen id). Empty = every display.
  displays: Object.freeze([]),
  rungs: DEFAULT_RUNGS,
  floor: '480',
  // Re-mint once at the same rung before lowering (a fresh encode session
  // recovered the 2026-11-27 film at the same caps).
  remintFirst: false,
  deficit: Object.freeze({
    windowMs: 60_000,
    minStalls: 3,
    // A stall with this much buffered ahead is the decoder, not delivery.
    maxBufferAheadSec: 1,
    // Median growth below this is "nothing arrives" (the jolt ladder's case).
    minGrowthRate: 0.1,
    // Median growth at or above this is keeping up.
    maxGrowthRate: 0.95,
    // Stalls this soon after a start or a person's seek are startup, not deficit.
    seekSettleMs: 5_000,
  }),
  // Which limit a deficit is: fragments slower than real time inside the
  // window, judged by the median share of each request spent waiting for the
  // first byte.
  delivery: Object.freeze({
    windowMs: 60_000,
    minSlowFragments: 3,
    encoderWaitShare: 0.6,
    linkWaitShare: 0.4,
  }),
  // Three 3 s segments plus encoder warm-up before judging the new rung.
  dwellMs: 45_000,
  maxSteps: 2,
});

const resolutionOf = (value) => {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const s = String(value).replace(/p$/i, '');
  return RESOLUTIONS.includes(s) ? s : null;
};
const posInt = (value) => (Number.isSafeInteger(Number(value)) && Number(value) > 0 ? Number(value) : null);
const posNum = (value) => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null);
const pick = (obj, camel, snake) => (obj?.[camel] !== undefined ? obj[camel] : obj?.[snake]);

function normalizeRungs(raw) {
  if (!Array.isArray(raw)) return null;
  const rungs = [];
  for (const r of raw) {
    const maxResolution = resolutionOf(pick(r, 'maxResolution', 'max_resolution'));
    const maxVideoBitrate = posInt(pick(r, 'maxVideoBitrate', 'max_video_bitrate'));
    if (!maxResolution || !maxVideoBitrate) return null;
    if (r.when != null && r.when !== 'link') return null;
    if (rungs.some((x) => x.maxResolution === maxResolution && x.maxVideoBitrate === maxVideoBitrate)) return null;
    rungs.push(Object.freeze({ maxResolution, maxVideoBitrate, ...(r.when === 'link' ? { when: 'link' } : {}) }));
  }
  if (rungs.length < 2) return null;
  return Object.freeze(rungs.sort((a, b) => (Number(b.maxResolution) - Number(a.maxResolution)) || (b.maxVideoBitrate - a.maxVideoBitrate)));
}

/**
 * The household policy from player config (`adaptive_quality`, YAML
 * snake_case or camelCase). Any malformed field keeps its default: a typo in
 * config must never break playback or switch the ladder on.
 */
export function normalizeQualityLadder(raw) {
  const d = DEFAULT_QUALITY_LADDER;
  if (!raw || typeof raw !== 'object') return d;
  const deficitRaw = raw.deficit && typeof raw.deficit === 'object' ? raw.deficit : {};
  const secs = (camel, snake, fallbackMs) => {
    const ms = posNum(pick(deficitRaw, camel, undefined));
    const s = posNum(deficitRaw[snake]);
    return ms ?? (s != null ? s * 1000 : fallbackMs);
  };
  const rate = (key, snake, fallback) => {
    const v = pick(deficitRaw, key, snake);
    return typeof v === 'number' && v >= 0 && v <= 2 ? v : fallback;
  };
  const deficit = Object.freeze({
    windowMs: secs('windowMs', 'window_seconds', d.deficit.windowMs),
    minStalls: posInt(pick(deficitRaw, 'minStalls', 'min_stalls')) ?? d.deficit.minStalls,
    maxBufferAheadSec: posNum(pick(deficitRaw, 'maxBufferAheadSec', 'max_buffer_ahead_seconds')) ?? d.deficit.maxBufferAheadSec,
    minGrowthRate: rate('minGrowthRate', 'min_growth_rate', d.deficit.minGrowthRate),
    maxGrowthRate: rate('maxGrowthRate', 'max_growth_rate', d.deficit.maxGrowthRate),
    seekSettleMs: secs('seekSettleMs', 'seek_settle_seconds', d.deficit.seekSettleMs),
  });
  const deliveryRaw = raw.delivery && typeof raw.delivery === 'object' ? raw.delivery : {};
  const share = (camel, snake, fallback) => {
    const v = pick(deliveryRaw, camel, snake);
    return typeof v === 'number' && v >= 0 && v <= 1 ? v : fallback;
  };
  const dWindowS = posNum(deliveryRaw.window_seconds);
  const delivery = Object.freeze({
    windowMs: posNum(deliveryRaw.windowMs) ?? (dWindowS != null ? dWindowS * 1000 : d.delivery.windowMs),
    minSlowFragments: posInt(pick(deliveryRaw, 'minSlowFragments', 'min_slow_fragments')) ?? d.delivery.minSlowFragments,
    encoderWaitShare: share('encoderWaitShare', 'encoder_wait_share', d.delivery.encoderWaitShare),
    linkWaitShare: share('linkWaitShare', 'link_wait_share', d.delivery.linkWaitShare),
  });
  const floor = resolutionOf(raw.floor) ?? d.floor;
  const rungs = (normalizeRungs(raw.rungs) ?? d.rungs).filter((r) => Number(r.maxResolution) >= Number(floor));
  const dwellRaw = posNum(raw.dwellMs) ?? (posNum(raw.dwell_seconds) != null ? raw.dwell_seconds * 1000 : null);
  const displays = Array.isArray(raw.displays) && raw.displays.every((x) => typeof x === 'string' && x)
    ? Object.freeze([...raw.displays]) : d.displays;
  const remint = pick(raw, 'remintFirst', 'remint_first');
  return Object.freeze({
    enabled: raw.enabled === true,
    displays,
    rungs: Object.freeze(rungs.length ? rungs : d.rungs),
    floor,
    remintFirst: remint === true,
    deficit,
    delivery,
    dwellMs: dwellRaw ?? d.dwellMs,
    maxSteps: posInt(pick(raw, 'maxSteps', 'max_steps')) ?? d.maxSteps,
  });
}

/**
 * @param {object} p
 * @param {object} p.policy               normalizeQualityLadder() result
 * @param {string|null} p.deviceId        this display
 * @param {'none'|'remux'|'audio'|'video'|null} p.expectedConversion  from the play response
 * @param {object} [p.quality]            quality intent in force (adaptive=false opts out)
 * @returns {{applies: boolean, reason: string|null}}
 */
export function ladderApplies({ policy, deviceId = null, expectedConversion = null, quality = {} }) {
  if (!policy?.enabled) return { applies: false, reason: 'disabled' };
  if (quality?.adaptive === false) return { applies: false, reason: 'adaptive-off' };
  if (expectedConversion !== 'video') return { applies: false, reason: 'no-video-encode' };
  if (policy.displays?.length && !policy.displays.includes(deviceId)) return { applies: false, reason: 'display-not-listed' };
  return { applies: true, reason: null };
}

const median = (values) => {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  const m = s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
  return Math.round(m * 1000) / 1000;
};

/** Seeks a person made, and the start of play, settle the buffer; the player's own nudges do not. */
const SETTLING_SEEKS = new Set(['user', 'start']);

/**
 * Is delivery behind real time? Judges declared stalls (`playback.stalled`
 * evidence) inside a rolling window.
 * @param {object} p
 * @param {{atMs:number, bufferAheadSec:number|null, growthRate:number|null}[]} p.stalls
 * @param {number} p.now
 * @param {number} [p.sinceMs]   only stalls after this count (the last step)
 * @param {{atMs:number, source:string}[]} [p.seeks]
 * @param {object} p.policy
 * @returns {{deficit:boolean, reason:string, evidence:{stallCount:number, medianGrowthRate:number|null, windowMs:number}}}
 */
export function decideDeliveryDeficit({ stalls = [], now, sinceMs = -Infinity, seeks = [], policy }) {
  const d = policy.deficit;
  const settles = seeks.filter((s) => SETTLING_SEEKS.has(s?.source)).map((s) => s.atMs);
  const starved = stalls.filter((s) => s.atMs <= now && now - s.atMs <= d.windowMs && s.atMs > sinceMs
    && !settles.some((at) => s.atMs >= at && s.atMs - at < d.seekSettleMs)
    && typeof s.bufferAheadSec === 'number' && s.bufferAheadSec < d.maxBufferAheadSec);
  const medianGrowthRate = median(starved.map((s) => s.growthRate).filter((r) => typeof r === 'number' && Number.isFinite(r)));
  const evidence = { stallCount: starved.length, medianGrowthRate, windowMs: d.windowMs };
  if (starved.length < d.minStalls) return { deficit: false, reason: 'too-few-stalls', evidence };
  if (medianGrowthRate == null) return { deficit: false, reason: 'no-evidence', evidence };
  if (medianGrowthRate >= d.maxGrowthRate) return { deficit: false, reason: 'keeping-up', evidence };
  if (medianGrowthRate < d.minGrowthRate) return { deficit: false, reason: 'no-delivery', evidence };
  return { deficit: true, reason: 'delivery-below-realtime', evidence };
}

/**
 * Which limit is behind a deficit, from the Player's fragment timings
 * (`playback.delivery-observation`: firstByteDurationMs, requestDurationMs,
 * mediaSeconds). Only fragments that took longer than the media they carry
 * count. A request spent mostly waiting for its first byte is a server that
 * had not produced the segment yet (the encoder); one whose first byte came
 * quickly but whose body was slow is the link.
 * @returns {{limit:'encoder'|'link'|'unknown', evidence:{slowFragments:number, medianWaitShare:number|null, windowMs:number}}}
 */
export function classifyDeliveryLimit({ deliveries = [], now, policy }) {
  const d = policy.delivery ?? DEFAULT_QUALITY_LADDER.delivery;
  const slow = deliveries.filter((f) => f && f.atMs <= now && now - f.atMs <= d.windowMs
    && Number.isFinite(f.firstByteDurationMs) && Number.isFinite(f.requestDurationMs) && f.requestDurationMs > 0
    && Number.isFinite(f.mediaSeconds) && f.mediaSeconds > 0 && f.requestDurationMs > f.mediaSeconds * 1000);
  const medianWaitShare = median(slow.map((f) => Math.min(1, f.firstByteDurationMs / f.requestDurationMs)));
  const evidence = { slowFragments: slow.length, medianWaitShare, windowMs: d.windowMs };
  if (slow.length < d.minSlowFragments || medianWaitShare == null) return { limit: 'unknown', evidence };
  if (medianWaitShare >= d.encoderWaitShare) return { limit: 'encoder', evidence };
  if (medianWaitShare <= d.linkWaitShare) return { limit: 'link', evidence };
  return { limit: 'unknown', evidence };
}

/**
 * The next rung down from what is playing.
 * @param {object} p
 * @param {number|null} p.playingHeight  the picture's videoHeight (0/null unknown)
 * @param {object} p.quality             caps in force (a person's, or an earlier step's)
 * @param {{atMs:number, reason?:string}[]} p.steps  steps taken this visit
 * @param {number} p.now
 * @param {object} p.policy
 * @param {'encoder'|'link'|'unknown'} [p.limit]  classifyDeliveryLimit(); unknown acts as encoder
 * @returns {{action:'step', from:object, to:object, reason:'lower'|'lower-bitrate'|'remint'}
 *   | {action:'hold', reason:'step-cap'|'dwell'|'unknown-rung'|'at-floor', retryInMs?:number}}
 */
export function nextRung({ playingHeight = null, quality = {}, steps = [], now, policy, limit = 'unknown' }) {
  if (steps.length >= policy.maxSteps) return { action: 'hold', reason: 'step-cap' };
  const last = steps[steps.length - 1];
  if (last && now - last.atMs < policy.dwellMs) return { action: 'hold', reason: 'dwell', retryInMs: policy.dwellMs - (now - last.atMs) };
  const capped = resolutionOf(quality?.maxResolution);
  const height = Number(playingHeight);
  const current = capped != null ? Number(capped) : (Number.isFinite(height) && height > 0 ? height : null);
  if (current == null) return { action: 'hold', reason: 'unknown-rung' };
  const ceiling = posInt(quality?.maxVideoBitrate);
  const withCeiling = (r) => ({ maxResolution: r.maxResolution, maxVideoBitrate: ceiling ? Math.min(r.maxVideoBitrate, ceiling) : r.maxVideoBitrate });
  const atCurrent = policy.rungs.filter((r) => Number(r.maxResolution) === current);
  const fromRung = atCurrent.find((r) => r.maxVideoBitrate === ceiling) ?? atCurrent.find((r) => r.when !== 'link') ?? atCurrent[0];
  const from = fromRung ? withCeiling(fromRung) : { maxResolution: resolutionOf(current) ?? String(current), maxVideoBitrate: ceiling ?? null };
  if (policy.remintFirst && !steps.some((s) => s.reason === 'remint')) return { action: 'step', from, to: from, reason: 'remint' };
  const aboveFloor = (r) => Number(r.maxResolution) >= Number(policy.floor);
  if (limit === 'link' && from.maxVideoBitrate != null) {
    // Fewer bytes first, keeping the picture size where a rung allows it.
    const lowerBitrate = policy.rungs.find((r) => Number(r.maxResolution) <= current && aboveFloor(r)
      && r.maxVideoBitrate < from.maxVideoBitrate);
    if (lowerBitrate) return { action: 'step', from, to: withCeiling(lowerBitrate), reason: 'lower-bitrate' };
    return { action: 'hold', reason: 'at-floor' };
  }
  const lower = policy.rungs.find((r) => r.when !== 'link' && Number(r.maxResolution) < current && aboveFloor(r));
  if (!lower) return { action: 'hold', reason: 'at-floor' };
  return { action: 'step', from, to: withCeiling(lower), reason: 'lower' };
}
