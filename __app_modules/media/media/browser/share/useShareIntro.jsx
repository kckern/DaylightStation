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
import { ShareAcknowledgement } from './ShareAcknowledgement.jsx';
import { getActionBus } from '../../../../../__capabilities/screen-host/browser/input.mjs';
import { dueForSwap, notDueReason, markStreamed, markSwapped, wasSwapped, wasRearmed, markRearmed, requestFileSwap, backgroundFetchOver } from './shareFileSwap.js';
import { getPlayerSessionRegistry } from '../../../../../__capabilities/playback/browser/sessions/playerSessionRegistry.js';
import { readItemShare } from '../../../../../shared/contracts/media/shareRef.mjs';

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
  const [state, setState] = useState({ key: null, job: null, logo: null, gone: false });
  useEffect(() => {
    if (!jobId) return undefined;
    let cancelled = false;
    let timer = null;
    let logoFor = null;
    let goneSince = null;
    let failingSince = null;
    let playing = false;
    const startedAt = Date.now();
    setState({ key: jobId, job: null, logo: null, gone: false });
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
          if (playing) { logger().warn('share-intro.file-wait-ended', { jobId, reason: 'status-failing', ...failure, failingForMs }); return; }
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
        const waitingForFile = quick && job.fileReady !== true && !backgroundFetchOver(job)
          && Date.now() - startedAt < SHARE_QUICKSTART_POLL_MAX_MS;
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
  return state.key === jobId ? state : { key: jobId, job: null, logo: null, gone: false };
}

/** The scene for one Player stage, with the real progress while it links. */
export function ShareScene({ stage, provenance, progress, failed, jobId = null, job = null }) {
  const phase = useSceneTimeline(stage);
  if (!phase || phase === 'done' || !provenance) return null;
  // The logo and lines are the hero; what is loading is acknowledged beneath, never gating them.
  return (
    <>
      <ProvenanceHandoff phase={phase} provenance={provenance} progress={progress} failed={failed} />
      {!failed && <ShareAcknowledgement jobId={jobId} job={job} phase={phase} />}
    </>
  );
}

/**
 * When a quickstart share's file is ready, ask the screen to swap the stream for it (once per job,
 * for the whole page: the swap remounts the Player). Retries briefly while the player is seeking,
 * loading or buffering; any answer but success is tried again, bounded.
 */
export function useShareFileSwap(jobId, job, { retryMs = 1000, maxTries = 20, contentId = null } = {}) {
  const due = Boolean(jobId) && dueForSwap(jobId, job);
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
    let tries = 0;
    const attempt = () => {
      if (cancelled || wasSwapped(jobId)) return;
      const out = requestFileSwap(getActionBus(), jobId, contentId);
      if (out.swapped) {
        markSwapped(jobId);   // before the remount: the next intro for this job must not replay
        logger().info('share-intro.file-swap', {
          jobId, fromSrcKind: out.fromSrcKind, toSrcKind: out.toSrcKind, position: Math.round(out.position * 10) / 10, paused: out.paused,
        });
        return;
      }
      tries += 1;
      if (out.retry && tries < maxTries) { timer = setTimeout(attempt, retryMs); return; }
      logger().info('share-intro.file-swap-skipped', { jobId, reason: out.reason ?? 'unknown', retry: out.retry, tries });
      // Out of tries (a long seek, a stuck buffer): once per job, try again the next time the player plays.
      if (out.retry && !wasRearmed(jobId)) {
        markRearmed(jobId);
        const player = getPlayerSessionRegistry().getCurrent?.()?.player;
        unsubscribe = player?.subscribe?.(() => {
          if (cancelled || player.getState?.() !== 'playing') return;
          unsubscribe?.();
          unsubscribe = null;
          tries = 0;
          logger().info('share-intro.file-swap-rearmed', { jobId });
          attempt();
        }) ?? null;
      }
    };
    attempt();
    return () => { cancelled = true; clearTimeout(timer); unsubscribe?.(); };
  }, [jobId, due, retryMs, maxTries]);
}

/**
 * Jobs this page has resolved for playlist items (`pl:index`, or `pl#<content id>` for an item under its own id ->
 * { jobId, index }): a remount (the file swap) knows its job at once. `index` is the backend's (the record's).
 */
const playlistJobs = new Map();
const playlistKey = (item) => (item ? (item.contentId ? `${item.playlistId}#${item.contentId}` : `${item.playlistId}:${item.index}`) : null);
/** Playlists the backend no longer knows (a restart): the rest of that queue is abandoned without asking again. */
const goneQueues = new Set();
export function resetPlaylistJobsForTests() { playlistJobs.clear(); goneQueues.clear(); }
/** Backoff while the job route fails for a reason that is not "gone": 1 s, 2 s, 4 s ... up to 8 s, for SHARE_FAILING_GIVE_UP_MS. */
const backoffMs = (n) => Math.min(8000, 1000 * 2 ** n);

