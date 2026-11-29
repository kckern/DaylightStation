/**
 * useShareIntro — the Media app's intro for a video shared from the phone: the
 * provider's provenance scene, following the real fetch. The provider (and so
 * the logo) comes from the server; nothing here knows which service a share is
 * from.
 *
 * Which share an item is keys on the item's share metadata (`media.share`, the
 * queue item's `share`: `{ jobId }` or `{ playlist: { id, index } }`), never on
 * its content id: a share plays the video's own id (`youtube:<id>`). The legacy
 * ids (`share:<job>`, `share:pl-<id>:<index>`) are still understood.
 *
 * In a shared playlist the ceremony (the scene and the logo) plays ONCE, for the
 * share's first item. A later item plays at once when it can (its file is ready,
 * or it streams), else holds QUIETLY (its own still and title, "Loading…", no
 * logo or motion). An item the service refused is skipped with no scene; one that
 * fails while the screen waits on it shows its failure line for 3 s, then the queue
 * moves on. The next item of the share is warmed (`/play`) once this one plays.
 *
 * A share under its own id that the backend no longer knows (a restart) is not a
 * failure: the id is still the video, so the intro lets go and the Player plays
 * it (the fetched file when it is on disk, else the stream). Only a legacy id,
 * which means nothing without its job, shows the failed scene and abandons.
 *
 * While the job is downloading the intro HOLDS the play request
 * (`holdRequest`): the Player fetches no play info, and the scene covers from
 * the request with the lines reaching in as the bytes arrive (and stalling
 * when they stall). When the job is ready (fetched) or streaming (the last
 * fallback: the same video from the source's stream) the hold lifts, the
 * Player fetches the `share:` item and the lines meet as the video starts.
 *
 * A failed job, one the server no longer has (an app restart lost it), or a
 * status route that keeps failing for SHARE_FAILING_GIVE_UP_MS, shows the failed scene for SHARE_FAILED_SHOW_MS and then ABANDONS the play
 * (`abandon`: the Player advances past it), so the screen never waits on a
 * share that cannot come. The backend's stop is only the backstop.
 *
 * Reference: __docs/reference/core/share.md
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { daylightApiResponse } from '../../../../../frontend/src/lib/api.mjs';
import { getChildLogger } from '../../../../../frontend/src/lib/logging/singleton.js';
import { logoUrlFor } from '../provenance/useProvenance.js';
import { imageNeedsPlate } from '../provenance/logoContrast.js';
import { ProvenanceHandoff } from '../provenance/ProvenanceHandoff.jsx';
import { useSceneTimeline } from '../provenance/useSceneTimeline.js';
import { ShareAcknowledgement, shareThumbnailUrl } from './ShareAcknowledgement.jsx';
import { getActionBus } from '../../../../../__capabilities/screen-host/browser/input.mjs';
import { dueForSwap, notDueReason, markStreamed, markSwapped, wasSwapped, wasRearmed, markRearmed, requestFileSwap, backgroundFetchOver } from './shareFileSwap.js';
import { getPlayerSessionRegistry } from '../../../../../__capabilities/playback/browser/sessions/playerSessionRegistry.js';
import { readItemShare } from '../../../../../shared/contracts/media/shareRef.mjs';
import { useShareUpgradeFrame } from './ShareUpgradeFrame.jsx';
import { noteSwapRequested, noteLanded, frameRecord, SHARE_FRAME_GROW_MS } from './upgradeFrameRules.js';
import { createFileHandoff, runFileHandoff } from './shareFileHandoff.js';
import { offerMediaHandoff, withdrawMediaHandoff } from '../../../../../__capabilities/playback/browser/player-support/mediaHandoff.js';

let _logger;
const logger = () => (_logger ||= getChildLogger({ component: 'share-intro' }));

const SHARE_ID = /^share:(s[0-9a-f]{12})$/;
/** How often the job is asked while it is fetching: the lines move with each answer. */
export const SHARE_POLL_MS = 700;
/** A quickstart share keeps being asked, slowly, until its file is ready (to swap the stream for it). */
export const SHARE_QUICKSTART_POLL_MS = 3000;
/** ...for at most this long (a stuck job must not be asked about forever). */
export const SHARE_QUICKSTART_POLL_MAX_MS = 3 * 60 * 60 * 1000;
/** After the hold lifts, the scene holds the first frame this long before the lines meet. */
export const SHARE_MIN_HOLD_MS = 900;
/** A job the server no longer knows (it restarted and nobody holds the video) counts as failed after this long. */
const GONE_AFTER_MS = 6000;
/**
 * A status route that keeps failing (a 5xx, or a poll that throws) counts as
 * gone after this long. It outlasts a backend restart. While the intro holds
 * the request no startup deadline runs, so without this bound the screen would
 * sit on the scene, reporting `loading`, for as long as the route failed.
 */
