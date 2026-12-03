import { deliveryObservationSummary } from './lib/recovery/deliveryObservation.js';
import { heldQueueStart } from './lib/heldQueueStart.js';
import { createRecoveryIdentity, recoverySessionKey, sameRecoveryTarget } from './lib/recovery/recoveryIdentity.js';
import { getRecoveryLedger } from './lib/recoveryLedger.js';
import { createContentTimeline, toContentSeconds, readContentPosition, validateMovieCompletion } from './lib/recovery/contentTimeline.js';
import { normalizePlaybackQuality, withPlaybackQuality, playbackQualityChange, supportsPlaybackQuality } from '@shared-contracts/media/playbackQuality.mjs';
import { shareFromParams, withItemShares, itemShare } from '@shared-contracts/media/shareRef.mjs';
import React, { useRef, useCallback, useState, useEffect, useLayoutEffect, useMemo, forwardRef, useImperativeHandle } from 'react';
import PropTypes from 'prop-types';
import './styles/Player.scss';
import { useQueueController } from './hooks/useQueueController.js';
import { SinglePlayer } from './components/SinglePlayer.jsx';
import { AudioLayer } from './components/AudioLayer.jsx';
import { AmbientLayer } from './components/AmbientLayer.jsx';
import { usePlaybackSurface } from './PlaybackSurfaceContext.js';
import { useAudioLeveling } from './hooks/useAudioLeveling.js';
import { useAutoHeldRecovery } from './hooks/useAutoHeldRecovery.js';
import { PlayerOverlayLoading } from './components/PlayerOverlayLoading.jsx';
import { holdsAfterGaveUp } from './lib/sourceAvailability.js';
import { useSourceWaitSkipKeys, playerIsHitTarget } from "../player-support/useSourceWaitSkipKeys.js";
import { PlayerOverlayPaused } from './components/PlayerOverlayPaused.jsx';
import { PlayerOverlayStateDebug } from './components/PlayerOverlayStateDebug.jsx';
import { PlayerOverlayAutoplayBlocked } from './components/PlayerOverlayAutoplayBlocked.jsx';
import { useMediaResilience, mergeMediaResilienceConfig, RESILIENCE_STATUS } from './hooks/useMediaResilience.js';
import { useMediaErrorReporter } from './hooks/useMediaErrorReporter.js';
import { usePlaybackSession } from './hooks/usePlaybackSession.js';
import { resolveCollectionKey } from './utils/collectionKey.js';
import { nextPlaybackRate } from './utils/playbackRateCycle.js';
import { guid } from './lib/helpers.js';
import { playbackLog } from './lib/playbackLogger.js';
import { shuffleExecutionOrder } from './lib/shuffleExecutionOrder.js';
import { resolveContentId, resolveMediaIdentity, resolveSourceContentKey } from './utils/mediaIdentity.js';
import { getLogWaitKey, describeWaitKey } from './lib/waitKeyLabel.js';
import { useMediaTransportAdapter } from './hooks/transport/useMediaTransportAdapter.js';
import { shouldSkipResilienceReload } from './lib/shouldSkipResilienceReload.js';
import { createRemountStormGuard } from './lib/remountStormGuard.js';
import { shouldSkipScheduledRemount } from './lib/scheduledRemountGuard.js';
import { changedKeyComponent } from './lib/keyChange.js';
import { createIdentityChurnCounter } from './lib/identityChurn.js';
import { getLogger } from '../../../../frontend/src/lib/logging/Logger.js';
import { OnDeckCard } from './components/OnDeckCard.jsx';
import { advanceSteps } from './advanceSteps.js';
import { getPlayerQueueOpRegistry } from './lib/queueOpRegistry.js';
import { getNaturalEndPolicy } from './lib/naturalEndPolicy.js';
import { AuxiliaryPlayerContext } from './lib/auxiliaryPlayerContext.js';
import { getTrackOwner, hasTrackOwners, subscribeTrackOwners } from './lib/trackPolicy.js';
import { trackEngineFor } from './lib/engineTracks.js';
import { applyRememberedTracks, trackStateFor, checkSelection, rememberSelection, sidecarFor } from './lib/playerTracks.js';
import { subtitleDelivery } from '@shared-contracts/media/subtitles.mjs';
import { isPlaybackRate } from '@shared-contracts/media/commands.mjs';
import { SubtitleOverlay } from './components/SubtitleOverlay.jsx';
import { usePlayerConfig } from './hooks/usePlayerConfig.js';
import { useQualityLadder } from './hooks/useQualityLadder.js';
import { REVIEW_ACTIVE } from "../player-support/reviewParams.js";
import { DaylightAPI } from '../../../../frontend/src/lib/api.mjs';
import { seekToLiveEdge } from "../media/liveEdge.js";
import { problemClearedByPlaying } from './lib/lastProblem.js';
import { queueStartIndex } from './lib/queueStart.js';
import { getActionBus } from "../../../../frontend/src/lib/input/ActionBus.js";
import {
  hasNativePlaybackRenderer,
  preparePlaybackOwnerAdoption,
  samePlaybackOwnerIdentity,
} from '@shared-contracts/media/playback-owner.mjs';

const REMOUNT_BACKOFF_BASE_MS = 1000;
const REMOUNT_BACKOFF_FACTOR = 1.5;
const REMOUNT_BACKOFF_MAX_MS = 45000;

// Circuit breaker on player-key churn. The cap has to clear the legitimate worst
// case: one initial mount plus the three-action recovery ladder is four key changes
// inside about eight seconds, and a viewer who then picks something else must not
// be turned away. Ten in thirty seconds leaves that headroom while capping a
// runaway at 20 remounts per minute — the 2026-08-16 storm ran about 124.
//
// The one reachable false trip is rapid manual skipping: eleven "next" presses in
// thirty seconds, which a child with a remote can produce. The consequence is mild —
// content still swaps in place (only the media element's key is frozen), and mountId
// is resolvedWaitKey, which the guard does not gate, so per-item recovery budgets
// still reset per item. The guard re-arms one window after the skipping stops.
const REMOUNT_STORM_MAX_MOUNTS = 10;
const REMOUNT_STORM_WINDOW_MS = 30000;

const prepareRendererBoundaryOperation = (request = {}) => {
  const expectedContentId = request.expectedContentId == null
    ? null
    : String(request.expectedContentId);
  const targetSeconds = Number(request.targetSeconds);
  if (!expectedContentId || !Number.isFinite(targetSeconds) || targetSeconds < 0) {
    return { ok: false, code: 'INVALID_RENDERER_OPERATION' };
  }
  if (request.isLive === true) return { ok: false, code: 'LIVE_EDGE_UNSUPPORTED' };
  if (request.format != null && !hasNativePlaybackRenderer(request.format)) {
    return { ok: false, code: 'UNSUPPORTED_RENDERER_FORMAT' };
  }
  return {
    ok: true,
    operation: {
      expectedContentId,
      targetSeconds,
      autoplay: request.autoplay !== false,
      format: request.format ?? null,
      requireObserver: request.requireObserver !== false,
    },
  };
};

// Shader aliases must match useQueueController's map. Hoisted to module scope
// so identity is stable across renders (useEffect deps).
const SHADER_ALIASES = { dark: 'blackout', minimal: 'focused', regular: 'default', screensaver: 'focused' };
const PLAYBACK_START_QUEUE_OPS = ['play-now', 'play-next'];

// A held film that plays this many seconds forward on its own clears its hold;
// a larger jump between samples is a seek landing, not playback.
const HELD_PROGRESS_CLEAR_SEC = 3;
const HELD_PROGRESS_JUMP_SEC = 30;

const isShuffleParam = (v) => v === true || v === 1 || v === '1' || v === 'true';

/**
 * What a queue command plays. `clearRest` reads the content whole from /queue.
 * `containerAware` is a play-now whose sender left clearRest out (a device load:
 * HA, a Media cast, `/device/:id/load`): it plays as a cold screen would — a
 * container (more than one item) is queued whole, exactly as ScreenActionHandler
 * mounts a fresh Player with `queue:` — and a leaf still takes /play below and
 * replaces only the current item. Without this, a warm screen asked /play for ONE
 * pick of the container, and a surround-segments pick is a bare clip: no
 * `segment` window and no `surround` (2026-12-02, a whole concert with no frame).
 */
async function resolveQueueCommand(contentId, { clearRest, containerAware = false, shuffle = false, quality, signal }) {
  if (clearRest || containerAware) {
    try {
      const queue = await DaylightAPI(`api/v1/queue/${contentId}${shuffle ? '?shuffle=true' : ''}`, {}, 'GET', { signal });
      if (signal.aborted) return null;
      if (Array.isArray(queue?.items) && queue.items.length > (clearRest ? 0 : 1)) {
        const items = queue.items.map(item => item.format === 'audio' || item.mediaType === 'audio'
          ? item : withPlaybackQuality(item, quality));
        // startIndex: an ordered work (a book) keeps its order and starts there.
        return { queue: { items, audio: queue.audio || null, startIndex: queueStartIndex(queue, items.length) } };
      }
    } catch {
      // Leaf content may not expose a collection endpoint.
    }
  }
  if (signal.aborted) return null;
  const query = new URLSearchParams(quality).toString();
  const info = await DaylightAPI(`api/v1/play/${contentId}${query ? `?${query}` : ''}`, {}, 'GET', { signal });
  return { info };
}

const entryGuidCache = typeof WeakMap !== 'undefined' ? new WeakMap() : null;
const ensureEntryGuid = (source) => {
  if (!source) return null;
  if (source.guid) return source.guid;
  // Content-derived and deterministic: an equivalent-but-new source object must
  // NOT mint a new identity (that remounts the video — see 2026-08-16 storm).
  // Hashed, not raw, so the token keeps the opaque short shape that
  // plexClientSession and the logs expect.
  const contentKey = resolveSourceContentKey(source);
  // NOTE: this is the one caller of getLogWaitKey that MINTS AN IDENTITY rather
  // than labelling a log line. Its digest for a non-empty input must stay
  // byte-identical or every entry guid in the fleet moves. (The absence
  // sentinels added in 2026-08-16 Task 4.3 are unreachable here — `contentKey`
  // is truthy on this branch.)
  if (contentKey) return getLogWaitKey(contentKey);
  // Unidentifiable source: fall back to the old per-object random identity.
  if (typeof source !== 'object') return guid();  // primitives can't be WeakMap keys
  if (!entryGuidCache) return guid();
  if (entryGuidCache.has(source)) {
    return entryGuidCache.get(source);
  }
  const value = guid();
  entryGuidCache.set(source, value);
  return value;
};

const createDefaultMediaAccess = () => ({
  getMediaEl: null,
  hardReset: null,
  fetchVideoInfo: null,
  beginMountedPlaybackOperation: null,
  cancelMountedPlaybackOperation: null
});

const createDefaultPlaybackMetrics = () => ({
  seconds: 0,
  isPaused: false,
  isSeeking: false,
  pauseIntent: null,
  diagnostics: null,
  diagnosticsVersion: 0,
  stalled: false,
  stallState: null
});

/**
 * Main Player component
 * Handles both single media playback and queue/playlist management
 * Supports composite overlays (video with audio background)
 */
