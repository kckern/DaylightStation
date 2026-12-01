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
  if (LIST_KINDS.has(context.launchedFrom?.kind)) return 'occasion';
  if (AMBIENT_SURFACES.has(context.surface) || row?.kind === 'track') return 'ambient';
  return 'media';
}

export const SITTING_GAP_MS = 45 * 60 * 1000;
const SITTING_ITEMS_KEPT = 50;

function sittingKey(row, kind) {
  const context = contextOf(row);
  return [row.deviceId, kind, context.surface ?? '', context.launchedFrom?.id ?? context.launchedFrom?.name ?? ''].join('|');
}

/**
 * Plays that share a screen, a kind and a container, close together in time,
 * read as one sitting. The ledger has starts only, so "close" is the gap
 * between consecutive starts.
 *
 * @param {Object[]} rows - ledger rows, any order
 * @param {{gapMs?:number, appScreens?:Object<string,string>, includeNotHousehold?:boolean}} [opts]
 * @returns {Array<{deviceId:string, kind:string, surface:string|null, launchedFrom:Object|null, origin:Object|string|null,
 *   audience:string[], startedAt:string, lastStartedAt:string, localTime:string|null, count:number,
 *   items:Array<{contentId,title,kind,parentId,grandparentId,startedAt}>}>}
 *   newest sitting first; `audience` is every household user any of its plays named, in order of first appearance
 */
export function groupSittings(rows, { gapMs = SITTING_GAP_MS, appScreens = {}, includeNotHousehold = false } = {}) {
  const sorted = (Array.isArray(rows) ? rows : [])
    .filter((row) => row?.deviceId && row?.contentId && Number.isFinite(Date.parse(row.startedAt)))
    .sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt));
  const open = new Map(); // key → sitting still accepting plays
  const sittings = [];
  for (const row of sorted) {
    const kind = kindOfPlay(row, { appScreens });
    if (kind === 'not-household' && !includeNotHousehold) continue;
    const context = contextOf(row);
    const key = sittingKey(row, kind);
    const at = Date.parse(row.startedAt);
    let sitting = open.get(key);
    if (!sitting || at - Date.parse(sitting.lastStartedAt) > gapMs) {
      sitting = {
        deviceId: row.deviceId, kind, surface: context.surface ?? null,
        launchedFrom: context.launchedFrom ?? null, origin: row.origin ?? null, audience: [],
        startedAt: row.startedAt, lastStartedAt: row.startedAt, localTime: row.localTime ?? null,
        count: 0, items: [], _seen: new Set(), _audience: new Set(),
      };
      open.set(key, sitting);
      sittings.push(sitting);
    }
    sitting.lastStartedAt = row.startedAt;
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
      });
    }
  }
  return sittings
    .map(({ _seen, _audience, ...sitting }) => sitting)
    .sort((a, b) => Date.parse(b.lastStartedAt) - Date.parse(a.lastStartedAt));
}
