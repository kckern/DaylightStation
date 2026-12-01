import { toContentSeconds } from '../lib/recovery/contentTimeline.js';
import { sameRecoveryTarget } from '../lib/recovery/recoveryIdentity.js';
import { useRef, useEffect, useState, useCallback } from 'react';
import { recordPlaybackProgress } from '../lib/recordPlaybackProgress.js';
import { getProgressPercent } from '../lib/helpers.js';
import { shouldLogAtDurationStuck, buildAtDurationStuckPayload } from '../lib/atDurationStuck.js';
import { decideStallVerdict, readVideoFrames } from '../lib/stallVerdict.js';
import { readBufferWindow, createBufferGrowthTracker, readConnectionInfo } from '../lib/bufferProgress.js';
import { hasPlaybackLinkProbe, probePlaybackLink } from '../lib/linkProbe.js';
import {
  shouldTraceSeekAtDuration,
  captureSeekStack,
  buildSeekTracePayload
} from '../lib/seekTrace.js';
import {
  tagPauseSource,
  tagPlaySource,
  readAndClearPauseSource,
  readAndClearPlaySource
} from '../lib/playbackToggleSource.js';
import { pauseForensics } from '../lib/pauseForensics.js';
import { shouldReassertRate } from '../lib/rateDrift.js';
import { useMediaKeyboardHandler } from "../../player-support/useMediaKeyboardHandler.js";
import { useScreenVolume } from '../../../../../frontend/src/lib/volume/ScreenVolumeContext.js';
import { useIsAuxiliaryPlayer } from '../lib/auxiliaryPlayerContext.js';
import { getLogger } from '../../../../../frontend/src/lib/logging/Logger.js';
import { evaluatePlayheadProgress } from '../lib/playheadProgress.js';
import { getRecoveryLedger } from '../lib/recoveryLedger.js';
import { shouldArmAutoplay } from './shouldArmAutoplay.js';
import { playContextFields } from '../lib/playContextFields.js';

// UI clips use a relative clock; durable play logs always use original content seconds.
function contentProgress(nativeSeconds, nativeDuration, meta, isVideo) {
  const timeline = isVideo ? meta.contentTimeline : null;
  const clipStart = meta.segment?.start ?? timeline?.clipStartSeconds ?? 0;
  const clipEnd = meta.segment?.end ?? timeline?.clipEndSeconds;
  const catalogEnd = timeline?.expectedEndSeconds;
  // Audio clips retain their native clock; only video requires verified origins.
  const knownEnd = isVideo && (Number.isFinite(catalogEnd) || Number.isFinite(clipEnd));
  const mapped = toContentSeconds(nativeSeconds, timeline);
  const contentSeconds = mapped ?? (knownEnd ? null : nativeSeconds);
  const contentDuration = catalogEnd ?? nativeDuration;
  const duration = Number.isFinite(clipEnd) ? clipEnd - clipStart : contentDuration;
  const currentTime = contentSeconds === null ? null
    : Number.isFinite(clipEnd) ? Math.max(0, contentSeconds - clipStart) : contentSeconds;
  return { contentSeconds, contentDuration, currentTime, duration,
    percent: currentTime === null ? null : getProgressPercent(currentTime, duration) };
}

// Lazy-init child logger for media controller diagnostics
let _mcLogger;
// Under this many seconds buffered past the playhead, with the fetch open,
// the element is starved, not wedged: a nudge has nothing to play.
const NUDGE_STARVED_AHEAD_SEC = 0.5;

function mcLog() {
  if (!_mcLogger) _mcLogger = getLogger().child({ component: 'media-controller' });
  return _mcLogger;
}

// Stall-detection tuning. These were nominally configurable via a `stallConfig`
// param, but no producer ever passed one, so production always ran these values.
// The configurability was deleted (audit 2026-07-09 §4.4); the constants remain.
const SOFT_STALL_MS = 1200;   // no playhead progress for this long → soft stall
export const HARD_STALL_MS = 8000;   // stalled for this long → attempt recovery (the nudge)
const STALL_CHECK_INTERVAL_MS = Math.min(500, SOFT_STALL_MS / 3);
const SOFT_REINIT_SEEKBACK_SECONDS = 2;

// Ledger mount-scope ids (same module-counter pattern as VideoPlayer's
// dash-error mount id). One id per controller mount instance.
let _controllerMountSeq = 0;
let _rendererTokenSeq = 0;

/**
 * Common media controller hook for both audio and video players
 * Handles playback state, progress tracking, stall detection, and media events
 */
