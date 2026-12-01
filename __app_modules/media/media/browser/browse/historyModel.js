// History (job 6): pure presentation rules for GET /media/household/history.
// Days ("Today", "Yesterday", then dates), a sitting's time line
// ("<screen> · 8:28 to 9:08 · 7 songs") and which sittings may be played
// from their row. No React, no fetch. Every string is words: a row from before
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

function parseInstant(value) {
  if (typeof value !== 'string' || !value) return null;
  const t = Date.parse(value);
  return Number.isFinite(t) ? new Date(t) : null;
}

function startOfDay(date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

/** "Today", "Yesterday", "Mon, Nov 30" (with the year when it is not this one). */
export function dayLabel(date, now = new Date()) {
  const days = Math.round((startOfDay(now) - startOfDay(date)) / 86_400_000);
  if (days <= 0) return 'Today';
  if (days === 1) return 'Yesterday';
  const options = { weekday: 'short', month: 'short', day: 'numeric' };
  if (date.getFullYear() !== now.getFullYear()) options.year = 'numeric';
  return date.toLocaleDateString([], options);
}

/**
 * Sittings (newest first) grouped by the local day they started on.
 * A sitting whose start cannot be read goes under "Earlier".
 * @returns {Array<{key: string, label: string, sittings: Object[]}>}
 */
export function groupByDay(sittings, now = new Date()) {
  const days = [];
  const byKey = new Map();
  for (const sitting of Array.isArray(sittings) ? sittings : []) {
    if (!sitting || typeof sitting !== 'object') continue;
    const date = parseInstant(sitting.startedAt);
    const key = date ? String(startOfDay(date)) : 'earlier';
    let day = byKey.get(key);
    if (!day) {
      day = { key, label: date ? dayLabel(date, now) : 'Earlier', sittings: [] };
      byKey.set(key, day);
      days.push(day);
    }
    day.sittings.push(sitting);
  }
  return days;
}

function clockParts(date) {
  const parts = new Intl.DateTimeFormat([], { hour: 'numeric', minute: '2-digit' }).formatToParts(date);
  const period = parts.find((p) => p.type === 'dayPeriod')?.value ?? '';
  const time = parts.filter((p) => p.type !== 'dayPeriod').map((p) => p.value).join('').trim();
  return { time, period };
}

/** "8:28 AM"; one time. */
export function clockLabel(value) {
  const date = parseInstant(value);
  if (!date) return null;
  const { time, period } = clockParts(date);
  return period ? `${time} ${period}` : time;
}

/** "8:28 to 9:08 AM", "11:40 AM to 12:10 PM", or one time when both are the same minute. */
export function spanLabel(from, to) {
  const a = parseInstant(from);
  const b = parseInstant(to);
  if (!a) return b ? clockLabel(to) : null;
  if (!b) return clockLabel(from);
  const start = clockParts(a);
  const end = clockParts(b);
  if (start.time === end.time && start.period === end.period) return clockLabel(from);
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
 * The row's second line. Several items: "<screen> · 8:28 to 9:08 · 7 songs".
 * One item: "<screen> · 8:28 · <its title>" (the title only when the row's
 * name is not already it).
 */
export function sittingTimeLine(sitting, nameFor) {
  const screen = sitting?.deviceId ? (nameFor?.(sitting.deviceId) ?? null) : null;
  const items = Array.isArray(sitting?.items) ? sitting.items : [];
  if ((sitting?.count ?? items.length) <= 1) {
    const only = items[0];
    const title = only ? readableTitle(only) : null;
    const named = title && !title.startsWith('Untitled') && !sittingTitle(sitting).startsWith(title) ? title : null;
    return [screen, clockLabel(sitting?.startedAt), named].filter(Boolean).join(' · ');
  }
  return [screen, spanLabel(sitting?.startedAt, sitting?.lastStartedAt), countLabel(sitting)].filter(Boolean).join(' · ');
}

/** Whether the row itself carries ▶ (an app's or a routine's plays do not). */
export function isPlayableSitting(sitting) {
  return PLAYABLE_KINDS.has(sitting?.kind) && Array.isArray(sitting?.items) && sitting.items.length > 0;
}

/**
 * What the row's ▶ plays: the list, album or playlist it was played from when
 * it has an id, else its first item.
 * @returns {{id: string, title: string|null, itemType?: string}|null}
 */
export function sittingPlayTarget(sitting) {
  if (!isPlayableSitting(sitting)) return null;
  const from = sitting.launchedFrom;
  if (from && typeof from.id === 'string' && from.id && sitting.count > 1) {
    return { id: from.id, title: from.name ?? sittingTitle(sitting), itemType: 'container', type: from.kind ?? null };
  }
  const first = sitting.items[0];
  if (!first?.contentId) return null;
  return { id: first.contentId, title: readableTitle(first), thumbnail: first.thumbnail ?? null, type: first.type ?? null, itemType: 'leaf' };
}
