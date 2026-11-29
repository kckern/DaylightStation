/**
 * The provisional frame of a quickstart share, as the intro's `frame` (the Player's frame slot,
 * __docs/reference/content/content-playback.md): while the stream plays and the file is fetched, the picture is
 * inset inside a dark margin (the share's still behind it, darkened) with an "HD" mark and the fetch's progress in
 * the bottom margin. At the swap the remounted intro keeps the inset until the file's first frame shows, then lets it
 * grow to full-bleed (the Player's 300 ms transition) with a short "1080p" note.
 *
 * It follows the job the intro already polls; it asks nothing of the backend itself.
 *
 * Reference: __docs/reference/core/share.md (Quickstart: the provisional frame)
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { getChildLogger } from '../../../../../frontend/src/lib/logging/singleton.js';
import { getPlayerSessionRegistry } from '../../../../../__capabilities/playback/browser/sessions/playerSessionRegistry.js';
import { shareThumbnailUrl } from './ShareAcknowledgement.jsx';
import { wasSwapped } from './shareFileSwap.js';
import {
  provisionalFrame, fetchProgress, frameRecord, noteFrameShown, noteLanded, landedLabel,
  SHARE_FRAME_LANDED_NOTE_MS, SHARE_FRAME_LANDING_MAX_MS,
} from './upgradeFrameRules.js';
import './ShareUpgradeFrame.scss';

let _logger;
const logger = () => (_logger ||= getChildLogger({ component: 'share-frame' }));

/** The screen player's own media element (never another video on the page), or null. */
function playerMediaElement() {
  try { return getPlayerSessionRegistry().getCurrent?.()?.player?.getMediaElement?.() ?? null; } catch { return null; }
}
/** The playing stream's height when the element knows it, else null. */
function playingVideoHeight() {
  const el = playerMediaElement();
  if (!el || el.isConnected === false) return null;
  const h = Number(el.videoHeight);
  return Number.isFinite(h) && h > 0 ? h : null;
}

/** Behind the picture: black, with the share's still darkened when there is one. */
export function ShareFrameBackdrop({ src }) {
  const [failed, setFailed] = useState(false);
  return (
    <div className="share-frame-backdrop" data-testid="share-frame-backdrop" aria-hidden="true">
      {src && !failed && <img className="share-frame-backdrop__still" src={src} alt="" onError={() => setFailed(true)} />}
    </div>
  );
}

/** In the bottom margin: "HD" and the fetch's progress (a percent when known, an indeterminate bar otherwise). */
export function ShareUpgradeMark({ progress }) {
  const known = typeof progress === 'number' && Number.isFinite(progress);
  const pct = known ? Math.round(progress * 100) : null;
  return (
    <div className="share-upgrade" data-testid="share-upgrade">
      <span className="share-upgrade__badge">HD</span>
      <span
        className={`share-upgrade__bar${known ? '' : ' share-upgrade__bar--indeterminate'}`}
        role="progressbar"
        aria-label="HD version downloading"
        aria-valuemin={0}
        aria-valuemax={100}
        {...(known ? { 'aria-valuenow': pct } : {})}
      >
        <span className="share-upgrade__fill" style={known ? { transform: `scaleX(${progress})` } : undefined} />
      </span>
      {known && <span className="share-upgrade__pct" data-testid="share-upgrade-pct">{pct}%</span>}
    </div>
  );
}

/** Over the picture for a moment as the file lands. */
export function ShareLandedNote({ label }) {
  return <div className="share-landed" data-testid="share-landed">{label}</div>;
}

/**
 * The intro's `frame` for a share, or null.
 * @param {{ jobId: string|null, job: object|null, contentId?: string|null, playlist?: object|null,
 *   swapPending?: boolean, fileWaitEnded?: boolean, landedAt?: number|null }} args
 *   `landedAt`: when the seamless swap showed the file (useShareFileSwap), so this mount re-renders at once.
 * @returns {{ inset: boolean, coversLoading: boolean, provisional: { progress: number|null }|null,
 *   backdrop: React.ReactNode, chrome: React.ReactNode }|null}
 */
