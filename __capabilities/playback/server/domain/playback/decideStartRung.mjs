/**
 * Risk memory: where the next play of a known-hard item starts.
 *
 * 2026-11-27: a 1080p HEVC Main 10 film starved for eight minutes on one
 * display, and nothing remembered it, so the next play of the same item would
 * have started the same way. The client ladder (shared/contracts/media/
 * qualityLadder.mjs) now steps a play down and reports the rung that held;
 * this module decides, from those reports, the ceiling a later play starts at.
 *
 * Pure, clock injected. An entry is keyed by (contentId, scopeKey,
 * environmentVersion): scopeKey is the display or the browser profile the
 * client reported (household choice, `risk_memory.scope`), environmentVersion
 * is the provider's transcode-policy version, so a policy change forgets
 * everything learned under the old one. Rungs are the ladder's own table, in
 * the provider-neutral quality vocabulary (`maxResolution`, `maxVideoBitrate`).
 *
 * Bounds on a wrong memory: entries expire (`expiry_days`, default 7, from the
 * last bad play) and `demote_after` healthy plays (default 3) at the start
 * rung raise it one rung; reaching the top rung forgets the entry.
 *
 * Reference: __docs/reference/player/playback-quality.md (Risk memory).
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const SCOPES = new Set(['display', 'client']);
const RESOLUTIONS = new Set(['240', '360', '480', '720', '1080', '1440', '2160']);

export const DEFAULT_RISK_MEMORY = Object.freeze({ scope: 'display', expiryDays: 7, demoteAfter: 3 });

export const OUTCOME_KINDS = Object.freeze(['stepped', 'held', 'floor', 'healthy']);

const posNum = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null);
const posInt = (v) => (Number.isSafeInteger(v) && v > 0 ? v : null);
const pick = (obj, camel, snake) => (obj?.[camel] !== undefined ? obj[camel] : obj?.[snake]);

/** `adaptive_quality.risk_memory` from player config; malformed fields keep defaults. */
export function normalizeRiskMemory(raw) {
  const d = DEFAULT_RISK_MEMORY;
  if (!raw || typeof raw !== 'object') return d;
  return Object.freeze({
    scope: SCOPES.has(raw.scope) ? raw.scope : d.scope,
    expiryDays: posNum(pick(raw, 'expiryDays', 'expiry_days')) ?? d.expiryDays,
    demoteAfter: posInt(pick(raw, 'demoteAfter', 'demote_after')) ?? d.demoteAfter,
  });
}

/** A person's quality choice: any cap or transcode mode, or adaptive=false. */
export function hasExplicitQuality(quality = {}) {
  if (!quality || typeof quality !== 'object') return false;
  return quality.maxResolution != null || quality.maxVideoBitrate != null
    || quality.transcode != null || quality.adaptive === false;
}

/**
 * The memory scope key for a play, from what the client reported: the display
 * id or the browser profile string, whichever the household scopes by. The
 * kind is part of the key, so switching `risk_memory.scope` never applies a
 * display's memory to a browser profile that happens to share its text.
 * @param {{display?: string|null, client?: string|null}} reported
 * @returns {string|null}
 */
export function scopeKeyFor(reported = {}, riskMemory = DEFAULT_RISK_MEMORY) {
  const value = reported?.[riskMemory.scope];
  return typeof value === 'string' && value !== '' ? `${riskMemory.scope}:${value}` : null;
}

/** A rung as the wire carries it, or null when it is not one. */
export function normalizeRung(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const maxResolution = typeof raw.maxResolution === 'string' || typeof raw.maxResolution === 'number'
    ? String(raw.maxResolution).replace(/p$/i, '') : null;
  const maxVideoBitrate = Number(raw.maxVideoBitrate);
  if (!RESOLUTIONS.has(maxResolution) || !Number.isSafeInteger(maxVideoBitrate) || maxVideoBitrate <= 0) return null;
  return { maxResolution, maxVideoBitrate };
}

const sameKey = (entry, key) => entry?.contentId === key?.contentId
  && entry?.scopeKey === key?.scopeKey && entry?.environmentVersion === key?.environmentVersion;

const expired = (entry, riskMemory, now) => {
  const at = Date.parse(entry?.recordedAt);
  return !Number.isFinite(at) || now - at > riskMemory.expiryDays * DAY_MS;
};

/**
 * The rungs a remembered start climbs: resolution rungs only. A `when: link`
 * rung (same resolution, lower bitrate) is for a slow link mid-play; a
 * remembered bitrate step keeps its own bitrate through `base` below.
 */
const startRungs = (policy) => policy.rungs.filter((r) => r.when !== 'link');

/** Index of the policy rung a rung sits on (rungs run highest first); below the floor reads as the floor. */
function rungIndex(rungs, rung) {
  const height = Number(rung.maxResolution);
  const i = rungs.findIndex((r) => Number(r.maxResolution) <= height);
  return i === -1 ? rungs.length - 1 : i;
}