export const SHARE_FAILING_GIVE_UP_MS = 60_000;
/** The failed scene shows this long, then the play is abandoned. */
export const SHARE_FAILED_SHOW_MS = 5000;

const PLAYLIST_ITEM = /^share:(pl-[0-9a-f]{8}):(\d{1,3})$/;

/** `share:pl-<id>:<index>`: an item of a shared playlist, whose job is created when the queue reaches it. */
export function playlistItemOf(contentId) {
  const m = PLAYLIST_ITEM.exec(String(contentId ?? ''));
  return m ? { playlistId: m[1], index: Number(m[2]) } : null;
}

export function shareJobIdOf(contentId) {
  const m = SHARE_ID.exec(String(contentId ?? ''));
  return m ? m[1] : null;
}

function preload(src) {
  return new Promise((resolve, reject) => {
    if (typeof Image === 'undefined') { resolve(null); return; }
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('logo failed to load'));
    img.src = src;
  });
}

/** The job as the server reports it, polled until it is ready, failed or gone. */
export function useShareJob(jobId, { pollMs = SHARE_POLL_MS } = {}) {
  const [state, setState] = useState({ key: null, job: null, logo: null, gone: false, fileWaitEnded: false });
  useEffect(() => {
    if (!jobId) return undefined;
    let cancelled = false;
    let timer = null;
    let logoFor = null;
    let goneSince = null;
    let failingSince = null;
    let playing = false;
    const startedAt = Date.now();
    setState({ key: jobId, job: null, logo: null, gone: false, fileWaitEnded: false });
    logger().info('share-intro.start', { jobId });
    const giveUp = (reason, detail = {}) => {
      if (!cancelled) setState((s) => ({ ...s, key: jobId, gone: true }));
      logger().warn('share-intro.gone', { jobId, reason, ...detail });
    };
    const tick = async () => {
      let job = null;
      let failure = null;
      try {
        const r = await daylightApiResponse(`/api/v1/share/jobs/${jobId}`);
        if (r.status === 404) {
          failingSince = null;
          goneSince ??= Date.now();
          if (Date.now() - goneSince >= GONE_AFTER_MS) { giveUp('not-found'); return; }
        } else if (r.ok) {
          job = await r.json();
          goneSince = null;
          failingSince = null;
        } else {
          failure = { status: r.status };
        }
      } catch (error) {
        failure = { error: error?.message ?? String(error) };
      }
      if (failure) {
        failingSince ??= Date.now();
        const failingForMs = Date.now() - failingSince;
        logger().sampled('share-intro.poll-failed', { jobId, ...failure, failingForMs }, { maxPerMinute: 6 });
        if (failingForMs >= SHARE_FAILING_GIVE_UP_MS) {
          // A quickstart already plays from the stream: only the slow wait for the file
          // ends (the stream keeps playing); a share still being prepared is gone.
          if (playing) {
            logger().warn('share-intro.file-wait-ended', { jobId, reason: 'status-failing', ...failure, failingForMs });
            if (!cancelled) setState((s) => ({ ...s, key: jobId, fileWaitEnded: true }));
            return;
          }
          giveUp('status-failing', { ...failure, failingForMs });
          return;
        }
      }
      if (cancelled) return;
      if (job) {
        const p = job.provenance;
        if (p?.logo && logoFor !== p.logo) {
          logoFor = p.logo;
          const url = logoUrlFor(p);
          preload(url).then((img) => {
            if (!cancelled) setState((s) => ({ ...s, logo: { ...p, logoUrl: url, plate: img ? imageNeedsPlate(img) : false } }));
          }).catch(() => logger().warn('share-intro.logo-failed', { jobId, provider: p.provider }));
        }
        setState((s) => ({ ...s, key: jobId, job }));
        // A quickstart share plays from the stream: the intro is done, only the file is awaited, slowly, until
        // the backend's background fetch is over (ready, failed or cancelled) or a long cap runs out.
        const quick = job.state === 'streaming' && job.quickstart === true;
        if (quick && job.fileReady !== true) markStreamed(jobId);
        playing = job.state === 'streaming' || job.state === 'ready';
        const fetching = quick && job.fileReady !== true && !backgroundFetchOver(job);
        const waitingForFile = fetching && Date.now() - startedAt < SHARE_QUICKSTART_POLL_MAX_MS;
        // Out of time while the backend still fetches: the screen no longer follows it (the frame goes).
        if (fetching && !waitingForFile) setState((s) => ({ ...s, fileWaitEnded: true }));
        if (job.state === 'ready' || job.state === 'failed' || (job.state === 'streaming' && !waitingForFile)) {
          logger().info(`share-intro.${job.state}`, { jobId, provider: p?.provider ?? null, fileReady: job.fileReady === true, backgroundFetch: job.backgroundFetch ?? null });
          return;
        }
        if (waitingForFile) {
          timer = setTimeout(tick, Math.max(pollMs, SHARE_QUICKSTART_POLL_MS));
          return;
        }
      }
      timer = setTimeout(tick, pollMs);
    };
    tick();
    return () => { cancelled = true; clearTimeout(timer); };
  }, [jobId, pollMs]);
  return state.key === jobId ? state : { key: jobId, job: null, logo: null, gone: false, fileWaitEnded: false };
}

