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