/**
 * The ceiling an entry imposes now, before expiry: its recorded rung (held at
 * the floor), raised one rung per `demoteAfter` healthy plays.
 * @returns {{ceiling: object|null, reason: string}}
 */
function effectiveCeiling(entry, policy, riskMemory) {
  const rungs = startRungs(policy);
  const recorded = normalizeRung(entry.rung);
  if (!recorded) return { ceiling: null, reason: 'no-entry' };
  const index = rungIndex(rungs, recorded);
  const onRung = Number(rungs[index].maxResolution) === Number(recorded.maxResolution);
  const base = onRung ? { maxResolution: recorded.maxResolution, maxVideoBitrate: Math.min(recorded.maxVideoBitrate, rungs[index].maxVideoBitrate) } : { ...rungs[index] };
  const raises = Math.floor((Number(entry.healthyCount) || 0) / riskMemory.demoteAfter);
  const target = index - raises;
  if (target <= 0) {
    // The top resolution at a lower bitrate (a link step) is still a ceiling.
    if (raises === 0 && base.maxVideoBitrate < rungs[0].maxVideoBitrate) return { ceiling: base, reason: 'risk-memory' };
    return { ceiling: null, reason: raises > 0 ? 'demoted-to-top' : 'top-rung' };
  }
  if (raises > 0) return { ceiling: { ...rungs[target] }, reason: 'risk-memory-demoted' };
  return { ceiling: base, reason: 'risk-memory' };
}

/**
 * @param {object} p
 * @param {object[]} p.entries           remembered entries (any keys; filtered here)
 * @param {{contentId:string, scopeKey:string|null, environmentVersion:string}} p.key
 * @param {object} [p.quality]           the request's quality intent
 * @param {object} p.policy              normalizeQualityLadder() result
 * @param {object} p.riskMemory          normalizeRiskMemory() result
 * @param {number} p.now                 epoch ms
 * @returns {{ceiling: {maxResolution:string, maxVideoBitrate:number}|null, reason:string}}
 */
export function decideStartRung({ entries = [], key, quality = {}, policy, riskMemory = DEFAULT_RISK_MEMORY, now }) {
  if (!policy?.enabled) return { ceiling: null, reason: 'disabled' };
  if (hasExplicitQuality(quality)) return { ceiling: null, reason: 'explicit-quality' };
  if (!key?.scopeKey) return { ceiling: null, reason: 'no-scope' };
  const entry = entries.find((e) => sameKey(e, key));
  if (!entry) return { ceiling: null, reason: 'no-entry' };
  if (expired(entry, riskMemory, now)) return { ceiling: null, reason: 'expired' };
  return effectiveCeiling(entry, policy, riskMemory);
}

/**
 * The entry after one reported outcome. 'stepped' and 'floor' record the rung
 * that held or was reached; 'held' records the rung reached but never raises a
 * remembered one; 'healthy' at or above the start rung counts toward demotion.
 * @param {object|null} current          the remembered entry for this key
 * @param {{contentId, scopeKey, environmentVersion, kind, rung}} outcome  validated
 * @returns {{entry: object|null, change: 'recorded'|'healthy-counted'|'healthy-ignored'|'forgotten'|'none'}}
 */
export function applyPlaybackOutcome(current, outcome, { policy, riskMemory = DEFAULT_RISK_MEMORY, now }) {
  const live = current && !expired(current, riskMemory, now) ? current : null;
  const rung = normalizeRung(outcome.rung);
  const key = { contentId: outcome.contentId, scopeKey: outcome.scopeKey, environmentVersion: outcome.environmentVersion };
  const liveCeiling = live ? effectiveCeiling(live, policy, riskMemory).ceiling : null;

  if (outcome.kind === 'healthy') {
    if (!live) return { entry: null, change: current ? 'forgotten' : 'none' };
    if (!liveCeiling) return { entry: null, change: 'forgotten' };
    if (!rung || Number(rung.maxResolution) < Number(liveCeiling.maxResolution)) return { entry: live, change: 'healthy-ignored' };
    const next = { ...live, healthyCount: (Number(live.healthyCount) || 0) + 1 };
    if (!effectiveCeiling(next, policy, riskMemory).ceiling) return { entry: null, change: 'forgotten' };
    return { entry: next, change: 'healthy-counted' };
  }

  let recorded = rung;
  if (outcome.kind === 'held' && liveCeiling && Number(liveCeiling.maxResolution) < Number(rung.maxResolution)) recorded = liveCeiling;
  const entry = { ...key, rung: { ...recorded }, recordedAt: new Date(now).toISOString(), healthyCount: 0 };
  if (!effectiveCeiling(entry, policy, riskMemory).ceiling) {
    if (outcome.kind === 'held') return { entry: current, change: 'none' };
    return { entry: null, change: current ? 'forgotten' : 'none' };
  }
  const rungs = startRungs(policy);
  const index = rungIndex(rungs, recorded);
  if (Number(recorded.maxResolution) < Number(rungs[index].maxResolution)) entry.rung = { ...rungs[index] };
  return { entry, change: 'recorded' };
}