/** The scene for one Player stage, with the real progress while it links. */
export function ShareScene({ stage, provenance, progress, failed, jobId = null, job = null, framed = false }) {
  const phase = useSceneTimeline(stage);
  if (!phase || phase === 'done' || !provenance) return null;
  // The logo and lines are the hero; what is loading is acknowledged beneath, never gating them.
  return (
    <>
      <ProvenanceHandoff phase={phase} provenance={provenance} progress={progress} failed={failed} />
      {!failed && <ShareAcknowledgement jobId={jobId} job={job} phase={phase} framed={framed} />}
    </>
  );
}

/**
 * When a quickstart share's file is ready, swap the stream for it (once per job, for the whole page).
 *
 * Seamless when the screen has the stream's element: a second element prepares the file under it while it plays
 * (shareFileHandoff.js), is shown on one frame with the audio moved over, the frame grows to full-bleed with it, and
 * only then is the item re-adopted, the remounted VideoPlayer taking the prepared element (mediaHandoff.js): no
 * spinner, no gap. A preparation that fails or is not ready within its budget leaves the stream playing and is
 * tried again later (SHARE_HANDOFF_RETRY_MS, SHARE_HANDOFF_MAX_ATTEMPTS). Without an element to prepare under,
 * the plain re-adopt (a remount that loads the file).
 *
 * The re-adopt retries briefly while the player is seeking, loading or buffering; any answer but success is tried
 * again, bounded.
 */
export const SHARE_HANDOFF_RETRY_MS = 20_000;
export const SHARE_HANDOFF_MAX_ATTEMPTS = 3;
const shareFileSrc = (jobId) => `/api/v1/share/jobs/${jobId}/media`;
const playerMediaElement = () => {
  try { return getPlayerSessionRegistry().getCurrent?.()?.player?.getMediaElement?.() ?? null; } catch { return null; }
};

