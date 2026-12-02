// History (job 6): pure presentation rules for GET /media/household/history.
// Days ("Today", "Yesterday", then dates) and clock times are the household's
// (the response's `tz`, and each sitting's `localTime` date), not this
// browser's. A sitting's time line ("<screen> · 8:28 to 9:08 · 7 songs") and
// what its row's ▶ replays. No React, no fetch. Every string is words: a row from before
// play contexts (no kind, no title) never shows an id or "undefined".
// Spec: __docs/reference/media/media-app.md, "History (job 6)".
import { readableTitle } from "../household/householdModel.js";

/** Kinds whose row carries ▶: an app's or a routine's plays are its own to start. */
const PLAYABLE_KINDS = new Set(['media', 'occasion', 'ambient']);

const NOUNS = {
  track: ['song', 'songs'],
  episode: ['episode', 'episodes'],
  movie: ['film', 'films'],
  video: ['video', 'videos'],
  clip: ['clip', 'clips'],
  chapter: ['chapter', 'chapters'],
  audiobook: ['book', 'books'],
};

const MAX_REPLAYED = 50;
const LOCAL_DATE = /^(\d{4})-(\d\d)-(\d\d)/;

function parseInstant(value) {
  if (typeof value !== 'string' || !value) return null;
  const t = Date.parse(value);
  return Number.isFinite(t) ? new Date(t) : null;
}

/** The zone if this browser knows it, else undefined (the browser's own). */
function zone(tz) {
  if (typeof tz !== 'string' || !tz) return undefined;
  try {
    new Intl.DateTimeFormat([], { timeZone: tz });
    return tz;
  } catch {
    return undefined;
  }
}

/** "YYYY-MM-DD" of an instant in the zone. */
function dateIn(date, tz) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: zone(tz), year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
}

function dayNumber(key) {
  const m = LOCAL_DATE.exec(key);
  return m ? Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / 86_400_000 : null;
}

/**
 * The household date a sitting started on: its `localTime` date (written in
 * the household's zone), else its start read in `tz`.
 */
export function sittingDate(sitting, tz) {
  const local = typeof sitting?.localTime === 'string' ? LOCAL_DATE.exec(sitting.localTime) : null;
  if (local) return local[0];
  const date = parseInstant(sitting?.startedAt);
  return date ? dateIn(date, tz) : null;
}

/** "Today", "Yesterday", "Mon, Nov 30" (with the year when it is not this one), for a household date. */
export function dayLabel(key, { tz, now = new Date() } = {}) {
  const today = dateIn(now, tz);
  const days = dayNumber(today) - dayNumber(key);
  if (days <= 0) return 'Today';
  if (days === 1) return 'Yesterday';
  const m = LOCAL_DATE.exec(key);
  const noon = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12));
  const options = { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' };
  if (m[1] !== today.slice(0, 4)) options.year = 'numeric';
  return noon.toLocaleDateString([], options);
}

/**
 * Sittings (newest first) grouped by the household date they started on.
 * A sitting whose start cannot be read goes under "Earlier".
 * @returns {Array<{key: string, label: string, sittings: Object[]}>}
 */
export function groupByDay(sittings, { tz, now = new Date() } = {}) {
  const days = [];
  const byKey = new Map();
  for (const sitting of Array.isArray(sittings) ? sittings : []) {
    if (!sitting || typeof sitting !== 'object') continue;
    const key = sittingDate(sitting, tz) ?? 'earlier';
    let day = byKey.get(key);
    if (!day) {
      day = { key, label: key === 'earlier' ? 'Earlier' : dayLabel(key, { tz, now }), sittings: [] };
      byKey.set(key, day);
      days.push(day);
    }
    day.sittings.push(sitting);
  }
  return days;
}

function clockParts(date, tz) {
  const parts = new Intl.DateTimeFormat([], { hour: 'numeric', minute: '2-digit', timeZone: zone(tz) }).formatToParts(date);
  const period = parts.find((p) => p.type === 'dayPeriod')?.value ?? '';
  const time = parts.filter((p) => p.type !== 'dayPeriod').map((p) => p.value).join('').trim();
  return { time, period };
}

/** "8:28 AM" in the household's zone; one time. */
export function clockLabel(value, tz) {
  const date = parseInstant(value);
  if (!date) return null;
  const { time, period } = clockParts(date, tz);
  return period ? `${time} ${period}` : time;
}