export function useShareUpgradeFrame({ jobId, job, contentId = null, playlist = null, swapPending = false, fileWaitEnded = false, landedAt: landedAtProp = null }) {
  const record = frameRecord(jobId);
  const swapped = Boolean(jobId) && wasSwapped(jobId);
  const landedAt = record?.landedAt ?? landedAtProp ?? null;
  const { framed, reason } = swapped || landedAt
    ? { framed: false, reason: 'swapped' }
    : provisionalFrame(jobId, job, { streamHeight: playingVideoHeight(), swapPending, fileWaitEnded, shown: Boolean(record?.shownAt) });
  const thumbnail = jobId && (job?.thumbnail || record?.thumbnail) ? shareThumbnailUrl(jobId) : null;

  // Shown once per job (a remount of the same item continues the same frame).
  useEffect(() => {
    if (!framed || frameRecord(jobId)?.shownAt) return;
    noteFrameShown(jobId, Date.now(), { contentId, thumbnail: Boolean(job?.thumbnail) });
    logger().info('share-frame.shown', {
      jobId, contentId, playlist: playlist?.playlistId ?? null, index: playlist?.index ?? null, progress: fetchProgress(job),
    });
  }, [framed, jobId]);   // eslint-disable-line react-hooks/exhaustive-deps

  // Cleared without a swap: the frame goes, the stream stays (no failure shown).
  const wasFramed = useRef(false);
  useEffect(() => {
    if (wasFramed.current && !framed && reason !== 'swapped') {
      const shownAt = frameRecord(jobId)?.shownAt ?? null;
      logger().info('share-frame.cleared', { jobId, contentId, reason: reason ?? 'not-streaming', shownMs: shownAt ? Date.now() - shownAt : null });
    }
    wasFramed.current = framed;
  }, [framed, reason, jobId]);   // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => {
    if (!wasFramed.current || wasSwapped(jobId) || frameRecord(jobId)?.landedAt) return;
    const shownAt = frameRecord(jobId)?.shownAt ?? null;
    logger().info('share-frame.cleared', { jobId, contentId, reason: 'unmounted', shownMs: shownAt ? Date.now() - shownAt : null });
  }, [jobId]);   // eslint-disable-line react-hooks/exhaustive-deps

  // The fallback swap (a remount with no prepared element): the remounted intro keeps the inset until the file
  // shows its first frame, then lets it grow. The seamless swap lands before the remount and skips this.
  const landing = swapped && Boolean(record?.shownAt) && !landedAt;
  const [, rerender] = useState(0);
  useEffect(() => {
    if (!landing) return undefined;
    const startedAt = Date.now();
    let timer = null;
    const check = () => {
      const el = playerMediaElement();
      // The file's element (never the stream's, still registered until the remount replaces it) has a frame.
      const ready = Boolean(el && el !== frameRecord(jobId)?.fromElement && el.isConnected !== false && Number(el.readyState) >= 2);
      const timedOut = Date.now() - startedAt >= SHARE_FRAME_LANDING_MAX_MS;
      if (!ready && !timedOut) { timer = setTimeout(check, 100); return; }
      const at = Date.now();
      const rec = frameRecord(jobId) ?? {};
      noteLanded(jobId, at);
      logger().info('share-frame.landed', {
        jobId, contentId: rec.contentId ?? contentId, method: 'remount', shownMs: rec.shownAt ? at - rec.shownAt : null,
        swapMs: rec.swapAt ? at - rec.swapAt : null, gapMs: rec.swapAt ? at - rec.swapAt : null,
        paused: el ? el.paused === true : null, timedOut: !ready,
      });
      rerender((n) => n + 1);
    };
    check();
    return () => clearTimeout(timer);
  }, [landing, jobId]);   // eslint-disable-line react-hooks/exhaustive-deps
  // The note after the landing is timed from the landing itself, so it carries across the remount.
  const noteLeftMs = landedAt ? landedAt + SHARE_FRAME_LANDED_NOTE_MS - Date.now() : 0;
  const noteOn = noteLeftMs > 0;
  useEffect(() => {
    if (!noteOn) return undefined;
    const t = setTimeout(() => rerender((n) => n + 1), noteLeftMs + 10);
    return () => clearTimeout(t);
  }, [noteOn, landedAt]);   // eslint-disable-line react-hooks/exhaustive-deps
  const label = landedAt ? landedLabel(record?.fileHeight ?? job?.fileHeight) : null;

  const progress = framed ? fetchProgress(job) : null;
  return useMemo(() => {
    if (framed) {
      return {
        inset: true, coversLoading: false, provisional: { progress },
        backdrop: <ShareFrameBackdrop src={thumbnail} />, chrome: <ShareUpgradeMark progress={progress} />,
      };
    }
    if (landing) {
      // The cut: the margin and the still stay up, the spinner stays down.
      return { inset: true, coversLoading: true, provisional: null, backdrop: <ShareFrameBackdrop src={thumbnail} />, chrome: <ShareUpgradeMark progress={1} /> };
    }
    if (noteOn) {
      return { inset: false, coversLoading: false, provisional: null, backdrop: <ShareFrameBackdrop src={thumbnail} />, chrome: <ShareLandedNote label={label} /> };
    }
    return null;
  }, [framed, progress, thumbnail, landing, noteOn, label]);
}