export function useShareFileSwap(jobId, job, {
  retryMs = 1000, maxTries = 20, contentId = null,
  handoffRetryMs = SHARE_HANDOFF_RETRY_MS, handoffMaxAttempts = SHARE_HANDOFF_MAX_ATTEMPTS,
} = {}) {
  const due = Boolean(jobId) && dueForSwap(jobId, job);
  // The swap stops coming only when the host refuses for good (or runs out of tries with the re-arm spent).
  const [gaveUp, setGaveUp] = useState({ jobId: null });
  const [landed, setLanded] = useState({ jobId: null, at: null });
  const jobRef = useRef(job);
  jobRef.current = job;
  // Never silent: a quickstart whose file is ready but is not swapped says why, once per reason.
  const loggedReason = useRef(null);
  const why = jobId ? notDueReason(jobId, job) : null;
  useEffect(() => {
    if (!why || loggedReason.current === why) return;
    loggedReason.current = why;
    logger().info('share-intro.file-swap-skipped', { jobId, reason: why, retry: false, tries: 0 });
  }, [jobId, why]);
  useEffect(() => {
    if (!due) return undefined;
    let cancelled = false;
    let timer = null;
    let unsubscribe = null;
    let follower = null;
    let tries = 0;
    let attempts = 0;
    let handoff = null;       // the prepared file element, once shown
    let swapped = false;
    const src = shareFileSrc(jobId);
    const swapDetail = () => ({ fileHeight: jobRef.current?.fileHeight ?? null, thumbnail: Boolean(jobRef.current?.thumbnail) });
    const giveUp = () => { if (!cancelled) setGaveUp({ jobId }); };

    const adopt = () => {
      if (cancelled || wasSwapped(jobId)) return;
      // The stream's element, before the swap replaces it: the frame grows only once ANOTHER element has a frame.
      const fromElement = playerMediaElement();
      // A shown file element is handed to the remount, which takes it instead of loading the file again.
      if (handoff) offerMediaHandoff(src, handoff.element, { onExpire: () => logger().warn('share-frame.handoff-untaken', { jobId }) });
      const out = requestFileSwap(getActionBus(), jobId, contentId);
      if (out.swapped) {
        swapped = true;
        clearInterval(follower);
        markSwapped(jobId);   // before the remount: the next intro for this job must not replay
        noteSwapRequested(jobId, Date.now(), { ...swapDetail(), fromElement });
        logger().info('share-intro.file-swap', {
          jobId, fromSrcKind: out.fromSrcKind, toSrcKind: out.toSrcKind, position: Math.round(out.position * 10) / 10, paused: out.paused,
          method: handoff ? 'handoff' : 'remount',
        });
        return;
      }
      if (handoff) withdrawMediaHandoff(src);
      tries += 1;
      if (out.retry && tries < maxTries) { timer = setTimeout(adopt, retryMs); return; }
      logger().info('share-intro.file-swap-skipped', { jobId, reason: out.reason ?? 'unknown', retry: out.retry, tries });
      if (handoff) {
        // The file was shown but the item cannot be re-adopted: give the stream its picture and audio back.
        clearInterval(follower);
        handoff.revert(out.reason ?? 'adopt-refused');
        handoff = null;
        giveUp();
        return;
      }
      if (!out.retry || wasRearmed(jobId)) { giveUp(); return; }
      // Out of tries (a long seek, a stuck buffer): once per job, try again the next time the player plays.
      markRearmed(jobId);
      const player = getPlayerSessionRegistry().getCurrent?.()?.player;
      unsubscribe = player?.subscribe?.(() => {
        if (cancelled || player.getState?.() !== 'playing') return;
        unsubscribe?.();
        unsubscribe = null;
        tries = 0;
        logger().info('share-intro.file-swap-rearmed', { jobId });
        adopt();
      }) ?? null;
      // No player to wait on: the swap is not coming.
      if (!unsubscribe) giveUp();
    };

    const prepare = () => {
      if (cancelled || wasSwapped(jobId)) return;
      const stream = playerMediaElement();
      if (!stream || typeof stream.play !== 'function' || !stream.isConnected) { adopt(); return; }
      attempts += 1;
      const rec = frameRecord(jobId);
      const inset = Boolean(rec?.shownAt && !rec?.landedAt);
      const attempt = createFileHandoff({ stream, src });
      if (inset) attempt.element?.classList?.add('player-handoff-element--inset');
      logger().info('share-frame.handoff-start', { jobId, attempt: attempts, position: Math.round((Number(stream.currentTime) || 0) * 10) / 10, paused: stream.paused === true });
      const controller = new AbortController();
      const stop = () => controller.abort();
      runFileHandoff(attempt, { signal: controller.signal }).then((out) => {
        if (cancelled) return;
        if (!out.ok) {
          const again = attempts < handoffMaxAttempts;
          logger().warn('share-frame.handoff-failed', { jobId, reason: out.reason, attempt: attempts, retryInMs: again ? handoffRetryMs : null, trace: attempt.trace.join(' ') });
          if (again) timer = setTimeout(prepare, handoffRetryMs);
          else giveUp();
          return;
        }
        handoff = attempt;
        // Shown: the frame grows with it, and the "1080p" note goes up.
        attempt.element.classList?.remove('player-handoff-element--inset');
        const at = Date.now();
        const record = frameRecord(jobId) ?? {};
        noteLanded(jobId, at, { ...swapDetail(), method: 'handoff' });
        logger().info('share-frame.landed', {
          jobId, contentId: record.contentId ?? contentId, method: 'handoff', gapMs: out.reveal.gapMs, driftMs: out.reveal.driftMs,
          frameConfirmed: out.reveal.frameConfirmed, paused: out.reveal.paused, prepareMs: out.reveal.prepareMs,
          shownMs: record.shownAt ? at - record.shownAt : null, attempt: attempts, trace: attempt.trace.join(' '), timedOut: false,
        });
        setLanded({ jobId, at });
        // Until the remount the Player still drives the stream: the shown file follows its pause and play.
        follower = setInterval(() => attempt.follow(), 100);
        timer = setTimeout(adopt, inset ? SHARE_FRAME_GROW_MS : 0);
      });
      cleanupAttempt = stop;
    };
    let cleanupAttempt = null;
    prepare();
    return () => {
      cancelled = true;
      clearTimeout(timer);
      clearInterval(follower);
      unsubscribe?.();
      cleanupAttempt?.();
      // A shown file the remount has not taken (the item changed, the screen moved on) is not left behind.
      if (handoff && !swapped) { withdrawMediaHandoff(src); handoff.revert('unmounted'); }
    };
  }, [jobId, due, retryMs, maxTries]);   // eslint-disable-line react-hooks/exhaustive-deps
  return { pending: due && gaveUp.jobId !== jobId, landedAt: landed.jobId === jobId ? landed.at : null };
}