/**
 * "8:28 to 9:08 AM", "11:40 AM to 12:10 PM", or one time when both are the
 * same minute. The end is the last play's START: the ledger records starts only.
 */
export function spanLabel(from, to, tz) {
  const a = parseInstant(from);
  const b = parseInstant(to);
  if (!a) return b ? clockLabel(to, tz) : null;
  if (!b) return clockLabel(from, tz);
  const start = clockParts(a, tz);
  const end = clockParts(b, tz);
  if (start.time === end.time && start.period === end.period) return clockLabel(from, tz);
  const tail = end.period ? `${end.time} ${end.period}` : end.time;
  if (start.period === end.period) return `${start.time} to ${tail}`;
  return `${start.period ? `${start.time} ${start.period}` : start.time} to ${tail}`;
}

/** "7 songs", "2 episodes", "3 things" when the kinds are mixed or unknown. */
export function countLabel(sitting) {
  const count = Number.isFinite(sitting?.count) ? sitting.count : (sitting?.items?.length ?? 0);
  const types = new Set((Array.isArray(sitting?.items) ? sitting.items : []).map((item) => item?.type ?? null));
  const noun = types.size === 1 ? NOUNS[[...types][0]] : null;
  const [one, many] = noun ?? ['thing', 'things'];
  return `${count} ${count === 1 ? one : many}`;
}

/** The sitting's name, as the server gave it; never empty. */
export function sittingTitle(sitting) {
  const label = typeof sitting?.label === 'string' ? sitting.label.trim() : '';
  return label || 'Something played';
}

/**
 * The row's second line, times in the household's zone. Several items:
 * "<screen> · 8:28 to 9:08 · 7 songs" (the end is the last play's start). One
 * item: "<screen> · 8:28 · <its title>" (the title only when the row's name is
 * not already it).
 */
export function sittingTimeLine(sitting, nameFor, tz) {
  const screen = sitting?.deviceId ? (nameFor?.(sitting.deviceId) ?? null) : null;
  const items = Array.isArray(sitting?.items) ? sitting.items : [];
  if ((sitting?.count ?? items.length) <= 1) {
    const only = items[0];
    const title = only ? readableTitle(only) : null;
    const named = title && !title.startsWith('Untitled') && !sittingTitle(sitting).startsWith(title) ? title : null;
    return [screen, clockLabel(sitting?.startedAt, tz), named].filter(Boolean).join(' · ');
  }
  return [screen, spanLabel(sitting?.startedAt, sitting?.lastStartedAt, tz), countLabel(sitting)].filter(Boolean).join(' · ');
}

/** Whether the row itself carries ▶ (an app's or a routine's plays do not). */
export function isPlayableSitting(sitting) {
  return PLAYABLE_KINDS.has(sitting?.kind) && Array.isArray(sitting?.items) && sitting.items.some((item) => item?.contentId);
}

function asLeaf(row) {
  return { id: row.contentId, title: readableTitle(row), thumbnail: row.thumbnail ?? null, type: row.type ?? null, itemType: 'leaf' };
}

/** A media sitting whose items are all episodes of one show (or one season). */
function oneSeries(items) {
  if (!items.every((item) => item.type === 'episode')) return false;
  const keys = new Set(items.map((item) => item.grandparentId ?? item.parentId ?? null));
  return keys.size === 1 && !keys.has(null);
}

/**
 * What the row's ▶ does. It replays what the sitting played, nothing else:
 * - a show or season (a media sitting of episodes of one series), or a single
 *   item: `continue` the newest item, through the usual play with its saved
 *   spot, so the series carries on rather than restarting;
 * - anything else (an occasion, ambient listening, an album, a playlist, a
 *   mix): `queue` the sitting's own items, in played order, at most 50.
 * Never a list id: what a list holds now is not what was played.
 * @returns {{mode: 'continue', item: Object}|{mode: 'queue', items: Object[]}|null}
 */
export function sittingPlayTarget(sitting) {
  if (!isPlayableSitting(sitting)) return null;
  const items = sitting.items.filter((item) => item?.contentId);
  if (items.length === 1 || (sitting.kind === 'media' && oneSeries(items))) {
    const newest = items.reduce((best, item) => ((Date.parse(item.startedAt) || 0) >= (Date.parse(best.startedAt) || 0) ? item : best));
    return { mode: 'continue', item: asLeaf(newest) };
  }
  return { mode: 'queue', items: items.slice(0, MAX_REPLAYED).map(asLeaf) };
}
