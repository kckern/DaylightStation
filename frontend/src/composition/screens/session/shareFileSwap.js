/**
 * The screen's side of swapping a quickstart share from its stream to the file: re-adopt the SAME item
 * at its position through the session source's own `adopt` (the adoption path: it runs as a new recovery visit of the same item, not a resilience reload). That
 * goes through `/play`, which answers the fetched file once the job's file is ready (the video's own id, e.g.
 * `youtube:<id>`, finds it through the share's file index; a legacy `share:<job>` id names it directly): a
 * fresh mount of the file, from the position, WITHOUT the media-resilience recovery (no ledger entry,
 * no recovering overlay, no debug trail) and with the viewer's play state kept (paused stays paused).
 *
 * Reference: __docs/reference/core/share.md (Quickstart)
 */
import { getPlayerSessionRegistry } from '../../../../../__capabilities/playback/browser/sessions.mjs';

const operationId = () => `share-file-${globalThis.crypto?.randomUUID?.() ?? Date.now()}`;

/** The source the screen's PLAYER mounted (its media element's `currentSrc`), or null when the player has none. Never another video on the page. */
function mountedMediaSrc() {
  try { return getPlayerSessionRegistry().getCurrent?.()?.player?.getMediaElement?.()?.currentSrc || null; } catch { return null; }
}

/** The job's file (`/jobs/<id>/media`), or, for a playlist item, the item's own file route (`/playlists/<pl>/items/<i>/media`). */
function isFileSrc(src, jobId, contentId) {
  const text = String(src ?? '');
  if (text.includes(`/share/jobs/${jobId}/media`)) return true;
  const m = /^share:(pl-[0-9a-f]+):(\d+)$/.exec(String(contentId ?? ''));
  return Boolean(m) && text.includes(`/share/playlists/${m[1]}/items/${m[2]}/media`);
}

/**
 * Whether the screen shows THIS share: the current item's share metadata names the job (`currentItem.share.jobId`),
 * or, for the legacy ids, the content id is `share:<job>` / the playlist item's queue id the intro asked with.
 */
function showsShare(currentItem, jobId, contentId) {
  if (!currentItem) return false;
  if (currentItem.share && typeof currentItem.share === 'object' && currentItem.share.jobId === jobId) return true;
  const shownId = currentItem.contentId;
  return shownId === `share:${jobId}` || (typeof contentId === 'string' && contentId.startsWith('share:') && shownId === contentId);
}

/**
 * @param {{ source: object, jobId: string }} args
 * @returns {{ swapped: true, fromSrcKind: 'stream', toSrcKind: 'file', position: number, paused: boolean }
 *   | { swapped: false, retry: boolean, reason: string }}
 */
export function swapShareToFile({ source, jobId, contentId = null, mountedSrc = mountedMediaSrc() }) {
  const current = source?.capture?.()?.snapshot ?? source?.getSnapshot?.() ?? null;
  if (!showsShare(current?.currentItem, jobId, contentId)) return { swapped: false, retry: false, reason: 'not-on-share' };
  if (typeof source?.adopt !== 'function') return { swapped: false, retry: false, reason: 'unsupported' };
  // The player's own mount is the truth (not the job states the intro happened to observe): a file already playing has nothing to swap.
  if (isFileSrc(mountedSrc, jobId, contentId)) return { swapped: false, retry: false, reason: 'already-file' };
  const paused = current.state === 'paused';
  // Seeking, loading, buffering, ended: after it settles. Every layer reports an unknown position as 0,
  // so a position of 0 is "unknown": never a swap to the start.
  if (current.state !== 'playing' && !paused) return { swapped: false, retry: true, reason: String(current.state ?? 'unknown') };
  const position = Number(current.position);
  if (!(position > 0)) return { swapped: false, retry: true, reason: 'position-unknown' };
  const result = source.adopt(current, { operationId: operationId(), reason: 'share-file-ready', autoplay: !paused });
  // Any answer but a plain success is tried again, bounded by the caller.
  if (!result || result.ok !== true) return { swapped: false, retry: true, reason: String(result?.code ?? 'adopt-refused') };
  return { swapped: true, fromSrcKind: 'stream', toSrcKind: 'file', position, paused };
}