/**
 * Jobs this page has resolved for playlist items (`pl:index`, or `pl#<content id>` for an item under its own id ->
 * { jobId, index }): a remount (the file swap) knows its job at once. `index` is the backend's (the record's).
 */
const playlistJobs = new Map();
const playlistKey = (item) => (item ? (item.contentId ? `${item.playlistId}#${item.contentId}` : `${item.playlistId}:${item.index}`) : null);
/** Playlists the backend no longer knows (a restart): the rest of that queue is abandoned without asking again. */
const goneQueues = new Set();
/**
 * Items the backend named refused ("Video unavailable") per playlist (their own ids): learned from every item ask,
 * so the screen skips them when the queue reaches them, without asking and without a scene.
 */
const refusedItems = new Map();
const isRefused = (playlistId, contentId) => Boolean(playlistId && contentId && refusedItems.get(playlistId)?.has(contentId));
function learnRefused(playlistId, ids) {
  if (!playlistId || !Array.isArray(ids)) return;
  const set = refusedItems.get(playlistId) ?? new Set();
  for (const id of ids) if (typeof id === 'string') set.add(id);
  refusedItems.set(playlistId, set);
  while (refusedItems.size > 20) refusedItems.delete(refusedItems.keys().next().value);
}
export function resetPlaylistJobsForTests() { playlistJobs.clear(); goneQueues.clear(); refusedItems.clear(); }
/** Backoff while the job route fails for a reason that is not "gone": 1 s, 2 s, 4 s ... up to 8 s, for SHARE_FAILING_GIVE_UP_MS. */
const backoffMs = (n) => Math.min(8000, 1000 * 2 ** n);

/**
 * The job of a playlist item the queue reached: asked of the backend (it creates it just in time, idempotently).
 * A 404 (the playlist is gone) or giving up after SHARE_FAILING_GIVE_UP_MS is `gone`: for a legacy id the failed
 * scene, then abandon; for an item under its own id the intro lets go and the item plays as itself.
 * An item under its own id sends it (`?contentId=`): the backend finds the item by its video, the index being only
 * a hint, so a queue the screen ordered differently never asks for (and follows) another video's job.
 * An item the backend names refused (`state: 'unavailable'`, or listed in an earlier answer's `unavailable`) is
 * `unavailable`: no job, the screen skips it.
 * @param {{ playlistId: string, index: number, contentId?: string|null }|null} item - from the item's `share.playlist`, or a legacy id
 */
