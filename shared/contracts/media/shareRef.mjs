/**
 * The share a screen plays, as metadata beside the video's own content id.
 *
 * A shared video plays as itself (`youtube:<id>`, a playlist as `youtube:list/<id>`); which share brought it is
 * metadata: the job whose fetch the screen's intro follows, or the shared playlist whose item jobs the intro asks
 * for just in time. It travels in three shapes:
 *
 *   load query (backend -> screen, WebSocket params AND a cold screen's URL, so flat strings):
 *     shareJob=<job id>            a single share
 *     sharePlaylist=<playlist id>  a shared playlist (each item's job is asked when the queue reaches it)
 *     shareResume=1                 the items keep their own resume (a shared book plays from its playhead);
 *                                   without it every item of a share plays from its start
 *   queue item (`item.share`, set by the Player on every item the load produced):
 *     { jobId: string|null, playlist: { id, index }|null, origin?: object }
 *   session snapshot (`currentItem.share`): the item's share, and while the intro holds the request
 *     also `state` (the job's) and `progress` (0..1). `jobId` is null for a playlist item whose job
 *     is not known yet (or no longer: a restart). While it plays from the stream with the file still
 *     being fetched (the provisional frame), `upgrade: { progress: 0..1 | null }`.
 *
 * Reference: __docs/reference/core/share.md (Shares play the video's own id)
 */
export const SHARE_JOB_PARAM = 'shareJob';
export const SHARE_PLAYLIST_PARAM = 'sharePlaylist';
export const SHARE_RESUME_PARAM = 'shareResume';
export const SHARE_PARAMS = Object.freeze([SHARE_JOB_PARAM, SHARE_PLAYLIST_PARAM, SHARE_RESUME_PARAM]);

/** A flag as a query carries it ('1', 'true') or as an object does (true, 1). */
const isOn = (v) => v === true || v === 1 || v === '1' || v === 'true';

/** An id a share names: short, url-safe (job `s<hex>`, playlist `pl-<hex>`). */
const SHARE_ID = /^[A-Za-z0-9_-]{1,40}$/;
const idOrNull = (v) => (typeof v === 'string' && SHARE_ID.test(v) ? v : null);

/**
 * The load query keys for a share (`{ jobId }` or `{ playlist }`, and `resume: true` for one whose items keep their
 * own resume); `{}` for none.
 * @param {{ jobId?: string|null, playlist?: string|null, resume?: boolean }|null|undefined} share
 */
export function shareQuery(share) {
  const jobId = idOrNull(share?.jobId);
  const playlist = idOrNull(share?.playlist);
  return {
    ...(jobId ? { [SHARE_JOB_PARAM]: jobId } : {}),
    ...(playlist ? { [SHARE_PLAYLIST_PARAM]: playlist } : {}),
    ...((jobId || playlist) && share?.resume === true ? { [SHARE_RESUME_PARAM]: '1' } : {}),
  };
}

/**
 * The share a load's params name (a WebSocket command's params, a URL's query, a Player's play/queue prop), or null.
 * @returns {{ jobId: string|null, playlist: string|null, resume?: true }|null}
 */
export function shareFromParams(params) {
  if (!params || typeof params !== 'object') return null;
  const jobId = idOrNull(params[SHARE_JOB_PARAM]);
  const playlist = idOrNull(params[SHARE_PLAYLIST_PARAM]);
  if (!jobId && !playlist) return null;
  return { jobId, playlist, ...(isOn(params[SHARE_RESUME_PARAM]) ? { resume: true } : {}) };
}

/**
 * The `share` a queue item carries: the load's share, the item's place in a shared playlist, and who shared it
 * (only an origin of kind `share`).
 * @param {{ jobId: string|null, playlist: string|null }} share - from shareFromParams
 * @param {number} index - the item's position in what the load produced
 */
export function itemShare(share, index, origin = null) {
  if (!share) return null;
  const at = Number.isInteger(index) && index >= 0 ? index : 0;
  return {
    jobId: share.playlist ? null : share.jobId,
    playlist: share.playlist ? { id: share.playlist, index: at } : null,
    ...(origin && typeof origin === 'object' && origin.kind === 'share' ? { origin: { ...origin } } : {}),
  };
}

/**
 * Each item the load produced, with its share (a new array; items without a share are returned as they are).
 * A shared item plays from its start (`resume: false`), as a share always has: what plays is what was shared, not
 * the household's playhead of that video (a later menu play of the same id resumes as usual). A share that keeps
 * its items' own resume (`share.resume`, a shared book) leaves each item's `resume` as it was.
 */
export function withItemShares(items, share, origin = null) {
  if (!share || !Array.isArray(items)) return items;
  return items.map((item, i) => (item && typeof item === 'object'
    ? { ...item, ...(share.resume ? {} : { resume: false }), share: itemShare(share, i, origin) }
    : item));
}

/** A queue item's or snapshot item's share, read defensively (anything malformed is no share). */
export function readItemShare(value) {
  if (!value || typeof value !== 'object') return null;
  const jobId = idOrNull(value.jobId);
  const pl = value.playlist && typeof value.playlist === 'object' ? value.playlist : null;
  const playlist = pl && idOrNull(pl.id) && Number.isInteger(pl.index) && pl.index >= 0 ? { id: pl.id, index: pl.index } : null;
  if (!jobId && !playlist) return null;
  return {
    jobId, playlist,
    ...(value.origin && typeof value.origin === 'object' ? { origin: value.origin } : {}),
  };
}

/**
 * The share of whatever the Player holds for an item: its `share` (a queue item), or the load's own share keys
 * (a single `play` prop the Player plays directly carries `shareJob` itself, not `share`). null for none.
 */
export function shareOfItem(item) {
  if (!item || typeof item !== 'object') return null;
  const own = readItemShare(item.share);
  if (own) return own;
  const params = shareFromParams(item);
  return params ? readItemShare(itemShare(params, 0, item.origin ?? null)) : null;
}

/** Validation of `PlayableItem.share` (the session snapshot's `currentItem.share`). @returns {string[]} errors */
export function shareShapeErrors(s, prefix = 'PlayableItem.share') {
  const e = [];
  if (!s || typeof s !== 'object') return [`${prefix}: must be an object`];
  if (s.jobId !== null && s.jobId !== undefined && !idOrNull(s.jobId)) e.push(`${prefix}.jobId: string or null`);
  if (s.playlist != null) {
    if (typeof s.playlist !== 'object' || !idOrNull(s.playlist.id) || !Number.isInteger(s.playlist.index) || s.playlist.index < 0) {
      e.push(`${prefix}.playlist: { id, index }`);
    }
  }
  if (!idOrNull(s.jobId) && s.playlist == null) e.push(`${prefix}.jobId: required string (or a playlist)`);
  if (s.state !== undefined && !(typeof s.state === 'string' && s.state.length > 0)) e.push(`${prefix}.state: string when present`);
  if (s.progress !== undefined && !(typeof s.progress === 'number' && Number.isFinite(s.progress) && s.progress >= 0 && s.progress <= 1)) e.push(`${prefix}.progress: 0..1`);
  if (s.origin !== undefined && (!s.origin || typeof s.origin !== 'object')) e.push(`${prefix}.origin: object when present`);
  if (s.upgrade !== undefined) {
    const p = s.upgrade?.progress;
    if (!s.upgrade || typeof s.upgrade !== 'object' || !(p === null || (typeof p === 'number' && Number.isFinite(p) && p >= 0 && p <= 1))) {
      e.push(`${prefix}.upgrade: { progress: 0..1 | null } when present`);
    }
  }
  return e;
}
