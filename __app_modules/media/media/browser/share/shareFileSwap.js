/**
 * Swapping a quickstart share from its stream to the file. The stream the job started from
 * (the source's own, often 360p) plays at once; when the fetched file (up to 1080p) is ready the
 * screen re-adopts the SAME item at its position (the screen host does it: `media:share-file-ready`),
 * which resolves to the file now. This module holds the decisions that live with the intro: when to
 * ask, never twice for a job, and never for a job this page did not start from the stream.
 *
 * Reference: __docs/reference/core/share.md (Quickstart)
 */

/** Jobs this page has played from the stream (a reload of a job whose file is ready has nothing to swap). */
const streamed = new Set();
/** Jobs already swapped: a module-level set, because the swap remounts the Player and the intro with it. */
const swapped = new Set();

/** Jobs whose swap ran out of tries and was re-armed (once per job). */
const rearmed = new Set();
export const markRearmed = (jobId) => { if (jobId) rearmed.add(jobId); };
export const wasRearmed = (jobId) => rearmed.has(jobId);
export const markStreamed = (jobId) => { if (jobId) streamed.add(jobId); };
export const markSwapped = (jobId) => { if (jobId) swapped.add(jobId); };
export const wasSwapped = (jobId) => swapped.has(jobId);
export const wasStreamed = (jobId) => streamed.has(jobId);
export function resetFileSwapsForTests() { streamed.clear(); swapped.clear(); rearmed.clear(); }

/** A quickstart job whose file is ready, unless the stream already plays as tall as the file. */
export function shouldSwapToFile(job) {
  if (!job || job.quickstart !== true || job.fileReady !== true) return false;
  const stream = knownHeight(job.streamHeight);
  const file = knownHeight(job.fileHeight);
  if (stream && file && stream >= file) return false;
  return true;
}

/** A reported height in pixels, or null when unknown (the job sends null; Number(null) is 0, not unknown). */
function knownHeight(value) {
  if (value == null) return null;
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * Whether to ask the screen for the swap now: file ready, not swapped yet. Whether the STREAM is what plays is
 * not decided here (the intro may first see the job after its file was ready): the screen host reads what the
 * player mounted and answers `already-file` when there is nothing to swap.
 */
export const dueForSwap = (jobId, job) => shouldSwapToFile(job) && !wasSwapped(jobId);

/** Why a quickstart job whose file is ready is NOT due (for the log); null when it is due or not a quickstart. */
export function notDueReason(jobId, job) {
  if (!job || job.quickstart !== true || job.fileReady !== true) return null;
  if (wasSwapped(jobId)) return 'already-swapped';
  if (!shouldSwapToFile(job)) return 'stream-as-tall-as-file';
  return null;
}

/**
 * Ask the screen host to swap, through the action bus. The host answers in `request.result`;
 * no answer (a screen without the host) is not a swap and not worth retrying.
 * @returns {{ swapped: true, ... }|{ swapped: false, retry: boolean, reason: string }}
 */
export function requestFileSwap(bus, jobId, contentId = null) {
  // `contentId`: what the screen shows for this job (the video's own id; a legacy playlist item is
  // `share:pl-<id>:<index>`, not `share:<job>`). The host matches the screen by `currentItem.share.jobId`.
  const request = { jobId, contentId, result: null };
  try { bus.emit('media:share-file-ready', request); } catch { /* answered below */ }
  return request.result ?? { swapped: false, retry: false, reason: 'no-host' };
}

/** Whether the backend's background fetch is over (a terminal state): stop asking for the file. */
export const backgroundFetchOver = (job) => ['ready', 'failed', 'cancelled'].includes(job?.backgroundFetch);
