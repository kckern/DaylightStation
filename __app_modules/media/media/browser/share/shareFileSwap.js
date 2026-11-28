/**
 * Swapping a quickstart share from its stream to the file. The stream the job started from
 * (the source's own, often 360p) plays at once; when the fetched file (up to 1080p) is ready
 * the screen reloads the SAME item through the Player's existing reload-at-position path:
 * the item resolves to the file now (the share content source prefers it), the position is
 * carried, one brief rebuffer, never a restart from 0. Pure decisions here; the Player does the work.
 *
 * Reference: __docs/reference/core/share.md (Quickstart)
 */

/** A quickstart job whose file is ready, unless the stream already plays as tall as the file. */
export function shouldSwapToFile(job) {
  if (!job || job.quickstart !== true || job.fileReady !== true) return false;
  const stream = Number(job.streamHeight);
  const file = Number(job.fileHeight);
  if (Number.isFinite(stream) && Number.isFinite(file) && stream >= file) return false;
  return true;
}

/**
 * Swap now when the player is on this share and in a state where it is safe (playing, or paused:
 * position kept, stays paused); otherwise say whether to try again soon.
 * @param {{ registry: { getCurrent(): object|null }, jobId: string }} args
 * @returns {{ swapped: true }|{ swapped: false, retry: boolean }}
 */
export function swapToFile({ registry, jobId }) {
  const current = registry?.getCurrent?.() ?? null;
  const player = current?.player ?? null;
  const contentId = current?.item?.contentId ?? current?.queueController?.getCurrentItem?.()?.contentId ?? null;
  if (!player || contentId !== `share:${jobId}` || typeof player.forceReload !== 'function') return { swapped: false, retry: false };
  let state = null;
  let position = NaN;
  try { state = player.getState?.(); position = Number(player.getPosition?.()); } catch { /* wait */ }
  // Mid-seek, still loading or buffering: after it settles. An unreadable position is not 0.
  if (state !== 'playing' && state !== 'paused') return { swapped: false, retry: true };
  if (!Number.isFinite(position) || position < 0) return { swapped: false, retry: true };
  player.forceReload({ reason: 'share-file-ready', refreshUrl: true, seekToIntentMs: Math.round(position * 1000) });
  return { swapped: true };
}
