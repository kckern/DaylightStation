// frontend/src/modules/Media/session/containerExpansion.js
// Container → playable-children expansion for queue actions.
//
// "Play album plays one track and stops" root cause: queue inputs for
// containers (album/show/playlist/…) were enqueued as a single item; the
// play endpoint resolves them to ONE leaf, so the queue drained after one
// track. This module fetches a container's children from the list router
// (`GET /api/v1/list/<source>/<localId>` → `{ items: [...] }`) and maps them
// to queue inputs, preserving order, so the whole container is enqueued.
//
// Depth policy: one level of expansion; if a child is itself a container
// (e.g. a show's seasons) we recurse ONE more level, then stop. A hard cap
// bounds the total item count. Any failure (fetch error, malformed body,
// zero usable children) yields `null` so the caller degrades to the current
// single-item behavior — a tap must never be dead.

/** Metadata types that mark a container in search/browse rows. */
import { daylightApiResponse } from '../../../../../frontend/src/lib/api.mjs';
import { normalizePlaybackQuality } from '@shared-contracts/media/playbackQuality.mjs';

export const CONTAINER_TYPES = new Set([
  'show', 'season', 'album', 'artist', 'collection', 'playlist',
]);

/** Hard cap on the number of expanded queue inputs. */
export const EXPANSION_LIMIT = 500;

/** Beyond the root fetch, recurse at most this many nested levels. */
export const MAX_NESTED_DEPTH = 1;

const VIDEO_TYPES = new Set(['episode', 'movie', 'clip', 'video', 'trailer']);
const AUDIO_TYPES = new Set(['track', 'song']);

function typeOf(obj) {
  const t = obj?.type ?? obj?.metadata?.type;
  return typeof t === 'string' ? t.toLowerCase() : null;
}

/**
 * True when a queue input (or list item) is a container that should be
 * expanded. Explicit `itemType` wins; metadata type and childCount are
 * fallbacks for rows that only carry those markers.
 */
export function isContainerInput(input) {
  if (!input || typeof input !== 'object') return false;
  if (input.itemType === 'container') return true;
  if (input.itemType === 'leaf') return false;
  const type = typeOf(input);
  if (type && CONTAINER_TYPES.has(type)) return true;
  const childCount = input.childCount ?? input.metadata?.childCount;
  return typeof childCount === 'number' && childCount > 0;
}

function formatForChild(item, inheritedFormat) {
  const type = typeOf(item);
  if (type && AUDIO_TYPES.has(type)) return 'audio';
  if (type && VIDEO_TYPES.has(type)) return 'video';
  const mediaType = item?.mediaType;
  if (mediaType === 'audio' || mediaType === 'video') return mediaType;
  return inheritedFormat ?? null;
}

/** Minimal `source:localId` split (first colon; ids never contain spaces). */
function splitContentId(contentId) {
  if (typeof contentId !== 'string') return null;
  const idx = contentId.indexOf(':');
  if (idx <= 0 || idx === contentId.length - 1) return null;
  return { source: contentId.slice(0, idx), localId: contentId.slice(idx + 1) };
}

function childToQueueInput(item, { containerTitle, containerContentId, inheritedFormat, playContext }) {
  const contentId = item?.play?.contentId ?? item?.id ?? null;
  if (typeof contentId !== 'string' || contentId.length === 0) return null;
  return {
    contentId,
    title: item.title ?? item.label ?? contentId,
    thumbnail: item.thumbnail ?? item.image ?? null,
    duration: typeof item.duration === 'number' ? item.duration : null,
    format: formatForChild(item, inheritedFormat),
    // Preserved for display: which show/album this child came from.
    containerTitle: containerTitle ?? null,
    // The container that was played (the root, never a nested season), so the
    // phone's "Add to home screen" can pin the playlist rather than one track.
    containerContentId: containerContentId ?? null,
    // The next-episode countdown recognises episodes (RQ-STEER-20).
    ...(typeOf(item) === 'episode' ? { type: 'episode' } : {}),
    // How the container's play started: every child carries it to the Player
    // (the queue marks the ones it reaches later as `initiation: 'queue'`).
    ...(playContext ? { playContext } : {}),
  };
}

