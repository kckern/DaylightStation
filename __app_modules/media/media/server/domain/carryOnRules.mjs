/**
 * Carry on: what qualifies, and in what order.
 * Spec: __docs/reference/media/media-app.md, "Carry on (job 2)".
 *
 * @module domains/media/carryOnRules
 */

import { CONTINUE_DROPPED_KINDS } from './continueListening.mjs';

export const CARRY_ON_RULES = Object.freeze({
  minDurationSec: 300,
  minPlayedSec: 60,
  minPercent: 3,
  maxPercent: 95,
  staleDays: Object.freeze({ movie: 30, episode: 21, default: 14 }),
});


const LOCAL = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/;

/** Local wall-clock text → a comparable epoch (both sides use the same clock, so no zone is needed). */
export function localEpoch(text) {
  const m = typeof text === 'string' ? text.match(LOCAL) : null;
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] ?? 0)) : null;
}

function ageDays(entry, now) {
  const then = localEpoch(entry.reason === 'next-episode' ? entry.afterPlayedAt : entry.lastPlayed);
  const nowMs = localEpoch(now);
  return then === null || nowMs === null ? null : Math.max(0, (nowMs - then) / 86_400_000);
}

/**
 * @param {Object} entry - a carry-on entry (HouseholdMediaMemoryService.carryOn item)
 * @param {{kind: string|null, now: string, rules?: typeof CARRY_ON_RULES}} opts - `kind` is the kind of the play
 *   that left this spot (for a next episode: of the episode it follows); null when the ledger does not know
 * @returns {{keep: boolean, reason: string|null}}
 */
export function carryOnVerdict(entry, { kind, now, rules = CARRY_ON_RULES }) {
  const drop = (reason) => ({ keep: false, reason });
  // A Continue listening row (a book, a talk) was already judged by its own
  // rules (listened time, length, finished, unplayed days, the kind of its
  // newest play: continueListening.mjs), the same answer the phone reads. Its
  // plays read as ambient (the car, a phone), so carry on's own kind rule would
  // drop every book; it applies Continue listening's set instead.
  if (entry.continueListening === true) {
    return CONTINUE_DROPPED_KINDS.has(kind) ? drop(`kind:${kind}`) : { keep: true, reason: null };
  }
  if (kind && kind !== 'media') return drop(`kind:${kind}`);
  if (entry.type === 'track') return drop('song');
  const age = ageDays(entry, now);
  const staleAfter = rules.staleDays[entry.type] ?? rules.staleDays.default;
  if (entry.reason === 'next-episode') return age !== null && age > staleAfter ? drop('stale') : { keep: true, reason: null };
  if (entry.finished === true) return drop('finished');
  const duration = Number(entry.duration) || 0;
  const playhead = Number(entry.playhead) || 0;
  const percent = Number(entry.percent) || 0;
  if (duration > 0 && duration < rules.minDurationSec) return drop('too-short');
  if (playhead < rules.minPlayedSec || percent < rules.minPercent) return drop('barely-started');
  if (percent > rules.maxPercent) return drop('credits');
  if (age !== null && age > staleAfter) return drop('stale');
  return { keep: true, reason: null };
}

/**
 * @param {Object} entry
 * @param {{now: string, thisScreenIds?: string[], momentum?: number}} opts - `momentum`: other parts of the same
 *   series played in the last 7 days
 * @returns {number} 0..1, higher first
 */
export function carryOnScore(entry, { now, thisScreenIds = [], momentum = 0 }) {
  const age = ageDays(entry, now);
  const recency = age === null ? 0 : Math.exp(-age / 7);
  const invested = entry.reason === 'next-episode' ? 0.5 : Math.min(1, (Number(entry.playhead) || 0) / 1800);
  const duration = Number(entry.duration) || 0;
  const left = duration > 0 ? duration - (Number(entry.playhead) || 0) : null;
  const fit = left === null ? 0.5 : (left <= 3600 ? 1 : 0.6);
  const screens = new Set(thisScreenIds);
  const here = [entry.playedOn?.deviceId, ...(entry.spots || []).map((s) => s.deviceId)].some((id) => id && screens.has(id)) ? 1 : 0;
  return 0.45 * recency + 0.2 * invested + 0.15 * Math.min(1, momentum / 3) + 0.1 * fit + 0.1 * here;
}

/**
 * What "one per series" groups by: an episode by its show, a part by its parent,
 * anything else by itself. Takes a carry-on entry, or a ledger row with
 * `type` set from the row's `kind`.
 * @param {{contentId: string, type?: string|null, parentId?: string|null, grandparentId?: string|null}} entry
 * @returns {string}
 */
export function seriesKey(entry) {
  const source = String(entry.contentId).split(':')[0];
  const parent = entry.grandparentId ?? (entry.type === 'episode' || entry.type === 'track' ? entry.parentId : null);
  return parent ? `${source}:${String(parent).split(':').pop()}` : entry.contentId;
}

/**
 * @param {Object[]} entries
 * @param {{now: string, kindOf: (contentId: string, entry: Object) => string|null, thisScreenIds?: string[],
 *   momentumOf?: (seriesKey: string) => number, limit?: number}} opts
 * @returns {{items: Object[], dropped: Array<{contentId: string, reason: string}>}}
 */
export function rankCarryOn(entries, { now, kindOf, thisScreenIds = [], momentumOf = () => 0, limit = 5 }) {
  const dropped = [];
  const kept = [];
  for (const entry of entries || []) {
    if (!entry?.contentId) continue;
    const kind = kindOf(entry.reason === 'next-episode' ? (entry.after ?? entry.contentId) : entry.contentId, entry);
    const verdict = carryOnVerdict(entry, { kind, now });
    if (!verdict.keep) { dropped.push({ contentId: entry.contentId, reason: verdict.reason }); continue; }
    const key = seriesKey(entry);
    kept.push({ entry, key, score: carryOnScore(entry, { now, thisScreenIds, momentum: momentumOf(key) }) });
  }
  kept.sort((a, b) => b.score - a.score);
  const seen = new Set();
  const items = [];
  for (const { entry, key, score } of kept) {
    if (seen.has(key)) { dropped.push({ contentId: entry.contentId, reason: 'same-series' }); continue; }
    seen.add(key);
    if (items.length < limit) items.push({ ...entry, score: Math.round(score * 1000) / 1000 });
  }
  return { items, dropped };
}