/**
 * The job of a playlist item the queue reached: asked of the backend (it creates it just in time, idempotently).
 * A 404 (the playlist is gone) or giving up after SHARE_FAILING_GIVE_UP_MS is `gone`: for a legacy id the failed
 * scene, then abandon; for an item under its own id the intro lets go and the item plays as itself.
 * An item under its own id sends it (`?contentId=`): the backend finds the item by its video, the index being only
 * a hint, so a queue the screen ordered differently never asks for (and follows) another video's job.
 * @param {{ playlistId: string, index: number, contentId?: string|null }|null} item - from the item's `share.playlist`, or a legacy id
 */
export function usePlaylistItemJob(item) {
  const key = playlistKey(item);
  const [resolved, setResolved] = useState(() => ({ key, jobId: key ? (playlistJobs.get(key)?.jobId ?? null) : null, gone: item ? goneQueues.has(item.playlistId) : false, queueGone: item ? goneQueues.has(item.playlistId) : false }));
  useEffect(() => {
    if (!item) return undefined;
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
          // Only {i, i+1} of this playlist stay remembered (i as the backend found it): skipping back asks again
          // rather than flashing a superseded job.
          const at = Number.isInteger(body.index) ? body.index : item.index;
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
  const here = resolved.key === key ? resolved : { jobId: playlistJobs.get(key)?.jobId ?? null, gone: false };
  return { pending: Boolean(item), jobId: here.jobId, gone: here.gone, queueGone: here.queueGone === true };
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

export function useShareIntro({ media }) {
  const ref = shareRefOf(media);
  const playlistItem = usePlaylistItemJob(ref.playlist);
  const jobId = ref.jobId ?? playlistItem.jobId;
  const { job, logo, gone } = useShareJob(jobId);
  // A share under its own id that the backend no longer knows: nothing to wait for, the item plays as itself.
  const released = ref.canonical && (gone || playlistItem.gone === true) && job?.state !== 'failed';
  useEffect(() => {
    if (released) logger().info('share-intro.released', { jobId, playlist: ref.playlist?.playlistId ?? null, reason: gone ? 'job-gone' : 'playlist-gone' });
  }, [released]);   // eslint-disable-line react-hooks/exhaustive-deps
  useShareFileSwap(jobId, job, { contentId: media?.assetId ?? null });
  const itemGone = !released && playlistItem.gone === true;
  const failed = !released && (gone || itemGone || job?.state === 'failed');
  // A quickstart share plays from the stream at once: its background download is not what the lines follow.
  const progress = job ? (job.quickstart ? 1 : Math.max(0, Math.min(1, Number(job.progress) || 0))) : 0;
  // Held until there is something to play: the fetched file, or the stream.
  const playable = job?.state === 'ready' || job?.state === 'streaming';
  // A playlist item whose job is still being created holds the request too (the scene covers from the request).
  const holdRequest = (!!jobId && !playable) || (playlistItem.pending && !jobId);

  // A failed (or lost) share shows its scene, then the play is abandoned.
  const [abandon, setAbandon] = useState(false);
  useEffect(() => {
    setAbandon(false);
    if (released || (!jobId && !itemGone) || !failed) return undefined;
    // A queue whose playlist is gone is cleared once (after this one failed scene), not advanced item by item.
    const queue = itemGone && playlistItem.queueGone;
    const t = setTimeout(() => {
      logger().warn('share-intro.abandon', { jobId, gone: gone || itemGone, queue });
      setAbandon(queue ? 'queue' : true);
    }, SHARE_FAILED_SHOW_MS);
    return () => clearTimeout(t);
  }, [jobId, failed, gone, itemGone, playlistItem.queueGone, released]);

  // A lost job still shows the failed scene: with no logo from the server, none is drawn.
  const render = useCallback(
    (stage) => <ShareScene stage={stage} provenance={logo} progress={progress} failed={failed} jobId={jobId} job={job} />,
    [logo, progress, failed, jobId, job],
  );
  const status = logo ? 'ready' : ((gone || itemGone) ? 'none' : 'pending');
  // What the request is held for, as the screen publishes it while held
  // (snapshot `currentItem.share`, media-app-technical §9.2).
  const jobState = gone ? 'gone' : (job?.state ?? 'pending');
  const hold = useMemo(() => (jobId ? { kind: 'share', jobId, state: jobState, progress } : null), [jobId, jobState, progress]);
  return useMemo(() => ((jobId || playlistItem.pending) && !wasSwapped(jobId) && !released
    ? { status, minHoldMs: SHARE_MIN_HOLD_MS, render, startSec: 0, resumeOk: false, holdRequest, abandon, hold }
    : null), [jobId, playlistItem.pending, status, render, holdRequest, abandon, hold, released]);
}