/**
 * Expand a container queue input into an ordered array of leaf queue inputs.
 *
 * @param {object} input - queue input carrying at least `contentId`; `title`
 *   is preserved on children as `containerTitle`.
 * @param {object} [opts]
 * @param {Function} [opts.fetchImpl] - injectable fetch for tests.
 * @param {number} [opts.limit] - hard cap on expanded items.
 * @param {number} [opts.maxDepth] - nested-container recursion budget.
 * @param {boolean} [opts.withStart] - ask the queue route where an all-audio
 *   container starts (a play, not an append).
 * @returns {Promise<Array<object>|null>} ordered queue inputs, or `null`
 *   when expansion is impossible (caller falls back to single-item). An
 *   ordered work's array carries `startIndex` (> 0) when its start is not
 *   the first part.
 */
export async function expandContainerInput(input, {
  fetchImpl,
  limit = EXPANSION_LIMIT,
  maxDepth = MAX_NESTED_DEPTH,
  withStart = false,
} = {}) {
  const doFetch = fetchImpl ?? daylightApiResponse;
  const containerTitle = input?.title ?? null;
  const containerContentId = typeof input?.contentId === 'string' ? input.contentId : null;
  const inheritedFormat = input?.format ?? null;
  const inheritedQuality = normalizePlaybackQuality(input ?? {});
  const playContext = input?.playContext && typeof input.playContext === 'object' ? input.playContext : null;
  const out = [];

  const fetchChildren = async (contentId) => {
    const parsed = splitContentId(contentId);
    if (!parsed) return null;
    const url = `/api/v1/list/${encodeURIComponent(parsed.source)}/${encodeURIComponent(parsed.localId)}/expand`;
    // `/expand` opts out of the list router's season/playlist-as-tile wrapping
    // (a bare season lists only itself), so a season yields its episodes.
    const res = await doFetch(url);
    if (!res || !res.ok) return null;
    const body = await res.json();
    return Array.isArray(body?.items) ? body.items : null;
  };

  const walk = async (contentId, depth) => {
    const children = await fetchChildren(contentId);
    if (!children) return;
    for (const child of children) {
      if (out.length >= limit) return;
      if (isContainerInput(child)) {
        // Nested container (e.g. a show's season): one more level, then stop.
        if (depth < maxDepth && typeof child.id === 'string') {
          try { await walk(child.id, depth + 1); } catch { /* skip branch */ }
        }
        continue;
      }
      const queueInput = childToQueueInput(child, { containerTitle, containerContentId, inheritedFormat, playContext });
      if (queueInput) out.push(queueInput.format === 'video' ? { ...queueInput, ...inheritedQuality } : queueInput);
    }
  };

  try {
    await walk(input?.contentId, 0);
  } catch {
    return null;
  }
  if (out.length === 0) return null;
  // An audiobook, talk series or course heard as audio keeps its order, and the
  // queue route names the part to start at (startIndex; ?limit=1 answers that
  // part). Only audio is asked: a show or music answer names no start.
  if (withStart && out.length > 1 && out.every((item) => item.format === 'audio')) {
    const startIndex = await startOf(input?.contentId, out, doFetch);
    if (startIndex > 0) return Object.assign(out, { startIndex });
  }
  return out;
}

/**
 * The part an ordered work starts at, as an index into `items`; 0 when the
 * queue route names no start (a show, music) or cannot be asked.
 */
async function startOf(contentId, items, doFetch) {
  const parsed = splitContentId(contentId);
  if (!parsed) return 0;
  try {
    const res = await doFetch(`/api/v1/queue/${encodeURIComponent(parsed.source)}/${encodeURIComponent(parsed.localId)}?limit=1`);
    if (!res || !res.ok) return 0;
    const body = await res.json();
    if (!Number.isInteger(body?.startIndex)) return 0;
    const start = body.items?.[body.startIndex];
    const startId = start?.contentId ?? start?.id ?? null;
    const at = startId ? items.findIndex((item) => item.contentId === startId) : -1;
    return at > 0 ? at : 0;
  } catch {
    return 0;
  }
}

export default expandContainerInput;
