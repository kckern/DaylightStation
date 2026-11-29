/**
 * The provisional frame of a quickstart share. While a long share plays from the service's stream (often 360p) and
 * its file (up to 1080p) is still being fetched, the screen insets the picture inside a dark margin with an "HD" mark
 * and the fetch's progress, so the low picture reads as a stand-in. At the stream-to-file swap the frame grows back
 * to full-bleed. This module holds the decisions; `ShareUpgradeFrame.jsx` draws them.
 *
 * Reference: __docs/reference/core/share.md (Quickstart: the provisional frame)
 */
import { wasSwapped } from './shareFileSwap.js';

/** The fetch's height ceiling (the backend's default `maxHeight`): a stream at least this tall has nothing to gain. */
export const SHARE_FILE_MAX_HEIGHT = 1080;
/** The "1080p" note shows this long after the swap lands. */
export const SHARE_FRAME_LANDED_NOTE_MS = 1800;
/** The grow from the inset to full-bleed (Player.scss `--player-frame-grow`: twice `--ds-motion-reveal`). */
export const SHARE_FRAME_GROW_MS = 600;
/** A swap whose file never shows its first frame stops holding the frame after this long. */
export const SHARE_FRAME_LANDING_MAX_MS = 6000;

/**
 * Frames this page has shown, by job: `{ shownAt, swapAt, landedAt, thumbnail, contentId, fileHeight, fromElement }`
 * (`fromElement`: the stream's element at the swap, until it lands). Module-level, because
 * the swap remounts the Player and the intro with it: the remounted intro grows the frame it inherits.
 */
const frames = new Map();
export const frameRecord = (jobId) => (jobId ? frames.get(jobId) ?? null : null);
function update(jobId, patch) {
  if (!jobId) return;
  frames.set(jobId, { ...(frames.get(jobId) ?? {}), ...patch });
  while (frames.size > 50) frames.delete(frames.keys().next().value);
}
export const noteFrameShown = (jobId, at, detail = {}) => update(jobId, { shownAt: at, ...detail });
export const noteSwapRequested = (jobId, at, detail = {}) => { if (frames.get(jobId)?.shownAt) update(jobId, { swapAt: at, ...detail }); };
export const noteLanded = (jobId, at, detail = {}) => update(jobId, { landedAt: at, fromElement: null, ...detail });
export function resetShareFramesForTests() { frames.clear(); }

/** A reported height in pixels, or null when unknown (0 and null are unknown). */
function knownHeight(value) {
  if (value == null) return null;
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** The background fetch's progress, 0..1, or null when it is not known yet (an indeterminate bar). */
export function fetchProgress(job) {
  if (!job) return null;
  if (job.fileReady === true) return 1;
  const p = Number(job.progress);
  return Number.isFinite(p) && p > 0 ? Math.min(1, p) : null;
}

/**
 * Whether the playing quickstart share is framed now, and when not, why (for the log).
 *
 * @param {string|null} jobId
 * @param {object|null} job - the job's status (`/api/v1/share/jobs/<id>`)
 * @param {{ streamHeight?: number|null, swapPending?: boolean, fileWaitEnded?: boolean, shown?: boolean }} ctx
 *   `streamHeight`: what the playing element reports (`videoHeight`), when the job does not say;
 *   `swapPending`: the swap to the file is due and still being tried; `fileWaitEnded`: the intro stopped asking;
 *   `shown`: this page already framed the job.
 * @returns {{ framed: boolean, reason: string|null }} `reason` null: not a quickstart (nothing to say)
 */
export function provisionalFrame(jobId, job, { streamHeight = null, swapPending = false, fileWaitEnded = false, shown = false } = {}) {
  if (!jobId || !job || job.quickstart !== true || job.state !== 'streaming') return { framed: false, reason: null };
  if (wasSwapped(jobId)) return { framed: false, reason: 'swapped' };
  if (job.fileReady === true) {
    // The frame stays up while the swap is tried, so the margin is there to cover its cut.
    if (shown && swapPending) return { framed: true, reason: null };
    return { framed: false, reason: shown ? 'swap-skipped' : 'file-ready' };
  }
  if (job.backgroundFetch === 'failed') return { framed: false, reason: 'fetch-failed' };
  if (job.backgroundFetch === 'cancelled') return { framed: false, reason: 'fetch-cancelled' };
  if (fileWaitEnded) return { framed: false, reason: 'file-wait-ended' };
  const stream = knownHeight(job.streamHeight) ?? knownHeight(streamHeight);
  const file = knownHeight(job.fileHeight) ?? SHARE_FILE_MAX_HEIGHT;
  if (stream && stream >= file) return { framed: false, reason: 'stream-as-tall-as-file' };
  return { framed: true, reason: null };
}

/** The note shown as the file lands: its height when the fetch said, else "HD". */
export const landedLabel = (fileHeight) => (knownHeight(fileHeight) ? `${knownHeight(fileHeight)}p` : 'HD');