export function usePlaylistItemJob(item) {
  const key = playlistKey(item);
  const knownRefused = Boolean(item) && isRefused(item.playlistId, item.contentId);
  const [resolved, setResolved] = useState(() => ({ key, jobId: key ? (playlistJobs.get(key)?.jobId ?? null) : null, gone: item ? goneQueues.has(item.playlistId) : false, queueGone: item ? goneQueues.has(item.playlistId) : false, unavailable: knownRefused }));
  useEffect(() => {
    if (!item) return undefined;
    if (isRefused(item.playlistId, item.contentId)) { setResolved({ key, jobId: null, gone: false, unavailable: true }); return undefined; }
    if (goneQueues.has(item.playlistId)) { setResolved({ key, jobId: null, gone: true, queueGone: true }); return undefined; }
    let cancelled = false;
    let timer = null;
    const startedAt = Date.now();
    // A 429 waits as the server says and does not spend the give-up time.
    let waited429 = 0;
    let attempt = 0;
    const give = (why) => {
      logger().warn('share-intro.playlist-item-gone', { playlistId: item.playlistId, index: item.index, why });
      if (why === 'not-found') goneQueues.add(item.playlistId);
      if (!cancelled) setResolved({ key, jobId: null, gone: true, queueGone: why === 'not-found' });
    };
    const ask = async () => {
      if (cancelled) return;
      try {
        const query = item.contentId ? `?contentId=${encodeURIComponent(item.contentId)}` : '';
        const r = await daylightApiResponse(`/api/v1/share/playlists/${item.playlistId}/items/${item.index}/job${query}`, { method: 'POST' });
        if (r.status === 404) return give('not-found');
        if (r.status === 429) {
          const secs = Number(r.headers?.get?.('Retry-After'));
          const ms = Math.min(120_000, Math.max(1000, (Number.isFinite(secs) ? secs : 5) * 1000));
          waited429 += ms;
          timer = setTimeout(ask, ms);
          return;
        }
        if (r.ok) {
          const body = await r.json();
          learnRefused(item.playlistId, body.unavailable);
          const at = Number.isInteger(body.index) ? body.index : item.index;
          if (body.state === 'unavailable') {
            if (!cancelled) setResolved({ key, jobId: null, gone: false, unavailable: true });
            return;
          }
          // Only the window around i stays remembered (i as the backend found it): skipping back asks again
          // rather than flashing a superseded job.
          for (const [k, v] of [...playlistJobs.entries()]) {
            if (!k.startsWith(`${item.playlistId}:`) && !k.startsWith(`${item.playlistId}#`)) continue;
            if (v.index !== at && v.index !== at + 1) playlistJobs.delete(k);
          }
          playlistJobs.set(key, { jobId: body.jobId, index: at });
          if (!cancelled) setResolved({ key, jobId: body.jobId, gone: false });
          return;
        }
        logger().warn('share-intro.playlist-item-failed', { playlistId: item.playlistId, index: item.index, status: r.status });
      } catch (error) {
        logger().warn('share-intro.playlist-item-failed', { playlistId: item.playlistId, index: item.index, error: error?.message });
      }
      if (Date.now() - startedAt - waited429 >= SHARE_FAILING_GIVE_UP_MS) return give('gave-up');
      timer = setTimeout(ask, backoffMs(attempt++));
    };
    ask();
    return () => { cancelled = true; clearTimeout(timer); };
  }, [key]);   // eslint-disable-line react-hooks/exhaustive-deps
  const here = resolved.key === key ? resolved : { jobId: playlistJobs.get(key)?.jobId ?? null, gone: false, unavailable: knownRefused };
  return { pending: Boolean(item), jobId: here.jobId, gone: here.gone, queueGone: here.queueGone === true, unavailable: here.unavailable === true };
}

/** Which share an item is: its `share` metadata first, else a legacy `share:` id. */
export function shareRefOf(media) {
  const share = readItemShare(media?.share);
  const legacyJob = shareJobIdOf(media?.assetId);
  const legacyItem = playlistItemOf(media?.assetId);
  // An item under its own id is asked for by that id (the index is only a hint).
  const playlist = share?.playlist ? { playlistId: share.playlist.id, index: share.playlist.index, contentId: typeof media?.assetId === 'string' ? media.assetId : null } : legacyItem;
  return {
    jobId: share?.jobId ?? legacyJob ?? null,
    playlist,
    // Under the video's own id: a share the backend lost still plays (the id is valid without its job).
    canonical: Boolean(share) && !legacyJob && !legacyItem,
  };
}

/**
 * Shares that have shown their connecting ceremony on this page (by share: the playlist id, or a single share's
 * job id). The ceremony (the provider's scene and logo) plays once per share, for its first item; a NEW share
 * (a new playlist id, even of the same list) gets its own.
 */
const ceremonies = new Set();
export function resetShareCeremoniesForTests() { ceremonies.clear(); }
const ceremonyKeyOf = (ref) => ref.playlist?.playlistId ?? ref.jobId ?? null;
function markCeremony(key) {
  if (!key) return;
  ceremonies.add(key);
  while (ceremonies.size > 50) ceremonies.delete(ceremonies.keys().next().value);
}

/** A shared playlist's later item, or a failure of one, shows this long before the queue moves on. */
export const SHARE_PLAYLIST_FAILED_SHOW_MS = 3000;
/** Next items already warmed on this page (`/play` asked once per item). */
const warmed = new Set();