export function useCommonMediaController({
  start = 0,
  playbackRate = 1,
  onEnd = () => {},
  onTerminalCandidate,
  recoveryHeld = false,
  onManualEnd = onEnd,
  onClear = () => {},
  isAudio = false,
  isVideo = false,
  meta,
  type,
  shader,
  volume,
  cycleThroughClasses,
  playbackKeys,
  queuePosition,
  ignoreKeys,
  onProgress,
  onMediaRef,
  onController,
  keyboardOverrides,
  // Real playback session key (Player.jsx's itemSessionKey, threaded through
  // resilienceBridge.playbackSessionKey) — scopes recovery-ledger accounting.
  // Falls back to assetId below for hosts that don't thread one.
  recoverySessionKey = null,
  recoveryIdentity = null,
  // Remount context (Player.jsx's forceSinglePlayerRemount diagnostics, threaded
  // through resilienceBridge.remountDiagnostics). null on a normal, non-remount
  // load. Used to decide whether the rebuilt element should arm autoplay — see
  // shouldArmAutoplay.
  remountDiagnostics = null,
  // Player's automatic quality ladder (qualityLadderRunner, threaded through
  // resilienceBridge.onStallEvidence). Called with every declared stall's
  // evidence; returns { suppressNudge } while the ladder owns the stall.
  onStallEvidence = null
}) {
  // Screen-framework effective master (post-ceiling, post-curve). When this hook
  // is rendered outside a ScreenVolumeProvider (e.g., Fitness, Feed, or any
  // other host), effectiveMaster = 1 and behavior is unchanged.
  const { effectiveMaster: masterVolume } = useScreenVolume();
  // Auxiliary Players (music behind, brief clips) never write the play ledger.
  const isAuxiliary = useIsAuxiliaryPlayer();
  const isAuxiliaryRef = useRef(isAuxiliary);
  isAuxiliaryRef.current = isAuxiliary;
  // onLoadedMetadata (element-setup effect) applies the master volume, but
  // masterVolume is not that effect's dep; read the current value from a ref.
  // The dedicated volume effect below re-applies it on change.
  const masterVolumeRef = useRef(masterVolume);
  masterVolumeRef.current = masterVolume;
  const onStallEvidenceRef = useRef(onStallEvidence);
  onStallEvidenceRef.current = onStallEvidence;

  // Global guards persisted across remounts (per assetId)
  if (!useCommonMediaController.__appliedStartByKey) useCommonMediaController.__appliedStartByKey = Object.create(null);
  if (!useCommonMediaController.__lastPosByKey) useCommonMediaController.__lastPosByKey = Object.create(null);
  if (!useCommonMediaController.__lastSeekByKey) useCommonMediaController.__lastSeekByKey = Object.create(null);

  const assetId = meta.assetId || meta.key || meta.guid || meta.id || meta.plex || meta.mediaUrl;

  // Ledger scope: prefer the real playback session key; assetId keeps
  // accounting coherent for hosts without the resilience bridge.
  const recoveryScopeKey = recoverySessionKey || assetId || null;
  const recoveryActionRef = useRef(null);
  useEffect(() => {
    if (!recoveryIdentity) return;
    return recoveryIdentity.subscribe(target => {
      const active = recoveryActionRef.current;
      if (active && !sameRecoveryTarget(active.target, target)) {
        getRecoveryLedger().completeAction(active);
        recoveryActionRef.current = null;
      }
    });
  }, [recoveryIdentity]);
  const recoveryMountIdRef = useRef(null);
  if (!recoveryMountIdRef.current) recoveryMountIdRef.current = `controller-mount-${++_controllerMountSeq}`;

  const segment = meta.segment || null;
  const segStart = segment?.start ?? 0;
  const segEnd = segment?.end ?? null;
  const segDuration = segment ? (segment.end - segment.start) : null;

  const containerRef = useRef(null);
  const [seconds, setSeconds] = useState(0);
  const [duration, setDuration] = useState(0);
  const [isSeeking, setIsSeeking] = useState(false);
  // The element-setup effect's closure is refreshed only when one of its deps
  // changes, and isSeeking is not one, so a value read inside it must come
  // from a ref.
  const isSeekingRef = useRef(isSeeking);
  isSeekingRef.current = isSeeking;
  const lastLoggedTimeRef = useRef(0);
  const lastUpdatedTimeRef = useRef(0);
  // Track last known playback position from timeupdate events
  const lastPlaybackPosRef = useRef(0);
  // Track last known duration so the unmount cleanup can compute percent
  const lastDurationRef = useRef(0);
  // Tracks which assetId was naturally ended (onEnded fired) so unmount cleanup
  // can skip duplicate logging when the video completed normally
  const endedAssetRef = useRef(null);
  
  // Track if this is the initial load (for start time application)
  const isInitialLoadRef = useRef(true);
  
  // Track if we're in a stall recovery reload to prevent applying initial start time
  const isRecoveringRef = useRef(false);
  
  // Track the last seek intent (what time user tried to seek to)
  const lastSeekIntentRef = useRef(null);

  // Debounce seek logging — DASH fires multiple seeked events per seek (audio+video tracks)
  const lastSeekedLogTsRef = useRef(0);

  // Every onProgress call reads the CURRENT callback. The element-setup effect
  // below re-runs on ~20 deps; a listener that outlives one run must never be
  // able to call the onProgress it was created with. That is exactly how a dead
  // FitnessPlayer closure (governance "locked") kept re-pausing the video on
  // 2026-09-22 — see ops:docs/_wip/plans/2026-09-22-fitness-play-means-play.md.
  const onProgressRef = useRef(onProgress);
  onProgressRef.current = onProgress;
  // Same for onEnd. FitnessPlayer's close/next handlers are plain functions, so
  // the onEnd chain it feeds (Player clear/advance -> useQueueController ->
  // VideoPlayer onEnd) is a new function on every render. As an effect dep it
  // re-ran the element-setup effect, and re-bound every media listener, on each
  // parent render.
  const onEndRef = useRef(onEnd);
  onEndRef.current = onEnd;
  const terminalGateRef = useRef(onTerminalCandidate);
  terminalGateRef.current = onTerminalCandidate;
  const recoveryHeldRef = useRef(recoveryHeld);
  recoveryHeldRef.current = recoveryHeld;
  const terminalHandlerRef = useRef(null);
  const terminalBindingRef = useRef(null);
  const handleTerminalCandidate = useCallback(candidate => terminalHandlerRef.current?.(candidate)
    ?? { accepted: false }, []);

  // Unique identity for this mount instance (used to scope the start-time guard)
  const mountIdRef = useRef(Symbol('mount'));
  const rendererOperation = remountDiagnostics?.remountClass === 'owner-operation'
    ? remountDiagnostics.rendererOperation ?? null
    : null;
  const rendererTokenRef = useRef(null);
  const mountedPlaybackOperationRef = useRef(null);

  // Track if playback.started has been logged for this media (one-time per track)
  const playbackStartedRef = useRef(false);

  // Stall detection refs. The controller is detection + two ledger-gated
  // actuators (nudge, softReinit); escalation bookkeeping (attempt counters,
  // strategy pipeline, terminal state) lives in the shared recoveryLedger and
  // the resilience layer (audit 2026-07-09 §3.3).
  const stallStateRef = useRef({
    lastProgressTs: 0,
    lastAdvancePos: null,
    lastObservedCurrentTime: null,  // tracks currentTime at last markProgress for stall verdict (bug 2026-05-23 §1)
    lastObservedVideoFrames: null,  // decoder frame counter at last progress — starvation-immune liveness (2026-07-09)
    stallSuspicion: null,           // armed on first stalled verdict; declared only if a re-sample confirms (2026-07-09)
    softTimer: null,
    hardTimer: null,
    isStalled: false,
    lastStrategy: null,
    hasEnded: false,
    status: 'idle',
    sinceTs: null,
    lastSuccessTs: null,
    // One-shot guard for `playback.at-duration-stuck` telemetry (audit 2026-05-23).
    atDurationStuckLogged: false
  });
  // Buffered-end history sampled on every stall-check tick while playing, so
  // `playback.stalled` can say whether the download was still moving when the
  // playhead starved (slow link) or had stopped (stuck). 2026-10-28.
  const bufferGrowthRef = useRef(null);
  if (!bufferGrowthRef.current) bufferGrowthRef.current = createBufferGrowthTracker();
  const [stallState, setStallState] = useState(() => ({
    status: 'idle',
    since: null,
    strategy: null,
    lastSuccessTs: null
  }));
  const [isStalled, setIsStalled] = useState(false);
  const recoverySnapshotRef = useRef(null);
  const [elementKey, setElementKey] = useState(0);
  // Mirrors elementKey for the two effects that re-key it. They must not take it
  // as a dependency — the media-change effect would then re-run on its own reset
  // — but they still need the outgoing value to report what the key moved from.
  const elementKeyRef = useRef(0);
  elementKeyRef.current = elementKey;

  /**
   * The one emitter for "this hook asked for a new media element".
   *
   * Both re-key sites route through here so they cannot drift into two shapes,
   * and `reason` names which of them fired. Sampled at 30/min to match the
   * budget on VideoPlayer's `playback.dash-element-rekeyed`, which is the event
   * this one explains: during the 2026-08-16 storm that path ran at roughly
   * 75/min, so the per-line record gives out and the aggregated count of each
   * `reason` becomes the answer.
   */
  const logElementRekey = useCallback((reason, from, to, detail = {}) => {
    mcLog().sampled('playback.element-rekey-requested', {
      mediaKey: assetId,
      reason,
      from,
      to,
      mountId: recoveryMountIdRef.current,
      ...detail
    }, { maxPerMinute: 30, aggregate: true });
  }, [assetId]);

  // Stall monitoring is always on (formerly stallConfig.enabled; no producer
  // ever disabled it).
  useEffect(() => {
    if (stallStateRef.current.status === 'idle') {
      stallStateRef.current.status = 'monitoring';
    }
    setStallState((prev) => {
      if (prev.status === 'monitoring') return prev;
      return { ...prev, status: 'monitoring' };
    });
  }, []);

  const publishStallSnapshot = useCallback((overrides = {}) => {
    const ref = stallStateRef.current;
    const snapshot = {
      status: ref.status,
      since: ref.sinceTs,
      strategy: ref.lastStrategy,
      lastSuccessTs: ref.lastSuccessTs,
      ...overrides
    };
    setStallState((prev) => {
      if (
        prev.status === snapshot.status &&
        prev.since === snapshot.since &&
        prev.strategy === snapshot.strategy &&
        prev.lastSuccessTs === snapshot.lastSuccessTs
      ) {
        return prev;
      }
      return snapshot;
    });
    return snapshot;
  }, []);

  const readStallState = useCallback(() => {
    const ref = stallStateRef.current;
    return {
      status: ref.status,
      since: ref.sinceTs,
      strategy: ref.lastStrategy,
      lastSuccessTs: ref.lastSuccessTs
    };
  }, []);

  const getContainerEl = useCallback(() => {
    return containerRef.current;
  }, []);

  const getMediaEl = useCallback(() => {
    const container = containerRef.current;
    if (!container) return null;
    // If container has shadow DOM (dash-video), get the inner video/audio
    if (container.shadowRoot) {
      return container.shadowRoot.querySelector('video, audio');
    }
    // Otherwise container IS the media element
    return container;
  }, []);

  const finishMountedPlaybackOperation = useCallback((state) => {
    const mediaEl = getMediaEl();
    if (!state || mountedPlaybackOperationRef.current !== state || !mediaEl) return false;
    state.awaitingSeek = false;
    if (!state.autoplay) {
      try { mediaEl.pause?.(); } catch { /* remain fail-closed and paused */ }
      return true;
    }
    try {
      const pending = mediaEl.play?.();
      if (pending && typeof pending.catch === 'function') {
        pending.catch((error) => {
          mcLog().warn('playback.renderer-operation-play-failed', {
            operationId: state.operationId,
            error: error?.message ?? String(error),
          });
        });
      }
      return true;
    } catch (error) {
      mcLog().warn('playback.renderer-operation-play-failed', {
        operationId: state.operationId,
        error: error?.message ?? String(error),
      });
      return false;
    }
  }, [getMediaEl]);

  const applyMountedPlaybackOperation = useCallback(() => {
    const state = mountedPlaybackOperationRef.current;
    const mediaEl = getMediaEl();
    if (!state || state.cancelled || state.applied || !mediaEl || mediaEl.readyState < 1) return false;
    const duration = Number(mediaEl.duration);
    if (!Number.isFinite(duration) || duration <= 0 || state.targetSeconds >= duration) return false;
    state.applied = true;
    state.sawSeeking = false;
    if (state.targetSeconds > 0) {
      state.awaitingSeek = true;
      try {
        const container = containerRef.current;
        if (meta.mediaType === 'dash_video' && typeof container?.api?.seek === 'function') {
          container.api.seek(state.targetSeconds);
        } else {
          mediaEl.currentTime = state.targetSeconds;
        }
      } catch (error) {
        state.cancelled = true;
        mcLog().warn('playback.renderer-operation-seek-failed', {
          operationId: state.operationId,
          error: error?.message ?? String(error),
        });
        return false;
      }
      return true;
    }
    // Zero is an explicit target. Assign it even on a fresh node so a custom
    // element's sticky/default position cannot win merely because zero is falsy.
    try { mediaEl.currentTime = 0; } catch { return false; }
    return finishMountedPlaybackOperation(state);
  }, [finishMountedPlaybackOperation, getMediaEl, meta.mediaType]);

  // `overrides.targetSeconds`: a renderer that took an element already playing the target (a media
  // handoff, player-support/mediaHandoff.js) holds it where it is instead of rewinding it to the
  // position the adopt captured before the remount.
  const beginMountedPlaybackOperation = useCallback((rendererToken, overrides = null) => {
    const expected = rendererTokenRef.current;
    if (!rendererOperation || !rendererToken || rendererToken !== expected
      || rendererToken.node !== getMediaEl()
      || rendererToken.operationId !== rendererOperation.operationId) {
      return { ok: false, code: 'STALE_RENDERER_TOKEN' };
    }
    const state = {
      operationId: rendererOperation.operationId,
      targetSeconds: Number.isFinite(overrides?.targetSeconds) && overrides.targetSeconds > 0
        ? overrides.targetSeconds : rendererOperation.targetSeconds,
      autoplay: rendererOperation.autoplay !== false,
      applied: false,
      awaitingSeek: false,
      sawSeeking: false,
      cancelled: false,
    };
    mountedPlaybackOperationRef.current = state;
    applyMountedPlaybackOperation();
    return { ok: true };
  }, [applyMountedPlaybackOperation, getMediaEl, rendererOperation]);

  const cancelMountedPlaybackOperation = useCallback((rendererToken = null) => {
    const state = mountedPlaybackOperationRef.current;
    if (!state || (rendererToken && rendererToken !== rendererTokenRef.current)) return false;
    state.cancelled = true;
    mountedPlaybackOperationRef.current = null;
    try { getMediaEl()?.pause?.(); } catch { /* cancellation remains synchronous */ }
    return true;
  }, [getMediaEl]);

  // Apply the controlled playbackRate to the live element the instant it changes.
  // The element-setup effect only (re)applies rate on play/seeked, so without this a
  // mid-playback rate change (e.g. the rate button) wouldn't take effect until the
  // next seek. getMediaEl() resolves the real <video> inside the dash-video shadow DOM.
  useEffect(() => {
    const el = getMediaEl();
    if (el && Number.isFinite(playbackRate) && el.playbackRate !== playbackRate) {
      el.playbackRate = playbackRate;
    }
  }, [playbackRate, getMediaEl, elementKey]);

  // Drift watchdog. The effect above fires only on dep change, so anything that
  // moves el.playbackRate afterwards (an element swapped in without re-keying, a
  // dash source restart) leaves the element drifted with nothing watching — the
  // app then reports one speed while the video plays at another. Measured on the
  // piano tablet 2026-08-17: 1.98x actual against an intended 1x for 40s, and
  // separately 1.02x actual against an intended 1.5x, so it drifts BOTH ways.
  // Cheap to check (a property read every 2s) and self-correcting; each
  // correction is logged so the underlying mechanism can still be identified.
  useEffect(() => {
    const id = setInterval(() => {
      const el = getMediaEl();
      if (!el) return;
      const actual = el.playbackRate;
      if (!shouldReassertRate(actual, playbackRate)) return;
      el.playbackRate = playbackRate;
      mcLog().warn('playback.rate-drift', {
        mediaKey: assetId,
        intended: playbackRate,
        actual,
        corrected: el.playbackRate,
        elementKey,
        readyState: el.readyState,
        paused: el.paused,
        seeking: el.seeking
      });
    }, 2000);
    return () => clearInterval(id);
  }, [playbackRate, getMediaEl, elementKey, assetId]);

  // Re-apply master × volume to the active media element when either changes.
  // Volume is set once on loadedmetadata; this effect propagates live master
  // changes (vol-up/down on the screen-framework numpad) to playing media.
  useEffect(() => {
    const mediaEl = getMediaEl();
    if (!mediaEl) return;
    // `?? 100` (not `|| 100`): an explicit volume of 0 means mute, not default.
    let processed = parseFloat(volume ?? 100);
    if (!Number.isFinite(processed)) processed = 100;
    if (processed > 1) processed = processed / 100;
    const adjusted = Math.min(1, Math.max(0, processed));
    try {
      mediaEl.volume = Math.min(1, Math.max(0, adjusted * masterVolume));
    } catch { /* element may not yet support volume */ }
  }, [masterVolume, volume, getMediaEl, elementKey]);

  // Use DASH for dash_video mediaType (set by adapters that serve DASH streams)
  const isDash = meta.mediaType === 'dash_video';

  // Reset per-media state on media change to prevent carryover.
  //
  // The module-level `__prevKeyLog` that used to be tracked here fed nothing but
  // a console.log behind a permanently false flag, so it recorded media changes
  // to no reader. The change itself is now reported by the re-key effect below
  // on the occasions it actually costs an element.
  useEffect(() => {
    // Reset initial load flag when media changes
    isInitialLoadRef.current = true;
    // Reset playback started flag for new media
    playbackStartedRef.current = false;
  }, [assetId]);

  // The fourth re-key site, and the one the remediation plan did not list. A new
  // media item resets the generation counter, which replaces the element exactly
  // as a soft re-init does.
  const rekeySeenAssetRef = useRef(false);
  useEffect(() => {
    const previousElementKey = elementKeyRef.current;
    const isFirstMedia = !rekeySeenAssetRef.current;
    rekeySeenAssetRef.current = true;
    setElementKey(0);

    // Report only when an element is really given up. On the first media, and
    // whenever the counter is already 0, this reset changes nothing — and an
    // event that fires when nothing happened is the defect the rest of this
    // sweep is removing, not one to add.
    if (isFirstMedia || previousElementKey === 0) return;
    logElementRekey('media-changed', previousElementKey, 0);
  }, [assetId, logElementRekey]);

  const handleProgressClick = useCallback((event) => {
    if (!duration || !containerRef.current) return;
    const mediaEl = getMediaEl();
    if (!mediaEl) return;
    recoveryIdentity?.acceptUserIntent('seek');
    mediaEl.__seekSource = 'click';
    const rect = event.currentTarget.getBoundingClientRect();
    const clickX = event.clientX - rect.left;
    const clickPercent = clickX / rect.width;
    if (segDuration) {
      mediaEl.currentTime = segStart + (clickPercent * segDuration);
    } else {
      mediaEl.currentTime = clickPercent * duration;
    }
    mcLog().info('playback.progress-click', {
      mediaKey: assetId,
      clickPercent: Math.round(clickPercent * 1000) / 10,
      targetTime: mediaEl.currentTime,
      duration,
      segment: segment ? { start: segStart, end: segEnd } : null
    });
  }, [duration, getMediaEl, segStart, segDuration, assetId, segment, segEnd, recoveryIdentity]);

  // Use centralized keyboard handler
  useMediaKeyboardHandler({
    getMediaEl,
    controller: recoveryIdentity ? {
      play: () => { recoveryIdentity.acceptUserIntent('play'); return getMediaEl()?.play?.(); },
      pause: () => { recoveryIdentity.acceptUserIntent('pause'); return getMediaEl()?.pause?.(); },
      toggle: () => {
        const node = getMediaEl();
        if (!node) return null;
        recoveryIdentity.acceptUserIntent(node.paused ? 'play' : 'pause');
        return node.paused ? node.play?.() : node.pause?.();
      },
      // The keyboard transport applies the native seek after this intent boundary.
      seek: () => { recoveryIdentity.acceptUserIntent('seek'); },
      seekRelative: () => { recoveryIdentity.acceptUserIntent('seek'); },
    } : undefined,
    onEnd: onManualEnd,
    onClear,
    cycleThroughClasses,
    playbackKeys,
    queuePosition,
    ignoreKeys,
    meta,
    type,
    assetId,
    isVideo,
    setCurrentTime: setSeconds,
    keyboardOverrides
  });

  // Clear timers utility
  const clearTimers = useCallback(() => {
    const s = stallStateRef.current;
    if (s.softTimer) { clearTimeout(s.softTimer); s.softTimer = null; }
    if (s.hardTimer) { clearTimeout(s.hardTimer); s.hardTimer = null; }
    // A pending stall suspicion is only meaningful between two consecutive
    // soft checks; any timer teardown (pause, unmount, reset) invalidates it.
    s.stallSuspicion = null;
  }, []);

  // A suspected stall turned out to be a starved main-thread clock, not frozen
  // media. Emit countable telemetry (this is the prod metric for how often the
  // page is starving) and stand down. See 2026-07-09 diagnosis.
  const dismissStallSuspicion = useCallback((source) => {
    const s = stallStateRef.current;
    const suspicion = s.stallSuspicion;
    if (!suspicion) return;
    s.stallSuspicion = null;
    const mediaEl = getMediaEl();
    getLogger().debug('playback.stall_false_positive_averted', {
      mediaKey: assetId,
      source,
      suspectedGapMs: suspicion.gapMs,
      confirmDelayMs: Date.now() - suspicion.ts,
      playheadJumpMs: mediaEl && Number.isFinite(suspicion.currentTime)
        ? Math.round((mediaEl.currentTime - suspicion.currentTime) * 1000)
        : null
    });
  }, [assetId, getMediaEl]);

  // Recovery strategies
  // Nudge: Tiny time adjustment to trigger buffer reload
  const nudgeRecovery = useCallback((_options = {}) => {
    const mediaEl = getMediaEl();
    if (!mediaEl) return false;

    try {
      const t = mediaEl.currentTime;
      const buffered = mediaEl.buffered;

      // Check if current position is within any buffered range
      let inBuffer = false;
      for (let i = 0; i < buffered.length; i++) {
        if (t >= buffered.start(i) && t <= buffered.end(i)) {
          inBuffer = true;
          break;
        }
      }

      // If not in a buffered range, nudge won't help — return false and let
      // the resilience jolt ladder handle escalation (the nudge is this
      // controller's single ledger-gated action; anything heavier is not its job)
      if (!inBuffer && buffered.length > 0) {
        mcLog().debug('playback.recovery-strategy', { mediaKey: assetId, strategy: 'nudge', success: false, reason: 'outside-buffered-range', currentTime: t, bufferedRanges: buffered.length });
        return false;
      }

      tagPauseSource(mediaEl, 'recovery-nudge');
      mediaEl.pause();
      mediaEl.currentTime = Math.max(0, t - 0.001);
      tagPlaySource(mediaEl, 'recovery-nudge');
      mediaEl.play().catch(() => {});
      return true;
    } catch (_) {
      return false;
    }
  }, [assetId, getMediaEl]);

  // Soft reinitialisation: rebuild dash element without tearing down React tree
  const softReinitRecovery = useCallback((options = {}) => {
    const hostEl = containerRef.current;
    const mediaEl = getMediaEl();
    if (!mediaEl && !hostEl) return false;

    const seekBackSeconds = Number.isFinite(options.seekBackSeconds) ? options.seekBackSeconds : SOFT_REINIT_SEEKBACK_SECONDS;
    const currentTime = mediaEl?.currentTime ?? lastPlaybackPosRef.current ?? 0;
    const targetTime = Math.max(0, currentTime - (seekBackSeconds || 0));

    recoverySnapshotRef.current = {
      targetTime,
      playbackRate: mediaEl?.playbackRate ?? playbackRate,
      volume: mediaEl?.volume,
      wasPaused: mediaEl?.paused ?? false,
      seekBackSeconds
    };

    isRecoveringRef.current = true;

    try {
      mediaEl?.pause?.();
    } catch (_) {}

    const destroyCandidates = ['destroy', 'reset', 'destroyPlayer', 'resetPlayer'];
    const attemptDestroy = (node) => {
      if (!node) return false;
      let performed = false;
      destroyCandidates.forEach((method) => {
        if (typeof node[method] === 'function') {
          try {
            node[method]();
            performed = true;
          } catch (err) {
            // A destroy that throws leaves the old dash.js MediaPlayer alive
            // while we build its replacement, which is how two players end up
            // fetching the same stream at once.
            mcLog().warn('playback.soft-reinit-destroy-failed', {
              mediaKey: assetId,
              method,
              target: node === containerRef.current ? 'host' : 'media',
              error: err?.message || String(err)
            });
          }
        }
      });
      if (node && node.dashjsPlayer && typeof node.dashjsPlayer.reset === 'function') {
        try {
          node.dashjsPlayer.reset();
          performed = true;
        } catch (err) {
          mcLog().warn('playback.soft-reinit-destroy-failed', {
            mediaKey: assetId,
            method: 'dashjsPlayer.reset',
            target: node === containerRef.current ? 'host' : 'media',
            error: err?.message || String(err)
          });
        }
      }
      return performed;
    };

    const hostDestroyed = attemptDestroy(hostEl);
    const mediaDestroyed = mediaEl && mediaEl !== hostEl ? attemptDestroy(mediaEl) : false;

    const previousElementKey = elementKeyRef.current;
    setElementKey((prev) => prev + 1);

    // VideoPlayer's re-key log names `elementKey` as the input that moved, but
    // not which recovery moved it — and this hook has two paths that do. Until
    // now the only record of this one was a console.log behind a flag that was
    // permanently false, so a soft re-init and a media change were the same
    // event downstream. `reason` is what makes them countable apart; the
    // aggregate of that field during a storm is the diagnosis.
    logElementRekey('soft-reinit', previousElementKey, previousElementKey + 1, {
      targetTime,
      seekBackSeconds,
      // Whether the outgoing dash.js player actually tore down. A re-init that
      // re-keys without destroying leaves a second player fetching segments.
      hostDestroyed,
      mediaDestroyed
    });

    // Clear the start-time guard so the remounted instance re-applies start time
    delete useCommonMediaController.__appliedStartByKey[assetId];
    mcLog().debug('playback.state-mutation', { dict: 'appliedStartByKey', action: 'delete', mediaKey: assetId, reason: 'softReinit' });

    lastSeekIntentRef.current = targetTime;
    try { useCommonMediaController.__lastSeekByKey[assetId] = targetTime; } catch {}
    mcLog().debug('playback.state-mutation', { dict: 'seekIntent', action: 'set', mediaKey: assetId, value: targetTime, reason: 'softReinit' });

    return true;
  }, [getMediaEl, playbackRate, setElementKey, assetId, logElementRekey]);

  // Position watchdog: verify recovery landed at the expected position
  const verifyRecoveryPosition = useCallback((expectedTime, toleranceSeconds = 30) => {
    const checkDelay = 2000; // check 2s after recovery
    setTimeout(() => {
      const mediaEl = getMediaEl();
      if (!mediaEl || !Number.isFinite(expectedTime) || expectedTime <= 0) return;
      const actual = mediaEl.currentTime;
      const drift = Math.abs(actual - expectedTime);
      if (drift > toleranceSeconds) {
        mcLog().warn('playback.position-watchdog', { mediaKey: assetId, status: 'drift-detected', expected: expectedTime, actual, drift, tolerance: toleranceSeconds, correcting: true });
        try {
          if (containerRef.current?.api?.seek) {
            containerRef.current.api.seek(expectedTime);
          } else {
            mediaEl.currentTime = expectedTime;
          }
        } catch (e) {
          mcLog().error('playback.position-watchdog', { mediaKey: assetId, status: 'correction-failed', expected: expectedTime, actual, drift });
        }
      } else {
        mcLog().debug('playback.position-watchdog', { mediaKey: assetId, status: 'ok', expected: expectedTime, actual, drift });
      }
    }, checkDelay);
  }, [assetId, getMediaEl]);

  const scheduleStallDetection = useCallback(() => {
    const s = stallStateRef.current;
    if (s.hasEnded || recoveryHeldRef.current) {
      return;
    }
    if (s.softTimer) {
      // A soft timer is already scheduled
      return;
    }
    if (s.isStalled) {
      return;
    }
    
    const mediaEl = getMediaEl();
    if (!mediaEl) {
      return;
    }
    if (mediaEl.paused) {
      // Don't stall-check while paused
      return;
    }
    
    // Schedule a soft stall check
    s.softTimer = setTimeout(() => {
      const mediaEl = getMediaEl();
      const s = stallStateRef.current;
      
      // If media element is gone or paused, stop checking
      if (!mediaEl || mediaEl.paused || recoveryHeldRef.current) {
        clearTimers();
        return;
      }
      
      // Check if media has ended or is very close to end
      if (s.hasEnded || (!terminalGateRef.current && (mediaEl.ended || (mediaEl.duration && mediaEl.currentTime >= mediaEl.duration - 0.5)))) {
        // Audit 2026-05-23 §2.2: when the guard activates due to the near-end
        // branch (not a legitimate ended event), the screens player is in the
        // stuck-at-duration failure mode. Emit a one-shot telemetry log so the
        // condition is observable in prod alongside the watchdog's eventual
        // playback.end-of-content-advance.
        if (shouldLogAtDurationStuck({
          hasEnded: s.hasEnded,
          mediaEl,
          alreadyLogged: s.atDurationStuckLogged
        })) {
          s.atDurationStuckLogged = true;
          mcLog().warn('playback.at-duration-stuck',
            buildAtDurationStuckPayload({ assetId, mediaEl }));
        }
        // Stand down for the tail of the track, and claim nothing. `hasEnded`
        // belongs to finishTerminal, which refuses a terminal once it is set:
        // setting it here, up to half a second before the element's own
        // `ended`, got that event refused and the track never finished
        // (2026-11-17, a read-along parked at 244.6s of 245.1s). A later arm
        // lands back in this branch and stands down again.
        clearTimers();
        return;
      }
      
      if (s.lastProgressTs === 0) {
        // No progress yet, reschedule
        s.softTimer = null;
        scheduleStallDetection();
        return;
      }
      
      const videoFrames = readVideoFrames(mediaEl);
      const bufferReading = readBufferWindow(mediaEl);
      bufferGrowthRef.current.sample(Date.now(), bufferReading);
      const verdict = decideStallVerdict({
        now: Date.now(),
        lastProgressTs: s.lastProgressTs,
        softMs: SOFT_STALL_MS,
        currentTime: mediaEl.currentTime,
        lastObservedCurrentTime: s.lastObservedCurrentTime,
        videoFrames,
        lastObservedVideoFrames: s.lastObservedVideoFrames
      });

      if (verdict.verdict === 'progressing') {
        // Bug 2026-05-23 §1: timeupdate was starved but currentTime advanced.
        // Fast-forward lastProgressTs so the next soft-timer cycle has a fresh
        // baseline; do NOT log playback.stalled.
        dismissStallSuspicion('soft-check');
        s.lastProgressTs = Date.now();
        s.lastObservedCurrentTime = mediaEl.currentTime;
        s.lastObservedVideoFrames = videoFrames;
        s.softTimer = null;
        scheduleStallDetection();
        return;
      }

      if (verdict.verdict === 'stalled') {
        // 2026-07-09 fix: at this moment we are RUNNING main-thread JS, but the
        // element's official position is refreshed by a separate main-thread
        // task that may not have run yet after a starvation episode — every
        // false stall that session snapped forward within 30ms. Arm a suspicion
        // and re-sample one checkInterval later; only a still-frozen clock
        // (and frame counter) declares.
        if (!s.stallSuspicion) {
          s.stallSuspicion = {
            ts: Date.now(),
            currentTime: mediaEl.currentTime,
            gapMs: verdict.stallDurationMs
          };
          s.softTimer = null;
          scheduleStallDetection();
          return;
        }
        s.stallSuspicion = null;
        // Prod telemetry: stall detected. The buffer fields answer "was the
        // link delivering?" — bufferGrowthSec/Rate is media seconds downloaded
        // over the last window (rate 1.0 = realtime; the 2026-10-28 piano
        // stalls ran ~0.3). `connection` is the browser's own link estimate.
        const logger = getLogger();
        const growth = bufferGrowthRef.current.snapshot(Date.now());
        logger.warn('playback.stalled', {
          title: meta?.title || meta?.name,
          artist: meta?.artist,
          album: meta?.album,
          grandparentTitle: meta?.grandparentTitle,
          parentTitle: meta?.parentTitle,
          mediaKey: assetId,
          currentTime: mediaEl.currentTime,
          duration: mediaEl.duration,
          stallDurationMs: verdict.stallDurationMs,
          bufferAheadSec: bufferReading.bufferAheadSec,
          bufferedEndSec: bufferReading.bufferedEndSec,
          readyState: bufferReading.readyState,
          networkState: bufferReading.networkState,
          bufferGrowthSec: growth.growthSec,
          bufferGrowthRate: growth.ratePerSec,
          bufferGrowthWindowMs: growth.spanMs,
          connection: readConnectionInfo()
        });
        // A host that can see the device's link (piano kiosk → bridge Wi-Fi)
        // attaches it as a follow-up row with the same mediaKey/currentTime.
        if (hasPlaybackLinkProbe()) {
          const stallAt = { mediaKey: assetId, title: meta?.title || meta?.name, currentTime: mediaEl.currentTime, bufferAheadSec: bufferReading.bufferAheadSec };
          probePlaybackLink().then((link) => {
            mcLog().warn('playback.stalled.link', { ...stallAt, link });
          });
        }
        // The quality ladder judges recurring starvation across stalls; while
        // it owns the stall (a step taken or settling) the nudge is skipped.
        s.ladderAck = null;
        if (typeof onStallEvidenceRef.current === 'function') {
          try {
            s.ladderAck = onStallEvidenceRef.current({
              atMs: Date.now(),
              bufferAheadSec: bufferReading.bufferAheadSec,
              growthRate: growth.ratePerSec,
              stallDurationMs: verdict.stallDurationMs,
              currentTime: mediaEl.currentTime,
            }) || null;
          } catch (error) {
            mcLog().warn('playback.quality.evidence-failed', { mediaKey: assetId, error: error?.message });
          }
        }
        s.isStalled = true;
        if (!s.sinceTs) s.sinceTs = Date.now();
        s.status = 'stalled';
        publishStallSnapshot();
        setIsStalled(true);

        const recoveryDelay = Math.max(0, HARD_STALL_MS - SOFT_STALL_MS);
        s.hardTimer = setTimeout(() => {
          const s = stallStateRef.current;
          const mediaEl = getMediaEl();
          s.hardTimer = null;

          // Don't attempt recovery if media has ended
          if (s.hasEnded || recoveryHeldRef.current || !mediaEl || (!terminalGateRef.current && (mediaEl.ended || (mediaEl.duration && mediaEl.currentTime >= mediaEl.duration - 0.5)))) {
            clearTimers();
            return;
          }

          if (!s.isStalled) {
            return;
          }

          const ledger = getRecoveryLedger();
          const fireStrategy = (strategy, method, gate) => {
            const expected = recoveryIdentity?.getTarget();
            const target = strategy === 'softReinit' ? recoveryIdentity?.beginRenderer(expected) : expected;
            if (recoveryIdentity && !target) {
              ledger.completeAction({ sessionKey: recoveryScopeKey, actionId: gate.actionId });
              return false;
            }
            recoveryActionRef.current = { sessionKey: recoveryScopeKey, actionId: gate.actionId, target };
            s.lastStrategy = strategy;
            s.status = 'recovering';
            publishStallSnapshot();
            const success = method();
            mcLog().warn('playback.recovery-strategy', {
              mediaKey: assetId,
              strategy,
              attempt: gate.attempt,
              success,
              currentTime: mediaEl.currentTime,
              duration: mediaEl.duration,
              lastSeekIntent: lastSeekIntentRef.current
            });
            return success;
          };

          // If duration is lost, escalate to softReinit immediately — a nudge
          // can't help a dead element. Gated through the ledger for session-cap
          // visibility, but with bypassCooldown so a recent jolt/resilience
          // recovery can't starve a hard element failure.
          // A NaN duration on an element still fetching its header (readyState
          // HAVE_NOTHING, networkState LOADING) is "not yet", not "lost": on a
          // slow link an mp4's moov can take tens of seconds, and softReinit
          // would restart that fetch from zero (2026-10-28: 4 softReinits in a
          // 0.3x-realtime piano lesson). The resilience ladder still owns it —
          // it holds while bytes arrive and jolts when they stop (no progress
          // for 6 s). Resilience is only `disabled` for formats with no media
          // element, so every element that can reach this branch has a ladder.
          if (!Number.isFinite(mediaEl.duration) && mediaEl.readyState === 0 && mediaEl.networkState === 2) {
            mcLog().warn('playback.duration-pending-load', {
              mediaKey: assetId,
              currentTime: mediaEl.currentTime,
              stallDurationMs: s.sinceTs ? Date.now() - s.sinceTs : null
            });
            return;
          }
          if (!Number.isFinite(mediaEl.duration)) {
            const gate = ledger.request({
              sessionKey: recoveryScopeKey,
              mountId: recoveryMountIdRef.current,
              actor: 'controller-softreinit',
              reason: 'duration-lost',
              bypassCooldown: true
            });
            if (!gate.allowed) {
              // Session budget spent — the resilience layer owns exhaustion.
              mcLog().warn('playback.recovery-denied', {
                mediaKey: assetId,
                strategy: 'softReinit',
                reason: 'duration-lost',
                deniedBy: gate.deniedBy,
                attempt: gate.attempt
              });
              return;
            }
            mcLog().error('playback.duration-lost', {
              mediaKey: assetId,
              currentTime: mediaEl.currentTime,
              duration: mediaEl.duration,
              lastSeekIntent: lastSeekIntentRef.current,
              stallDurationMs: s.sinceTs ? Date.now() - s.sinceTs : null,
              escalatingTo: 'softReinit'
            });
            fireStrategy('softReinit', softReinitRecovery, gate);
            return;
          }

          // A STARVED progressive download is not nudged. The nudge is a
          // 1 ms seek: it un-wedges a decoder sitting on data, but it cannot
          // conjure bytes, and every nudge spends one of the session's few
          // recovery actions. 2026-11-25: Plex fed a workout in bursts; two
          // nudges spent the cap and the next stall exhausted recovery. The
          // resilience ladder holds for the slow link instead.
          {
            const r = readBufferWindow(mediaEl);
            if (!r.mse && r.networkState === 2 && r.bufferAheadSec != null
              && r.bufferAheadSec < NUDGE_STARVED_AHEAD_SEC && (r.readyState ?? 0) < 3) {
              mcLog().info('playback.nudge-skipped-starved', {
                mediaKey: assetId,
                currentTime: mediaEl.currentTime,
                bufferAheadSec: r.bufferAheadSec,
                readyState: r.readyState,
              });
              return;
            }
          }

          // Delivery is below real time and the quality ladder is acting on it
          // (a lower rung requested or settling). A 1 ms nudge adds no
          // throughput and would spend a recovery action (2026-11-27: three
          // nudges spent the cap, then the film was held as exhausted).
          if (s.ladderAck?.suppressNudge) {
            mcLog().info('playback.nudge-skipped-ladder', {
              mediaKey: assetId,
              currentTime: mediaEl.currentTime,
              ladder: s.ladderAck.action ?? null,
              reason: s.ladderAck.reason ?? null,
            });
            return;
          }

          // One ledger-gated nudge per stall episode — and nothing else. The
          // resilience jolt ladder (armed by this same stall via
          // externalStalled/playbackHealth) owns all escalation past the nudge.
          const gate = ledger.request({
            sessionKey: recoveryScopeKey,
            mountId: recoveryMountIdRef.current,
            actor: 'controller-nudge',
            reason: 'hard-stall-nudge'
          });
          if (!gate.allowed) {
            const payload = {
              mediaKey: assetId,
              strategy: 'nudge',
              deniedBy: gate.deniedBy,
              waitMs: gate.waitMs,
              attempt: gate.attempt
            };
            // Session-cap exhaustion is terminal for this controller's own
            // actuation; cooldown denial is routine backpressure.
            if (gate.deniedBy === 'session-cap') {
              mcLog().warn('playback.recovery-denied', payload);
            } else {
              mcLog().debug('playback.recovery-denied', payload);
            }
            return;
          }
          fireStrategy('nudge', nudgeRecovery, gate);
        }, recoveryDelay);
      } else {
        // verdict 'within-window' — reschedule
        s.softTimer = null;
        scheduleStallDetection();
      }
    }, STALL_CHECK_INTERVAL_MS);
  }, [getMediaEl, clearTimers, assetId, dismissStallSuspicion, meta?.title, meta?.name, meta?.artist, meta?.album, meta?.grandparentTitle, meta?.parentTitle, publishStallSnapshot, recoveryScopeKey, recoveryIdentity, nudgeRecovery, softReinitRecovery]);

  const markProgress = useCallback(() => {
    const s = stallStateRef.current;
    if (s.hasEnded) {
      return false;
    }

    const mediaEl = getMediaEl();
    const pos = mediaEl ? mediaEl.currentTime : null;

    // Only genuine forward motion counts as progress. A `timeupdate` also fires
    // on seeks, the recovery nudge (currentTime -= 0.001), and DASH buffer pokes;
    // treating those as progress is what reset the escalation counter and let the
    // player nudge-loop forever without ever reaching `reload`.
    const { advanced, nextPos } = evaluatePlayheadProgress(pos, s.lastAdvancePos);
    s.lastAdvancePos = nextPos;
    if (!advanced) {
      return false;
    }

    const wasStalled = s.isStalled;
    // Genuine forward motion refutes any pending stall suspicion (2026-07-09).
    dismissStallSuspicion('timeupdate');
    s.lastProgressTs = Date.now();
    if (Number.isFinite(pos)) {
      s.lastObservedCurrentTime = pos;
    }
    s.lastObservedVideoFrames = readVideoFrames(mediaEl);

    if (wasStalled) {
      mcLog().info('playback.recovery-resolved', {
        mediaKey: assetId,
        currentTime: mediaEl?.currentTime,
        duration: mediaEl?.duration,
        stallDurationMs: s.sinceTs ? Date.now() - s.sinceTs : null,
        lastStrategy: s.lastStrategy,
        lastSeekIntent: lastSeekIntentRef.current
      });
      s.isStalled = false;
      s.sinceTs = null;
      s.status = 'monitoring';
      s.lastSuccessTs = Date.now();
      // Native progress completes only this actor's reservation; the incident owner observes sustained health.
      if (recoveryActionRef.current) getRecoveryLedger().completeAction(recoveryActionRef.current);
      recoveryActionRef.current = null;
      publishStallSnapshot();
      clearTimers();
      setIsStalled(false);
      scheduleStallDetection();
    }
    // Continuous polling in scheduleStallDetection handles rescheduling
    return true;
  }, [getMediaEl, dismissStallSuspicion, assetId, recoveryScopeKey, publishStallSnapshot, clearTimers, scheduleStallDetection]);

  useEffect(() => {
    const mediaEl = getMediaEl();
    if (!mediaEl) return;

    const logProgress = () => {
      const now = Date.now();
      lastUpdatedTimeRef.current = now;
      const diff = now - lastLoggedTimeRef.current;
      const progress = contentProgress(mediaEl.currentTime || 0, mediaEl.duration || 0, meta, isVideo);
      if (progress.contentSeconds === null) return;
      const pct = getProgressPercent(progress.contentSeconds, progress.contentDuration);
      if (diff > 10000 && parseFloat(pct) > 0 && !isAuxiliaryRef.current) {
        lastLoggedTimeRef.current = now;
        const secs = progress.contentSeconds;
        if (secs > 10) {
          const title = meta.title + (meta.grandparentTitle ? ` (${meta.grandparentTitle} - ${meta.parentTitle})` : '');
          recordPlaybackProgress({
            title, type, assetId, seconds: secs, percent: pct, listId: meta?.listId || null,
            // Speed scales the listened time home measures between reports (lookup spec §13).
            ...(Number.isFinite(mediaEl.playbackRate) && mediaEl.playbackRate !== 1 ? { rate: mediaEl.playbackRate } : {}),
            ...(meta?.origin ? { origin: meta.origin } : {}),
            ...playContextFields(meta),
          });
        }
      }
    };

    const onTimeUpdate = () => {
      const rawTime = mediaEl.currentTime;
      const progress = contentProgress(rawTime, mediaEl.duration || 0, meta, isVideo);
      if (progress.currentTime !== null) setSeconds(progress.currentTime);
      // Keep a sticky record of the last known good time
      lastPlaybackPosRef.current = mediaEl.currentTime || 0;
      // Persist last position per assetId across remounts
      try { if (progress.contentSeconds !== null) useCommonMediaController.__lastPosByKey[assetId] = progress.contentSeconds; } catch {}
      logProgress();
      const advanced = markProgress();
      const publishProgress = onProgressRef.current;
      if (publishProgress) {
        const stallSnapshot = readStallState();
        const seekingNow = isSeekingRef.current;
        publishProgress({
          currentTime: progress.currentTime,
          contentSeconds: progress.contentSeconds,
          nativeSeconds: rawTime,
          duration: progress.duration,
          paused: mediaEl.paused,
          media: meta,
          percent: progress.percent,
          stalled: isStalled,
          isSeeking: seekingNow,
          // A fresh native `playing` event can be lost across a renderer
          // recovery. Forward, unpaused, non-seeking progress is the remaining
          // positive native evidence that the decoder has actually recovered.
          playing: advanced === true && !mediaEl.paused && !seekingNow && !isStalled,
          seekIntent: lastSeekIntentRef.current,
          lastStrategy: stallSnapshot.strategy,
          stallState: stallSnapshot
        });
      }

      // Segment end detection — advance when playback reaches segment boundary
      if (segEnd && progress.contentSeconds !== null && progress.contentSeconds >= segEnd) {
        finishTerminal({ reason: 'clip-end' });
      }
    };

    const onDurationChange = () => {
      const dur = contentProgress(mediaEl.currentTime, mediaEl.duration, meta, isVideo).duration;
      setDuration(dur);
      if (mediaEl.duration > 0) lastDurationRef.current = mediaEl.duration;
    };

    // Intent changes retain a committed native renderer. A generation-only
    // renderer claim retires its target, even if the old node has not unmounted.
    if (terminalBindingRef.current?.node !== mediaEl) {
      terminalBindingRef.current = { node: mediaEl, target: recoveryIdentity?.getTarget() };
    }
    const terminalBinding = terminalBindingRef.current;
    let active = true;
    let observedTarget = recoveryIdentity?.getTarget();
    const unsubscribeTerminalIntent = recoveryIdentity?.subscribe(target => {
      const previous = observedTarget;
      observedTarget = target;
      if (active && terminalBindingRef.current === terminalBinding && getMediaEl() === mediaEl
        && sameRecoveryTarget(terminalBinding.target, previous)
        && target.ownerId === previous.ownerId && target.visitId === previous.visitId
        && target.intentRevision === previous.intentRevision + 1
        && target.rendererGeneration === previous.rendererGeneration + 1) {
        terminalBinding.target = target;
      }
    });
    const finishTerminal = ({ reason = 'native-ended' } = {}) => {
      const s = stallStateRef.current;
      if (!active || terminalBindingRef.current !== terminalBinding || getMediaEl() !== mediaEl || s.hasEnded) {
        return { accepted: false };
      }
      if (recoveryIdentity && !sameRecoveryTarget(terminalBinding.target, recoveryIdentity.getTarget())) {
        mcLog().warn('playback.terminal-rejected', { assetId, reason: 'stale-target', via: reason,
          bound: terminalBinding.target?.rendererGeneration ?? null,
          current: recoveryIdentity.getTarget()?.rendererGeneration ?? null });
        return { accepted: false };
      }
      const result = terminalGateRef.current?.({ reason, nativeSeconds: mediaEl.currentTime, target: terminalBinding.target })
        ?? { accepted: true };
      // Rejection must precede EVERY terminal side effect, including progress logging.
      if (result.accepted !== true) return result;
      mcLog().info('playback.ended', { assetId, type, reason,
        seconds: Math.round(mediaEl.currentTime || 0), duration: Math.round(mediaEl.duration || 0) });
      lastLoggedTimeRef.current = 0;
      endedAssetRef.current = assetId;
      s.hasEnded = true;
      clearTimers();
      if (s.isStalled) { s.isStalled = false; setIsStalled(false); }
      logProgress();
      onEndRef.current?.();
      return result;
    };
    terminalHandlerRef.current = finishTerminal;
    const onEnded = () => finishTerminal({ reason: 'native-ended' });
    // A recovery that refreshes the URL on the SAME element (stall-jolt-refresh-url,
    // VideoPlayer.hardReset) bumps only rendererGeneration, which retires the
    // binding above. When this element starts loading again it IS the new
    // renderer: adopt the current target so its `ended` still advances
    // (2026-11-24: a jolted workout video ended and never reached the player).
    // A deliberately retired old node that still fires loadstart during
    // teardown could re-adopt here; harmless, as that node never fires `ended`.
    const onLoadStart = () => {
      if (!active || terminalBindingRef.current !== terminalBinding || getMediaEl() !== mediaEl || !recoveryIdentity) return;
      const current = recoveryIdentity.getTarget();
      const bound = terminalBinding.target;
      if (!bound || sameRecoveryTarget(bound, current)) return;
      if (current.ownerId === bound.ownerId && current.visitId === bound.visitId
        && current.intentRevision === bound.intentRevision
        && current.rendererGeneration > bound.rendererGeneration) {
        terminalBinding.target = current;
        mcLog().info('playback.terminal-rebound', { assetId, from: bound.rendererGeneration, to: current.rendererGeneration });
      }
    };

    // The play/seeked rate listener onLoadedMetadata attaches must die with
    // THIS effect run: a stale one resets a newer rate. Named here so the
    // cleanup below can remove it by reference. The dedicated rate effects
    // above (apply-on-change and the drift reassert) own the steady-state
    // rate; this listener only covers play/seeked after loadedmetadata, so its
    // absence between an effect re-run and the next loadedmetadata is intended.
    const applyPlaybackRate = () => {
      mediaEl.playbackRate = playbackRate;
    };

    const onLoadedMetadata = () => {
      const duration = mediaEl.duration || 0;
      const snapshot = recoverySnapshotRef.current;
      const snapshotTarget = snapshot && Number.isFinite(snapshot.targetTime) ? snapshot.targetTime : null;
      
      // `?? 100` (not `|| 100`): an explicit volume of 0 means mute, not default.
      let processedVolume = parseFloat(volume ?? 100);
      if (!Number.isFinite(processedVolume)) processedVolume = 100;
      if (processedVolume > 1) {
        processedVolume = processedVolume / 100;
      }
      
      const adjustedVolume = Math.min(1, Math.max(0, processedVolume));
      const isVideo = ['video', 'dash_video'].includes(mediaEl.tagName.toLowerCase());

      // Only apply start time on effective initial load (first time for this assetId), not on recovery reloads
      let startTime = 0;
      const appliedByMount = useCommonMediaController.__appliedStartByKey[assetId];
      const hasAppliedThisMount = appliedByMount === mountIdRef.current;
      const isEffectiveInitial = isInitialLoadRef.current && !isRecoveringRef.current && !hasAppliedThisMount;
      if (rendererOperation) {
        // The operation method below owns this mount's exact absolute target.
        // Do not consult or mutate process-wide resume/sticky caches here.
        startTime = null;
      } else if (isEffectiveInitial) {
        const shouldApplyStart = (duration > (12 * 60) || isVideo);
        startTime = shouldApplyStart ? start : 0;

        if (duration > 0 && startTime > 0 && !segment) {
          const progressPercent = (startTime / duration) * 100;
          const secondsRemaining = duration - startTime;
          if (progressPercent > 95 || secondsRemaining < 30) {
            startTime = 0;
          }
        }

        // Mark that we've completed the initial load for this key
        isInitialLoadRef.current = false;
        try { useCommonMediaController.__appliedStartByKey[assetId] = mountIdRef.current; } catch {}
        mcLog().debug('playback.state-mutation', { dict: 'appliedStartByKey', action: 'set', mediaKey: assetId, reason: 'initial-load' });
      }
      // The non-initial branch applies no start time. Which of its causes
      // applied — recovery in progress, a start already applied for this key, or
      // simply not the first load — is reported by playback.start-time-decision
      // below, which carries all three as fields.

      // If an unexpected loadedmetadata occurs and we're not in recovery,
      // avoid snapping to 0 if we have a recent seek intent or a last known good position.
      if (!rendererOperation && !isRecoveringRef.current) {
        const candidates = [
          lastSeekIntentRef.current,
          useCommonMediaController.__lastSeekByKey[assetId],
          lastPlaybackPosRef.current,
          useCommonMediaController.__lastPosByKey[assetId]
        ];
        const sticky = candidates.find(v => v != null && Number.isFinite(v)) || 0;
        const nearStart = (sticky <= 1);
        const nearEnd = (duration > 0) ? (sticky >= duration - 1) : false;
        const recent = (Date.now() - (stallStateRef.current.lastProgressTs || 0)) <= 15000;
        if (startTime === 0 && !nearStart && !nearEnd && (recent || sticky > 5)) {
          const stickyTarget = Math.max(0, sticky - 1); // small cushion back
          startTime = stickyTarget;
        }
      } else if (snapshotTarget != null) {
        startTime = snapshotTarget;
      }
      
      // Structured diagnostic: log the full start time decision
      mcLog().info('playback.start-time-decision', {
        mediaKey: assetId,
        requestedStart: start,
        effectiveStart: startTime,
        duration,
        isEffectiveInitial,
        isRecovering: isRecoveringRef.current,
        hasAppliedForKey: hasAppliedThisMount,
        hasSnapshot: !!snapshot,
        snapshotTarget,
        isDash,
        stickyUsed: startTime > 0 && !isEffectiveInitial && !snapshot,
        lastSeekIntent: lastSeekIntentRef.current,
        lastSeekByKey: useCommonMediaController.__lastSeekByKey[assetId] ?? null,
        lastPosByKey: useCommonMediaController.__lastPosByKey[assetId] ?? null
      });

      mediaEl.dataset.key = assetId;

      // DASH resume: Plex appends ?offset=<seconds> to start transcoding from the resume
      // position, but the MPD still declares the full timeline (0 to full duration).
      // Segments before the offset are empty/0-byte, so we MUST client-side seek.
      // Use startTime if provided, otherwise extract offset from the stream URL.
      const streamSrc = isDash ? (containerRef.current?.getAttribute?.('src') || meta.mediaUrl || '') : '';
      const urlOffsetMatch = isDash ? streamSrc.match(/[?&]offset=(\d+)/) : null;
      const urlOffset = urlOffsetMatch ? Number(urlOffsetMatch[1]) : 0;
      const dashSeekTarget = (Number.isFinite(startTime) && startTime > 0) ? startTime : urlOffset;

      if (!rendererOperation && isDash && dashSeekTarget > 0) {
        {
          const container = containerRef.current;
          let seekApplied = false;
          const applySeek = (source) => {
            if (seekApplied) return;
            seekApplied = true;
            mediaEl.removeEventListener('loadedmetadata', onLoaded);
            mediaEl.removeEventListener('timeupdate', onTimeUpdate);
            try {
              if (container?.api?.seek) {
                container.api.seek(dashSeekTarget);
              } else {
                mediaEl.currentTime = dashSeekTarget;
              }
            } catch (_) {}
            mcLog().info('playback.start-time-applied', {
              mediaKey: assetId,
              method: `dash-${source}`,
              intent: dashSeekTarget,
              actual: mediaEl.currentTime,
              drift: Math.abs(mediaEl.currentTime - dashSeekTarget)
            });
            lastSeekIntentRef.current = null;
          };
          // Seek on loadedmetadata (earliest reliable point for DASH with server offset)
          const onLoaded = () => applySeek('loadedmetadata');
          // Fallback: seek on first timeupdate with any progress
          const onTimeUpdate = () => {
            if (mediaEl.currentTime < 0.5) return;
            applySeek('timeupdate');
          };
          mediaEl.addEventListener('loadedmetadata', onLoaded);
          mediaEl.addEventListener('timeupdate', onTimeUpdate);
          // If metadata already loaded (e.g. hardReset reload), seek immediately
          if (mediaEl.readyState >= 1) applySeek('immediate');
        }
      } else if (Number.isFinite(startTime)) {
        try {
          mediaEl.currentTime = startTime;
          mcLog().info('playback.start-time-applied', {
            mediaKey: assetId,
            method: 'direct',
            intent: startTime,
            actual: mediaEl.currentTime,
            drift: Math.abs(mediaEl.currentTime - startTime)
          });
          // Clear seek intent after start-time is applied — prevents stale intent
          // from polluting drift calculations on subsequent pause/resume seeks
          lastSeekIntentRef.current = null;
        } catch (_) {}
      }
      
      // A resilience remount that was deliberately paused must come back paused —
      // see shouldArmAutoplay for the failure chain (jolt-ladder remount unconditionally
      // resumed a paused-during-seek player ~10s later).
      mediaEl.autoplay = rendererOperation ? false : shouldArmAutoplay(remountDiagnostics);
      mediaEl.volume = adjustedVolume * masterVolumeRef.current;
      
      // Loop logic — set the native HTMLMediaElement.loop attribute when the
      // caller has *explicitly* opted in. We must NOT loop just because the
      // queue happens to be one item — most NFC/voice/button launches produce a
      // single-item queue and the user expects the track to play once and end.
      // Continuous queues use the queue-controller's continuous-mode logic
      // (advance() restarts from originalQueue), not the element loop.
      const queueLength = meta.queueLength || 0;
      const shouldLoopElement = !!meta.continuous ||
                                 !!meta.loop ||
                                 (queueLength === 0 && isVideo && duration < 20);
      
      if (shouldLoopElement) {
        mediaEl.loop = true;
      } else {
        mediaEl.loop = false;
      }
      
      if (isVideo) {
        mediaEl.controls = false;
        mediaEl.addEventListener('play', applyPlaybackRate);
        mediaEl.addEventListener('seeked', applyPlaybackRate);
      } else {
        mediaEl.playbackRate = playbackRate;
      }

      if (snapshot) {
        if (Number.isFinite(snapshot.playbackRate)) {
          mediaEl.playbackRate = snapshot.playbackRate;
        }
        if (typeof snapshot.volume === 'number') {
          mediaEl.volume = Math.min(1, Math.max(0, snapshot.volume * masterVolumeRef.current));
        }
        if (snapshot.wasPaused) {
          setTimeout(() => {
            try { mediaEl.pause?.(); } catch (_) {}
          }, 0);
        }
      }
      
      // Reset ended flag for new media
      stallStateRef.current.hasEnded = false;
      stallStateRef.current.atDurationStuckLogged = false;
      // Fresh playhead baseline for the new item so the first real forward
      // timeupdate (not a seek-to-start) establishes progress tracking.
      stallStateRef.current.lastAdvancePos = null;
      stallStateRef.current.lastObservedCurrentTime = null;  // bug 2026-05-23 §1: reset stall-verdict tracking for new asset
      stallStateRef.current.lastObservedVideoFrames = null;  // frame counter is per-element; new asset = new baseline (2026-07-09)
      stallStateRef.current.stallSuspicion = null;
      bufferGrowthRef.current?.reset();
      // Don't set lastProgressTs here — let real playback progress (timeupdate
      // → markProgress) set it. Setting it at metadata-load time causes stall
      // detection to fire during initial buffering (after only softMs=1.2s),
      // triggering needless nudge/reload recovery on audio that just needs time
      // to buffer from a remote server.
      scheduleStallDetection();
      if (rendererOperation) applyMountedPlaybackOperation();

      if (snapshot) {
        recoverySnapshotRef.current = null;
        isRecoveringRef.current = false;
        lastSeekIntentRef.current = null;
        mcLog().debug('playback.state-mutation', { dict: 'seekIntent', action: 'clear', mediaKey: assetId, reason: 'snapshot-cleanup' });
        verifyRecoveryPosition(snapshot.targetTime);
      }
    };

    const handleSeeking = () => {
      // Capture the seek intent (where the user is trying to seek to)
      const mediaEl = getMediaEl();
      if (mediaEl && Number.isFinite(mediaEl.currentTime)) {
        lastSeekIntentRef.current = mediaEl.currentTime;
        const operationState = mountedPlaybackOperationRef.current;
        if (operationState?.awaitingSeek) operationState.sawSeeking = true;
        else try { useCommonMediaController.__lastSeekByKey[assetId] = mediaEl.currentTime; } catch {}
        mcLog().sampled('playback.seek', {
          mediaKey: assetId,
          phase: 'seeking',
          intent: mediaEl.currentTime,
          duration: mediaEl.duration,
          source: mediaEl.__seekSource || 'programmatic'
        }, { maxPerMinute: 30 });
        // Audit 2026-05-23 §2.1 (Layer A): when a seek lands at end-of-content,
        // capture the stack trace so the next occurrence pins down the caller
        // (whether it is dash.js-internal, an untagged app path, or a known
        // recovery strategy). Sampled at 5/min so a stuck-loop cannot flood
        // the log.
        if (shouldTraceSeekAtDuration({ currentTime: mediaEl.currentTime, duration: mediaEl.duration })) {
          mcLog().sampled('playback.seek-trace',
            buildSeekTracePayload({ assetId, mediaEl, stack: captureSeekStack() }),
            { maxPerMinute: 5 });
        }
        delete mediaEl.__seekSource;
      }
      setIsSeeking(true);
    };
    const finishSeekOperation = (el) => {
      const operationState = mountedPlaybackOperationRef.current;
      if (el && operationState?.awaitingSeek && operationState.sawSeeking
        && Math.abs(el.currentTime - operationState.targetSeconds) <= 0.75) {
        finishMountedPlaybackOperation(operationState);
      }
    };
    const onSeeked = () => {
      const el = getMediaEl();
      finishSeekOperation(el);
      const now = Date.now();
      if (el && now - lastSeekedLogTsRef.current > 200) {
        lastSeekedLogTsRef.current = now;
        mcLog().sampled('playback.seek', {
          mediaKey: assetId,
          phase: 'seeked',
          actual: el.currentTime,
          intent: lastSeekIntentRef.current,
          drift: lastSeekIntentRef.current != null ? Math.abs(el.currentTime - lastSeekIntentRef.current) : null,
          duration: el.duration
        }, { maxPerMinute: 30 });
      }
      // A paused decoder is allowed not to emit another `timeupdate` after a
      // completed seek. Do not leave Player's resilience metrics reporting the
      // earlier seeking state until playback happens to resume: that stale
      // state is interpreted as an in-flight user seek and can arm recovery.
      const publishProgress = onProgressRef.current;
      if (el && publishProgress) {
        const progress = contentProgress(el.currentTime || 0, el.duration || 0, meta, isVideo);
        const { currentTime, duration } = progress;
        const stallSnapshot = readStallState();
        publishProgress({
          currentTime,
          contentSeconds: progress.contentSeconds,
          nativeSeconds: el.currentTime,
          duration,
          paused: el.paused,
          media: meta,
          percent: progress.percent,
          stalled: isStalled,
          isSeeking: false,
          playing: false,
          seekIntent: lastSeekIntentRef.current,
          lastStrategy: stallSnapshot.strategy,
          stallState: stallSnapshot,
        });
      }
      requestAnimationFrame(() => setIsSeeking(false));
    };
    // `playing` only ends a seek. It does NOT publish progress and does NOT log
    // `playback.seek phase=seeked` — it is not a seek (timeupdate follows within
    // one tick with the real state). Publishing here is what turned the leaked
    // listener into a pauser.
    const onPlayingClearsSeek = () => {
      finishSeekOperation(getMediaEl());
      requestAnimationFrame(() => setIsSeeking(false));
    };

    mediaEl.addEventListener('timeupdate', onTimeUpdate);
    mediaEl.addEventListener('durationchange', onDurationChange);
    mediaEl.addEventListener('ended', onEnded);
    mediaEl.addEventListener('loadstart', onLoadStart);
    mediaEl.addEventListener('loadedmetadata', onLoadedMetadata);
    mediaEl.addEventListener('seeking', handleSeeking);
    mediaEl.addEventListener('seeked', onSeeked);
    mediaEl.addEventListener('playing', onPlayingClearsSeek);

    // The element's own waiting/stalled events only arm this hook's detector;
    // what the element looked like at the time is reported by playback.stalled
    // if the detector goes on to declare one.
    const onWaiting = () => { scheduleStallDetection(); };
    const onStalled = () => { scheduleStallDetection(); };
    const onPlaying = () => {
      const el = getMediaEl();
      // Prod telemetry: playback actually started
      if (el && !playbackStartedRef.current) {
        playbackStartedRef.current = true;
        const logger = getLogger();
        logger.info('playback.started', {
          title: meta?.title || meta?.name,
          artist: meta?.artist,
          album: meta?.album,
          grandparentTitle: meta?.grandparentTitle,
          parentTitle: meta?.parentTitle,
          mediaKey: assetId,
          mediaType: isAudio ? 'audio' : isVideo ? 'video' : 'unknown',
          currentTime: el.currentTime,
          duration: el.duration,
          startedTs: Date.now()
        });
      }
      scheduleStallDetection();
    };

    // Prod telemetry: pause/resume events
    const onPause = () => {
      const el = getMediaEl();
      if (el && !el.ended) {
        const source = readAndClearPauseSource(el);
        const logger = getLogger();
        logger.info('playback.paused', {
          title: meta?.title || meta?.name,
          artist: meta?.artist,
          album: meta?.album,
          grandparentTitle: meta?.grandparentTitle,
          parentTitle: meta?.parentTitle,
          mediaKey: assetId,
          currentTime: el.currentTime,
          duration: el.duration,
          source,
          // An untagged pause is one nobody in our code asked for. Without this
          // there is no way to tell a starved element from a backgrounded tab
          // from an external agent pausing a perfectly healthy one.
          ...pauseForensics(el)
        });
      }
    };
    const onResume = () => {
      const el = getMediaEl();
      if (el && playbackStartedRef.current) {
        const source = readAndClearPlaySource(el);
        const logger = getLogger();
        logger.info('playback.resumed', {
          title: meta?.title || meta?.name,
          artist: meta?.artist,
          album: meta?.album,
          grandparentTitle: meta?.grandparentTitle,
          parentTitle: meta?.parentTitle,
          mediaKey: assetId,
          currentTime: el.currentTime,
          duration: el.duration,
          source,
          ...pauseForensics(el)
        });
      }
    };

    mediaEl.addEventListener('waiting', onWaiting);
    mediaEl.addEventListener('stalled', onStalled);
    mediaEl.addEventListener('playing', onPlaying);
    mediaEl.addEventListener('pause', onPause);
    mediaEl.addEventListener('play', onResume);

    return () => {
      active = false;
      unsubscribeTerminalIntent?.();
      mediaEl.removeEventListener('timeupdate', onTimeUpdate);
      mediaEl.removeEventListener('durationchange', onDurationChange);
      mediaEl.removeEventListener('ended', onEnded);
      mediaEl.removeEventListener('loadstart', onLoadStart);
      if (terminalHandlerRef.current === finishTerminal) terminalHandlerRef.current = null;
      mediaEl.removeEventListener('loadedmetadata', onLoadedMetadata);
      mediaEl.removeEventListener('waiting', onWaiting);
      mediaEl.removeEventListener('stalled', onStalled);
      mediaEl.removeEventListener('playing', onPlaying);
      mediaEl.removeEventListener('pause', onPause);
      mediaEl.removeEventListener('play', onResume);
      mediaEl.removeEventListener('seeking', handleSeeking);
      mediaEl.removeEventListener('seeked', onSeeked);
      mediaEl.removeEventListener('playing', onPlayingClearsSeek);
      mediaEl.removeEventListener('play', applyPlaybackRate);
      mediaEl.removeEventListener('seeked', applyPlaybackRate);
    };
    // 9-dependency media-listener effect in a file with hard-won "generation churn / storm"
    // caution comments elsewhere — already reviewed this session as too risky for a lint pass.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playbackRate, start, isVideo, meta, type, assetId, isStalled, volume, getMediaEl, markProgress, scheduleStallDetection, clearTimers, readStallState, elementKey, remountDiagnostics, rendererOperation, applyMountedPlaybackOperation, finishMountedPlaybackOperation, recoveryIdentity]);

  useEffect(() => {
    const mediaEl = getMediaEl();
    if (mediaEl && onMediaRef) {
      // The second argument describes the renderer that actually owns this
      // native node. Player uses it for read-only mounted-media identity; a
      // requested prop is deliberately not a substitute during async swaps.
      // /play metadata uses `id`; pre-resolved queue entries may use
      // `contentId`. Both identify this resolved renderer, not its request.
      const resolvedContentId = meta?.contentId ?? meta?.id ?? null;
      const existing = rendererTokenRef.current;
      const rendererToken = existing
        && existing.node === mediaEl
        && existing.operationId === (rendererOperation?.operationId ?? null)
        && existing.resolvedContentId === resolvedContentId
        ? existing
        : Object.freeze({
          tokenId: `renderer-node-${++_rendererTokenSeq}`,
          operationId: rendererOperation?.operationId ?? null,
          rendererMountId: recoveryMountIdRef.current,
          node: mediaEl,
          resolvedContentId,
        });
      rendererTokenRef.current = rendererToken;
      onMediaRef(mediaEl, { contentId: resolvedContentId, rendererToken });
    }
  }, [meta.assetId, meta?.contentId, meta?.id, onMediaRef, getMediaEl, elementKey, rendererOperation]);

  useEffect(() => () => {
    cancelMountedPlaybackOperation();
    rendererTokenRef.current = null;
  }, [cancelMountedPlaybackOperation]);

  // On asset change or unmount: save final position if playback was interrupted
  // (onEnded handles natural completion; this captures manual navigation away)
  useEffect(() => {
    // Capture values at effect-run time so cleanup has the correct asset's data
    const capturedAssetId = assetId;
    const capturedType = type;
    const capturedMeta = meta;
    return () => {
      if (endedAssetRef.current === capturedAssetId) return; // onEnded already logged
      const progress = contentProgress(lastPlaybackPosRef.current, lastDurationRef.current, capturedMeta, isVideo);
      const pos = progress.contentSeconds;
      const dur = progress.contentDuration;
      if (pos === null || !dur) return;
      const pct = getProgressPercent(pos, dur);
      if (parseFloat(pct) <= 0) return;
      // The 10s floor filters a scrub-through, but it is unreachable on media
      // shorter than itself — that item's position could then never be saved.
      // A near-complete watch counts at any length.
      if (pos < 10 && parseFloat(pct) < 90) return;
      const title = capturedMeta.title + (capturedMeta.grandparentTitle ? ` (${capturedMeta.grandparentTitle} - ${capturedMeta.parentTitle})` : '');
      if (isAuxiliaryRef.current) return;
      mcLog().info('playback.unmount-progress-save', { assetId: capturedAssetId, pos, pct });
      recordPlaybackProgress({
        title, type: capturedType, assetId: capturedAssetId, seconds: pos, percent: pct,
        listId: capturedMeta?.listId || null, ...(capturedMeta?.origin ? { origin: capturedMeta.origin } : {}),
        ...playContextFields(capturedMeta),
      });
    };
  }, [assetId]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (typeof onController === 'function') {
      const release = onController({
        stallState,
        readStallState,
        getMediaEl,
        elementKey,
        // Transport-compatible API for Player.jsx seek functionality
        seek: (targetSeconds) => {
          const mediaEl = getMediaEl();
          if (mediaEl && Number.isFinite(targetSeconds)) {
            mediaEl.currentTime = Math.max(0, targetSeconds);
          }
        },
        play: () => {
          const mediaEl = getMediaEl();
          if (mediaEl) {
            tagPlaySource(mediaEl, 'controller');
            mediaEl.play?.();
          }
        },
        pause: () => {
          const mediaEl = getMediaEl();
          if (mediaEl) {
            tagPauseSource(mediaEl, 'controller');
            mediaEl.pause?.();
          }
        },
        toggle: () => {
          const mediaEl = getMediaEl();
          if (mediaEl) {
            if (mediaEl.paused) {
              tagPlaySource(mediaEl, 'controller-toggle');
              mediaEl.play?.();
            } else {
              tagPauseSource(mediaEl, 'controller-toggle');
              mediaEl.pause?.();
            }
          }
        },
        getCurrentTime: () => {
          const mediaEl = getMediaEl();
          return mediaEl?.currentTime || 0;
        },
        getDuration: () => {
          const mediaEl = getMediaEl();
          return mediaEl?.duration || 0;
        }
      });
      // A renderer registration may provide identity-scoped cleanup.
      return typeof release === 'function' ? release : undefined;
    }
  }, [onController, stallState, readStallState, getMediaEl, elementKey]);

  return {
    containerRef,
    seconds,
    percent: getProgressPercent(seconds, duration),
    duration,
    isPaused: !seconds ? false : getMediaEl()?.paused || false,
    isDash,
    shader,
    isStalled,
    isSeeking,
    handleProgressClick,
    stallState,
    elementKey,
    getMediaEl,
    getContainerEl,
    beginMountedPlaybackOperation,
    cancelMountedPlaybackOperation,
    handleTerminalCandidate
  };
}
