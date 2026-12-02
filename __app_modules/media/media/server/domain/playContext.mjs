/**
 * The context of a play: recorded facts about how a playback started,
 * written once by the surface that started it. Never inferred here.
 * Spec: __docs/reference/media/media-app.md, "The context of a play".
 *
 * @module domains/media/playContext
 */

/** Which app or system started the play. `speaker` = a playback-hub speaker
 * (written by the backend for it: the hub has no Player to report one). */
export const PLAY_SURFACES = Object.freeze([
  'media', 'screen-menu', 'fitness', 'piano', 'school', 'routine', 'share', 'phone', 'car', 'speaker', 'external',
]);
/** How it started. `app` = another app played it as part of its own activity. */
export const PLAY_INITIATIONS = Object.freeze(['picked', 'resumed', 'queue', 'scheduled', 'sent', 'app']);
/** Where in an app the pick was made. */
export const PLAY_ENTRY_POINTS = Object.freeze(['search', 'browse', 'home', 'details', 'queue', 'history', 'link']);

const TAG = /^[a-z0-9][a-z0-9-]{0,31}$/;
const MAX_TAGS = 8;
/** Household user ids: who is using the screen, when the starting app knows. */
const USER_ID = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const MAX_AUDIENCE = 8;
/** Only this many input entries are looked at, so a huge array costs nothing. */
const MAX_INPUT_ENTRIES = 64;

function text(value, max) {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null;
}

/**
 * @param {unknown} input
 * @returns {{surface?:string, initiation?:string, entry?:{point:string, section:string|null, position:number|null},
 *   launchedFrom?:{kind:string|null, id:string|null, name:string|null}, tags?:string[], audience?:string[]}|null}
 */
export function normalizePlayContext(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const out = {};
  if (PLAY_SURFACES.includes(input.surface)) out.surface = input.surface;
  if (PLAY_INITIATIONS.includes(input.initiation)) out.initiation = input.initiation;

  const entry = input.entry;
  if (entry && typeof entry === 'object' && PLAY_ENTRY_POINTS.includes(entry.point)) {
    const position = Number.isInteger(entry.position) && entry.position >= 0 && entry.position < 1000 ? entry.position : null;
    out.entry = { point: entry.point, section: text(entry.section, 32), position };
  }

  const from = input.launchedFrom;
  if (from && typeof from === 'object') {
    const id = text(from.id, 96);
    const name = text(from.name, 64);
    if (id || name) out.launchedFrom = { kind: text(from.kind, 24), id, name };
  }

  const tags = [...new Set((Array.isArray(input.tags) ? input.tags.slice(0, MAX_INPUT_ENTRIES) : []).filter((t) => typeof t === 'string' && TAG.test(t)))].slice(0, MAX_TAGS);
  if (tags.length) out.tags = tags;

  const audience = [...new Set((Array.isArray(input.audience) ? input.audience.slice(0, MAX_INPUT_ENTRIES) : []).filter((u) => typeof u === 'string' && USER_ID.test(u)))].slice(0, MAX_AUDIENCE);
  if (audience.length) out.audience = audience;

  return Object.keys(out).length ? out : null;
}