/** The later items' quiet hold: the item's own still and title, "Loading…" and its progress. No logo, no motion. */
export function ShareQuietHold({ jobId, job, progress, failed }) {
  const title = typeof job?.title === 'string' && job.title.trim() ? job.title.trim() : null;
  const [imageFailed, setImageFailed] = useState(false);
  return (
    <div className="share-quiet" data-testid="share-quiet" aria-hidden="true">
      {jobId && job?.thumbnail && !imageFailed && (
        <img className="share-quiet__thumb" src={shareThumbnailUrl(jobId)} alt="" onError={() => setImageFailed(true)} />
      )}
      <div className="share-quiet__text">
        {title && <div className="share-quiet__title">{title}</div>}
        {failed
          ? <div className="share-quiet__status">{failed === 'unavailable' ? "This video isn't available" : "This video couldn't be played"}</div>
          : (
            <>
              <div className="share-quiet__status">Loading…</div>
              <div className="share-quiet__bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress * 100)}>
                <div className="share-quiet__fill" style={{ width: `${Math.round(progress * 100)}%` }} />
              </div>
            </>
          )}
      </div>
    </div>
  );
}

/** The skip of a refused item: no scene, the play is abandoned at once (the Player moves on as for any item). */
const SKIP_RENDER = () => null;