const Player = forwardRef(function Player(props, ref) {
  const noop = useMemo(() => () => {}, []);
  const ownRecoveryIdentityRef = useRef(null);
  if (!ownRecoveryIdentityRef.current && !props.recoveryIdentity) {
    ownRecoveryIdentityRef.current = createRecoveryIdentity({ ownerId: `player-owner:${guid()}` });
  }
  const recoveryIdentity = props.recoveryIdentity || ownRecoveryIdentityRef.current;
  const [, refreshRecoveryTarget] = useState(0);
  const recoveryLifecycleRef = useRef(null);
  const externalRecoveryIdentity = !!props.recoveryIdentity;
  const explicitRecoveryVisitRef = useRef(false);
  const beginRecoveryVisit = useCallback(() => {
    if (externalRecoveryIdentity) return;
    explicitRecoveryVisitRef.current = true;
    recoveryIdentity.beginVisit();
  }, [externalRecoveryIdentity, recoveryIdentity]);
  const acceptRecoveryIntent = useCallback(kind => {
    if (!externalRecoveryIdentity) recoveryIdentity.acceptUserIntent(kind);
  }, [externalRecoveryIdentity, recoveryIdentity]);
  useEffect(() => {
    const lifecycle = {};
    recoveryLifecycleRef.current = { identity: recoveryIdentity, lifecycle };
    let key = recoverySessionKey(recoveryIdentity.getTarget());
    const unsubscribe = recoveryIdentity.subscribe(target => {
      const next = recoverySessionKey(target);
      if (!externalRecoveryIdentity && next !== key) getRecoveryLedger().releaseSession(key);
      key = next;
      refreshRecoveryTarget(n => n + 1);
    });
    return () => {
      unsubscribe();
      if (!externalRecoveryIdentity) queueMicrotask(() => {
        // React effect replay retains the owner; actual unmount retires it.
        if (recoveryLifecycleRef.current?.identity !== recoveryIdentity || recoveryLifecycleRef.current?.lifecycle === lifecycle) { getRecoveryLedger().releaseSession(key); recoveryIdentity.dispose(); }
      });
    };
  }, [recoveryIdentity, externalRecoveryIdentity]);
  const issuedOwnerRevisionsRef = useRef({ playbackRevision: 0, queueRevision: 0 });
  const itemActionStopRevisionRef = useRef(0);
  const ownerStoppedRef = useRef(false);
  // Where a seek put a STOPPED item's playhead: Play's fresh visit starts there
  // (a Stop leaves the item in place at its start; a seek moves it).
  const stoppedSeekRef = useRef(null);
  const pendingQueueLookupsRef = useRef(new Map());
  const retireQueueLookups = useCallback((ops) => {
    const lookups = pendingQueueLookupsRef.current;
    for (const [controller, pendingOp] of lookups) {
      if (ops && !ops.includes(pendingOp)) continue;
      lookups.delete(controller);
      controller.abort();
    }
  }, []);
  const queueNavigationGestureRef = useRef({ key: null, at: 0, longPressHandled: false });
  const issueOwnerRevision = useCallback(({ playback = false, queue = false } = {}) => {
    if (playback) issuedOwnerRevisionsRef.current.playbackRevision += 1;
    if (queue) issuedOwnerRevisionsRef.current.queueRevision += 1;
  }, []);

  let {
    play,
    queue,
    clear = noop,
    playbackrate,
    playbackKeys,
    queueNavigationKeys,
    playerType,
    ignoreKeys,
    keyboardOverrides,
    resilience,
    mediaResilienceConfig,
    onResilienceState,
    mediaResilienceRef,
    maxVideoBitrate,
    maxResolution,
    transcode,
    adaptive,
    plexClientSession: externalPlexClientSession,
    onPlaybackCompleted,
    onError,
    // Opt-in resilience events for an owner that manages its own queue
    // (Media's PlayerBridge): 'resilience-held' for finite video,
    // 'resilience-exhausted' before an excluded terminal clear, and
    // 'source-wait' / 'source-wait-ended' for a refused file. Existing
    // onError owners never see these.
    onResilienceEvent,
    mediaLoadTimeoutMs,
    forceShader,
    // SurroundHost's override of the resolved `upscaleEffects` ('none' inside a
    // frame), above the item, play and queue, exactly as `forceShader` is.
    forceUpscaleEffects = null,
    advanceGate = null,
    initialRendererOperation = null,
    // An auxiliary Player (music behind a slideshow, RQ-PLAY-12) never takes
    // screen-level queue commands: those belong to the main playback owner.
    auxiliary = false,
    // Opt-in by the SCREEN-FRAMEWORK owner only (ScreenPlayer, MenuStack): hold
    // a refused video until healed instead of the ladder's skip. Fitness, piano
    // and school-lesson Players never pass it and keep the previous cap action.
    holdOnRefusal: holdOnRefusalProp = false,
  } = props || {};
  const holdRefusals = holdOnRefusalProp === true && !auxiliary && typeof onResilienceEvent !== 'function';

  const ownerInputsRef = useRef({ play, queue });
  if (ownerInputsRef.current.play !== play || ownerInputsRef.current.queue !== queue) {
    ownerInputsRef.current = { play, queue };
    ownerStoppedRef.current = false;
  }

  // Override playback rate if passed in via menu selection
  if (playbackrate && play) play['playbackRate'] = playbackrate;

  // Gate for activeSource transition: see comment near `activeSource` below.
  const [queueHasAdvanced, setQueueHasAdvanced] = useState(false);
  const pendingAdoptedConfigRef = useRef(null);
  const [adoptedConfigEpoch, setAdoptedConfigEpoch] = useState(0);

  const {
    classes,
    cycleThroughClasses,
    shader: queueShader,
    shaderUserCycled,
    setShader,
    isQueue,
    volume: queueVolume,
    queuePosition,
    playbackRate: queuePlaybackRate,
    playQueue,
    advance: rawAdvance,
    queueAudio,
    queueSessionId,
    queueSourceSignature,
    queueSnapshot,
    jumpTo: rawJumpTo,
    onDeck,
    onDeckFlashKey,
    pushOnDeck,
    flashOnDeck,
    playNow,
    replaceQueue,
    append,
    adoptQueueSnapshot,
    applyQueueSnapshot,
    setShaderUserCycled,
    isShuffle,
    repeatMode,
    setRepeatMode,
    setIsContinuous,
  } = useQueueController({
    play,
    queue,
    clear,
    shuffle: props?.shuffle,
    onError,
    queueFetchTimeoutMs: 10_000,
    onOwnerRevision: issueOwnerRevision,
  });

  useLayoutEffect(() => retireQueueLookups, [queueSourceSignature, recoveryIdentity, retireQueueLookups]);

  // A remote Shuffle on a running screen is a playback-order flag (applied as the queue's execution order by the
  // screen receiver), not a re-fetch of the queue: the queue controller's own `isShuffle` is a fetch-time input and
  // flipping it would reload the queue under the person watching. `null` = follow the controller.
  const [remoteShuffle, setRemoteShuffle] = useState(null);
  useEffect(() => { setRemoteShuffle(null); }, [isShuffle]);
  const shuffleOn = remoteShuffle ?? isShuffle;

  // Gated advance: marks the queue as advanced so activeSource starts following
  // playQueue[0] instead of the original `play` prop.
  //
  // `advanceGate` (set by SurroundHost): a framed clip shuts its change curtain
  // BEFORE the queue moves, so the new picture and chrome only ever appear
  // behind it. Read through a ref so the gate never changes advance's identity.
  const advanceGateRef = useRef(advanceGate);
  advanceGateRef.current = advanceGate;
  const advance = useCallback((...args) => {
    const run = () => {
      beginRecoveryVisit();
      setQueueHasAdvanced(true);
      return rawAdvance(...args);
    };
    const gate = advanceGateRef.current;
    if (typeof gate === 'function') { gate(run); return undefined; }
    return run();
  }, [rawAdvance, beginRecoveryVisit]);
  const { onDeck: onDeckCfg, adaptiveQuality } = usePlayerConfig();
  const ladderSeekRef = useRef(null);
  const ladderDeliveryRef = useRef(null);

  const hasNextQueueItem = useMemo(() => (
    isQueue
    && Array.isArray(playQueue)
    && playQueue.length > 1
  ), [isQueue, playQueue]);

  const isVisualSlideshowQueue = useMemo(() => (
    Array.isArray(playQueue) && playQueue.some((item) => (
      item?.slideshow || item?.titlecard || item?.format === 'image' || item?.mediaType === 'image'
    ))
  ), [playQueue]);
  const queuePreviousKey = queueNavigationKeys?.previous
    ?? (!ignoreKeys && isVisualSlideshowQueue ? 'ArrowLeft' : null);
  const queueNextKey = queueNavigationKeys?.next
    ?? (!ignoreKeys && isVisualSlideshowQueue ? 'ArrowRight' : null);
  const currentQueueItem = Array.isArray(playQueue) ? playQueue[0] : null;
  const currentQueueItemIsVideo = currentQueueItem?.mediaType === 'video'
    || ['video', 'hls_video', 'dash_video'].includes(currentQueueItem?.format);
  const hasExplicitQueueNavigation = Boolean(queueNavigationKeys);

  useEffect(() => {
    if (!queuePreviousKey && !queueNextKey) return undefined;

    const handleQueueNavigation = (event) => {
      if (event._menuNav || event.target?.closest?.('button, [role="dialog"]')) return;
      const target = event.target;
      if (target?.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target?.tagName || '')) return;

      const step = event.key === queueNextKey ? 1 : event.key === queuePreviousKey ? -1 : 0;
      if (!step) return;

      // Slideshow arrows normally change items immediately. While a video is
      // active, preserve a single press for the renderer's seek controls and
      // reserve double-press / long-press for changing the slideshow item.
      if (!hasExplicitQueueNavigation && currentQueueItemIsVideo) {
        const gesture = queueNavigationGestureRef.current;
        const now = Date.now();
        if (event.repeat) {
          if (gesture.longPressHandled) return;
          gesture.longPressHandled = true;
        } else if (gesture.key !== event.key || now - gesture.at > 450) {
          queueNavigationGestureRef.current = { key: event.key, at: now, longPressHandled: false };
          return;
        } else {
          queueNavigationGestureRef.current = { key: null, at: 0, longPressHandled: false };
        }
      }

      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation?.();
      ownerStoppedRef.current = false;
      playbackLog('queue-keyboard-navigation', {
        key: event.key,
        direction: step > 0 ? 'next' : 'previous',
        auxiliary,
      }, { level: 'info' });
      advance(step);
    };

    const handleQueueNavigationKeyUp = (event) => {
      if (event.key === queuePreviousKey || event.key === queueNextKey) {
        queueNavigationGestureRef.current.longPressHandled = false;
      }
    };

    // Capture the arrows before a video renderer can interpret left/right as seek.
    window.addEventListener('keydown', handleQueueNavigation, true);
    window.addEventListener('keyup', handleQueueNavigationKeyUp, true);
    return () => {
      window.removeEventListener('keydown', handleQueueNavigation, true);
      window.removeEventListener('keyup', handleQueueNavigationKeyUp, true);
    };
  }, [advance, auxiliary, currentQueueItemIsVideo, hasExplicitQueueNavigation,
    queueNextKey, queuePreviousKey]);

  // Single-play inputs (`play: {contentId: ...}`) hand SinglePlayer the input
  // object so it can render immediately while useQueueController fetches the
  // queue in parallel. Switching activeSource to playQueue[0] the moment the
  // queue resolves would force a redundant remount + re-fetch of the same
  // first item. Defer the switch until the user actually advances.
  const inputIsExplicitQueue = !!queue
    || (play && (play.playlist || play.queue))
    || Array.isArray(play);

  // A single direct `play` renders immediately, before its asynchronous queue
  // read resolves. It is still a real playback owner: admit it through the
  // same queue mutation used by an in-session play-now so screen session
  // publishers have an item and a revision to report while native media starts.
  // Keep rendering the direct input below; admission must not remount embeds
  // or replace their transport/metadata with a provisional queue entry.
  const directOwnerAdmissionRef = useRef(null);
  const directContentId = !inputIsExplicitQueue && play && !Array.isArray(play)
    ? (play.contentId || resolveContentId(play))
    : null;
  useEffect(() => {
    if (!directContentId) {
      directOwnerAdmissionRef.current = null;
      return;
    }
    const contentId = String(directContentId);
    if (directOwnerAdmissionRef.current === contentId) return;
    directOwnerAdmissionRef.current = contentId;
    playNow({ ...play, contentId });
  }, [directContentId, play, playNow]);

  const activeSource = useMemo(() => {
    const playQueueHead = Array.isArray(playQueue) && playQueue.length > 0 ? playQueue[0] : null;
    if (playQueueHead?.mediaType === 'trigger/side-effect') return null;

    if (inputIsExplicitQueue) {
      return playQueueHead;
    }
    if (queueHasAdvanced) {
      // Once the queue owner takes over, an empty queue is authoritative.
      // Falling back to the original direct-play prop resurrects removed media.
      return playQueueHead;
    }
    if (play && !Array.isArray(play)) {
      // A single `play` that resolved to a queue of clips (a saved query of
      // windows, e.g. a session item `query:<name>`) plays the clip: `/play`
      // on the query id resolves to a whole item and cannot carry the window.
      if (playQueueHead?.segment != null && playQueueHead.contentId !== play.contentId) return playQueueHead;
      return play;
    }
    return null;
  }, [inputIsExplicitQueue, queueHasAdvanced, playQueue, play]);

  // Reset the advance gate when a new queue is loaded (different contentRef).
  useEffect(() => {
    setQueueHasAdvanced(false);
  }, [queueSessionId]);

  // Auto-dismiss if no playable source materializes within 30s
  // Catches garbage queues, failed resolutions, and missing content
  useEffect(() => {
    if (activeSource || queueSnapshot.items.length > 0) return;
    const timeout = setTimeout(() => {
      playbackLog('player-no-source-timeout', {
        reason: 'no-playable-source-within-30s',
        isQueue,
        queueLength: playQueue?.length ?? 0,
        hasPlay: !!play,
      }, { level: 'error' });
      clear?.();
    }, 30000);
    return () => clearTimeout(timeout);
  }, [activeSource, isQueue, playQueue, play, clear, queueSnapshot.items.length]);

  const currentMediaGuid = useMemo(() => {
    if (!activeSource) return null;
    if (activeSource.guid) return activeSource.guid;
    return ensureEntryGuid(activeSource);
  }, [activeSource]);

  const singlePlayerProps = useMemo(() => {
    if (!activeSource) return null;
    const cloned = { ...activeSource };
    if (!cloned.guid && currentMediaGuid) {
      cloned.guid = currentMediaGuid;
    }

    // Ensure plex ID is a string (fix prop type error)
    if (cloned.plex != null) {
      cloned.plex = String(cloned.plex);
    }

    if (cloned.qualityOverrides) {
      // This owner visit explicitly replaced its quality policy. Never revive launch caps.
      Object.assign(cloned, withPlaybackQuality(cloned, cloned.qualityOverrides));
    }
    const rootPlay = (play && typeof play === 'object' && !Array.isArray(play)) ? play : null;
    const rootQueue = (queue && typeof queue === 'object' && !Array.isArray(queue)) ? queue : null;
    const resolvedMaxVideoBitrate =
      cloned.maxVideoBitrate
      ?? (cloned.qualityOverrides ? null : maxVideoBitrate)
      ?? (cloned.qualityOverrides ? null : rootPlay?.maxVideoBitrate)
      ?? (cloned.qualityOverrides ? null : rootQueue?.maxVideoBitrate)
      ?? null;
    if (resolvedMaxVideoBitrate != null && cloned.maxVideoBitrate == null) {
      cloned.maxVideoBitrate = resolvedMaxVideoBitrate;
    }

    const resolvedMaxResolution =
      cloned.maxResolution
      ?? (cloned.qualityOverrides ? null : maxResolution)
      ?? (cloned.qualityOverrides ? null : rootPlay?.maxResolution)
      ?? (cloned.qualityOverrides ? null : rootQueue?.maxResolution)
      ?? null;
    if (resolvedMaxResolution != null && cloned.maxResolution == null) {
      cloned.maxResolution = resolvedMaxResolution;
    }
    for (const [key, rootValue] of Object.entries({ transcode, adaptive })) {
      const value = cloned.qualityOverrides ? cloned[key] : cloned[key] ?? rootValue ?? rootPlay?.[key] ?? rootQueue?.[key];
      if (value != null) cloned[key] = value;
    }

    // Resolve upscaleEffects from item, play, or queue level
    const resolvedUpscaleEffects =
      cloned.upscaleEffects
      ?? rootPlay?.upscaleEffects
      ?? rootQueue?.upscaleEffects
      ?? 'auto';
    cloned.upscaleEffects = resolvedUpscaleEffects;

    return cloned;
  }, [activeSource, currentMediaGuid, play, queue, maxVideoBitrate, maxResolution, transcode, adaptive]);

  const requestedRendererContentId = singlePlayerProps?.contentId != null
    ? String(singlePlayerProps.contentId)
    : resolveContentId(singlePlayerProps);

  // The renderer's resolved meta (the /play answer) belongs to ONE item. It is
  // held with the item it was resolved for and read only while that item is
  // current: the reset effect below clears it after commit, but the first render
  // of a new item runs before that, and anything it seeds from the meta then is
  // the outgoing item's. On 2026-11-28 that seeded the new item's seek intent
  // with the previous film's resume (257 s), so a film starting from the top
  // was taken for a resume and its intro (the provenance scene) never showed.
  const resolvedMetaOwner = `${currentMediaGuid ?? ''}|${requestedRendererContentId ?? ''}`;
  const [resolvedMetaState, setResolvedMetaState] = useState(null);
  const resolvedMeta = resolvedMetaState && resolvedMetaState.owner === resolvedMetaOwner
    ? resolvedMetaState.meta : null;
  const resolvedMetaOwnerRef = useRef(resolvedMetaOwner);
  resolvedMetaOwnerRef.current = resolvedMetaOwner;
  const setResolvedMeta = useCallback((meta) => {
    setResolvedMetaState(meta ? { owner: resolvedMetaOwnerRef.current, meta } : null);
  }, []);
  const [mediaAccess, setMediaAccess] = useState(() => createDefaultMediaAccess());
  const [playbackMetrics, setPlaybackMetrics] = useState(() => createDefaultPlaybackMetrics());
  const [remountState, setRemountState] = useState(() => ({
    guid: currentMediaGuid || null,
    nonce: 0,
    context: initialRendererOperation ? {
      reason: 'authoritative-owner-operation',
      source: initialRendererOperation.source ?? 'owner',
      remountClass: 'owner-operation',
      bypassRecoveryStormGuard: false,
      expectedGuid: currentMediaGuid || null,
      rendererOperation: Object.freeze({
        operationId: initialRendererOperation.operationId,
        expectedContentId: String(initialRendererOperation.expectedContentId),
        targetSeconds: initialRendererOperation.targetSeconds,
        autoplay: initialRendererOperation.autoplay !== false,
      }),
      wasPaused: initialRendererOperation.autoplay === false,
    } : null,
  }));
  const resilienceBridgeRef = useRef(null);
  const remountInfoRef = useRef(remountState);
  const remountTimerRef = useRef(null);
  // What the armed timer is FOR. Held beside remountTimerRef (never without it)
  // so `player-remount-cancelled` can be joined to the `player-remount-scheduled`
  // line it cancelled, and so the cancel branch can tell a user-initiated retry
  // from an automatic recovery attempt.
  const pendingRemountRef = useRef(null);
  const completedMediaKeyRef = useRef(null);
  const completionEvidenceRef = useRef(null);
  const repeatRestartGateRef = useRef(null);
  const ownedNativeNodeRef = useRef(null);
  const retiredNativeNodesRef = useRef(new WeakSet());
  const nativeRegistrationEpochRef = useRef(0);
  const [nativeRegistrationEpoch, setNativeRegistrationEpoch] = useState(0);
  const mountedMediaGenerationRef = useRef(0);
  // Provenance is written only by an accepted actual node/content
  // registration. Logical adoption/restart revisions must never be sampled
  // later and retroactively attached to an unchanged native decoder.
  const mountedMediaRegistrationRef = useRef(null);
  const mountedOperationObserversRef = useRef(new Map());
  const mountedOperationObserverSequenceRef = useRef(0);
  const rendererOperationSequenceRef = useRef(0);
  const pendingRendererOperationRef = useRef(initialRendererOperation ? {
    operationId: initialRendererOperation.operationId,
    expectedContentId: String(initialRendererOperation.expectedContentId),
    targetSeconds: initialRendererOperation.targetSeconds,
    autoplay: initialRendererOperation.autoplay !== false,
    format: initialRendererOperation.format ?? null,
    requiredObserverIds: [],
    requireObserver: true,
    baselineNode: null,
    baselineGeneration: 0,
    cancelled: false,
    started: false,
    rendererToken: null,
  } : null);
  const recordNativeNodeOwnership = useCallback((node, registrationToken) => {
    if (!node || typeof node !== 'object' || ownedNativeNodeRef.current === node) return true;
    if (retiredNativeNodesRef.current.has(node)) return false;
    if (ownedNativeNodeRef.current) retiredNativeNodesRef.current.add(ownedNativeNodeRef.current);
    ownedNativeNodeRef.current = node;
    if (node.nodeType === 1) {
      const epoch = ++nativeRegistrationEpochRef.current;
      // The callback admitting this node remains authorized for it. Earlier
      // callbacks are revoked synchronously, before React refreshes props.
      if (registrationToken) registrationToken.epoch = epoch;
      setNativeRegistrationEpoch(epoch);
    }
    // Synthetic slideshow accessors are recreated on bridge changes; they
    // are not native-node generations and must not drive callback refreshes.
    // Recovery/remount replacement is an owner action boundary. Native events
    // remain observation-only and never mint provenance.
    issueOwnerRevision({ playback: true });
    return true;
  }, [issueOwnerRevision]);

  useEffect(() => {
    remountInfoRef.current = remountState;
  }, [remountState]);

  // Fire-time view of playbackMetrics, mirroring remountInfoRef above.
  //
  // The remount backoff runs up to REMOUNT_BACKOFF_MAX_MS (45s), and a setTimeout closes
  // over whatever `forceSinglePlayerRemount` identity existed when it was SCHEDULED — so
  // the pause state it carried into `wasPaused` was up to 45s stale. Both directions are
  // live regressions on remote-only surfaces (living-room TV, karaoke): a stale `false`
  // makes the rebuilt element autoplay over a pause the viewer deliberately made during
  // the backoff, and a stale `true` rebuilds with autoplay off after the viewer pressed
  // play, completing "recovery" into a frozen, silently-paused player. Reading through a
  // ref makes the value current at FIRE time regardless of when the timer was armed.
  const playbackMetricsRef = useRef(playbackMetrics);
  useEffect(() => {
    playbackMetricsRef.current = playbackMetrics;
  }, [playbackMetrics]);

  const clearRemountTimer = useCallback(() => {
    if (remountTimerRef.current) {
      clearTimeout(remountTimerRef.current);
      remountTimerRef.current = null;
    }
    pendingRemountRef.current = null;
  }, []);

  const cancelPendingRendererOperation = useCallback((reason = 'superseded') => {
    const pending = pendingRendererOperationRef.current;
    if (!pending) return;
    pending.cancelled = true;
    pendingRendererOperationRef.current = null;
    try {
      mediaAccessRef.current?.cancelMountedPlaybackOperation?.(pending.rendererToken ?? null, reason);
    } catch { /* renderer cancellation is best-effort */ }
  }, []);

  // The operation whose wait was last logged: a refusal is logged once per
  // operation, not on every registration that retries it. Reasons:
  // no-observer (one is required, none named), observer-gone (a named id is
  // no longer subscribed), observer-not-ready (subscribed, has not acked).
  const loggedWaitingOperationRef = useRef(null);
  const logOperationWaiting = useCallback((pending, reason) => {
    if (loggedWaitingOperationRef.current === pending.operationId) return;
    loggedWaitingOperationRef.current = pending.operationId;
    playbackLog('renderer-operation-waiting', {
      reason, operationId: pending.operationId, source: pending.source ?? null,
    }, { level: 'warn' });
  }, []);

  const tryStartMountedRendererOperation = useCallback(() => {
    const pending = pendingRendererOperationRef.current;
    const registration = mountedMediaRegistrationRef.current;
    const access = mediaAccessRef.current;
    if (!pending || pending.cancelled || pending.started || !registration) return false;
    if ((pending.baselineNode && registration.node === pending.baselineNode)
      || registration.resolvedGeneration <= pending.baselineGeneration
      || registration.resolvedContentId !== pending.expectedContentId
      || registration.rendererToken?.operationId !== pending.operationId
      || registration.rendererToken?.node !== registration.node
      || registration.rendererToken?.resolvedContentId !== registration.resolvedContentId
      || !Object.isFrozen(registration.rendererToken)) return false;
    if (typeof access?.beginMountedPlaybackOperation !== 'function'
      || access.getMediaEl?.() !== registration.node) return false;
    if (pending.requireObserver && pending.requiredObserverIds.length === 0) {
      logOperationWaiting(pending, 'no-observer');
      return false;
    }

    const binding = Object.freeze({
      operationId: pending.operationId,
      targetSeconds: pending.targetSeconds,
      node: registration.node,
      resolvedGeneration: registration.resolvedGeneration,
      rendererToken: registration.rendererToken,
    });
    for (const observerId of pending.requiredObserverIds) {
      const observer = mountedOperationObserversRef.current.get(observerId);
      // The id is no longer subscribed: the observer went away.
      if (typeof observer !== 'function') { logOperationWaiting(pending, 'observer-gone'); return false; }
      let ack = null;
      try { ack = observer(binding); } catch { logOperationWaiting(pending, 'observer-not-ready'); return false; }
      if (!ack || ack.ready !== true
        || ack.operationId !== binding.operationId
        || ack.node !== binding.node
        || ack.resolvedGeneration !== binding.resolvedGeneration
        || ack.rendererToken !== binding.rendererToken) {
        logOperationWaiting(pending, 'observer-not-ready');
        return false;
      }
    }

    registration.operationProof = pending.requiredObserverIds.length > 0;

    pending.started = true;
    pending.rendererToken = registration.rendererToken;
    // Close the waiting line: an operation logged as waiting says when it started.
    if (loggedWaitingOperationRef.current === pending.operationId) {
      playbackLog('renderer-operation-started', { operationId: pending.operationId, waited: true }, { level: 'info' });
    }
    try {
      const result = access.beginMountedPlaybackOperation(registration.rendererToken);
      if (result && typeof result.catch === 'function') {
        result.catch((error) => {
          playbackLog('renderer-operation-failed', {
            operationId: pending.operationId,
            error: error?.message ?? String(error),
          }, { level: 'warn' });
        });
      }
    } catch (error) {
      playbackLog('renderer-operation-failed', {
        operationId: pending.operationId,
        error: error?.message ?? String(error),
      }, { level: 'warn' });
      return false;
    }
    return true;
  }, [logOperationWaiting]);

  const computeRemountDelayMs = useCallback((attempt = 1) => {
    const normalizedAttempt = Math.max(1, attempt);
    if (normalizedAttempt <= 1) return 0;
    const exponent = Math.max(0, normalizedAttempt - 2);
    const delay = REMOUNT_BACKOFF_BASE_MS * (REMOUNT_BACKOFF_FACTOR ** exponent);
    return Math.min(Math.round(delay), REMOUNT_BACKOFF_MAX_MS);
  }, []);

  useEffect(() => {
    setResolvedMeta(null);
    // Keep the ref in lockstep with the state — handleResilienceReload reads
    // mediaAccessRef.current, and a stale hardReset on a dead renderer would
    // short-circuit the remount and burn recovery attempts.
    mediaAccessRef.current = createDefaultMediaAccess();
    setMediaAccess(mediaAccessRef.current);
    setPlaybackMetrics(createDefaultPlaybackMetrics());
    const pending = pendingRendererOperationRef.current;
    const pendingMatchesRequested = requestedRendererContentId != null
      && pending?.expectedContentId === requestedRendererContentId;
    const preservePendingOperation = pending && pendingMatchesRequested;
    if (pending && !preservePendingOperation) cancelPendingRendererOperation('content-changed');
    setRemountState((prev) => {
      if (prev.guid === currentMediaGuid) return prev;
      if (prev.context?.remountClass === 'owner-operation'
        && preservePendingOperation) {
        const next = {
          ...prev,
          guid: currentMediaGuid || null,
          context: { ...prev.context, expectedGuid: currentMediaGuid || null },
        };
        remountInfoRef.current = next;
        return next;
      }
      if (prev.context?.remountClass === 'owner-operation') {
        const next = { guid: currentMediaGuid || null, nonce: prev.nonce, context: null };
        remountInfoRef.current = next;
        return next;
      }
      return { guid: currentMediaGuid || null, nonce: 0, context: null };
    });
    clearRemountTimer();
  }, [currentMediaGuid, requestedRendererContentId, cancelPendingRendererOperation, clearRemountTimer]);

  const effectiveMeta = resolvedMeta || singlePlayerProps || null;
  const plexId = queue?.plex || play?.plex || effectiveMeta?.plex || effectiveMeta?.assetId || null;

  // Live now-playing mirror for external session bridges (screen-framework
  // fleet state). Ref-only render mirror (same pattern as
  // sessionPlaybackRateRef): read via the imperative handle's getNowPlaying,
  // never from a closure, so it stays fresh without dep churn.
  const nowPlayingRef = useRef(null);
  nowPlayingRef.current = {
    item: effectiveMeta,
    isQueue,
    queuePosition: Number.isInteger(queuePosition) ? queuePosition : null,
    queueLength: isQueue ? (playQueue?.length ?? 0) : (effectiveMeta ? 1 : 0),
  };

  const mediaIdentity = useMemo(
    () => resolveMediaIdentity(effectiveMeta) || resolveMediaIdentity(singlePlayerProps) || resolveMediaIdentity(play) || resolveMediaIdentity(queue),
    [effectiveMeta, singlePlayerProps, play, queue]
  );

  // One id per mounted Player, minted once and never recomputed.
  //
  // Media identity is derived from CONTENT since 2026-08-16, which is what keeps
  // singlePlayerKey stable when a caller re-creates an equivalent `play` literal.
  // The cost is that two Players showing the same content now compute the same
  // identity, and two Players CAN be mounted at once: a menu selection mounts one
  // on the nav stack (MenuWidget is a layout widget, so it renders inside the
  // overlay provider's children) while a media:play action mounts a second in the
  // fullscreen slot, whose dismissOverlay clears only the overlay slot. Sharing the
  // ITEM session key below would mean one Player consuming the other's resume seek and
  // either one's unmount wiping the survivor's recovery-attempt budget. (The prefs key
  // is deliberately NOT per-instance — see the note on it.)
  //
  // A ref is the right home for this: a remount happens BELOW this component (React
  // rebuilds SinglePlayer when singlePlayerKey changes), so the id — and with it the
  // renderer-independent owner identity survives every decoder remount.
  const playerInstanceIdRef = useRef(null);
  if (!playerInstanceIdRef.current) playerInstanceIdRef.current = guid();
  const playerInstanceId = playerInstanceIdRef.current;

  // Two sessions: preferences (volume/rate) live at queue scope so they survive
  // item swaps; seek intent lives at item scope so resume-position never crosses items.
  //
  // Only ONE of them carries the instance id, and which one is not arbitrary. Both
  // hazards in the note above are item-scoped: the resume seek is `targetTimeSeconds`
  // on `itemSessionKey`, and the recovery-attempt budget is the ledger keyed on
  // `resilienceSessionKey`, which is `itemSessionKey`. So `itemSessionKey` is the key
  // that has to be per-instance.
  //
  // `prefsSessionKey` carries only volume (and rate, when there's no collection to
  // scope it to), which is a user preference that is SUPPOSED to be shared — leave a
  // lecture and come back inside the same page session and the volume you chose is
  // still there. There is no wipe hazard on this key either: usePlaybackSession has
  // no delete path, so an unmount takes nothing with it. Adding the instance id here
  // would mint a fresh entry per mount and drop every override back to the default.
  const prefsSessionKey = useMemo(() => {
    if (queueSessionId && isQueue) {
      return `player-session:queue:${queueSessionId}`;
    }
    const identifier = currentMediaGuid ?? mediaIdentity;
    return identifier
      ? `player-session:${identifier}`
      : 'player-session:idle';
  }, [queueSessionId, isQueue, currentMediaGuid, mediaIdentity]);

  const recoveryContentKey = activeSource?.contentId || activeSource?.plex || activeSource?.assetId || currentMediaGuid;
  const recoveryContentRef = useRef(recoveryContentKey);
  if (explicitRecoveryVisitRef.current) {
    recoveryContentRef.current = recoveryContentKey;
    explicitRecoveryVisitRef.current = false;
  } else if (!externalRecoveryIdentity && recoveryContentRef.current !== recoveryContentKey) {
    recoveryContentRef.current = recoveryContentKey;
    const oldKey = recoverySessionKey(recoveryIdentity.getTarget());
    recoveryIdentity.beginVisit();
    getRecoveryLedger().releaseSession(oldKey);
  }
  const itemSessionKey = recoverySessionKey(recoveryIdentity.getTarget());

  // Rate persists per show/album/artist (in-memory, per session). Falls back to the
  // prefs (queue/item) scope when there's no collection metadata.
  const rateSessionKey = useMemo(() => {
    const collection = resolveCollectionKey(effectiveMeta);
    return collection ? `player-rate:${collection}` : prefsSessionKey;
  }, [effectiveMeta, prefsSessionKey]);

  // A surgical review seek (?goto/?cue) suppresses the saved resume position (Plex
  // viewOffset in meta.seconds) so the review target is authoritative — otherwise the
  // resilience layer reasserts resume after VideoPlayer re-mints at the target.
  // An explicit `seconds` on the ROOT play prop is authoritative and overrides the
  // Plex-viewOffset resume that arrives later in resolvedMeta.seconds — so a caller
  // (e.g. karaoke / play-along) can pass `play={{ seconds: 0 }}` to ALWAYS start
  // fresh. Falls back to effectiveMeta.seconds (normal resume) when the play prop
  // carries no explicit start, so lecture resume is unchanged.
  const rootPlayObj = (play && typeof play === 'object' && !Array.isArray(play)) ? play : null;
  const explicitStartSource = (rootPlayObj && Object.prototype.hasOwnProperty.call(rootPlayObj, 'seconds'))
    ? rootPlayObj
    : effectiveMeta;
  const explicitStartProvided = !REVIEW_ACTIVE
    && explicitStartSource && Object.prototype.hasOwnProperty.call(explicitStartSource, 'seconds');
  const explicitStartSeconds = explicitStartProvided
    ? Math.max(0, Number(explicitStartSource.seconds) || 0)
    : null;

  const {
    volume: sessionVolume,
    setVolume: setSessionVolume
  } = usePlaybackSession({ sessionKey: prefsSessionKey });

  // Rate lives on its own collection-scoped session so it persists across show/album/
  // artist advances without changing how volume is scoped.
  const {
    playbackRate: sessionPlaybackRate,
    setPlaybackRate: setSessionPlaybackRate
  } = usePlaybackSession({ sessionKey: rateSessionKey });

  const setOwnerVolume = useCallback((value) => {
    issueOwnerRevision({ queue: true });
    setSessionVolume(value);
  }, [issueOwnerRevision, setSessionVolume]);
  const setOwnerPlaybackRate = useCallback((value) => {
    issueOwnerRevision({ queue: true });
    setSessionPlaybackRate(value);
  }, [issueOwnerRevision, setSessionPlaybackRate]);

  // Adoption can change the queue/item session keys in the same render. Apply
  // its preferences after those authoritative keys resolve; writing through
  // the pre-adoption setters would update only the retired idle/source key.
  useEffect(() => {
    const pending = pendingAdoptedConfigRef.current;
    if (!pending || currentMediaGuid !== pending.queueItemId) return;
    pendingAdoptedConfigRef.current = null;
    setSessionVolume(pending.config.volume / 100);
    setSessionPlaybackRate(pending.config.playbackRate);
  }, [adoptedConfigEpoch, currentMediaGuid, prefsSessionKey, rateSessionKey, setSessionVolume, setSessionPlaybackRate]);

  // The rate button (ScreenActionHandler) dispatches `player:cycle-playback-rate`
  // rather than poking the DOM — DOM pokes can't reach the dash-video shadow <video>
  // and get re-asserted by the controlled rate. Cycle the session rate here; the
  // controlled apply (useCommonMediaController) handles the shadow element.
  const sessionPlaybackRateRef = useRef(sessionPlaybackRate);
  sessionPlaybackRateRef.current = sessionPlaybackRate;
  useEffect(() => {
    const onCycle = () => setOwnerPlaybackRate(nextPlaybackRate(sessionPlaybackRateRef.current));
    window.addEventListener('player:cycle-playback-rate', onCycle);
    return () => window.removeEventListener('player:cycle-playback-rate', onCycle);
  }, [setOwnerPlaybackRate]);

  const {
    targetTimeSeconds,
    setTargetTimeSeconds,
    consumeTargetTimeSeconds
  } = usePlaybackSession({ sessionKey: itemSessionKey, defaults: { targetTimeSeconds: explicitStartSeconds } });

  const handleResolvedMeta = useCallback((meta) => {
    if (!meta) {
      return;
    }
    setResolvedMeta(singlePlayerProps?.qualityOverrides
      ? withPlaybackQuality(meta, singlePlayerProps.qualityOverrides) : meta);
  }, [singlePlayerProps?.qualityOverrides, setResolvedMeta]);

  // --- Subtitles and audio language (RQ-STEER-14) ---------------------------
  // Opt-in: everything below is inert unless an owner claims this Player
  // (lib/trackPolicy.js). With no owner the resolver returns the item as is.
  const appliedTracksRef = useRef(null); // { contentId, applied }
  // What a person chose on THIS item, by stream id: { contentId, selection,
  // burnSubtitle? }. The next resolve of that item uses it as is — the
  // remembered preference only matches by language and name, and two tracks
  // can share both (plex:655577: "English" PGS 1444227 and "English" SRT
  // 1444228 — the SRT was chosen, the PGS was minted and burned).
  const explicitTracksRef = useRef(null);
  // A TEXT subtitle the Player draws itself (components/SubtitleOverlay.jsx):
  // { contentId, streamId, url, label, language, codec }.
  const [sidecarSubtitle, setSidecarSubtitle] = useState(null);
  const sidecarSubtitleRef = useRef(null);
  sidecarSubtitleRef.current = sidecarSubtitle;
  const sidecarFallbackRef = useRef(new Set()); // contentId:streamId already burned after a failed sidecar
  const resolvedMetaRef = useRef(null);
  resolvedMetaRef.current = resolvedMeta;
  const resolveTracks = useCallback((info) => {
    const owner = getTrackOwner(playerInstanceId);
    if (!owner || !info) return info;
    const contentId = info.id ?? info.contentId ?? null;
    const pinned = explicitTracksRef.current;
    if (pinned && pinned.contentId !== contentId) explicitTracksRef.current = null;
    const explicit = pinned?.contentId === contentId ? pinned : null;
    const out = applyRememberedTracks(info, (key) => owner.getPreference?.(key) ?? null, {
      explicit: explicit?.selection ?? null, burnSubtitle: explicit?.burnSubtitle === true,
    });
    appliedTracksRef.current = { contentId, applied: out.applied };
    setSidecarSubtitle(out.sidecar ?? null);
    if (out.applied) playbackLog('tracks.remembered-applied', { contentId: info.id ?? null, explicit: !!explicit, ...out.applied }, { level: 'info' });
    if (out.sidecar) playbackLog('subtitles.sidecar-chosen', { contentId, streamId: out.sidecar.streamId, codec: out.sidecar.codec, explicit: !!explicit, on: 'resolve' }, { level: 'info' });
    return out.info;
  }, [playerInstanceId]);
  const currentTrackState = useCallback(() => {
    if (!resolvedMeta) return { state: null, engine: null };
    const contentId = resolvedMeta.id ?? resolvedMeta.contentId ?? null;
    const applied = appliedTracksRef.current?.contentId === contentId ? appliedTracksRef.current.applied : null;
    let engine = null;
    try { engine = trackEngineFor(mediaAccessRef.current?.getTrackEngine?.() ?? null); } catch { engine = null; }
    return { state: trackStateFor(resolvedMeta, { applied, engine, sidecar: sidecarSubtitle }), engine };
  }, [resolvedMeta, sidecarSubtitle]);
  const lastPublishedTracksRef = useRef(null);
  useEffect(() => {
    // The owner may bind this Player after it mounts (the screen registers its
    // playback owner later), so ownership is asked on every publish.
    const publish = () => {
      const owner = getTrackOwner(playerInstanceId);
      if (!owner || typeof owner.onTracks !== 'function') return;
      const { state } = currentTrackState();
      const serialized = JSON.stringify(state);
      if (serialized === lastPublishedTracksRef.current) return;
      lastPublishedTracksRef.current = serialized;
      try { owner.onTracks(state, { instanceId: playerInstanceId }); } catch { /* owner's problem */ }
    };
    // Engine tracks appear once a manifest is parsed; Plex tracks are known
    // up front. A slow poll covers both — and runs only while some owner is
    // registered on the page, so an unclaimed Player does no track work.
    let timer = null;
    const sync = () => {
      if (hasTrackOwners() && !timer) { publish(); timer = setInterval(publish, 2000); }
      else if (!hasTrackOwners() && timer) { clearInterval(timer); timer = null; }
    };
    sync();
    const unsubscribe = subscribeTrackOwners(sync);
    return () => { unsubscribe(); if (timer) clearInterval(timer); };
  }, [playerInstanceId, currentTrackState]);

  const handleDeliveryObservation = useCallback((observation) => {
    if (!observation || !sameRecoveryTarget(observation.target, recoveryIdentity.getTarget())) return;
    getLogger().sampled('playback.delivery-observation', deliveryObservationSummary(observation),
      { maxPerMinute: 12, aggregate: true });
    // The quality ladder reads fragment timing to tell encoder from link.
    ladderDeliveryRef.current?.(observation);
    props.onDeliveryObservation?.(observation);
  }, [recoveryIdentity, props.onDeliveryObservation]);

  const handlePlaybackMetrics = useCallback((metrics = {}) => {
    const metricSeconds = Number(metrics.seconds);
    const repeatGate = repeatRestartGateRef.current;
    if (repeatGate && Number.isFinite(metricSeconds)) {
      if (metricSeconds <= 0.25
        || (Number.isFinite(repeatGate.priorSeconds) && metricSeconds < repeatGate.priorSeconds - 0.5)) {
        repeatGate.sawReset = true;
      }
      if (repeatGate.sawReset && metricSeconds > 0.25) {
        if (completedMediaKeyRef.current === repeatGate.mediaKey) completedMediaKeyRef.current = null;
        repeatRestartGateRef.current = null;
      }
    }
    setPlaybackMetrics((prev) => {
      const nextPauseIntent = Object.prototype.hasOwnProperty.call(metrics, 'pauseIntent')
        ? (metrics.pauseIntent === 'user' || metrics.pauseIntent === 'system' || metrics.pauseIntent === null
          ? metrics.pauseIntent
          : prev.pauseIntent)
        : prev.pauseIntent;
      const diagnosticsProvided = Object.prototype.hasOwnProperty.call(metrics, 'diagnostics');
      const nextDiagnostics = diagnosticsProvided ? (metrics.diagnostics || null) : prev.diagnostics;
      const nextDiagnosticsVersion = Number.isFinite(metrics.diagnosticsVersion)
        ? metrics.diagnosticsVersion
        : (diagnosticsProvided && nextDiagnostics !== prev.diagnostics
          ? prev.diagnosticsVersion + 1
          : prev.diagnosticsVersion);
      const next = {
        seconds: Number.isFinite(metrics.seconds) ? metrics.seconds : prev.seconds,
        isPaused: typeof metrics.isPaused === 'boolean' ? metrics.isPaused : prev.isPaused,
        isSeeking: typeof metrics.isSeeking === 'boolean' ? metrics.isSeeking : prev.isSeeking,
        pauseIntent: nextPauseIntent,
        diagnostics: nextDiagnostics,
        diagnosticsVersion: nextDiagnosticsVersion,
        stalled: typeof metrics.stalled === 'boolean' ? metrics.stalled : prev.stalled,
        stallState: metrics.stallState !== undefined ? metrics.stallState : prev.stallState
      };
      // Test hook for contract tests
      if (typeof window !== 'undefined' && window.__TEST_CAPTURE_METRICS__) {
        window.__TEST_LAST_METRICS__ = next;
      }
      if (
        prev.seconds === next.seconds
        && prev.isPaused === next.isPaused
        && prev.isSeeking === next.isSeeking
        && prev.pauseIntent === next.pauseIntent
        && prev.diagnostics === next.diagnostics
        && prev.diagnosticsVersion === next.diagnosticsVersion
        && prev.stalled === next.stalled
        && prev.stallState === next.stallState
      ) {
        return prev;
      }
      return next;
    });
  }, []);

  const handleRegisterMediaAccess = useCallback((access = {}, registrationToken) => {
    const newMediaAccess = {
      getMediaEl: typeof access.getMediaEl === 'function' ? access.getMediaEl : null,
      hardReset: typeof access.hardReset === 'function' ? access.hardReset : null,
      fetchVideoInfo: typeof access.fetchVideoInfo === 'function' ? access.fetchVideoInfo : null,
      autoplayBlocked: !!access.autoplayBlocked,
      onAutoplayResolved: typeof access.onAutoplayResolved === 'function' ? access.onAutoplayResolved : null,
      beginMountedPlaybackOperation: typeof access.beginMountedPlaybackOperation === 'function'
        ? access.beginMountedPlaybackOperation
        : null,
      cancelMountedPlaybackOperation: typeof access.cancelMountedPlaybackOperation === 'function'
        ? access.cancelMountedPlaybackOperation
        : null,
      // Engine track lists (RQ-STEER-14); read only for an opted-in owner.
      getTrackEngine: typeof access.getTrackEngine === 'function' ? access.getTrackEngine : null,
    };
    try {
      if (!recordNativeNodeOwnership(newMediaAccess.getMediaEl?.(), registrationToken)) return;
    } catch { /* optional renderer accessor */ }
    // Registration is synchronous; a deferred/replayed state updater must not
    // overwrite a newer renderer's imperative accessor.
    mediaAccessRef.current = newMediaAccess;
    if (typeof window !== 'undefined' && window.__TEST_CAPTURE_METRICS__) {
      window.__TEST_MEDIA_ACCESS__ = newMediaAccess;
    }
    setMediaAccess((prev) => {
      const unchanged = Boolean(prev)
        && prev.getMediaEl === newMediaAccess.getMediaEl
        && prev.hardReset === newMediaAccess.hardReset
        && prev.fetchVideoInfo === newMediaAccess.fetchVideoInfo
        && prev.autoplayBlocked === newMediaAccess.autoplayBlocked
        && prev.onAutoplayResolved === newMediaAccess.onAutoplayResolved
        && prev.beginMountedPlaybackOperation === newMediaAccess.beginMountedPlaybackOperation
        && prev.cancelMountedPlaybackOperation === newMediaAccess.cancelMountedPlaybackOperation;

      return unchanged ? prev : newMediaAccess;
    });
    tryStartMountedRendererOperation();
  }, [recordNativeNodeOwnership, tryStartMountedRendererOperation]);

  const handleRegisterResilienceBridge = useCallback((bridge) => {
    resilienceBridgeRef.current = bridge || null;
  }, []);

  const handleSeekRequestConsumed = useCallback(() => {
    consumeTargetTimeSeconds();
  }, [consumeTargetTimeSeconds]);

  const resolvedWaitKey = useMemo(() => {
    if (!effectiveMeta) return 'player-idle';
    const fallback = mediaIdentity || effectiveMeta.waitKey || 'player-entry';
    return `${fallback}:${remountState.nonce}`;
  }, [effectiveMeta, mediaIdentity, remountState.nonce]);

  // Raw key plus its hash on every line this file writes, so a Player line and a
  // (formerly hash-only) resilience/health line can be joined either way. Same
  // two field names everywhere: `waitKey` raw, `waitKeyHash` digest.
  const resolvedWaitKeyFields = useMemo(() => describeWaitKey(resolvedWaitKey), [resolvedWaitKey]);

  // Identity churn detector. 480 distinct waitKeys appeared in three minutes on
  // 2026-08-16 and nothing counted them; the number had to be uniq'd out of a log
  // by hand afterwards. One counter per mounted Player — deliberately NOT one per
  // guid, because the guid is one of the things that churns, and per-guid buckets
  // would each have held a single value while the fleet melted.
  const churnCounterRef = useRef(null);
  if (!churnCounterRef.current) {
    churnCounterRef.current = createIdentityChurnCounter();
  }
  const churnLogger = useMemo(() => getLogger().child({ component: 'player-identity-churn' }), []);
  const hasEffectiveMeta = Boolean(effectiveMeta);

  // In an EFFECT, not in the key memo above: that memo already logs during
  // render and carries a StrictMode caveat, and a fourth ref write there would
  // consume a stamp on a discarded render. An effect commits once per real
  // change, and `record` is idempotent for a repeated value — so a double
  // invocation cannot inflate a distinct count. The emit is bounded by the
  // episode latch inside the counter (one line per burst, not one per value),
  // which is the rate limit; adding a sampler on top would only hide the alert.
  useEffect(() => {
    if (!hasEffectiveMeta) return;
    const report = churnCounterRef.current.record({
      waitKey: resolvedWaitKey,
      guid: currentMediaGuid
    });
    if (!report) return;
    churnLogger.warn('playback.identity-churn', {
      ...report,
      playerType: playerType || null,
      isQueue
    });
  }, [hasEffectiveMeta, resolvedWaitKey, currentMediaGuid, churnLogger, playerType, isQueue]);

  const forceSinglePlayerRemount = useCallback((input = null, meta = {}) => {
    const options = (input && typeof input === 'object' && !Array.isArray(input))
      ? input
      : { seekSeconds: input };
    const {
      seekSeconds = null,
      reason = 'unspecified',
      source = 'player',
      trigger = undefined,
      conditions = undefined,
      resumePlayback = false
    } = options || {};

    const { scheduledDelayMs = 0, attempt: attemptOverride = null } = meta || {};

    const normalized = Number.isFinite(seekSeconds) ? Math.max(0, seekSeconds) : null;
    const metaKey = mediaIdentity;
    const currentRemountNonce = remountInfoRef.current?.nonce ?? 0;
    const attempt = Number.isFinite(attemptOverride)
      ? attemptOverride
      : currentRemountNonce + 1;
    const diagnostics = {
      reason,
      source,
      seekSeconds: normalized,
      trigger,
      conditions,
      waitKey: resolvedWaitKey,
      remountNonce: currentRemountNonce + 1,
      timestamp: Date.now(),
      scheduledDelayMs,
      attempt,
      // Carried so the rebuilt element does not autoplay over a deliberate pause. Read
      // through the ref, not the render closure: this callback is routinely invoked from
      // a backoff timer armed up to 45s earlier (see playbackMetricsRef).
      wasPaused: resumePlayback === true ? false : playbackMetricsRef.current?.isPaused === true
    };

    playbackLog('player-remount', {
      ...resolvedWaitKeyFields,
      reason,
      source,
      seekSeconds: normalized,
      guid: currentMediaGuid,
      remountNonce: currentRemountNonce,
      attempt,
      backoffMs: scheduledDelayMs,
      playerType: playerType || null,
      isQueue,
      metaKey,
      playbackSeconds: playbackMetricsRef.current?.seconds ?? null,
      isPaused: playbackMetricsRef.current?.isPaused ?? null,
      resumePlayback: resumePlayback === true,
      isSeeking: playbackMetricsRef.current?.isSeeking ?? null,
      trigger,
      conditions
    });

    setTargetTimeSeconds(normalized);
    // Keep the ref in lockstep with the state (see note at the other reset site).
    mediaAccessRef.current = createDefaultMediaAccess();
    setMediaAccess(mediaAccessRef.current);
    setPlaybackMetrics(createDefaultPlaybackMetrics());
    setRemountState((prev) => {
      if (prev.guid !== currentMediaGuid) {
        return { guid: currentMediaGuid || null, nonce: 0, context: diagnostics };
      }
      return { guid: prev.guid, nonce: prev.nonce + 1, context: diagnostics };
    });
    // playbackMetrics is deliberately NOT a dependency: it is read through
    // playbackMetricsRef so this callback stays stable and a timer-captured copy still
    // observes the CURRENT pause state when it fires.
  }, [currentMediaGuid, isQueue, mediaIdentity, playerType, resolvedWaitKey, resolvedWaitKeyFields, setTargetTimeSeconds]);

  const inspectRendererBoundaryRequest = useCallback((request = {}) => {
    const prepared = prepareRendererBoundaryOperation(request);
    if (!prepared.ok) return prepared;
    const {
      expectedContentId, targetSeconds, autoplay, format, requireObserver,
    } = prepared.operation;
    const operationId = typeof request.operationId === 'string' && request.operationId.length > 0
      ? request.operationId
      : null;
    const requiredObserverIds = [...new Set(
      Array.isArray(request.requiredObserverIds) ? request.requiredObserverIds.filter(Boolean) : [],
    )];
    const currentPending = pendingRendererOperationRef.current;
    if (operationId && currentPending?.operationId === operationId && !currentPending.cancelled) {
      const sameExecution = currentPending.expectedContentId === expectedContentId
        && currentPending.targetSeconds === targetSeconds
        && currentPending.autoplay === autoplay
        && currentPending.format === format
        // Before it starts, a repeat may name an observer the first delivery
        // could not (a session bridge in its instance-swap window); the
        // repeat joins it and the operation then waits for that observer
        // (beginRendererBoundary merges). Once started, the rule is fixed.
        && (!currentPending.started || currentPending.requireObserver === requireObserver);
      const addsObserverAfterStart = currentPending.started
        && requiredObserverIds.some((observerId) => !currentPending.requiredObserverIds.includes(observerId));
      if (!sameExecution || addsObserverAfterStart) {
        return { ok: false, code: 'RENDERER_OPERATION_CONFLICT' };
      }
    }
    return {
      ok: true,
      operation: prepared.operation,
      operationId,
      requiredObserverIds,
      duplicate: Boolean(operationId && currentPending?.operationId === operationId && !currentPending.cancelled),
    };
  }, []);

  const beginRendererBoundary = useCallback((request = {}) => {
    if (request.target && !sameRecoveryTarget(request.target, recoveryIdentity.getTarget())) return { ok: false, code: 'PLAYBACK_CHANGED' };
    const inspected = inspectRendererBoundaryRequest(request);
    if (!inspected.ok) return inspected;
    const {
      expectedContentId, targetSeconds, autoplay, format, requireObserver,
    } = inspected.operation;
    const mounted = mountedMediaRegistrationRef.current;
    const needsSameContentReplacement = mounted?.resolvedContentId === expectedContentId;
    const operationId = inspected.operationId
      ?? `player-operation-${++rendererOperationSequenceRef.current}`;
    const { requiredObserverIds } = inspected;
    const currentPending = pendingRendererOperationRef.current;
    if (inspected.duplicate) {
      if (!currentPending.started) {
        currentPending.requiredObserverIds = [...new Set([
          ...currentPending.requiredObserverIds,
          ...requiredObserverIds,
        ])];
        // The stricter rule wins: a repeat never releases an observer an
        // earlier delivery required.
        currentPending.requireObserver = currentPending.requireObserver || requireObserver;
      }
      tryStartMountedRendererOperation();
      return { ok: true, operationId, duplicate: true };
    }
    const target = recoveryIdentity.beginRenderer(request.target ?? recoveryIdentity.getTarget());
    if (!target) return { ok: false, code: 'PLAYBACK_CHANGED' };
    cancelPendingRendererOperation('superseded');
    clearRemountTimer();
    // An owner starting a new visit of the mounted content (Media's sleep
    // resume, Put it back, a same-item adopt) makes its next natural end a
    // NEW completion; the duplicate guard only collapses the terminal signals
    // of one visit. A repeat restart still waits on its own reset gate.
    completedMediaKeyRef.current = null;

    const operation = {
      operationId,
      expectedContentId,
      targetSeconds,
      autoplay,
    };
    const pending = {
      ...operation,
      target,
      format,
      requiredObserverIds,
      requireObserver,
      source: request.source ?? 'owner',
      baselineNode: mounted?.node ?? null,
      baselineGeneration: mounted?.resolvedGeneration ?? mountedMediaGenerationRef.current,
      cancelled: false,
      started: false,
      rendererToken: null,
    };
    pendingRendererOperationRef.current = pending;
    setTargetTimeSeconds(targetSeconds);
    mediaAccessRef.current = createDefaultMediaAccess();
    setMediaAccess(mediaAccessRef.current);
    setPlaybackMetrics(createDefaultPlaybackMetrics());
    setRemountState((prev) => {
      const next = {
        guid: currentMediaGuid || null,
        nonce: needsSameContentReplacement && prev.guid === currentMediaGuid ? prev.nonce + 1 : prev.nonce,
        context: {
          reason: 'authoritative-owner-operation',
          source: request.source ?? 'owner',
          remountClass: 'owner-operation',
          bypassRecoveryStormGuard: needsSameContentReplacement,
          expectedGuid: currentMediaGuid || null,
          rendererOperation: Object.freeze({ ...operation }),
          wasPaused: !autoplay,
        },
      };
      remountInfoRef.current = next;
      return next;
    });
    return { ok: true, operationId };
  }, [recoveryIdentity, cancelPendingRendererOperation, clearRemountTimer, currentMediaGuid, inspectRendererBoundaryRequest, setTargetTimeSeconds, tryStartMountedRendererOperation]);

  const scheduleSinglePlayerRemount = useCallback((input = null) => {
    const attempt = (remountInfoRef.current?.nonce ?? 0) + 1;
    const backoffMs = computeRemountDelayMs(attempt);
    // The viewer pressed retry. Neither of the "playback looks fine now" brakes
    // below may discard this: by the time recovery is exhausted the nonce is
    // high, so the backoff can run to REMOUNT_BACKOFF_MAX_MS, and inside that
    // window a stray `playing` or 100ms of clock movement would swallow an
    // explicit request — along with the exact position the user picked
    // (seekToIntentMs). A user-initiated retry also needs a REAL remount for the
    // reason given at the hardReset short-circuit below: in-place reattach on a
    // reaped Plex transcode session leaves the <video> wedged at readyState=0.
    const userInitiated = input?.userInitiated === true;

    clearRemountTimer();

    playbackLog('player-remount-scheduled', {
      ...resolvedWaitKeyFields,
      attempt,
      backoffMs,
      guid: currentMediaGuid,
      playerType: playerType || null,
      isQueue,
      userInitiated,
      playbackSeconds: playbackMetricsRef.current?.seconds ?? null
    }, { level: backoffMs > 0 ? 'info' : 'debug' });

    if (!Number.isFinite(backoffMs) || backoffMs <= 0) {
      forceSinglePlayerRemount(input, { scheduledDelayMs: 0, attempt });
      return;
    }

    // Where the playhead sat when the timer was armed. Compared against the live
    // value at fire time so a remount armed against a stall does not tear down an
    // element that has since started playing (2026-09-01, story time).
    const armedAtSeconds = playbackMetricsRef.current?.seconds ?? null;
    pendingRemountRef.current = { attempt, backoffMs, armedAtSeconds, userInitiated };
    remountTimerRef.current = setTimeout(() => {
      if (input?.target && !sameRecoveryTarget(input.target, recoveryIdentity.getTarget())) {
        getRecoveryLedger().completeAction({ sessionKey: recoverySessionKey(input.target), actionId: input.actionId });
        remountTimerRef.current = null;
        pendingRemountRef.current = null;
        return;
      }
      remountTimerRef.current = null;
      pendingRemountRef.current = null;
      const currentSeconds = playbackMetricsRef.current?.seconds ?? null;
      const verdict = userInitiated
        ? { skip: false, reason: null, advancedSeconds: null }
        : shouldSkipScheduledRemount({
          armedAtSeconds,
          currentSeconds,
          stalled: playbackMetricsRef.current?.stalled === true,
          // A wedged forward seek advances the clock without playing anything;
          // see the guard's docblock.
          isSeeking: playbackMetricsRef.current?.isSeeking === true
        });
      if (verdict.skip) {
        playbackLog('player-remount-skipped', {
          ...resolvedWaitKeyFields,
          attempt,
          backoffMs,
          reason: verdict.reason,
          armedAtSeconds,
          playbackSeconds: currentSeconds,
          advancedSeconds: verdict.advancedSeconds,
          guid: currentMediaGuid
        }, { level: 'info' });
        return;
      }
      forceSinglePlayerRemount(input, { scheduledDelayMs: backoffMs, attempt });
    }, backoffMs);
    // See forceSinglePlayerRemount: playbackMetrics is read via ref, not closed over.
  }, [currentMediaGuid, clearRemountTimer, computeRemountDelayMs, forceSinglePlayerRemount, isQueue, playerType, resolvedWaitKeyFields, recoveryIdentity]);

  // Storm brake for the key below. It belongs on the KEY, not on the explicit
  // remount path: during the 2026-08-16 storm only three of roughly three hundred
  // teardowns came through forceSinglePlayerRemount — the rest were React
  // reconciliation reacting to a key that kept changing.
  const stormGuardRef = useRef(null);
  if (!stormGuardRef.current) {
    stormGuardRef.current = createRemountStormGuard({
      maxMounts: REMOUNT_STORM_MAX_MOUNTS,
      windowMs: REMOUNT_STORM_WINDOW_MS
    });
  }
  const lastAdmittedKeyRef = useRef('player-idle');
  const stormLoggedRef = useRef(false);
  const stormTrippedAtRef = useRef(0);

  // The inputs behind the last ADMITTED key, so a change can name which one moved.
  // Held separately from lastAdmittedKeyRef because the composite key cannot be
  // split back apart — a compound plex guid contains the ':' separator itself.
  const lastAdmittedKeyInputsRef = useRef(null);
  const keyLogger = useMemo(() => getLogger().child({ component: 'player-key' }), []);
  const pendingRendererOperation = pendingRendererOperationRef.current;
  const activeRemountContext = remountState.context?.remountClass !== 'owner-operation'
    ? remountState.context
    : (remountState.context.expectedGuid === (currentMediaGuid || null)
    || (pendingRendererOperation
      && requestedRendererContentId != null
      && pendingRendererOperation.expectedContentId === requestedRendererContentId))
      ? remountState.context
      : null;

  // StrictMode landmine, noted deliberately: this memo reads Date.now(), writes three
  // refs and logs during render. It is safe today — nothing under frontend/src mounts a
  // <React.StrictMode>, and re-admitting an already-admitted key costs nothing, so a
  // double invocation is idempotent. The day StrictMode or a concurrent feature is
  // switched on, a discarded render would still consume a stamp from the window.
  const singlePlayerKey = useMemo(() => {
    const candidate = !singlePlayerProps
      ? 'player-idle'
      : activeSource?.mediaType === 'image'
        // Stable key for image→image transitions so ImageFrame persists (cross-dissolve)
        ? `image-slideshow:${remountState.nonce}`
        : `${currentMediaGuid || 'entry'}:${remountState.nonce}`;

    const guard = stormGuardRef.current;
    const now = Date.now();
    const isOwnerOperation = activeRemountContext?.remountClass === 'owner-operation'
      && activeRemountContext?.bypassRecoveryStormGuard === true
      && activeRemountContext?.expectedGuid === (currentMediaGuid || null);

    // Re-arm one window after a trip. A tripped guard is NOT re-armed by a content
    // change, tempting as that is: in the storm the guid changed on every pass, so
    // forgiving content changes would clear the counter before it could ever count
    // past one. Waiting out the window instead means the brake holds while churn is
    // in flight and lets go once it stops, so a viewer who picks something else is
    // never stranded on the frozen key for longer than the window.
    if (guard.tripped() && now - stormTrippedAtRef.current >= REMOUNT_STORM_WINDOW_MS) {
      guard.reset();
      stormLoggedRef.current = false;
      playbackLog('player-remount-storm-rearmed', {
        frozenKey: lastAdmittedKeyRef.current,
        nextKey: candidate,
        guid: currentMediaGuid,
        windowMs: REMOUNT_STORM_WINDOW_MS
      }, { level: 'warn' });
    }

    // If key churn outruns the cap, freeze on the last admitted key. Remounting
    // faster than media can start never recovers — it only opens transcode
    // sessions and stacks overlapping audio.
    if (!isOwnerOperation && !guard.admit(candidate, now)) {
      if (!stormLoggedRef.current) {
        stormLoggedRef.current = true;
        stormTrippedAtRef.current = now;
        playbackLog('player-remount-storm', {
          frozenKey: lastAdmittedKeyRef.current,
          rejectedKey: candidate,
          guid: currentMediaGuid,
          // Same triage fields its neighbours (player-remount, -scheduled) carry. On a
          // multi-surface fleet playerType is what says whether the piano kiosk or the
          // garage display stormed.
          playerType: playerType || null,
          ...resolvedWaitKeyFields,
          isQueue,
          maxMounts: REMOUNT_STORM_MAX_MOUNTS,
          windowMs: REMOUNT_STORM_WINDOW_MS
        }, { level: 'error' });
      }
      return lastAdmittedKeyRef.current;
    }

    // Report the admitted transition. This sits AFTER admit() on purpose: a
    // rejected key is already reported by `player-remount-storm` above, and
    // reporting it here as well would inflate the very count a diagnostician
    // came for. Only the idle placeholder is skipped, by starting the baseline
    // at null — the first key of a run is a mount, not a change, and giving it
    // a `from` would put a fabricated value in the log.
    //
    // Sampled because a key change IS the remount, and the failure mode being
    // instrumented is a storm of them. The budget of 20/min is the storm
    // guard's own ceiling (10 admitted keys per 30s window), so under a working
    // brake every transition is recorded in full; if the brake is ever loosened
    // or bypassed the aggregate still carries the count, which on 2026-08-16
    // was the whole diagnosis and had to be read out of Plex's log instead.
    const keyInputs = !singlePlayerProps ? null : {
      // The identity half of the key. Image slideshows deliberately use a fixed
      // token here so image→image transitions keep one ImageFrame alive.
      guid: activeSource?.mediaType === 'image' ? 'image-slideshow' : (currentMediaGuid || 'entry'),
      nonce: remountState.nonce
    };
    const changedComponent = changedKeyComponent(lastAdmittedKeyInputsRef.current, keyInputs);
    if (changedComponent) {
      keyLogger.sampled('playback.player-key-changed', {
        from: lastAdmittedKeyRef.current,
        to: candidate,
        // Which input moved: `guid` is a content change, `nonce` is a deliberate
        // remount, `guid+nonce` is both at once. In the storm it was the guid —
        // the half nothing logged, because `player-remount` only ever covered
        // the nonce.
        changedComponent,
        guid: currentMediaGuid || null,
        playerType: playerType || null,
        isQueue
      }, { maxPerMinute: 20, aggregate: true });
    }
    lastAdmittedKeyInputsRef.current = keyInputs;

    lastAdmittedKeyRef.current = candidate;
    return candidate;
  }, [singlePlayerProps, currentMediaGuid, remountState.nonce, activeRemountContext, activeSource?.mediaType, playerType, resolvedWaitKeyFields, isQueue, keyLogger]);

  // Match the admitted renderer lifetime, including same-content recovery.
  // A retired renderer's late registration/cleanup must not touch its successor.
  const registrationLifetime = useMemo(() => ({ active: true }), [singlePlayerKey]);
  const registrationLifetimeRef = useRef(registrationLifetime);
  registrationLifetimeRef.current = registrationLifetime;
  useEffect(() => {
    registrationLifetime.active = true;
    return () => { registrationLifetime.active = false; };
  }, [registrationLifetime]);

  const exposedMediaRef = useRef(null);
  // Ownership follows the actual renderer-registered native node, not the
  // requested `play` prop. During A -> B resolution getMediaElement() can still
  // expose A, and treating requested B as mounted would send B's transport
  // commands to the old element. WeakMap also lets a DASH wrapper registration
  // remain distinct from the inner <video> returned by the real accessor.
  const mediaElementContentIdsRef = useRef(new WeakMap());
  const controllerRegistrationRef = useRef(null);
  const controllerRegistrationTokenRef = useRef(null);
  // Every reader (including the shared transport adapter) sees only the live
  // renderer's controller, before passive-effect cleanup has a chance to run.
  const getCurrentController = useCallback(() => {
    const registration = controllerRegistrationRef.current;
    return registration?.isCurrent() ? registration.controller : null;
  }, []);
  const controllerRef = useMemo(() => ({
    get current() { return getCurrentController(); },
  }), [getCurrentController]);
  const fallbackResilienceRef = useRef(null);
  // Mirror mediaAccess state as a ref so the imperative handle can read the
  // latest getMediaEl without needing mediaAccess in its dependency array.
  // This is the key bridge for content renderers (ReadalongScroller, etc.)
  // that register their <audio> element via onRegisterMediaAccess but don't
  // set controllerRef or exposedMediaRef.
  const mediaAccessRef = useRef(null);

  const {
    sanitizedSinglePlayerProps,
    inlineItemResilience,
    deprecatedItemConfig,
    deprecatedItemOnState,
    deprecatedItemControllerRef
  } = useMemo(() => {
    if (!singlePlayerProps) {
      return {
        sanitizedSinglePlayerProps: null,
        inlineItemResilience: null,
        deprecatedItemConfig: null,
        deprecatedItemOnState: null,
        deprecatedItemControllerRef: null
      };
    }
    const {
      resilience: inlineResilience,
      mediaResilienceConfig: legacyConfig,
      onResilienceState: legacyOnState,
      mediaResilienceRef: legacyControllerRef,
      ...rest
    } = singlePlayerProps;
    return {
      sanitizedSinglePlayerProps: rest,
      inlineItemResilience: inlineResilience,
      deprecatedItemConfig: legacyConfig,
      deprecatedItemOnState: legacyOnState,
      deprecatedItemControllerRef: legacyControllerRef
    };
  }, [singlePlayerProps]);

  const legacyItemResilience = singlePlayerProps
    ? {
        config: deprecatedItemConfig,
        onStateChange: deprecatedItemOnState,
        controllerRef: deprecatedItemControllerRef
      }
    : null;

  const itemResilience = inlineItemResilience || legacyItemResilience || null;

  const baseResilienceConfig = resilience?.config ?? mediaResilienceConfig;
  const baseResilienceOnState = resilience?.onStateChange ?? onResilienceState;
  const baseResilienceControllerRef = resilience?.controllerRef ?? mediaResilienceRef ?? null;

  const resolvedResilience = {
    config: mergeMediaResilienceConfig(baseResilienceConfig, itemResilience?.config),
    onStateChange: itemResilience?.onStateChange ?? baseResilienceOnState,
    controllerRef: itemResilience?.controllerRef ?? baseResilienceControllerRef ?? fallbackResilienceRef
  };

  const resilienceControllerRef = resolvedResilience.controllerRef;

  // Pass the bridge REF (not .current) — the adapter reads it at call time.
  // Passing the value both went stale between renders and (pre-2026-07-21 fix)
  // minted per-render closures that chained every generation into a leak.
  const transportAdapter = useMediaTransportAdapter({ controllerRef, mediaAccess, resilienceBridgeRef });

  useMediaErrorReporter({
    getMediaEl: transportAdapter.getMediaEl,
    mediaKey: currentMediaGuid,
    onError,
    mediaLoadTimeoutMs: mediaLoadTimeoutMs ?? null,
    // The transport callbacks are identity-stable now, so this is what tells the
    // reporter an element has actually appeared. `mediaAccess` identity changes
    // only on a real renderer registration (field-compared in
    // handleRegisterMediaAccess), so it re-attaches without churning.
    registrationSignal: mediaAccess,
  });

  const resolvedResilienceOnState = resolvedResilience.onStateChange;

  // See handleResilienceExhausted: what this Player last gave up on.
  const lastProblemRef = useRef(null);
  const [heldFailure, setHeldFailure] = useState(null);
  const compositeAwareOnState = useCallback((state) => {
    // A pending backoff remount exists because playback was not progressing.
    // The hook saying "playing" means that reason is gone; a timer that fires
    // now would tear down a working element (2026-09-01, story time).
    const pending = pendingRemountRef.current;
    if (
      state?.status === RESILIENCE_STATUS.playing
      && remountTimerRef.current
      && pending?.userInitiated !== true
    ) {
      playbackLog('player-remount-cancelled', {
        ...resolvedWaitKeyFields,
        reason: 'playback-resumed',
        attempt: pending?.attempt ?? null,
        backoffMs: pending?.backoffMs ?? null,
        armedAtSeconds: pending?.armedAtSeconds ?? null,
        playbackSeconds: playbackMetricsRef.current?.seconds ?? null,
        guid: currentMediaGuid
      }, { level: 'info' });
      clearRemountTimer();
    }
    // A HELD ("waiting") record describes a wait, not history: the moment the
    // item plays, the wait is over and a phone must stop seeing it.
    if (state?.status === RESILIENCE_STATUS.playing && lastProblemRef.current?.kind === 'waiting') {
      lastProblemRef.current = null;
      setHeldFailure(null);
    }
    if (state?.status === RESILIENCE_STATUS.playing && problemClearedByPlaying(lastProblemRef.current)) {
      lastProblemRef.current = null;
    }
    if (typeof resolvedResilienceOnState === 'function') {
      resolvedResilienceOnState(state);
    }
  }, [resolvedResilienceOnState, clearRemountTimer, resolvedWaitKeyFields, currentMediaGuid]);

  const handleResilienceReload = useCallback((options = {}) => {
    if (options.target && !sameRecoveryTarget(options.target, recoveryIdentity.getTarget())) {
      getRecoveryLedger().completeAction({ sessionKey: recoverySessionKey(options.target), actionId: options.actionId });
      return;
    }
    const claimedTarget = recoveryIdentity.beginRenderer(options.target ?? recoveryIdentity.getTarget());
    if (!claimedTarget) return;
    options = { ...options, target: claimedTarget };

    // Guard: skip recovery for phantom/unresolvable entries
    if (shouldSkipResilienceReload({ activeSource, playerType, resolvedMeta })) {
      playbackLog('resilience-reload-skipped-phantom', {
        guid: currentMediaGuid,
        hasActiveSource: !!activeSource,
        playerType: playerType || null,
        hasResolvedMeta: !!resolvedMeta,
        reason: options?.reason
      }, { level: 'warn' });
      return;
    }

    const {
      forceRemount,
      userInitiated,
      resumePlayback,
      seekToIntentMs,
      refreshUrl,
      ...rest
    } = options || {};

    const seekSeconds = Number.isFinite(seekToIntentMs) ? Math.max(0, seekToIntentMs / 1000) : null;

    // Read via mediaAccessRef (kept in sync by setMediaAccess) — having the
    // mediaAccess STATE as a dep rebuilt this callback on every registration,
    // which cascaded through triggerRecovery -> requestRecovery -> the
    // SinglePlayer bridge memo -> renderer re-registration -> setMediaAccess:
    // the render/setState feedback loop behind the 2026-07-21 fitness leak.
    const currentMediaAccess = mediaAccessRef.current;
    let hardResetInvoked = false;
    let hardResetErrored = false;
    if (typeof currentMediaAccess?.hardReset === 'function') {
      hardResetInvoked = true;
      try {
        currentMediaAccess.hardReset({ seekToSeconds: seekSeconds, refreshUrl: Boolean(refreshUrl) });
      } catch (error) {
        hardResetErrored = true;
      }
    }

    const rawTrigger = {
      ...rest,
      seekToIntentMs
    };
    const triggerDetails = Object.fromEntries(
      Object.entries(rawTrigger)
        .filter(([, value]) => typeof value !== 'function' && value !== undefined)
    );

    const conditions = {
      hardResetInvoked,
      hardResetErrored,
      mediaElementPresent: Boolean(transportAdapter.getMediaEl()),
      pendingSeekSeconds: seekSeconds
    };

    // If hardReset succeeded in-place, give it a chance to recover without
    // a full React remount. Remounting via setTimeout breaks the user gesture
    // chain, causing Firefox to block autoplay after 3-4 cycles.
    // The startup deadline timer (15s) in useMediaResilience will trigger
    // another recovery attempt if hardReset fails silently.
    //
    // EXCEPTION: forceRemount (user-initiated retry after stall exhaustion).
    // In-place reattach on a reaped Plex transcode session leaves the <video>
    // wedged at readyState=0 — only a real React remount (fresh plexClientSession)
    // recovers. Skip the in-place short-circuit and escalate to a remount.
    if (hardResetInvoked && !hardResetErrored && !forceRemount) {
      playbackLog('player-remount', {
        payload: {
          ...resolvedWaitKeyFields,
          reason: rest?.reason || 'resilience',
          source: 'hard-reset-accepted',
          seekSeconds,
          guid: currentMediaGuid,
          remountNonce: remountInfoRef.current?.nonce ?? 0,
          refreshUrl: Boolean(refreshUrl),
          ...conditions
        }
      });
      return;
    }

    scheduleSinglePlayerRemount({
      target: claimedTarget, actionId: options.actionId,
      seekSeconds,
      // Only the hook's retry-from-exhausted path (useMediaResilience.js:320)
      // sets this, and only a viewer drives that path. Deliberately NOT derived
      // from forceRemount: that flag is about MECHANISM ("an in-place hardReset
      // won't do"), and the stall-jolt ladder raises it automatically on rung 1
      // (stallJolt.js:33) ~9.5s into any mid-playback stall. Reading it as
      // consent would bypass both brakes on the commonest recovery path there
      // is — reopening the 2026-09-01 incident rather than closing it.
      userInitiated: Boolean(userInitiated),
      // A restored refused source whose pause was the error's, not the viewer's
      // (useMediaResilience decides). Overrides the carried pause state below.
      resumePlayback: resumePlayback === true,
      reason: rest?.reason || 'resilience',
      source: rest?.source || 'resilience',
      trigger: triggerDetails,
      conditions
    });
  }, [scheduleSinglePlayerRemount, transportAdapter, playerType, currentMediaGuid, resolvedWaitKeyFields, activeSource, resolvedMeta, recoveryIdentity]);

  // RELY.5a/AC4: what this Player last gave up on (and what plays instead),
  // published in the screen's session snapshot so whoever sent or steered this
  // screen can be told. A record, not a live state: it carries its own time.
  // The item a screen is HOLDING after the maximum wait (the held card).
  const [refusalHeldGuid, setRefusalHeldGuid] = useState(null);
  const finiteVideo = (effectiveMeta?.mediaType === 'video'
    || ['video', 'hls_video', 'dash_video'].includes(effectiveMeta?.format))
    && !effectiveMeta?.isLive && !singlePlayerProps?.continuous && !play?.continuous && !queue?.continuous && repeatMode !== 'all';
  const heldForCurrentVisit = heldFailure?.target.visitId === recoveryIdentity.getTarget().visitId;
  useEffect(() => {
    if (heldFailure && heldFailure.target.visitId !== recoveryIdentity.getTarget().visitId) setHeldFailure(null);
  }, [heldFailure, recoveryIdentity, recoveryIdentity.getTarget()]);
  // A held film that plays on its own is no longer held. 2026-11-28 09:51
  // office: the jolt ladder gave up 6 ms before its remount's stream arrived
  // (Plex took 13.9 s to decide); the film then played for minutes behind
  // "The video stopped loading". Only continuous forward playback counts: a
  // pause, a step back or a jump (a seek landing) restarts the measure.
  const heldProgressRef = useRef(null);
  useEffect(() => {
    if (!heldFailure) { heldProgressRef.current = null; return; }
    const seconds = Number(playbackMetrics.seconds);
    if (!Number.isFinite(seconds) || playbackMetrics.isPaused) { heldProgressRef.current = null; return; }
    const base = heldProgressRef.current;
    if (base == null || seconds < base || seconds - base > HELD_PROGRESS_JUMP_SEC) { heldProgressRef.current = seconds; return; }
    if (seconds - base < HELD_PROGRESS_CLEAR_SEC) return;
    playbackLog('held-cleared-by-playback', { reason: heldFailure.reason ?? null, from: base, at: seconds }, { level: 'info' });
    heldProgressRef.current = null;
    lastProblemRef.current = null;
    setHeldFailure(null);
    setRefusalHeldGuid(null);
  }, [heldFailure, playbackMetrics.seconds, playbackMetrics.isPaused]);
  // A phone steering this screen must be able to see it is PARKED on a refused
  // video (the `waiting` problem kind Media already labels), not just silent.
  const publishHeldProblem = useCallback((reason) => {
    const held = effectiveMeta ?? {};
    lastProblemRef.current = {
      kind: 'waiting',
      reason,
      item: { contentId: held.contentId ?? held.assetId ?? null, title: held.title ?? null },
      replacement: null,
      at: Date.now(),
    };
  }, [effectiveMeta]);
  // Moving to another item ends the wait the held record described.
  useEffect(() => {
    if (lastProblemRef.current?.kind === 'waiting' && refusalHeldGuid !== currentMediaGuid) {
      lastProblemRef.current = null;
    }
  }, [currentMediaGuid, refusalHeldGuid]);
  const handleResilienceExhausted = useCallback(({ reason, attempts, waitKey: exhaustedWaitKey }) => {
    // A screen never gives a refused video up to its queue, even after the
    // maximum wait: it stays on the held card until someone decides.
    if (finiteVideo || reason === 'early-eof' || reason === 'timeline-unverified' || holdsAfterGaveUp({ reason, hold: holdRefusals })) {
      playbackLog('resilience-exhausted-hold', {
        reason, attempts, ...describeWaitKey(exhaustedWaitKey), action: 'hold', queueRemaining: playQueue?.length ?? 0,
      }, { level: 'warn' });
      publishHeldProblem(reason || 'playback-failed');
      const target = recoveryIdentity.getTarget();
      const retryAfterMs = getRecoveryLedger().snapshot(recoverySessionKey(target))?.retryAfterMs ?? 0;
      Object.assign(lastProblemRef.current, { target, attempts, retryAfterMs });
      setHeldFailure({ reason, attempts, target, retryAfterMs });
      onResilienceEvent?.({ kind: 'resilience-held', reason, attempts, target, retryAfterMs });
      setRefusalHeldGuid(currentMediaGuid);
      return;
    }
    {
      const failed = effectiveMeta ?? {};
      const next = isQueue && hasNextQueueItem ? (playQueue?.[1] ?? null) : null;
      lastProblemRef.current = {
        kind: next ? 'skipped' : 'failed',
        reason: typeof reason === 'string' && reason ? reason : 'playback-failed',
        item: { contentId: failed.contentId ?? failed.assetId ?? null, title: failed.title ?? null },
        replacement: next ? { contentId: next.contentId ?? next.assetId ?? null, title: next.title ?? null } : null,
        at: Date.now(),
      };
    }
    if (isQueue && hasNextQueueItem) {
      playbackLog('resilience-exhausted-auto-skip', {
        reason,
        attempts,
        ...describeWaitKey(exhaustedWaitKey),
        action: 'advance',
        queueRemaining: playQueue?.length ?? 0
      }, { level: 'warn' });
      advance();
    } else {
      playbackLog('resilience-exhausted-dismiss', {
        reason,
        attempts,
        ...describeWaitKey(exhaustedWaitKey),
        action: isQueue ? 'queue-end' : 'clear',
        queueRemaining: playQueue?.length ?? 0
      }, { level: 'warn' });
      // Tell an owner that listens (Media's PlayerBridge) this is a failure,
      // not a natural end, before the clear it would otherwise read as one.
      onResilienceEvent?.({ kind: 'resilience-exhausted', reason, attempts });
      clear();
    }
  }, [isQueue, hasNextQueueItem, advance, clear, playQueue, onResilienceEvent, effectiveMeta, currentMediaGuid, holdRefusals, publishHeldProblem, finiteVideo, recoveryIdentity]);

  // The installed intro holding this title's play request (a shared video
  // still being fetched: SinglePlayer onRequestHold). The session bridge reads
  // it through getRequestHold, and no startup deadline runs while it holds:
  // nothing was asked to play yet, so a reload would only restart the intro.
  // A hold belongs to the item it was made for: once the queue moves on
  // (a keyed remount), a hold the outgoing SinglePlayer never withdrew holds
  // nothing, so neither the published hold nor the deadline gate keep it.
  const requestHoldRef = useRef(null);
  const requestedContentIdRef = useRef(requestedRendererContentId);
  requestedContentIdRef.current = requestedRendererContentId;
  const [requestHold, setRequestHold] = useState(null);
  const requestHeld = Boolean(requestHold && requestHold.contentId === requestedRendererContentId);
  const readRequestHold = () => {
    const hold = requestHoldRef.current;
    return hold && hold.contentId === requestedContentIdRef.current ? { ...hold } : null;
  };
  const handleRequestHold = useCallback((hold) => {
    const prev = requestHoldRef.current;
    const next = hold && typeof hold === 'object' ? { ...hold } : null;
    requestHoldRef.current = next;
    setRequestHold(next);
    if (Boolean(prev) !== Boolean(next)) {
      playbackLog(next ? 'request-hold.start' : 'request-hold.end', {
        contentId: next?.contentId ?? prev?.contentId ?? null,
        kind: next?.kind ?? prev?.kind ?? null,
        state: next?.state ?? prev?.state ?? null,
      }, { level: 'info' });
    }
  }, []);

  // The installed intro's frame saying the playing source stands in for a
  // better one being prepared (SinglePlayer onProvisional: a shared video on
  // its stream while the file is fetched). Published like the hold
  // (getProvisional), and only for the item it was made for.
  const provisionalRef = useRef(null);
  const readProvisional = () => {
    const p = provisionalRef.current;
    return p && p.contentId === requestedContentIdRef.current ? { ...p } : null;
  };
  const handleProvisional = useCallback((p) => {
    provisionalRef.current = p && typeof p === 'object' ? { ...p } : null;
  }, []);

  // Self-contained formats (titlecard, etc.) have no media element —
  // suppress the resilience overlay which would never exit startup.
  const isSelfContainedFormat = effectiveMeta?.format === 'titlecard';

  const { overlayProps, cancelDeadline, requestRecovery } = useMediaResilience({
    getMediaEl: transportAdapter.getMediaEl,
    registrationSignal: mediaAccess,
    autoplayBlocked: !!mediaAccess?.autoplayBlocked,
    meta: effectiveMeta,
    seconds: effectiveMeta ? playbackMetrics.seconds : 0,
    isPaused: effectiveMeta ? playbackMetrics.isPaused : false,
    isSeeking: effectiveMeta ? playbackMetrics.isSeeking : false,
    pauseIntent: effectiveMeta ? playbackMetrics.pauseIntent : null,
    initialStart: explicitStartSeconds ?? 0,
    waitKey: resolvedWaitKey,
    onStateChange: compositeAwareOnState,
    onReload: handleResilienceReload,
    onExhausted: handleResilienceExhausted,
    // An owner that opts in (Media) hears when a refused source is being
    // waited out and when that wait ends; other owners see nothing new.
    onSourceWait: (event) => {
      if (holdRefusals && event.waiting) publishHeldProblem('source-refused');
      onResilienceEvent?.({ kind: event.waiting ? 'source-wait' : 'source-wait-ended', ...event });
    },
    // Screens HOLD a refused video until it is healed (owner ruling 2026-10-07,
    // screen-framework owners only; see `holdOnRefusal` above).
    holdOnRefusal: holdRefusals,
    configOverrides: resolvedResilience.config,
    controllerRef: resilienceControllerRef,
    plexId,
    playbackSessionKey: itemSessionKey,
    recoveryIdentity,
    debugContext: { scope: 'player', mediaGuid: currentMediaGuid || null },
    // Stalled flag from useCommonMediaController to avoid duplicate detection
    externalStalled: effectiveMeta ? playbackMetrics.stalled : null,
    // Self-contained formats (titlecard) have no media element — disable resilience monitoring
    held: heldForCurrentVisit,
    requestHeld,
    disabled: isSelfContainedFormat
  });

  // Cancel stale resilience deadline when media guid changes.
  // Must be after useMediaResilience (source of cancelDeadline) to avoid TDZ in Firefox.
  useEffect(() => {
    cancelDeadline();
  }, [currentMediaGuid, cancelDeadline]);

  // Precedence: session (user override, queue-wide) > current item > queue defaults > 1.
  // External values seed the session on first encounter; once user overrides, they win.
  const currentItemPlaybackRate = effectiveMeta?.playbackRate || effectiveMeta?.playbackrate;
  const effectivePlaybackRate = (
    sessionPlaybackRate
    ?? currentItemPlaybackRate
    ?? queuePlaybackRate
    ?? 1
  );

  const currentItemVolume = effectiveMeta?.volume;
  // A controlled owner (e.g. AudioLayer's duck ramp) must reach the renderer
  // on every update, even after queue defaults have seeded session preferences.
  const effectiveVolume = (
    props.volume ?? sessionVolume ?? currentItemVolume ?? queueVolume ?? 1
  );

  const hasExternalVolume = currentItemVolume != null || queueVolume != null;
  const hasExternalPlaybackRate = currentItemPlaybackRate != null || queuePlaybackRate != null;

  useEffect(() => {
    if (!hasExternalVolume) return;
    if (sessionVolume != null) return; // user override already set
    const seed = currentItemVolume ?? queueVolume;
    if (!Number.isFinite(seed)) return;
    setSessionVolume(seed);
  }, [hasExternalVolume, sessionVolume, currentItemVolume, queueVolume, setSessionVolume]);

  useEffect(() => {
    if (!hasExternalPlaybackRate) return;
    if (sessionPlaybackRate != null) return;
    const seed = currentItemPlaybackRate ?? queuePlaybackRate;
    if (!Number.isFinite(seed)) return;
    setSessionPlaybackRate(seed);
  }, [hasExternalPlaybackRate, sessionPlaybackRate, currentItemPlaybackRate, queuePlaybackRate, setSessionPlaybackRate]);

  // Get shader from the current item, falling back to queue/play level, then default
  // Shader aliases: legacy names map to canonical shader classes (must match useQueueController)
  // The queue item owns presentation policy. Resolved transport metadata can
  // omit that policy, so never let it erase an item-level focused mode.
  const currentItemShader = activeSource?.shader || effectiveMeta?.shader;
  const rawExplicitShader = play?.shader || queue?.shader || currentItemShader;
  const explicitShader = SHADER_ALIASES[rawExplicitShader] ?? rawExplicitShader;
  // willLoop drives the "hide progress bar" shader fallback. It must reflect
  // *actual* loop intent (continuous flag), not "queue happens to be 1 item" —
  // every NFC/voice/button launch produces a single-item queue and the user
  // expects those to render with the default shader and play once.
  const willLoop = (isQueue && playQueue?.length === 1 && (queue?.continuous || play?.continuous)) ||
                   (!isQueue && singlePlayerProps?.continuous);
  // Once the user manually cycles the shader (ArrowUp/ArrowDown), their choice takes
  // precedence over item-level and queue-level metadata until the queue resets.
  //
  // `forceShader` sits above all of that: it is how SurroundHost enforces "an
  // enriched item always plays focused" — the frame owns the chrome, so it wins
  // over an explicit dispatch, the queue/item metadata AND a manual shader
  // cycle. Nothing inside Player can opt back out of it; only the surround seam
  // decides when it applies (see SurroundHost.jsx).
  const effectiveShader = forceShader
    || (shaderUserCycled
      ? queueShader
      : explicitShader || (willLoop ? 'focused' : queueShader));

  // Create appropriate advance function for single continuous items
  const singleAdvance = useCallback(() => {
    // Where a NON-queue item goes when it ends: either it loops, or the Player
    // clears itself. Both were silent, so "the story finished and the Player
    // vanished" produced no log line naming which of the two happened or why —
    // and a consumer that observes `clear` (the school reading session uses it
    // only for dismissal cleanup) had no way to tell a missing call from a
    // no-op one. See ops:docs/_wip/bugs/2026-08-28-story-time-portal-launch-*.
    playbackLog('single-item-ended', {
      action: singlePlayerProps?.continuous ? 'loop' : 'clear',
      assetId: singlePlayerProps?.assetId ?? null,
    });
    issueOwnerRevision({ playback: true, queue: true });
    if (singlePlayerProps?.continuous) {
      // For continuous single items, check if native loop is already handling it
      const mediaEl = document.querySelector(`[data-key="${singlePlayerProps.assetId || singlePlayerProps.plex}"]`);
      if (mediaEl && !mediaEl.loop) {
        // If not using native loop, manually restart
        mediaEl.currentTime = 0;
        mediaEl.play();
      }
      // If using native loop (mediaEl.loop = true), the browser handles it automatically
    } else {
      clear();
    }
  }, [singlePlayerProps?.continuous, singlePlayerProps?.assetId, singlePlayerProps?.plex, clear, issueOwnerRevision]);

  // Completion is a PLAYER fact, not a DOM-listener race. Renderers call the
  // `advance` handed down below only for a natural terminal condition (native
  // `ended`, segment end, or the at-duration watchdog). Imperative skip/back,
  // resilience exhaustion, load failure and explicit clear keep using the raw
  // transition callbacks and never pass through here.
  //
  // The guard also closes the native-ended/watchdog race. Without it, two
  // terminal notifications could advance a queue twice and dispatch two
  // completion callbacks for one asset.
  const completionAssetId = singlePlayerProps?.assetId
    ?? singlePlayerProps?.contentId
    ?? singlePlayerProps?.id
    ?? singlePlayerProps?.plex
    ?? effectiveMeta?.assetId
    ?? effectiveMeta?.contentId
    ?? effectiveMeta?.id
    ?? effectiveMeta?.plex
    ?? null;
  const remainingVisitCount = queueSnapshot.executionOrder?.length ?? playQueue?.length ?? 0;
  useEffect(() => {
    repeatRestartGateRef.current = null;
  }, [currentMediaGuid, queuePosition]);
  const restartNativeVisit = useCallback((mediaKey) => {
    beginRecoveryVisit();
    ownerStoppedRef.current = false;
    issueOwnerRevision({ playback: true });
    const element = _getMediaElFallback();
    repeatRestartGateRef.current = {
      mediaKey,
      priorSeconds: Number.isFinite(element?.currentTime) ? element.currentTime : playbackMetrics.seconds,
      sawReset: false,
    };
    const observerIds = [...mountedOperationObserversRef.current.keys()];
    const result = beginRendererBoundary({
      operationId: `queue-visit-${++rendererOperationSequenceRef.current}`,
      expectedContentId: mountedMediaRegistrationRef.current?.resolvedContentId ?? completionAssetId,
      targetSeconds: 0,
      autoplay: true,
      requiredObserverIds: observerIds,
      requireObserver: observerIds.length > 0,
      source: 'queue-natural-completion',
      format: effectiveMeta?.format ?? activeSource?.format ?? null,
      isLive: effectiveMeta?.isLive === true || activeSource?.isLive === true,
    });
    if (!result.ok) repeatRestartGateRef.current = null;
  }, [activeSource?.format, activeSource?.isLive, beginRendererBoundary, completionAssetId,
    effectiveMeta?.format, effectiveMeta?.isLive, issueOwnerRevision, playbackMetrics.seconds, beginRecoveryVisit]);
  // Latest-state actions handed to a natural-end policy. Held in a ref so a
  // policy acting seconds later (countdown, similar lookup) never runs a
  // stale closure.
  const naturalEndActionsRef = useRef(null);
  naturalEndActionsRef.current = {
    advance: () => {
      ownerStoppedRef.current = false;
      if (isQueue || (queueSnapshot.executionOrder?.length ?? 0) > 1) advance();
      else singleAdvance();
    },
    finish: () => (isQueue ? advance() : singleAdvance()),
    // A stop at a natural end leaves the item in place; replaying it to the
    // end must be a NEW completion, so release the duplicate-completion guard.
    stop: () => { completedMediaKeyRef.current = null; return stopOwner(); },
    // The policy let go of a held natural end without stopping (its countdown
    // was interrupted): the same item reaching its end again is a new
    // completion, not a duplicate.
    release: () => { completedMediaKeyRef.current = null; },
    restartQueue: (mediaKey) => {
      const first = queueSnapshot.items[0];
      if (!first) return false;
      const currentId = queueSnapshot.executionOrder?.[0];
      if (queueSnapshot.items.length === 1 || first.queueItemId === currentId) {
        restartNativeVisit(mediaKey);
        return true;
      }
      ownerStoppedRef.current = false;
      setQueueHasAdvanced(true);
      return rawJumpTo(first.contentId, 0);
    },
  };
  const naturalEndPolicyActions = (mediaKey) => ({
    advance: () => naturalEndActionsRef.current.advance(),
    finish: () => naturalEndActionsRef.current.finish(),
    stop: () => naturalEndActionsRef.current.stop(),
    release: () => naturalEndActionsRef.current.release(),
    restartQueue: () => naturalEndActionsRef.current.restartQueue(mediaKey),
  });
  const naturalAdvance = useCallback(() => {
    const identity = currentMediaGuid ?? completionAssetId ?? 'player-media-unknown';
    // Queue position distinguishes two adjacent entries that intentionally point
    // at the same asset. Returning to the asset after another queue item also
    // remains a fresh natural completion, while duplicate native/watchdog signals
    // for this exact item collapse here.
    const mediaKey = isQueue
      ? `${identity}@${queuePosition ?? 'unknown'}#${remainingVisitCount}`
      : identity;
    if (repeatRestartGateRef.current || completedMediaKeyRef.current === mediaKey) {
      playbackLog('completion-dispatch-duplicate', {
        assetId: completionAssetId,
        consumerRegistered: typeof onPlaybackCompleted === 'function',
      }, { level: 'warn' });
      return;
    }
    completedMediaKeyRef.current = mediaKey;

    const info = { reason: 'natural-end', assetId: completionAssetId,
      ...(completionEvidenceRef.current ? { completion: completionEvidenceRef.current } : {}) };
    completionEvidenceRef.current = null;
    const consumerRegistered = typeof onPlaybackCompleted === 'function';
    playbackLog('completion-dispatch', { assetId: completionAssetId, consumerRegistered }, { level: 'info' });
    if (consumerRegistered) {
      try {
        const pending = onPlaybackCompleted(info);
        if (pending && typeof pending.catch === 'function') {
          pending.catch((error) => {
            playbackLog('completion-consumer-failed', {
              assetId: completionAssetId,
              error: error?.message ?? String(error),
            }, { level: 'warn' });
          });
        }
      } catch (error) {
        playbackLog('completion-consumer-failed', {
          assetId: completionAssetId,
          error: error?.message ?? String(error),
        }, { level: 'warn' });
      }
    }

    // Screen session policy (sleep at end of item, stop after this one,
    // next-episode countdown, end-of-queue stop/repeat/similar). Consulted
    // only when no player-level repeat already decides; see
    // lib/naturalEndPolicy.js. `naturalEndActionsRef` always reads the latest
    // render, so a policy may act later (after a countdown or a fetch).
    const policy = getNaturalEndPolicy(playerInstanceId);
    if (policy && repeatMode !== 'one') {
      const order = queueSnapshot.executionOrder ?? [];
      const byId = new Map(queueSnapshot.items.map((item) => [item.queueItemId, item]));
      const current = byId.get(order[0]) ?? queueSnapshot.items[queueSnapshot.currentIndex] ?? null;
      const next = isQueue ? (byId.get(order[1]) ?? null) : null;
      let handled = false;
      try {
        handled = policy({ isQueue, current, next }, naturalEndPolicyActions(mediaKey)) === true;
      } catch (error) {
        playbackLog('natural-end-policy-failed', { assetId: completionAssetId, error: error?.message ?? String(error) }, { level: 'warn' });
      }
      if (handled) {
        playbackLog('natural-end-policy-handled', { assetId: completionAssetId, hasNext: !!next }, { level: 'info' });
        return;
      }
    }

    const executionOrder = queueSnapshot.executionOrder ?? [];
    const nextVisitRepeatsCurrent = isQueue && (
      (executionOrder.length > 1 && executionOrder[0] === executionOrder[1])
      || (repeatMode === 'all' && queueSnapshot.items.length === 1 && executionOrder.length === 1)
    );
    if (isQueue && repeatMode === 'one') {
      restartNativeVisit(mediaKey);
    } else if (isQueue) {
      advance();
      if (nextVisitRepeatsCurrent) restartNativeVisit(mediaKey);
    }
    else singleAdvance();
  }, [advance, completionAssetId, currentMediaGuid, isQueue, onPlaybackCompleted, queuePosition, queueSnapshot, remainingVisitCount, repeatMode, restartNativeVisit, singleAdvance, playerInstanceId]);

  const onTerminalCandidate = useCallback(({ reason, nativeSeconds, target } = {}) => {
    if (ownerStoppedRef.current || !target || !sameRecoveryTarget(target, recoveryIdentity.getTarget()) || heldForCurrentVisit) return { accepted: false };
    const identity = currentMediaGuid ?? completionAssetId ?? 'player-media-unknown';
    const key = isQueue ? `${identity}@${queuePosition ?? 'unknown'}#${remainingVisitCount}` : identity;
    if (repeatRestartGateRef.current || completedMediaKeyRef.current === key) return { accepted: false };
    const descriptor = effectiveMeta?.contentTimeline;
    const timeline = createContentTimeline({
      catalogDurationSeconds: descriptor ? descriptor.expectedEndSeconds : effectiveMeta?.duration,
      rendererStartSeconds: descriptor?.rendererStartSeconds,
      contentStartSeconds: descriptor?.contentStartSeconds,
      clipStartSeconds: effectiveMeta?.segment?.start ?? descriptor?.clipStartSeconds,
      clipEndSeconds: effectiveMeta?.segment?.end ?? descriptor?.clipEndSeconds,
    });
    const isMovie = !effectiveMeta?.isLive && !singlePlayerProps?.continuous
      && (['video', 'hls_video', 'dash_video'].includes(effectiveMeta?.format)
        || ['video', 'hls_video', 'dash_video'].includes(effectiveMeta?.mediaType));
    const verdict = isMovie ? validateMovieCompletion({ timeline, nativeSeconds })
      : { complete: null, reason: 'completion-unverified' };
    playbackLog('completion-candidate', { reason, nativeSeconds, completion: verdict.reason,
      expectedEndSeconds: timeline.clipEndSeconds ?? timeline.expectedEndSeconds }, { level: 'info' });
    if (verdict.reason === 'timeline-unverified') {
      handleResilienceExhausted({ reason: verdict.reason, attempts: 0 });
      return { accepted: false };
    }
    if (verdict.complete === false) {
      requestRecovery(verdict.reason, { target, forceRemount: true, refreshUrl: true, deferDenied: true,
        seekToIntentMs: toContentSeconds(nativeSeconds, timeline) * 1000 });
      return { accepted: false };
    }
    completionEvidenceRef.current = verdict.reason;
    return { accepted: true };
  }, [recoveryIdentity, currentMediaGuid, completionAssetId, isQueue, queuePosition, remainingVisitCount,
    effectiveMeta, singlePlayerProps?.continuous, handleResilienceExhausted, requestRecovery, heldForCurrentVisit]);

  // Renderers use this only for user-driven navigation and non-completion
  // failures. Keeping it separate from `naturalAdvance` is the contract that
  // makes skip/back/load-failure incapable of earning completion.
  const manualAdvance = isQueue ? advance : singleAdvance;

  // A held movie leaves only through an explicit owner action. Source-wait
  // shortcuts remain available when a focused control does not own the key.
  const sourceWaitSkippable = heldForCurrentVisit || holdRefusals && (
    Boolean(overlayProps?.sourceNotice)
    || (overlayProps?.isExhausted === true && refusalHeldGuid !== null && refusalHeldGuid === currentMediaGuid)
  );
  const skipRefusedSource = useCallback((origin) => {
    if (typeof props.onSkipHeldPlayback === 'function') { props.onSkipHeldPlayback(); return true; }
    if (typeof manualAdvance !== 'function') return false;
    playbackLog('source-wait-skip', {
      key: origin?.key ?? null, queueRemaining: playQueue?.length ?? 0, hasNext: Boolean(isQueue && hasNextQueueItem),
    }, { level: 'info' });
    ownerStoppedRef.current = false;
    manualAdvance();
    return true;
  }, [manualAdvance, playQueue, isQueue, hasNextQueueItem, props.onSkipHeldPlayback]);
  // The Skip pill is only really on screen when the loading overlay renders it
  // (visible, not blacked out); keys are consumed only then.
  const skipPillShowing = sourceWaitSkippable
    && effectiveShader !== 'blackout'
    && (heldForCurrentVisit || (overlayProps?.shouldRender !== false && overlayProps?.isVisible !== false))
    && (!overlayProps?.pauseOverlayActive || overlayProps?.stalled === true || heldForCurrentVisit);
  const skipPillShowingRef = useRef(false);
  skipPillShowingRef.current = skipPillShowing;
  // Skip keys act only when something comes next: on the last item a skip is
  // just an exit, and every host already has one (Back, ✕, keypad 4).
  const skipHasNextRef = useRef(false);
  const playerShellRef = useRef(null);
  // The sleep shader sets pointer-events on while a screen sleeps; a Player
  // underneath must not eat the wake key (OK) meant for the screen.
  const canConsumeSkipKey = useCallback(() => {
    if (!skipPillShowingRef.current || !skipHasNextRef.current) return false;
    return playerIsHitTarget(playerShellRef.current);
  }, []);
  useSourceWaitSkipKeys({
    active: sourceWaitSkippable, onSkip: skipRefusedSource, canConsume: canConsumeSkipKey, rootRef: playerShellRef,
  });

  // Compose onMediaRef so we keep existing external callback semantics
  const handleMediaRef = useCallback((el, registration = {}) => {
    const ownership = registration.ownership ?? null;
    const registrationToken = registration.lifetimeToken ?? null;
    if (!recordNativeNodeOwnership(el, registrationToken)) return;
    const previousNode = exposedMediaRef.current;
    const previousContentId = el && typeof el === 'object'
      ? mediaElementContentIdsRef.current.get(el) ?? null
      : null;
    exposedMediaRef.current = el;
    if (el && typeof el === 'object') {
      const contentId = ownership?.contentId;
      const nextContentId = contentId != null && String(contentId).length > 0
        ? String(contentId)
        : null;
      const registrationChanged = previousNode !== el || previousContentId !== nextContentId;
      if (registrationChanged) {
        mountedMediaGenerationRef.current += 1;
      }
      if (nextContentId != null) {
        mediaElementContentIdsRef.current.set(el, nextContentId);
        if (registrationChanged) {
          mountedMediaRegistrationRef.current = {
            node: el,
            resolvedContentId: nextContentId,
            resolvedGeneration: mountedMediaGenerationRef.current,
            rendererToken: registration.rendererToken ?? null,
            operationProof: false,
            ownerInstanceId: playerInstanceId,
            playbackRevision: issuedOwnerRevisionsRef.current.playbackRevision,
          };
        }
      } else {
        // Unknown is a real state. Never retain ownership from an earlier use
        // of this node or fall back to the requested Player input.
        mediaElementContentIdsRef.current.delete(el);
        mountedMediaRegistrationRef.current = null;
      }
    }
    if (props.onMediaRef) props.onMediaRef(el, ownership);
    tryStartMountedRendererOperation();
    // ESLint's own message says the fix is to destructure specific props, which this already does — do not add `props`
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.onMediaRef, recordNativeNodeOwnership, playerInstanceId, tryStartMountedRendererOperation]);

  const rendererRegistration = useMemo(() => {
    const token = { epoch: nativeRegistrationEpoch };
    controllerRegistrationTokenRef.current = token;
    const isCurrent = () => registrationLifetime.active
      && registrationLifetimeRef.current === registrationLifetime
      && token.epoch === nativeRegistrationEpochRef.current;
    return {
      onController: (controller) => {
        if (!isCurrent() || controllerRegistrationTokenRef.current !== token) {
          playbackLog('controller-registration-stale', { playerInstanceId }, { level: 'debug' });
          return undefined;
        }
        const epoch = nativeRegistrationEpochRef.current;
        const registration = {
          controller,
          // Refreshing callback props alone does not retire a registered
          // controller: its renderer lifetime and admitted node epoch do.
          isCurrent: () => isCurrent() && epoch === nativeRegistrationEpochRef.current,
        };
        controllerRegistrationRef.current = registration;
        playbackLog('controller-registered', { playerInstanceId, epoch }, { level: 'debug' });
        props.onController?.(controller);
        return () => {
          if (controllerRegistrationRef.current !== registration) return;
          controllerRegistrationRef.current = null;
          playbackLog('controller-released', { playerInstanceId, epoch }, { level: 'debug' });
        };
      },
      onMediaRef: (node, ownership) => {
        if (isCurrent()) handleMediaRef(node, {
          ownership,
          lifetimeToken: token,
          rendererToken: ownership?.rendererToken ?? null,
        });
      },
      onRegisterMediaAccess: (access) => {
        if (isCurrent()) handleRegisterMediaAccess(access, token);
      },
    };
    // External notifications retain their existing accepted-controller shape.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [registrationLifetime, nativeRegistrationEpoch, handleMediaRef, handleRegisterMediaAccess, props.onController, playerInstanceId]);

  const withTransport = useCallback((handler, fallback) => {
    const controller = controllerRef.current;
    if (!controller) {
      return typeof fallback === 'function' ? fallback() : null;
    }
    const api = controller.transport || controller;
    if (!api) {
      return typeof fallback === 'function' ? fallback() : null;
    }
    try {
      return handler(api);
    } catch (_) {
      return null;
    }
  }, []);

  const isValidImperativeRef = typeof ref === 'function' || (ref && typeof ref === 'object' && 'current' in ref);
  // Fallback media element lookup for content renderers (ReadalongScroller, etc.)
  // that register via onRegisterMediaAccess but don't set controllerRef.
  // Uses only refs so the imperative handle closure stays fresh without deps.
  const _getMediaElFallback = () =>
    controllerRef.current?.transport?.getMediaEl?.()
    // Content renderers register an accessor without publishing onMediaRef;
    // the exposed node can still belong to the outgoing video renderer.
    || mediaAccessRef.current?.getMediaEl?.()
    || exposedMediaRef.current
    || null;

  const stopOwner = useCallback(() => {
    // Stop retains the queue, so an independently requested Add can still append.
    retireQueueLookups(PLAYBACK_START_QUEUE_OPS);
    acceptRecoveryIntent('stop');
    itemActionStopRevisionRef.current += 1;
    issueOwnerRevision({ playback: true });
    cancelPendingRendererOperation('stop');
    ownerStoppedRef.current = true;
    stoppedSeekRef.current = null;
    const el = _getMediaElFallback();
    try { el?.pause?.(); } catch { /* best-effort native Stop */ }
    try { if (el) el.currentTime = 0; } catch { /* non-seekable source */ }
    return { ok: true };
  }, [cancelPendingRendererOperation, issueOwnerRevision, acceptRecoveryIntent, retireQueueLookups]);

  const playOwner = useCallback(() => {
    const restarting = ownerStoppedRef.current;
    if (restarting) beginRecoveryVisit();
    acceptRecoveryIntent('play');
    ownerStoppedRef.current = false;
    issueOwnerRevision({ playback: true });
    if (playQueue.length === 0 && queueSnapshot.items.length > 0) {
      applyQueueSnapshot(heldQueueStart(queueSnapshot));
      setQueueHasAdvanced(true);
      setTargetTimeSeconds(0);
      return { ok: true };
    }
    const format = effectiveMeta?.format ?? activeSource?.format;
    const live = effectiveMeta?.isLive === true || activeSource?.isLive === true;
    if (restarting && mountedMediaRegistrationRef.current?.node && !live
      && ['audio', 'video', 'hls_video', 'dash_video'].includes(format)) {
      // A new visit commits a fresh native binding. Retired callbacks remain
      // tied to the stopped visit instead of inheriting this Play's target.
      const observerIds = [...mountedOperationObserversRef.current.keys()];
      // A seek made while stopped (a Remote moving the playhead, then Play)
      // is where this visit starts; otherwise the item's start.
      const seekedTo = stoppedSeekRef.current;
      stoppedSeekRef.current = null;
      return beginRendererBoundary({
        operationId: `owner-restart-${++rendererOperationSequenceRef.current}`,
        expectedContentId: mountedMediaRegistrationRef.current.resolvedContentId ?? completionAssetId,
        targetSeconds: Number.isFinite(seekedTo) ? seekedTo : (effectiveMeta?.segment?.start ?? 0),
        autoplay: true,
        requiredObserverIds: observerIds,
        requireObserver: observerIds.length > 0,
        source: 'owner-stop-restart',
        format,
      });
    }
    return withTransport(
      (api) => api.play?.(),
      () => _getMediaElFallback()?.play?.(),
    );
  }, [issueOwnerRevision, withTransport, playQueue, queueSnapshot, applyQueueSnapshot, setTargetTimeSeconds, beginRecoveryVisit, acceptRecoveryIntent,
    effectiveMeta?.format, effectiveMeta?.isLive, effectiveMeta?.segment?.start, activeSource?.format, activeSource?.isLive,
    beginRendererBoundary, completionAssetId]);

  const pauseOwner = useCallback(() => {
    acceptRecoveryIntent('pause');
    issueOwnerRevision({ playback: true });
    return withTransport(
      (api) => api.pause?.(),
      () => _getMediaElFallback()?.pause?.(),
    );
  }, [issueOwnerRevision, withTransport, acceptRecoveryIntent]);

  // While a video is HELD (recovery stopped), play/pause means "try again":
  // the element has nothing to play, and the office keypad has no other way
  // to say it (heldRecoveryModel names this key).
  const heldRetryRef = useRef(null);
  const toggleOwner = useCallback(() => {
    if (heldRetryRef.current?.()) return true;
    acceptRecoveryIntent('play');
    ownerStoppedRef.current = false;
    issueOwnerRevision({ playback: true });
    return withTransport(
      (api) => api.toggle?.(),
      () => {
        const el = _getMediaElFallback();
        if (el) return el.paused ? el.play() : el.pause();
        return null;
      },
    );
  }, [issueOwnerRevision, withTransport, acceptRecoveryIntent]);

  const seekOwner = useCallback((seconds) => {
    // A person's seek: its first stalls are startup, not a delivery deficit.
    ladderSeekRef.current?.('user');
    if (!Number.isFinite(seconds)) return false;
    acceptRecoveryIntent('seek');
    // Seeking away from a completed end makes the next end a new completion.
    completedMediaKeyRef.current = null;
    if (ownerStoppedRef.current) stoppedSeekRef.current = seconds;
    withTransport(
      (api) => api.seek?.(seconds),
      () => { const el = _getMediaElFallback(); if (el) el.currentTime = seconds; },
    );
    return true;
  }, [withTransport, acceptRecoveryIntent]);

  const seekOwnerRelative = useCallback((delta) => {
    if (!Number.isFinite(delta)) return false;
    const el = _getMediaElFallback();
    const current = Number.isFinite(el?.currentTime)
      ? el.currentTime
      : withTransport((api) => api.getCurrentTime?.(), () => 0);
    const duration = Number.isFinite(el?.duration)
      ? el.duration
      : withTransport((api) => api.getDuration?.(), () => null);
    const target = Math.max(0, Number(current || 0) + delta);
    return seekOwner(Number.isFinite(duration) && duration > 0 ? Math.min(target, duration) : target);
  }, [seekOwner, withTransport]);

  const adoptSessionSnapshot = useCallback((incoming, options = {}) => {
    if (options.reason === 'recovery-quality' && !sameRecoveryTarget(options.target, recoveryIdentity.getTarget())) {
      return { ok: false, code: 'PLAYBACK_CHANGED' };
    }
    const prepared = preparePlaybackOwnerAdoption(incoming);
    if (!prepared.valid) return { ok: false, code: 'INVALID_SNAPSHOT', errors: prepared.errors };
    const adopted = prepared.snapshot;
    const adoptedCurrent = adopted.queue.items[adopted.queue.currentIndex] ?? null;
    // A live item has no position to carry (a move, a restore): it mounts at
    // its live edge, with no renderer boundary or start seek, as a local
    // adoption does (PlayerBridge). The boundary refuses live by design.
    const adoptsLive = adoptedCurrent?.isLive === true || adopted.currentItem?.isLive === true;
    // Which observers must ack the new renderer before its operation starts.
    // A caller that names them (the session bridge) is taken as given; a
    // local caller (the held card's Lower quality, the quality ladder) names
    // none, so the Player's own subscribers count, as at the repeat restart
    // and Stop then Play boundaries. With no observer at all the operation
    // starts its own seek; a caller may still insist on one
    // (`requireObserver: true`, a handoff) and then fails closed without it.
    // Before this the operation waited for an observer nobody supplied and
    // the 480p stream played from 0:00 (garage-tv 2026-12-01, plex:696320
    // held at 1743.6 s).
    const observerIds = Array.isArray(options.requiredObserverIds)
      ? options.requiredObserverIds
      : [...mountedOperationObserversRef.current.keys()];
    const boundaryRequest = adoptedCurrent?.contentId == null || adoptsLive ? null : {
      operationId: options.operationId ?? options.transferId,
      expectedContentId: adoptedCurrent.contentId,
      targetSeconds: adopted.position,
      autoplay: options.autoplay !== false,
      requiredObserverIds: observerIds,
      requireObserver: typeof options.requireObserver === 'boolean'
        ? options.requireObserver
        : observerIds.length > 0,
      source: 'legacy-adoption',
      target: options.reason === 'recovery-quality' ? options.target : undefined,
      format: adoptedCurrent.format,
      isLive: adoptedCurrent.isLive === true,
    };
    if (boundaryRequest) {
      const boundaryInspected = inspectRendererBoundaryRequest(boundaryRequest);
      if (!boundaryInspected.ok) return boundaryInspected;
    }
    if (['manual-quality', 'recovery-quality'].includes(options.reason)) {
      if (options.reason === 'manual-quality') acceptRecoveryIntent('manual-quality');
    } else {
      retireQueueLookups();
      beginRecoveryVisit();
    }
    if (!adoptedCurrent) stopOwner();
    else ownerStoppedRef.current = false;
    adoptQueueSnapshot(adopted);
    setQueueHasAdvanced(true);
    setTargetTimeSeconds(adoptsLive ? null : adopted.position);
    if (adoptsLive) playbackLog('adopt-live-edge', { contentId: adoptedCurrent?.contentId ?? null }, { level: 'info' });
    pendingAdoptedConfigRef.current = {
      config: adopted.config,
      queueItemId: adopted.queue.executionOrder[0] ?? null,
    };
    setAdoptedConfigEpoch((epoch) => epoch + 1);
    if (boundaryRequest) beginRendererBoundary(boundaryRequest);
    return { ok: true };
  }, [recoveryIdentity, inspectRendererBoundaryRequest, acceptRecoveryIntent, beginRecoveryVisit, stopOwner, adoptQueueSnapshot, setTargetTimeSeconds, beginRendererBoundary, retireQueueLookups]);

  const retryHeldPlayback = useCallback((expectedTarget) => {
    const current = recoveryIdentity.getTarget();
    if (expectedTarget && (expectedTarget.ownerId !== current.ownerId || expectedTarget.visitId !== current.visitId)) {
      return { ok: false, code: 'PLAYBACK_CHANGED' };
    }
    const retry = resilienceControllerRef.current?.retryFromExhausted ?? overlayProps?.onRetryFromExhausted;
    if (!retry) return { ok: false, code: 'PLAYER_NOT_READY' };
    const result = retry();
    if (result?.ok !== false) { setHeldFailure(null); lastProblemRef.current = null; }
    return result ?? { ok: true };
  }, [resilienceControllerRef, recoveryIdentity, overlayProps?.onRetryFromExhausted]);
  // Quality from the held card: a host with its own dialog (MediaApp) opens
  // it; everywhere else the card offers one "Lower quality" rung, applied
  // straight to the current item (no desktop form on a TV).
  const openHeldQuality = useCallback(() => {
    if (typeof props.onOpenPlaybackQuality === 'function') props.onOpenPlaybackQuality();
  }, [props.onOpenPlaybackQuality]);
  const applyQualityToCurrent = useCallback((quality, { reason = 'manual-quality', target } = {}) => {
    const item = { ...effectiveMeta, contentId: effectiveMeta.contentId ?? effectiveMeta.assetId,
      format: effectiveMeta.format ?? 'video' };
    const ownedQueue = queueSnapshot.items.length ? queueSnapshot : {
      items: [{ ...item, queueItemId: currentMediaGuid, priority: 'queue' }], currentIndex: 0,
      upNextCount: 0, executionOrder: [currentMediaGuid],
    };
    const native = _getMediaElFallback();
    const paused = overlayProps?.userIntent === 'paused'
      || (overlayProps?.userIntent == null && playbackMetrics.pauseIntent !== 'system' && playbackMetrics.isPaused === true);
    // Where the new stream starts: the element's own clock when it maps to
    // content seconds, else the last reported position, else the item's
    // explicit start. Logged so a resume at the wrong place shows its source.
    const nativePosition = readContentPosition(native?.currentTime, effectiveMeta?.contentTimeline);
    const position = nativePosition
      ?? (playbackMetrics.seconds > 0 ? playbackMetrics.seconds : explicitStartSeconds ?? 0);
    const positionSource = nativePosition != null ? 'native'
      : playbackMetrics.seconds > 0 ? 'metrics'
        : explicitStartSeconds != null ? 'explicit' : 'none';
    playbackLog('quality-change-position', { reason, position, source: positionSource, paused }, { level: 'info' });
    const snapshot = { sessionId: playerInstanceId, currentItem: item, queue: ownedQueue,
      position,
      state: paused ? 'paused' : 'playing',
      config: { shuffle: shuffleOn, repeat: repeatMode, shader: effectiveShader,
        volume: sessionVolume * 100, playbackRate: sessionPlaybackRate },
      meta: { ownerId: playerInstanceId, updatedAt: new Date().toISOString() } };
    const result = playbackQualityChange(snapshot, { contentId: item.contentId, quality });
    if (!result.ok) return result;
    const adopted = adoptSessionSnapshot(result.snapshot, { reason, target, autoplay: !paused });
    if (adopted.ok) { setHeldFailure(null); lastProblemRef.current = null; }
    return adopted;
  }, [effectiveMeta, queueSnapshot, currentMediaGuid, playbackMetrics,
    playerInstanceId, shuffleOn, repeatMode, effectiveShader, sessionVolume, sessionPlaybackRate, adoptSessionSnapshot, overlayProps?.userIntent, explicitStartSeconds]);
  const lowerHeldQuality = useCallback((resolution) => {
    playbackLog('held-quality-lowered', { maxResolution: resolution }, { level: 'info' });
    // A quality change replaces every override, so carry the ones already in
    // force (a launch bitrate cap, a forced transcode) and lower only the height.
    return applyQualityToCurrent({ ...normalizePlaybackQuality(effectiveMeta), maxResolution: resolution });
  }, [applyQualityToCurrent, effectiveMeta]);

  // Automatic quality step-down (shared/contracts/media/qualityLadder.mjs):
  // recurring stalls with the buffer growing below real time on a video
  // re-encode replace the stream at a lower rung, keeping position, pause and
  // tracks (the same adoption as Quality, as a recovery action). Off unless
  // player config `adaptive_quality.enabled`. 2026-11-27: a film starved for
  // 8 minutes at 0.68x real time and nothing reacted.
  const qualityLadder = useQualityLadder({
    policy: adaptiveQuality,
    visitKey: currentMediaGuid,
    mediaKey: effectiveMeta?.contentId ?? effectiveMeta?.assetId ?? null,
    readContext: () => {
      let quality = {};
      try { quality = normalizePlaybackQuality(effectiveMeta || {}); } catch { quality = {}; }
      return {
        expectedConversion: effectiveMeta?.expectedConversion ?? null,
        // 'risk-memory' when the server started this visit at a remembered rung.
        qualitySource: effectiveMeta?.qualitySource ?? null,
        quality,
        playingHeight: Number(_getMediaElFallback()?.videoHeight) || null,
      };
    },
    // A step replaces every override, so it carries the ones in force
    // (a person's bitrate cap, adaptive) and lowers resolution and bitrate.
    applyStep: (rung) => {
      let inForce = {};
      try { inForce = normalizePlaybackQuality(effectiveMeta || {}); } catch { inForce = {}; }
      return applyQualityToCurrent({ ...inForce, ...rung },
        { reason: 'recovery-quality', target: recoveryIdentity.getTarget() });
    },
  });
  ladderSeekRef.current = qualityLadder.recordSeek;
  ladderDeliveryRef.current = qualityLadder.recordDelivery;

  // What the held card may offer here (heldRecoveryModel): how this surface is
  // operated, what comes next in this Player's own queue, the playing height.
  const { input: surfaceInput, leveling: surfaceLeveling } = usePlaybackSurface();
  // Loudness leveling, on the screens that ask for it (screen config `audio.leveling`).
  // A renderer registering its element (mediaAccess) is the remount signal.
  // An auxiliary Player (music behind a slideshow, a brief) always plays directly.
  const getLevelingMediaEl = useCallback(() => _getMediaElFallback(), []);
  // A routed element whose audio context closed can never sound again: reload the
  // same item at its position, on a new element.
  const reloadForLostAudio = useCallback((reason) => {
    const seconds = Number(_getMediaElFallback()?.currentTime);
    playbackLog('audio-leveling.reload', { reason, seconds: Number.isFinite(seconds) ? seconds : null }, { level: 'warn' });
    forceSinglePlayerRemount({ seekSeconds: Number.isFinite(seconds) ? seconds : 0, reason: 'audio-context-closed', source: 'audio-leveling' });
  }, [forceSinglePlayerRemount]);
  useAudioLeveling({
    enabled: surfaceLeveling === true && !auxiliary, getMediaEl: getLevelingMediaEl,
    signal: mediaAccess, item: effectiveMeta, onLost: reloadForLostAudio,
  });
  const heldExhausted = heldForCurrentVisit || overlayProps?.isExhausted === true;
  const heldNext = useMemo(() => {
    if (!(isQueue && hasNextQueueItem)) return null;
    const nextId = queueSnapshot.executionOrder?.[1];
    const entry = nextId != null ? queueSnapshot.items.find((it) => it.queueItemId === nextId) : null;
    return { title: entry?.title ?? entry?.label ?? null };
  }, [isQueue, hasNextQueueItem, queueSnapshot]);
  // The picture height, remembered per item: the ladder's last remount leaves
  // a fresh element with no frame (videoHeight 0) at exactly the moment the
  // card needs to know whether a lower rung exists.
  const lastVideoHeightRef = useRef({ guid: null, height: null });
  const liveVideoHeight = Number(_getMediaElFallback()?.videoHeight) || 0;
  if (liveVideoHeight > 0) lastVideoHeightRef.current = { guid: currentMediaGuid, height: liveVideoHeight };
  const heldVideoHeight = heldExhausted && lastVideoHeightRef.current.guid === currentMediaGuid
    ? lastVideoHeightRef.current.height : null;
  skipHasNextRef.current = Boolean(heldNext);
  // While held, play/pause is "try again" — but during the rolling-cap
  // cooldown it is swallowed: a retry would be refused, and play on the dead
  // element does nothing either (the card shows when it will work).
  const heldCooldown = (overlayProps?.retryAfterMs ?? 0) > 0;
  heldRetryRef.current = heldExhausted
    ? () => { if (!heldCooldown) retryHeldPlayback(); return true; }
    : null;
  const autoHeld = useAutoHeldRecovery({
    active: surfaceInput === 'none' && heldExhausted,
    mediaKey: currentMediaGuid,
    retry: () => retryHeldPlayback(),
    skip: heldNext ? () => skipRefusedSource({ key: 'auto' }) : null,
  });

  useImperativeHandle(isValidImperativeRef ? ref : null, () => ({
    retryMediaResilience: retryHeldPlayback,
    getRecoveryIdentity: () => recoveryIdentity,
    getRecoveryTarget: () => recoveryIdentity.getTarget(),
    getProblem: () => lastProblemRef.current,
    seek: (t) => {
      seekOwner(t);
    },
    play: playOwner,
    pause: pauseOwner,
    stop: stopOwner,
    // An owner holding a natural end (countdown, Stop after this one) lets go
    // of the duplicate-completion key so the item's next end is a new end.
    releaseCompletion: () => { completedMediaKeyRef.current = null; },
    toggle: toggleOwner,
    // Fix 1 (bugbash 3A): Expose advance() for external track skip control.
    // Several entries forward is one move (one curtain); see advanceSteps.js.
    advance: (count = 1) => {
      ownerStoppedRef.current = false;
      advanceSteps(count, {
        isQueue,
        hasOnDeck: Boolean(onDeck),
        queueLength: Array.isArray(playQueue) ? playQueue.length : null,
        advance,
        singleAdvance,
      });
    },
    // Original content time is opt-in; legacy transport getCurrentTime stays native.
    getContentTime: () => readContentPosition(_getMediaElFallback()?.currentTime, nowPlayingRef.current?.item?.contentTimeline),
    getCurrentTime: () => {
      const t = withTransport((api) => api.getCurrentTime?.());
      if (Number.isFinite(t)) return t;
      const el = _getMediaElFallback();
      return (el && Number.isFinite(el.currentTime)) ? el.currentTime : 0;
    },
    getDuration: () => {
      const d = withTransport((api) => api.getDuration?.());
      if (Number.isFinite(d)) return d;
      const el = _getMediaElFallback();
      return (el && Number.isFinite(el.duration)) ? el.duration : 0;
    },
    setVolume: setOwnerVolume,
    setPlaybackRate: setOwnerPlaybackRate,
    getVolume: () => sessionVolume,
    // What the element actually plays at (session > item > queue > 1).
    getPlaybackRate: () => effectivePlaybackRate,
    getMediaElement: _getMediaElFallback,
    // What the installed intro holds this title's play request for, or null.
    getRequestHold: readRequestHold,
    // What the installed intro's frame says is provisional ({ contentId, progress }), or null.
    getProvisional: readProvisional,
    getMountedContentId: () => {
      const el = _getMediaElFallback();
      if (!el || typeof el !== 'object') return null;
      return mediaElementContentIdsRef.current.get(el) ?? null;
    },
    getMountedMediaGeneration: () => mountedMediaGenerationRef.current,
    getMountedMediaRegistration: () => (mountedMediaRegistrationRef.current
      ? { ...mountedMediaRegistrationRef.current }
      : null),
    subscribeMountedMediaOperations: (observer) => {
      if (typeof observer !== 'function') return { observerId: null, unsubscribe: () => {} };
      const observerId = `player-observer-${++mountedOperationObserverSequenceRef.current}`;
      mountedOperationObserversRef.current.set(observerId, observer);
      return {
        observerId,
        unsubscribe: () => mountedOperationObserversRef.current.delete(observerId),
      };
    },
    beginRendererBoundary,
    // Read-only now-playing metadata (current item meta + queue coordinates)
    // for external session bridges. Reads a render-mirrored ref — always fresh.
    getNowPlaying: () => (ownerStoppedRef.current
      ? { ...nowPlayingRef.current, item: null, queuePosition: null, stopped: true }
      : nowPlayingRef.current),
    // A bridge consumer must never be able to mutate the live queue owner.
    getQueueSnapshot: () => JSON.parse(JSON.stringify(queueSnapshot)),
    applyQueueSnapshot,
    getQueueConfig: () => ({ shuffle: shuffleOn, repeat: repeatMode }),
    setShader: (value) => {
      setShaderUserCycled(true);
      setShader(value ?? 'default');
    },
    getPlayerInstanceId: () => playerInstanceId,
    // Subtitles and audio language (RQ-STEER-14), for an opted-in owner only.
    getTracks: () => currentTrackState().state,
    setTracks: (selection = {}) => {
      const owner = getTrackOwner(playerInstanceId);
      if (!owner) return { ok: false, code: 'TRACKS_NOT_OWNED' };
      const { state, engine } = currentTrackState();
      const problem = checkSelection(state, selection);
      if (problem) {
        playbackLog('tracks.select-refused', { code: problem, ...selection }, { level: 'warn' });
        return { ok: false, code: problem };
      }
      rememberSelection(resolvedMetaRef.current, state, selection,
        (key) => owner.getPreference?.(key) ?? null, (key, pref) => owner.setPreference?.(key, pref));
      if (state.source === 'plex') {
        const contentId = state.contentId;
        const applied = appliedTracksRef.current?.contentId === contentId ? appliedTracksRef.current.applied : null;
        const burned = !!applied?.subtitle && applied.subtitle !== 'off';
        const chosen = selection.subtitle && selection.subtitle !== 'off'
          ? state.subtitles.find((t) => t.id === selection.subtitle) ?? null : null;
        // A sidecar that already failed on this item is burned instead.
        const failedBefore = !!chosen && sidecarFallbackRef.current.has(`${contentId}:${chosen.id}`);
        const sidecar = chosen && !failedBefore && subtitleDelivery(chosen) === 'sidecar' ? sidecarFor(resolvedMetaRef.current, chosen) : null;
        const audioChange = selection.audio != null && selection.audio !== state.selected.audio;
        explicitTracksRef.current = { contentId, selection: { ...selection }, ...(failedBefore ? { burnSubtitle: true } : {}) };
        if (!audioChange && !burned && (sidecar || selection.subtitle === 'off')) {
          // A text subtitle on or off: the Player draws it; the stream is
          // left exactly as it is (no re-mint, no re-encode).
          const before = sidecarSubtitleRef.current;
          setSidecarSubtitle(sidecar);
          lastPublishedTracksRef.current = null;
          playbackLog('tracks.selected', { contentId, source: 'plex', appliedBy: 'sidecar', ...selection }, { level: 'info' });
          if (sidecar) playbackLog('subtitles.sidecar-chosen', { contentId, streamId: sidecar.streamId, codec: sidecar.codec, explicit: true, on: 'select' }, { level: 'info' });
          else if (before) playbackLog('subtitles.sidecar-detached', { contentId, streamId: before.streamId }, { level: 'info' });
          return { ok: true, appliedBy: 'sidecar' };
        }
        // Audio, an image subtitle, or taking a burned subtitle off: Plex
        // plays the part's selected streams, so re-mint at the same spot
        // (pause state is carried by the remount) with exactly this choice.
        const seconds = Number(withTransport((api) => api.getCurrentTime?.()) ?? _getMediaElFallback()?.currentTime ?? 0);
        playbackLog('tracks.selected', { contentId, source: 'plex', appliedBy: 'restream', seconds, ...selection }, { level: 'info' });
        forceSinglePlayerRemount({ seekSeconds: Number.isFinite(seconds) ? seconds : 0, reason: 'track-change', source: 'tracks' });
        return { ok: true, appliedBy: 'restream' };
      }
      const applied = engine?.select?.(selection) === true;
      playbackLog('tracks.selected', { contentId: state.contentId, source: state.source, applied, ...selection }, { level: applied ? 'info' : 'warn' });
      lastPublishedTracksRef.current = null;
      return applied ? { ok: true, appliedBy: 'engine' } : { ok: false, code: 'TRACK_SELECT_FAILED' };
    },
    getItemActionStopRevision: () => itemActionStopRevisionRef.current,
    getPlaybackIdentity: () => ({
      ownerInstanceId: playerInstanceId,
      playbackRevision: issuedOwnerRevisionsRef.current.playbackRevision,
      queueRevision: issuedOwnerRevisionsRef.current.queueRevision,
    }),
    getOwnerState: () => {
      if (ownerStoppedRef.current) return queueSnapshot.items.length > 0 ? 'ready' : 'idle';
      if (playQueue.length === 0 && queueSnapshot.items.length > 0) return 'ready';
      if (queueSnapshot.items.length === 0 && playQueue.length === 0) return 'idle';
      return null;
    },
    adoptSessionSnapshot,
    stopIfCurrent: (expected, sessionId) => {
      const currentIndex = queueSnapshot.currentIndex;
      const current = currentIndex >= 0 ? queueSnapshot.items[currentIndex] : null;
      const actual = {
        ownerInstanceId: playerInstanceId,
        playbackRevision: issuedOwnerRevisionsRef.current.playbackRevision,
        queueRevision: issuedOwnerRevisionsRef.current.queueRevision,
        sessionId,
        contentId: current?.contentId ?? null,
        queueItemId: current?.queueItemId ?? null,
      };
      if (!samePlaybackOwnerIdentity(expected, actual)) {
        return { ok: false, code: 'SOURCE_CHANGED' };
      }
      return stopOwner();
    },
    getShader: () => queueShader,
    getMediaController: () => controllerRef.current,
    getMediaResilienceController: () => resilienceControllerRef.current,
    getMediaResilienceState: () => resilienceControllerRef.current?.getState?.() || null,
    resetMediaResilience: () => resilienceControllerRef.current?.reset?.(),
    forceMediaReload: (opts) => resilienceControllerRef.current?.forceReload?.(opts),
    forceMediaInfoFetch: (opts) => resilienceControllerRef.current?.forceFetchInfo?.(opts),
    getPlaybackState: () => controllerRef.current?.getPlaybackState?.() || controllerRef.current?.transport?.getPlaybackState?.() || null,
    // BUG-06 fix: Clear stale seek state after zoom operations
    clearPendingAutoSeek: () => {
      controllerRef.current?.transport?.clearPendingAutoSeek?.();
    },
    clearSeekIntent: (reason) => {
      resilienceControllerRef.current?.clearSeekIntent?.(reason);
    },
    seekToItem: (targetContentId, seconds) => {
      if (!isQueue || !targetContentId) return;
      const jumped = rawJumpTo(targetContentId, seconds);
      if (!jumped) return;
      beginRecoveryVisit();
      ownerStoppedRef.current = false;
      setQueueHasAdvanced(true);
      playbackLog('seek-to-item', {
        targetContentId,
        seekSeconds: Number.isFinite(seconds) ? seconds : null,
        fromContentId: effectiveMeta?.contentId ?? effectiveMeta?.assetId ?? null,
      }, { level: 'info' });
    },
  }), [recoveryIdentity, externalRecoveryIdentity, acceptRecoveryIntent, beginRecoveryVisit, isQueue, isShuffle, shuffleOn, repeatMode, advance, singleAdvance, rawJumpTo, sessionVolume, sessionPlaybackRate, effectivePlaybackRate, setOwnerVolume, setOwnerPlaybackRate, effectiveMeta?.assetId, effectiveMeta?.contentId, resilienceControllerRef, withTransport, queueSnapshot, playerInstanceId, queueShader, issueOwnerRevision, adoptQueueSnapshot, applyQueueSnapshot, setTargetTimeSeconds, setShader, setShaderUserCycled, inspectRendererBoundaryRequest, beginRendererBoundary, stopOwner, playOwner, pauseOwner, toggleOwner, seekOwner, currentTrackState, forceSinglePlayerRemount, adoptSessionSnapshot, retryHeldPlayback, onDeck, playQueue]);

  useEffect(() => () => {
    clearRemountTimer();
    cancelPendingRendererOperation('unmount');
    mountedOperationObserversRef.current.clear();
  }, [clearRemountTimer, cancelPendingRendererOperation]);

  // --- On-deck: handle the one queue op this Player owns ---
  const handleQueueOp = useCallback(async (payload = {}) => {
    const { op, contentId, shader: requestedShader } = payload;
    if (op === 'stop') {
      stopOwner();
      return;
    }
    if (op === 'set-config') {
      // Remote shuffle / repeat / volume (screen receiver `media:config-set`). Never interrupts playback.
      const { setting, value } = payload;
      issueOwnerRevision({ queue: true });
      if (setting === 'shuffle') {
        setRemoteShuffle(!!value);
        const reordered = shuffleExecutionOrder(queueSnapshot, !!value);
        if (reordered !== queueSnapshot) applyQueueSnapshot(JSON.parse(JSON.stringify(reordered)));
      }
      else if (setting === 'repeat') { setRepeatMode(value); setIsContinuous(value === 'all'); }
      else if (setting === 'volume') setOwnerVolume(Math.max(0, Math.min(1, Number(value) / 100)));
      else if (setting === 'playbackRate') setOwnerPlaybackRate(Number(value));
      playbackLog('remote-config-applied', { setting, value });
      return;
    }
    if (op === 'play') {
      return playOwner();
    }
    if (op === 'pause') {
      pauseOwner();
      return;
    }
    if (op === 'retry') return retryHeldPlayback(payload.target);
    if (op === 'toggle') {
      return toggleOwner();
    }
    if (op === 'seek-abs') {
      seekOwner(payload.value);
      return;
    }
    if (op === 'seek-rel') {
      seekOwnerRelative(payload.value);
      return;
    }
    if (op === 'go-live') {
      // Only a live stream has an edge to return to; a finite duration is not
      // one (seeking a VOD item to its end would end it and advance the queue).
      if (!(effectiveMeta?.isLive === true || activeSource?.isLive === true)) {
        getActionBus().emit('command-handler-error', {
          commandId: payload.commandId, code: 'NOT_LIVE', error: 'This is not a live stream',
        });
        return;
      }
      const result = seekToLiveEdge(_getMediaElFallback());
      if (!result.ok) {
        getActionBus().emit('command-handler-error', {
          commandId: payload.commandId, code: result.code, error: 'This playback has no live edge to return to',
        });
      }
      return;
    }
    if (op === 'set-rate') {
      // A remote's speed (transport `rate`). The rate is the owner's session
      // rate (kept per show/collection, else per queue or item), so a recovery
      // remount of the same item keeps it. Acked by its outcome.
      const fail = (code, error) => getActionBus().emit('command-handler-error', { commandId: payload.commandId, code, error });
      if (!isPlaybackRate(payload.value)) return fail('INVALID_RATE', 'Playback speed must be from 0.25 to 4 in steps of 0.05');
      const format = effectiveMeta?.format ?? activeSource?.format;
      const mediaType = effectiveMeta?.mediaType ?? activeSource?.mediaType;
      if (effectiveMeta?.isLive === true || activeSource?.isLive === true) {
        playbackLog('remote-rate-refused', { reason: 'live', value: payload.value }, { level: 'info' });
        return fail('RATE_UNSUPPORTED', 'Playback speed cannot change on a live stream');
      }
      // Only a native video or audio renderer applies a rate: a readalong or
      // singalong scroller, an image, an app or an embed would ignore it.
      if (!hasNativePlaybackRenderer(format ?? mediaType ?? 'video')) {
        playbackLog('remote-rate-refused', { reason: 'renderer', format: format ?? mediaType ?? null, value: payload.value }, { level: 'info' });
        return fail('RATE_UNSUPPORTED', "Playback speed can't change for this item");
      }
      setOwnerPlaybackRate(payload.value);
      playbackLog('remote-rate-applied', { value: payload.value, contentId: effectiveMeta?.contentId ?? activeSource?.contentId ?? null }, { level: 'info' });
      getActionBus().emit('media:session-control-applied', { commandId: payload.commandId });
      return;
    }
    if (op === 'skip-prev') {
      ownerStoppedRef.current = false;
      advance(-1);
      return;
    }
    if (op === 'skip-next') {
      // Photo slideshows and held movies route explicit Skip here;
      // this is manual navigation, never a natural end.
      ownerStoppedRef.current = false;
      (isQueue ? advance : singleAdvance)?.();
      return;
    }
    if (!contentId) return;
    if (op !== 'add' && !PLAYBACK_START_QUEUE_OPS.includes(op)) return;

    if (op === 'play-now') retireQueueLookups(PLAYBACK_START_QUEUE_OPS);
    const quality = normalizePlaybackQuality(payload);
    const controller = new AbortController();
    const { signal } = controller;
    pendingQueueLookupsRef.current.set(controller, op);
    // A share's load (shareJob / sharePlaylist): each item it produced carries the share as metadata.
    const share = shareFromParams(payload);
    // A single shared video is not resolved here: its intro holds the play request until the fetch has
    // something to play, and SinglePlayer asks /play then (resolving it now would only pick a stream).
    const singleShare = Boolean(share?.jobId) && !share.playlist && !(op === 'play-now' && payload.clearRest);
    const resolved = await (singleShare ? Promise.resolve({ info: { contentId } }) : resolveQueueCommand(contentId, {
      clearRest: op === 'play-now' && payload.clearRest,
      containerAware: op === 'play-now' && payload.clearRest === undefined,
      shuffle: isShuffleParam(payload.shuffle),
      quality,
      signal,
    }))
      .catch(() => null)
      .finally(() => pendingQueueLookupsRef.current.delete(controller));
    if (signal.aborted) {
      const code = 'PLAYBACK_CHANGED';
      payload.onError?.({ code, error: 'The playback owner changed before the queue command could be applied' });
      return { ok: false, code };
    }
    if (!resolved) {
      payload.onError?.({ code: 'CONTENT_RESOLVE_FAILED', error: 'Content could not be resolved' });
      return;
    }

    const { queue: resolvedQueue, info } = resolved;
    if (resolvedQueue) {
      ownerStoppedRef.current = false;
      setQueueHasAdvanced(true);
      replaceQueue(withItemShares(resolvedQueue.items, share, payload.origin ?? null), { audio: resolvedQueue.audio, startIndex: resolvedQueue.startIndex });
      const aliased = SHADER_ALIASES[requestedShader] ?? requestedShader;
      if (aliased && classes.includes(aliased)) {
        setShader(aliased);
        setShaderUserCycled(true);
      } else {
        // Preserve item-level presentation such as focused slideshow videos.
        setShader('default');
        setShaderUserCycled(false);
      }
      return;
    }
    const item = {
      ...withPlaybackQuality(info, quality),
      id: info.id || info.contentId || contentId,
      contentId,
      thumbnail: info.thumbnail || `/api/v1/display/${contentId}`,
      title: info.title || contentId,
      // A share plays from its start (shareRef.withItemShares), never from the household's playhead, unless the
      // share keeps its items' own resume (`shareResume`, a shared book).
      ...(share ? { share: itemShare(share, 0, payload.origin ?? null), ...(share.resume ? {} : { resume: false }) } : {}),
    };

    // Add mutates only the queue tail. In particular, it must not run the
    // external play/play-next shader reset below: that changes the active
    // playback owner's presentation and issues an unrelated queue revision.
    if (op === 'add') {
      append(item, {
        onApplied: ({ item: appliedItem, queue: appliedQueue }) => payload.onApplied?.({
          ownerInstanceId: playerInstanceId,
          playbackRevision: issuedOwnerRevisionsRef.current.playbackRevision,
          queueRevision: issuedOwnerRevisionsRef.current.queueRevision,
          contentId: appliedItem.contentId,
          queueItemId: appliedItem.queueItemId,
          queueLength: appliedQueue.items.length,
        }),
      });
      return;
    }

    // External queue ops (NFC, voice, button) reset the shader to either the
    // request's override or 'default'. Without this, the shader sticks to
    // whatever the original session was launched with (e.g. a kitchen button
    // that set shader=minimal), which is surprising for users who expect each
    // NFC scan to behave like a fresh launch.
    const aliased = SHADER_ALIASES[requestedShader] ?? requestedShader;
    const targetShader = (aliased && classes.includes(aliased)) ? aliased : 'default';
    if (targetShader !== queueShader) {
      setShader(targetShader);
    }
    // Mark as override so it beats explicitShader in the effectiveShader
    // resolution (otherwise play?.shader from the original launch wins).
    setShaderUserCycled(true);

    if (op === 'play-now') {
      beginRecoveryVisit();
      ownerStoppedRef.current = false;
      setQueueHasAdvanced(true);
      playNow(item);
      return;
    }

    // op === 'play-next' below

    // Dedup: same content as currently-playing → flash, no replace
    const current = playQueue[0];
    if (current && (current.contentId === contentId || current.id === contentId)) {
      flashOnDeck();
      return;
    }
    // Dedup: same content as on-deck → flash, no replace
    if (onDeck && (onDeck.contentId === contentId || onDeck.id === contentId)) {
      flashOnDeck();
      return;
    }
    // Preempt window: if current item just started, replace it in-place.
    // Going through pushOnDeck + advance() races on React state — advance()
    // reads onDeck from a stale closure and ends up walking the underlying
    // queue (e.g. the next track of a multi-track album) instead of jumping
    // to the just-pushed item.
    const el = exposedMediaRef.current;
    const elapsed = el?.currentTime ?? 0;
    if (Number.isFinite(elapsed) && elapsed < (onDeckCfg?.preempt_seconds || 0)) {
      ownerStoppedRef.current = false;
      playNow(item);
      return;
    }

    pushOnDeck(item, { displaceToQueue: !!onDeckCfg?.displace_to_queue });
  }, [queueSnapshot, applyQueueSnapshot, issueOwnerRevision, setRepeatMode, setIsContinuous, setOwnerVolume, setOwnerPlaybackRate, effectiveMeta?.format, effectiveMeta?.mediaType, effectiveMeta?.contentId, activeSource?.format, activeSource?.mediaType, activeSource?.contentId, playQueue, onDeck, onDeckCfg, pushOnDeck, flashOnDeck, playNow, replaceQueue, append, playerInstanceId, queueShader, classes, setShader, setShaderUserCycled, stopOwner, playOwner, pauseOwner, toggleOwner, seekOwner, seekOwnerRelative, advance, isQueue, singleAdvance, effectiveMeta?.isLive, activeSource?.isLive, beginRecoveryVisit, retryHeldPlayback, retireQueueLookups]);

  // Register once in mount order while the ref supplies the latest stateful
  // callback. Re-registering on every queue change would let a background
  // Player steal ownership merely because it advanced a track.
  const queueOpHandlerRef = useRef(handleQueueOp);
  queueOpHandlerRef.current = handleQueueOp;
  useEffect(() => (auxiliary ? undefined : getPlayerQueueOpRegistry().register(
    (payload) => queueOpHandlerRef.current?.(payload), retireQueueLookups
  // `auxiliary` is fixed for a Player's life (it is a role, not state).
  // eslint-disable-next-line react-hooks/exhaustive-deps
  )), []);

  const suppressOverlaysForBlackout = effectiveShader === 'blackout';

  const overlayElements = (overlayProps && !isSelfContainedFormat) ? (
    <>
      <PlayerOverlayLoading
        {...overlayProps}
        held={heldForCurrentVisit}
        // The quality ladder's step says why the picture is reloading.
        linkNotice={qualityLadder.notice ?? overlayProps.linkNotice}
        isExhausted={heldForCurrentVisit || overlayProps.isExhausted}
        shouldRender={heldForCurrentVisit || overlayProps.shouldRender}
        isVisible={heldForCurrentVisit || overlayProps.isVisible}
        onRetryFromExhausted={() => retryHeldPlayback()}
        onOpenQuality={typeof props.onOpenPlaybackQuality === 'function' ? openHeldQuality : null}
        qualityHost={typeof props.onOpenPlaybackQuality === 'function'}
        canChangeQuality={supportsPlaybackQuality(effectiveMeta)}
        onLowerQuality={lowerHeldQuality}
        videoHeight={heldVideoHeight}
        next={heldNext}
        autoAttempt={autoHeld.attempt}
        autoRetryInSec={autoHeld.retryInSec}
        onSkipSource={sourceWaitSkippable ? skipRefusedSource : null}
        effectiveMetaIsNull={!effectiveMeta}
        suppressForBlackout={suppressOverlaysForBlackout}
      />
      <PlayerOverlayPaused
        {...overlayProps}
        isExhausted={heldForCurrentVisit || overlayProps.isExhausted}
        suppressForBlackout={suppressOverlaysForBlackout}
        suppressPauseOverlay={props.suppressPauseOverlay}
      />
      <PlayerOverlayStateDebug {...overlayProps} />
      <PlayerOverlayAutoplayBlocked
        autoplayBlocked={mediaAccess.autoplayBlocked}
        onAutoplayResolved={mediaAccess.onAutoplayResolved}
        suppressForBlackout={suppressOverlaysForBlackout}
      />
    </>
  ) : null;

  const handleRequestRecovery = useCallback((payload = {}) => {
    if (typeof requestRecovery === 'function') {
      requestRecovery(payload?.reason);
    }
  }, [requestRecovery]);

  const playerProps = {
    advance: naturalAdvance,
    manualAdvance,
    clear,
    shader: effectiveShader,
    // Spread after the item's own props, so it wins over the resolved value.
    ...(forceUpscaleEffects ? { upscaleEffects: forceUpscaleEffects } : null),
    volume: effectiveVolume,
    setVolume: setOwnerVolume,
    setShader,
    cycleThroughClasses,
    classes,
    playbackRate: effectivePlaybackRate,
    setPlaybackRate: setOwnerPlaybackRate,
    playbackKeys,
    playerType,
    queuePosition,
    queueLength: isQueue ? playQueue?.length ?? 0 : 0,
    ignoreKeys,
    keyboardOverrides,
    onProgress: props.onProgress,
    onMediaRef: rendererRegistration.onMediaRef,
    onController: rendererRegistration.onController,
    onResolvedMeta: handleResolvedMeta,
    resolveTracks,
    onPlaybackMetrics: handlePlaybackMetrics,
    onDeliveryObservation: handleDeliveryObservation,
    onRegisterMediaAccess: rendererRegistration.onRegisterMediaAccess,
    onRegisterResilienceBridge: handleRegisterResilienceBridge,
    onRequestRecovery: handleRequestRecovery,
    onRequestHold: handleRequestHold,
    onProvisional: handleProvisional,
    onTerminalCandidate,
    onStallEvidence: qualityLadder.onStallEvidence,
    recoveryHeld: heldForCurrentVisit,
    seekToIntentSeconds: targetTimeSeconds,
    onSeekRequestConsumed: handleSeekRequestConsumed,
    remountDiagnostics: activeRemountContext,
    // Recovery-ledger session scope: the SAME key useMediaResilience passes to
    // the ledger, so renderer-level recoveries (dash-error) share its caps.
    resilienceSessionKey: itemSessionKey,
    recoveryIdentity,
    wrapWithContainer: false,
    suppressLocalOverlay: !!overlayElements,
    // Use external session if provided (for multi-player isolation) — that value is
    // the caller's own scheme (FitnessMusicPlayer) and passes through untouched.
    // Otherwise: the ADMITTED player key plus this Player's instance id.
    //
    // Derived from `singlePlayerKey` and not from the raw guid so the storm brake
    // covers this value too. `plexClientSession` is a dep of SinglePlayer's
    // fetchVideoInfoCallback, so a value that keeps moving keeps re-running the
    // metadata fetch — one live /api/v1/play/<id> against Plex per pass — even while
    // the frozen key is holding the <dash-video> still. Reading the admitted key
    // instead means the fetch stops when the remounts do. The key still embeds the
    // remount nonce, so a deliberate recovery remount still mints a fresh session.
    // (Image slideshows hold one key across image→image so ImageFrame can dissolve,
    // and therefore one session value — harmless: they carry no transcode, and their
    // metadata fetch is driven by effectiveContentId, which still moves.)
    //
    // The instance id matters even though nothing reads it yet. The backend ignores
    // `?session=` today (PlexAdapter mints its own identifiers), so a shared value is
    // inert server-side — but the GUID has been content-derived since 2026-08-16, and
    // threading this id end-to-end for observability is a known next step. The day
    // someone wires it, a content-derived value stops being a two-Players-on-one-screen
    // problem and becomes a cross-device one: two browsers playing the same title would
    // compute an identical `<hash>-r0` and hand Plex one session identifier for two
    // independent streams. Cheap to keep per-instance now, expensive to discover later.
    plexClientSession: externalPlexClientSession
      || (currentMediaGuid ? `${singlePlayerKey}#${playerInstanceId}` : null)
  };

  const playerShellClass = ['player', effectiveShader, props.playerType || '']
    .filter(Boolean)
    .join(' ');

  const fallbackContent = overlayElements ? (
    <div className="player-idle-state" />
  ) : (
    <div className="player-idle-state">
      <PlayerOverlayLoading
        shouldRender
        isVisible
        isPaused={false}
        seconds={0}
        stalled={false}
        waitingToPlay
        effectiveMetaIsNull={true}
        showPauseOverlay={false}
        showDebug={false}
        togglePauseOverlay={() => {}}
        plexId={plexId}
        debugContext={{ scope: 'idle' }}
        suppressForBlackout={suppressOverlaysForBlackout}
      />
      <PlayerOverlayPaused
        shouldRender
        isVisible
        pauseOverlayActive
        seconds={0}
        stalled={false}
        waitingToPlay
        togglePauseOverlay={() => {}}
        suppressForBlackout={suppressOverlaysForBlackout}
      />
    </div>
  );

  const audioConfig = play?.audio || queue?.audio || queueAudio || activeSource?.audio || null;
  const currentItemMediaType = activeSource?.mediaType || null;
  const nextMedia = useMemo(() => (
    isQueue && Array.isArray(playQueue) && playQueue.length > 1 ? playQueue[1] : null
  ), [isQueue, playQueue]);

  // Per-item ambient hoisted above the SinglePlayer remount boundary so it can
  // crossfade between items rather than hard-cut on track change.
  const ambientUrl = effectiveMeta?.ambientUrl || null;
  const ambientVolumeFromMeta = Number.isFinite(effectiveMeta?.ambientVolume)
    ? effectiveMeta.ambientVolume
    : 0.1;

  // Sidecar subtitles follow the Player's content clock; drawn only for the
  // item they belong to.
  const currentContentId = resolvedMeta ? (resolvedMeta.id ?? resolvedMeta.contentId ?? null) : null;
  const activeSidecar = sidecarSubtitle && sidecarSubtitle.contentId === currentContentId ? sidecarSubtitle : null;
  const subtitleTime = () => {
    const t = withTransport((api) => api.getCurrentTime?.());
    return Number.isFinite(t) ? t : (_getMediaElFallback()?.currentTime ?? null);
  };
  const handleSidecarFailed = (failed) => {
    // The sidecar could not be read: burn that subtitle in instead, once.
    const key = `${failed?.contentId}:${failed?.streamId}`;
    if (!failed?.streamId || sidecarFallbackRef.current.has(key) || sidecarSubtitleRef.current?.url !== failed.url) return;
    sidecarFallbackRef.current.add(key);
    explicitTracksRef.current = { contentId: failed.contentId, selection: { subtitle: failed.streamId }, burnSubtitle: true };
    setSidecarSubtitle(null);
    const seconds = Number(subtitleTime() ?? 0);
    playbackLog('subtitles.sidecar-fallback-burn', { contentId: failed.contentId, streamId: failed.streamId, seconds }, { level: 'warn' });
    forceSinglePlayerRemount({ seekSeconds: Number.isFinite(seconds) ? seconds : 0, reason: 'track-change', source: 'subtitle-sidecar-failed' });
  };

  const mainContent = sanitizedSinglePlayerProps ? (
    <SinglePlayer
      key={singlePlayerKey}
      {...sanitizedSinglePlayerProps}
      {...playerProps}
      nextMedia={nextMedia}
    />
  ) : fallbackContent;

  const shell = (
    <div className={playerShellClass} ref={playerShellRef}>
      <AmbientLayer ambientUrl={ambientUrl} ambientVolume={ambientVolumeFromMeta} />
      {audioConfig && (
        <AudioLayer
          contentId={audioConfig.contentId}
          behavior={audioConfig.behavior || 'pause'}
          mode={audioConfig.mode || 'hidden'}
          duckLevel={audioConfig.duckLevel}
          currentItemMediaType={currentItemMediaType}
          Player={Player}
          ignoreKeys={ignoreKeys}
        />
      )}
      {overlayElements}
      {mainContent}
      {activeSidecar && (
        <SubtitleOverlay sidecar={activeSidecar} getTime={subtitleTime} onFailed={handleSidecarFailed} />
      )}
      <OnDeckCard key={onDeckFlashKey} item={onDeck} flashKey={onDeckFlashKey} />
    </div>
  );
  return auxiliary
    ? <AuxiliaryPlayerContext.Provider value>{shell}</AuxiliaryPlayerContext.Provider>
    : shell;
});

Player.propTypes = {
  onDeliveryObservation: PropTypes.func,
  play: PropTypes.oneOfType([PropTypes.object, PropTypes.array]),
  queue: PropTypes.oneOfType([PropTypes.object, PropTypes.array]),
  clear: PropTypes.func,
  playbackrate: PropTypes.oneOfType([PropTypes.number, PropTypes.string]),
  playbackKeys: PropTypes.oneOfType([
    PropTypes.arrayOf(PropTypes.string),
    PropTypes.objectOf(PropTypes.arrayOf(PropTypes.string))
  ]),
  queueNavigationKeys: PropTypes.shape({
    previous: PropTypes.string,
    next: PropTypes.string,
  }),
  playerType: PropTypes.string,
  ignoreKeys: PropTypes.bool,
  holdOnRefusal: PropTypes.bool,
  keyboardOverrides: PropTypes.object,
  resilience: PropTypes.shape({
    config: PropTypes.object,
    onStateChange: PropTypes.func,
    controllerRef: PropTypes.shape({ current: PropTypes.any })
  }),
  mediaResilienceConfig: PropTypes.object,
  onResilienceState: PropTypes.func,
  onResilienceEvent: PropTypes.func,
  mediaResilienceRef: PropTypes.shape({ current: PropTypes.any }),
  onProgress: PropTypes.func,
  onMediaRef: PropTypes.func,
  onController: PropTypes.func,
  /** Synchronous semantic notification before natural advance/clear. */
  onPlaybackCompleted: PropTypes.func,
  transcode: PropTypes.oneOf(['auto', 'force']),
  adaptive: PropTypes.bool,
  maxVideoBitrate: PropTypes.oneOfType([PropTypes.number, PropTypes.string]),
  maxResolution: PropTypes.oneOfType([PropTypes.number, PropTypes.string]),
  /** External Plex client session ID for multi-player isolation */
  plexClientSession: PropTypes.string,
  initialRendererOperation: PropTypes.shape({
    operationId: PropTypes.string.isRequired,
    expectedContentId: PropTypes.string.isRequired,
    targetSeconds: PropTypes.number.isRequired,
    autoplay: PropTypes.bool,
    source: PropTypes.string,
    format: PropTypes.string,
    isLive: PropTypes.bool,
  }),
  /**
   * Highest-priority shader override. Set by SurroundHost (via cloneElement)
   * while the surround frame is active for the current item — it beats an
   * explicit dispatch, queue/item metadata, and a manual shader cycle. Not
   * meant to be set by any other caller.
   */
  forceShader: PropTypes.string,
  forceUpscaleEffects: PropTypes.oneOf(['auto', 'blur-only', 'crt-only', 'aggressive', 'none']),
  advanceGate: PropTypes.func
};

export default Player;

// Export components for external use
export { PlayerOverlayLoading } from './components/PlayerOverlayLoading.jsx';
export { PlayerOverlayPaused } from './components/PlayerOverlayPaused.jsx';
export { SinglePlayer } from './components/SinglePlayer.jsx';
export { AudioPlayer } from './renderers/AudioPlayer.jsx';
export { VideoPlayer } from './renderers/VideoPlayer.jsx';
