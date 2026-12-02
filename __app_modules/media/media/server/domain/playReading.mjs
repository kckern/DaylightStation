/**
 * Readings of a play: worked out from recorded facts by rules that can change
 * and be run again. Nothing here is stored as if it were recorded.
 * Spec: __docs/reference/media/media-app.md, "The context of a play".
 *
 * @module domains/media/playReading
 */

export const PLAY_KINDS = Object.freeze(['media', 'app', 'occasion', 'ambient', 'scheduled', 'not-household']);

const NOT_HOUSEHOLD_TAGS = new Set(['development', 'test']);
const APP_SURFACES = new Set(['fitness', 'piano', 'school']);
const AMBIENT_SURFACES = new Set(['phone', 'car']);
/** Initiations that make a speaker play a person's own choice. */
const SPEAKER_CHOSEN = new Set(['picked', 'sent', 'resumed']);
// A course is not an occasion: resuming a course is a carry-on, so a course play reads as media.
const LIST_KINDS = new Set(['list', 'menu', 'programme', 'program', 'watchlist']);

function contextOf(row) {
  const context = row?.context;
  return context && typeof context === 'object' && !Array.isArray(context) ? context : {};
}

/**
 * @param {Object} row - a play-ledger row
 * @param {{appScreens?: Object<string,string>}} [opts] - deviceId → app surface, for rows written before context existed
 * @returns {'media'|'app'|'occasion'|'ambient'|'scheduled'|'not-household'}
 */
export function kindOfPlay(row, { appScreens = {} } = {}) {
  const context = contextOf(row);
  const tags = Array.isArray(context.tags) ? context.tags : [];
  if (tags.some((tag) => NOT_HOUSEHOLD_TAGS.has(tag))) return 'not-household';
  const origin = row?.origin;
  if (context.surface === 'routine' || context.initiation === 'scheduled'
    || (origin && typeof origin === 'object' && origin.kind === 'routine')) return 'scheduled';
  if (APP_SURFACES.has(context.surface) || context.initiation === 'app') return 'app';
  if (!context.surface && row?.deviceId && appScreens?.[row.deviceId]) return 'app';
  // A car or phone playlist is ambient even when it came from a list; a song
  // played as part of a household list on a screen stays an occasion.
  if (AMBIENT_SURFACES.has(context.surface)) return 'ambient';
  if (LIST_KINDS.has(context.launchedFrom?.kind)) return 'occasion';
  // A speaker plays something a person chose (picked, sent, or that choice
  // coming back after a break) as media; anything else it plays, such as a
  // queue running on or a play nobody named, is background listening.
  if (context.surface === 'speaker' && !SPEAKER_CHOSEN.has(context.initiation)) return 'ambient';
  if (row?.kind === 'track') return 'ambient';
  return 'media';
}

export const SITTING_GAP_MS = 45 * 60 * 1000;
/** A sitting ends once a play starts more than this long after its first start. */
export const SITTING_MAX_SPAN_MS = 4 * 60 * 60 * 1000;
const SITTING_ITEMS_KEPT = 50;

function localDate(row) {
  return typeof row.localTime === 'string' && /^\d{4}-\d\d-\d\d/.test(row.localTime) ? row.localTime.slice(0, 10) : null;
}

function sittingKey(row, kind) {
  const context = contextOf(row);
  return [row.deviceId, kind, context.surface ?? '', context.launchedFrom?.id ?? context.launchedFrom?.name ?? ''].join('|');
}

/**
 * Plays that share a screen, a kind and a container, close together in time,
 * read as one sitting. The ledger has starts only, so "close" is the gap
 * between consecutive starts. A sitting also ends when a play starts more than
 * SITTING_MAX_SPAN_MS after its first start, or on a new local date.
 *
 * @param {Object[]} rows - ledger rows, any order
 * @param {{gapMs?:number, maxSpanMs?:number, appScreens?:Object<string,string>, includeNotHousehold?:boolean}} [opts]
 * @returns {Array<{deviceId:string, kind:string, surface:string|null, launchedFrom:Object|null, origin:Object|string|null,
 *   audience:string[], startedAt:string, lastStartedAt:string, localTime:string|null, count:number,
 *   items:Array<{contentId,title,kind,parentId,grandparentId,startedAt,localTime}>}>}
 *   newest sitting first; `audience` is every household user any of its plays named, in order of first appearance
 */