export function useShareIntro({ media }) {
  const ref = shareRefOf(media);
  const playlistItem = usePlaylistItemJob(ref.playlist);
  const jobId = ref.jobId ?? playlistItem.jobId;
  const { job, logo, gone, fileWaitEnded } = useShareJob(playlistItem.unavailable ? null : jobId);
  // A share under its own id that the backend no longer knows: nothing to wait for, the item plays as itself.
  const released = ref.canonical && (gone || playlistItem.gone === true) && job?.state !== 'failed';
  useEffect(() => {
    if (released) logger().info('share-intro.released', { jobId, playlist: ref.playlist?.playlistId ?? null, reason: gone ? 'job-gone' : 'playlist-gone' });
  }, [released]);   // eslint-disable-line react-hooks/exhaustive-deps
  const swap = useShareFileSwap(jobId, job, { contentId: media?.assetId ?? null });
  // The provisional frame while the stream stands in for the file being fetched (and its grow at the swap).
  const frame = useShareUpgradeFrame({
    jobId: released ? null : jobId, job, contentId: media?.assetId ?? null, playlist: ref.playlist,
    swapPending: swap.pending, fileWaitEnded, landedAt: swap.landedAt,
  });
  const framedInset = Boolean(frame?.inset);

  // The ceremony plays once per share: decided when the item mounts, so it never vanishes half way through.
  const itemKey = `${ceremonyKeyOf(ref) ?? ''}|${ref.playlist ? ref.playlist.index : ''}|${media?.assetId ?? ''}`;
  const quietRef = useRef({ key: null, quiet: false });
  if (quietRef.current.key !== itemKey) {
    const key = ceremonyKeyOf(ref);
    const later = ref.playlist ? ref.playlist.index !== 0 : false;
    quietRef.current = { key: itemKey, quiet: Boolean(key) && (later || ceremonies.has(key)) };
  }
  const quiet = quietRef.current.quiet;
  const inPlaylist = Boolean(ref.playlist);

  const skip = playlistItem.unavailable === true;
  useEffect(() => {
    if (!skip) return;
    logger().info('share-intro.item-skipped', { playlist: ref.playlist?.playlistId ?? null, index: ref.playlist?.index ?? null, reason: 'unavailable' });
  }, [skip, itemKey]);   // eslint-disable-line react-hooks/exhaustive-deps

  const itemGone = !released && playlistItem.gone === true;
  const failed = !released && !skip && (gone || itemGone || job?.state === 'failed');
  // A quickstart share plays from the stream at once: its background download is not what the lines follow.
  const progress = job ? (job.quickstart ? 1 : Math.max(0, Math.min(1, Number(job.progress) || 0))) : 0;
  // Held until there is something to play: the fetched file, or the stream.
  const playable = job?.state === 'ready' || job?.state === 'streaming';
  // A playlist item whose job is still being created holds the request too (the scene covers from the request).
  const holdRequest = (!!jobId && !playable) || (playlistItem.pending && !jobId);

  // The first item's ceremony is done once it has something to show (played, failed, or let go).
  const ceremonyKey = ceremonyKeyOf(ref);
  useEffect(() => {
    if (!quiet && (playable || failed || released || skip)) markCeremony(ceremonyKey);
  }, [quiet, playable, failed, released, skip, ceremonyKey]);

  // The next item of the same share is warmed once this one plays: `/play` is asked, so its file is chosen.
  const next = media?.next && typeof media.next === 'object' ? media.next : null;
  const nextShare = readItemShare(next?.share);
  const warmTarget = playable && ref.playlist && nextShare?.playlist?.id === ref.playlist.playlistId
    && typeof next?.contentId === 'string' && !isRefused(ref.playlist.playlistId, next.contentId) ? next.contentId : null;
  useEffect(() => {
    if (!warmTarget || warmed.has(`${ceremonyKey}|${warmTarget}`)) return;
    warmed.add(`${ceremonyKey}|${warmTarget}`);
    while (warmed.size > 200) warmed.delete(warmed.values().next().value);
    logger().debug('share-intro.warm-next', { playlist: ref.playlist?.playlistId ?? null, contentId: warmTarget });
    daylightApiResponse(`/api/v1/play/${warmTarget}?resume=false`).catch(() => {});
  }, [warmTarget, ceremonyKey]);   // eslint-disable-line react-hooks/exhaustive-deps

  // A failed (or lost) share shows its scene (a later item: its quiet line), then the play is abandoned.
  const [abandon, setAbandon] = useState(false);
  useEffect(() => {
    setAbandon(false);
    if (released || skip || (!jobId && !itemGone) || !failed) return undefined;
    // A queue whose playlist is gone is cleared once (after this one failed scene), not advanced item by item.
    const queue = itemGone && playlistItem.queueGone;
    const t = setTimeout(() => {
      logger().warn('share-intro.abandon', { jobId, gone: gone || itemGone, queue });
      setAbandon(queue ? 'queue' : true);
    }, inPlaylist ? SHARE_PLAYLIST_FAILED_SHOW_MS : SHARE_FAILED_SHOW_MS);
    return () => clearTimeout(t);
  }, [jobId, failed, gone, itemGone, playlistItem.queueGone, released, skip, inPlaylist]);

  // A lost job still shows the failed scene: with no logo from the server, none is drawn.
  const failure = failed ? (job?.failure === 'unavailable' ? 'unavailable' : 'failed') : null;
  const render = useCallback(
    (stage) => (quiet
      ? ((stage === 'covering' || stage === 'holding') ? <ShareQuietHold jobId={jobId} job={job} progress={progress} failed={failure} /> : null)
      // While the picture is inset, the bottom margin is the HD mark's (spec: the status sits there, never
      // over the picture), so the acknowledgement takes the empty top margin instead of drawing over the mark.
      : <ShareScene stage={stage} provenance={logo} progress={progress} failed={failed} jobId={jobId} job={job} framed={framedInset} />),
    [quiet, logo, progress, failed, failure, jobId, job, framedInset],
  );
  // A quiet hold has nothing to load (no logo): it is ready at once.
  const status = (gone || itemGone) && !logo ? 'none' : (quiet || logo ? 'ready' : 'pending');
  // What the request is held for, as the screen publishes it while held
  // (snapshot `currentItem.share`, media-app-technical §9.2).
  const jobState = gone ? 'gone' : (job?.state ?? 'pending');
  const hold = useMemo(() => (jobId ? { kind: 'share', jobId, state: jobState, progress } : null), [jobId, jobState, progress]);
  return useMemo(() => {
    if (released) return null;
    // No scene (the swap's remount, a later item that can play): at most the frame, which draws nothing in the intro layer.
    const frameOnly = frame ? { status: 'none', minHoldMs: 0, render: SKIP_RENDER, startSec: null, resumeOk: false, holdRequest: false, abandon: false, hold: null, quiet: true, frame } : null;
    if (jobId && wasSwapped(jobId)) return frameOnly;
    if (skip) return { status: 'ready', minHoldMs: 0, render: SKIP_RENDER, startSec: 0, resumeOk: false, holdRequest: true, abandon: true, hold: null, quiet: true };
    if (!jobId && !playlistItem.pending) return null;
    // A later item that can play plays straight away, like any queue advance.
    if (quiet && playable && !failed) return frameOnly;
    return { status, minHoldMs: quiet ? 0 : SHARE_MIN_HOLD_MS, render, startSec: 0, resumeOk: false, holdRequest, abandon, hold, quiet, frame };
  }, [jobId, playlistItem.pending, status, render, holdRequest, abandon, hold, released, skip, quiet, playable, failed, frame]);
}