export function groupSittings(rows, {
  gapMs = SITTING_GAP_MS, maxSpanMs = SITTING_MAX_SPAN_MS, appScreens = {}, includeNotHousehold = false,
} = {}) {
  // Parse each start once; Array#sort is stable, so equal starts keep ledger order.
  const timed = (Array.isArray(rows) ? rows : [])
    .filter((row) => row?.deviceId && row?.contentId)
    .map((row) => ({ row, t: Date.parse(row.startedAt) }))
    .filter(({ t }) => Number.isFinite(t))
    .sort((a, b) => a.t - b.t);
  const open = new Map(); // key → sitting still accepting plays
  const sittings = [];
  for (const { row, t } of timed) {
    const kind = kindOfPlay(row, { appScreens });
    if (kind === 'not-household' && !includeNotHousehold) continue;
    const context = contextOf(row);
    const key = sittingKey(row, kind);
    const date = localDate(row);
    let sitting = open.get(key);
    if (!sitting
      || t - sitting._lastT > gapMs
      || t - sitting._firstT > maxSpanMs
      || (date && sitting._date && date !== sitting._date)) {
      // origin and localTime describe the sitting's first play.
      sitting = {
        deviceId: row.deviceId, kind, surface: context.surface ?? null,
        launchedFrom: context.launchedFrom ?? null, origin: row.origin ?? null, audience: [],
        startedAt: row.startedAt, lastStartedAt: row.startedAt, localTime: row.localTime ?? null,
        count: 0, items: [],
        _firstT: t, _lastT: t, _date: date, _seen: new Set(), _audience: new Set(),
      };
      open.set(key, sitting);
      sittings.push(sitting);
    }
    sitting.lastStartedAt = row.startedAt;
    sitting._lastT = t;
    if (!sitting._date) sitting._date = date;
    for (const userId of Array.isArray(context.audience) ? context.audience : []) {
      if (typeof userId !== 'string' || sitting._audience.has(userId)) continue;
      sitting._audience.add(userId);
      sitting.audience.push(userId);
    }
    if (sitting._seen.has(row.contentId)) continue;
    sitting._seen.add(row.contentId);
    sitting.count += 1;
    if (sitting.items.length < SITTING_ITEMS_KEPT) {
      sitting.items.push({
        contentId: row.contentId, title: row.title ?? null, kind: row.kind ?? null,
        parentId: row.parentId ?? null, grandparentId: row.grandparentId ?? null, startedAt: row.startedAt,
        localTime: row.localTime ?? null,
      });
    }
  }
  return sittings
    .sort((a, b) => b._lastT - a._lastT)
    .map(({ _firstT, _lastT, _date, _seen, _audience, ...sitting }) => sitting);
}

const APP_LABELS = Object.freeze({ piano: 'Piano lesson', fitness: 'Workout', school: 'School' });
const NOTHING_NAMED = 'Something played';

function words(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/** "A", "A & B", "A, B & C". */
function joinNames(names) {
  if (names.length <= 1) return names[0] ?? '';
  return `${names.slice(0, -1).join(', ')} & ${names.at(-1)}`;
}

function kindLabel(sitting, appScreens) {
  const from = sitting.launchedFrom && typeof sitting.launchedFrom === 'object' ? sitting.launchedFrom : {};
  switch (sitting.kind) {
    case 'occasion':
      return words(from.name) ?? 'A household list';
    case 'scheduled': {
      const origin = sitting.origin && typeof sitting.origin === 'object' ? sitting.origin : {};
      return words(origin.name) ?? words(from.name) ?? 'Routine';
    }
    case 'app': {
      const surface = sitting.surface ?? appScreens?.[sitting.deviceId] ?? null;
      return APP_LABELS[surface] ?? 'In an app';
    }
    case 'ambient':
      return sitting.surface === 'car' ? 'In the car' : 'Music';
    default: {
      const first = Array.isArray(sitting.items) ? sitting.items[0] : null;
      if (!first) return NOTHING_NAMED;
      const series = first.type === 'episode' ? words(first.grandparentTitle) : null;
      return series ?? words(first.title) ?? words(first.parentTitle) ?? words(first.grandparentTitle) ?? NOTHING_NAMED;
    }
  }
}

/**
 * What a sitting is called on the History page: an occasion by its list, a
 * routine by its name, an app by its activity ("Piano lesson", "Workout",
 * "School"), ambient listening as "In the car" or "Music", and a media sitting
 * by its first item's series or title. The people who were there follow
 * ("Piano lesson · <name>"). Always words, never an id or "undefined".
 *
 * @param {Object|null} sitting - from groupSittings; media items may carry display fields
 *   (type, grandparentTitle)
 * @param {{appScreens?: Object<string,string>, nameOf?: (userId:string) => string|null}} [opts]
 * @returns {string}
 */
export function sittingLabel(sitting, { appScreens = {}, nameOf = null } = {}) {
  if (!sitting || typeof sitting !== 'object') return NOTHING_NAMED;
  const label = kindLabel(sitting, appScreens);
  const names = (Array.isArray(sitting.audience) ? sitting.audience : [])
    .map((id) => (typeof nameOf === 'function' ? words(nameOf(id)) : null))
    .filter(Boolean);
  return names.length ? `${label} · ${joinNames(names)}` : label;
}
