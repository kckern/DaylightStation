import { usePlayerSessionBinding } from '../../../../../__capabilities/playback/browser/sessions.mjs';
import { usePlaybackTimelineRecorder } from './usePlaybackTimelineRecorder.js';
import { announceWorkoutFinished } from './overlays/useWorkoutCoinCeremony.js';
import { landSessionAfterClose } from './landSessionAfterClose.js';
import React, { useState, useEffect, useRef, useLayoutEffect, useCallback, useMemo } from 'react';
import FitnessSidebar from "./FitnessSidebar.jsx";
import "./FitnessPlayer.scss";
import { useFitness } from "../context/FitnessContext.jsx";
import { Player as Player } from "../../../../media/media/browser/playback.mjs";
import { usePlayerController as usePlayerController } from "../../../../../__capabilities/playback/browser/controller.mjs";
import { DaylightMediaPath, DaylightAPI } from '@/lib/api.mjs';
import FitnessPlayerFooter from "./FitnessPlayerFooter.jsx";
import FitnessPlayerOverlay from "./FitnessPlayerOverlay.jsx";
import { playbackLog } from "../../../../../__capabilities/playback/browser/contracts.mjs";
import { useFitnessVolumeControls } from "../nav/useFitnessVolumeControls.js";
import { resolveContentId, durationFromSeconds } from "../../../../../__capabilities/playback/browser/contracts.mjs";
import { resolvePause, PAUSE_REASON } from "../../../../../__capabilities/playback/browser/player-support/gate/pauseArbiter.js";
import { GATE_ID } from "../../../../../__capabilities/playback/browser/player-support/gate/gateIds.js";
import FitnessChart from "../widgets/FitnessChart/index.jsx";
import FitnessChartBackButton from "./FitnessChartBackButton.jsx";
import { resolvePostEpisodeRedirect } from "./postEpisodeRedirect.js";
import { makeCloseGuard } from "./closeGuard.js";
import { useGovernanceProgressEnforcer } from "./governanceProgressEnforcer.js";
import { decideVoiceMemoPause } from "./voiceMemoPauseDecision.js";
import { useCloseWatchdog } from "../../../../../__capabilities/playback/browser/lifecycle.mjs";
import { useMediaAmplifier } from "../components/useMediaAmplifier.js";
import { FitnessPlayerFrame } from "./frames/index.js";
import { useVolumeSync } from "../hooks/useVolumeSync.js";
import { useGovernanceAudioDuck } from "./hooks/useGovernanceAudioDuck.js";
import { installCueAudioUnlock } from "./hooks/audioCuePlayer.js";
import UnlockPrompt from "./overlays/UnlockPrompt.jsx";
import { registerPlaybackTarget } from "../lib/remoteButtons/remotePlaybackTarget.js";
import { decideFooterPlayPause } from "./footer/footerPlayPause.js";
import { snapToTouchLevel, linearVolumeFromLevel, linearLevelFromVolume } from "../../../../../__capabilities/playback/browser/volume/touchVolumeModel.js";
import PresenceGateNotice from "./overlays/PresenceGateNotice.jsx";
import PlaybackBudgetNotice from "./overlays/PlaybackBudgetNotice.jsx";
import usePresenceGate from "../hooks/usePresenceGate.js";
import usePresenceGatePrompt from "./usePresenceGatePrompt.js";
import { useIdentity } from "../identity/useIdentity.js";
import { shouldBypassGovernance, applyGovernanceBypass } from "./governanceBypass.js";
import { isKioskEnv } from '@/lib/kioskEnv.js';
import { useRenderProfiler } from "../hooks/fitness/useRenderProfiler.js";
import usePlayerFrameCapture from "../hooks/fitness/usePlayerFrameCapture.js";
import useContentMode from "../hooks/fitness/useContentMode.js";
import SessionCameraCapture from "./SessionCameraCapture.jsx";
import { getLogger } from '@/lib/logging/Logger.js';
import { computeCycleDimStyle } from "./cycleDimStyle.js";
import { computeStudyDims } from "./studyLayout.js";
import { computeAllowLoadingOverlayFullscreen } from "./loadingOverlayFullscreenGate.js";
import { useScreenDataRefetch } from "../../../../../__capabilities/screen-host/browser/data.mjs";
import useLoopWindow from "./hooks/useLoopWindow.js";
import { originTileImage, browseContainerIdOf } from "./episodeQueueItem.js";
import { fitnessPlayContext, riderIdsOf } from "./fitnessPlayContext.js";
import StudyControls from "./footer/StudyControls.jsx";

// Helper function to generate Plex thumbnail URLs for specific timestamps
const generateThumbnailUrl = (plexObj, timeInSeconds) => {
  
  if (!plexObj) {
    // Generate a fallback SVG with timestamp
    return generateFallbackThumbnail(timeInSeconds);
  }
  
  try {
    // Convert seconds to milliseconds (Plex uses milliseconds for timestamps)
    const timeInMillis = Math.floor(timeInSeconds * 1000);
    
    // Check for available properties to use in URL generation
    let thumbId = plexObj.thumbId || null;
    let image = plexObj.image || null;
    let plexId = typeof plexObj === 'object' ? plexObj.id || plexObj.plex : plexObj;

    // Basic logging

    // Option 1: Use thumbId directly with library/parts pattern (best quality)
    if (thumbId) {
      // Ensure thumbId is treated as a number not a string for consistency
      const numericThumbId = parseInt(thumbId, 10);
      // The raw index frame, not photo/:/transcode. Plex's frames are already
      // 320x180, and the transcoder 400s on some parts whose frames serve fine
      // raw (part 739161, Sonic & Sega All Stars Racing, 2026-09-25).
      return DaylightMediaPath(`/api/v1/proxy/plex/library/parts/${numericThumbId}/indexes/sd/${timeInMillis}`);
    }

    // Option 2: If we have plexId, use library/metadata pattern
    if (plexId) {
      return DaylightMediaPath(`/api/v1/proxy/plex/photo/:/transcode?width=240&height=135&minSize=1&upscale=1&url=/library/metadata/${plexId}/thumb/${timeInMillis}`);
    }
    
    // Option 3: If we have an image URL that already has a timestamp, replace the timestamp
    if (image && image.includes('/thumb/')) {
      // Replace the existing timestamp with our new one
      return image.replace(/\/thumb\/\d+/, `/thumb/${timeInMillis}`);
    }
    
    // Option 4: Last resort fallback
    return generateFallbackThumbnail(timeInSeconds);
  } catch (error) {
    playbackLog('fitness-thumbnail-error', {
      message: error?.message || 'thumbnail-generation-error',
      timeInSeconds,
      plexId: typeof plexObj === 'object' ? (plexObj?.id || plexObj?.plex || null) : plexObj || null
    }, { level: 'error' });
    return generateFallbackThumbnail(timeInSeconds);
  }
};

// Generate a fallback thumbnail with timestamp when Plex thumbnail is unavailable
const generateFallbackThumbnail = (timeInSeconds) => {
  // Create formatted time display (MM:SS)
  const minutes = Math.floor(timeInSeconds / 60);
  const seconds = Math.floor(timeInSeconds % 60);
  const formattedTime = `${minutes}:${seconds.toString().padStart(2, '0')}`;
  
  // Calculate percentage position in video (assuming 10-minute default if we don't know)
  const defaultDuration = 600; // 10 minutes
  const percentage = Math.min(Math.floor((timeInSeconds / defaultDuration) * 100), 100);
  
  // Generate an SVG with the timestamp and a visual indicator
  return `data:image/svg+xml;utf8,${encodeURIComponent(`
    <svg xmlns="http://www.w3.org/2000/svg" width="240" height="135" viewBox="0 0 240 135">
      <defs>
        <linearGradient id="grad" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" style="stop-color:#1f1f1f;stop-opacity:1" />
          <stop offset="100%" style="stop-color:#282828;stop-opacity:1" />
        </linearGradient>
      </defs>
      <rect width="240" height="135" fill="url(#grad)" />
      <rect x="20" y="95" width="200" height="8" rx="4" ry="4" fill="#444" />
      <rect x="20" y="95" width="${percentage * 2}" height="8" rx="4" ry="4" fill="#0084ff" />
      <text x="120" y="67.5" font-family="Arial" font-size="24" fill="#ffffff" text-anchor="middle" dominant-baseline="middle">${formattedTime}</text>
      <text x="120" y="110" font-family="Arial" font-size="12" fill="#aaaaaa" text-anchor="middle" dominant-baseline="middle">${percentage}%</text>
      <path d="M120 35 L135 60 L105 60 Z" fill="#ffffff" />
    </svg>
  `)}`;
};

// Helper function to format time in MM:SS or HH:MM:SS format
const formatTime = (seconds) => {
  if (!seconds || isNaN(seconds)) return '00:00';
  
  const hrs = Math.floor(seconds / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  const secs = Math.floor(seconds % 60);
  
  if (hrs > 0) {
    return `${hrs.toString().padStart(2, '0')}:${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
  }
  
  return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
};

// Lock name for the playback-budget admin unlock (registerAdmin: any users.admin).
const PLAYBACK_BUDGET_LOCK = 'playback_budget';

const DEFAULT_SIDEBAR = 250;

// Resilience statuses in which the video is not playing but nobody paused it.
const VIDEO_LOADING_STATUSES = new Set(['startup', 'recovering', 'stalling', 'exhausted']);

const FITNESS_MAX_VIDEO_BITRATE = null;

const FitnessPlayer = ({ playQueue, setPlayQueue, viewportRef, nogovern = false, onSessionEndRedirect = null, onSchoolAttemptClosed = null }) => {
  useRenderProfiler('FitnessPlayer');
  const logger = useMemo(() => getLogger().child({ component: 'FitnessPlayer' }), []);
  const mainPlayerRef = useRef(null);
  const contentRef = useRef(null);
  const footerRef = useRef(null);
  const [videoDims, setVideoDims] = useState({ width: 0, height: 0, hideFooter: false, footerHeight: 0 });
  // Sidebar is no longer resizable; width is driven by context size mode
  const [sidebarSide] = useState('right'); // 'left' | 'right'
  // Mode: fullscreen (no sidebar/ no footer) or normal (standard layout)
  const [playerMode, setPlayerMode] = useState('normal'); // 'fullscreen' | 'normal'
  const lastNonFullscreenRef = useRef('normal');
  const hasInitializedLayoutRef = useRef(false); // Prevent auto-fullscreen on initial render
  // Resizing removed per spec
  // Declare hooks
  const [currentItem, setCurrentItem] = useState(null);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [isPaused, setIsPaused] = useState(false);
  const [resilienceState, setResilienceState] = useState(null);
  const [playerElementKey] = useState(0);
  // Layout adaptation state
  const [stackMode, setStackMode] = useState(false); // layout adaptation flag
  // Footer aspect (width/height) hysteresis thresholds
  // When the footer becomes "too tall" relative to width (low aspect ratio) we enter stack mode.
  // Using width/height so a wider, shorter footer has a HIGHER aspect value.
  const FOOTER_ASPECT_ENTER = 4.0; // enter stack when ratio drops below this
  const FOOTER_ASPECT_EXIT  = 4.5; // exit stack when ratio rises above this (hysteresis ~12%)
  const stackEvalRef = useRef({ lastFooterAspect: null, lastComputeTs: 0, pending: false });
  const measureRafRef = useRef(null);
  const computeRef = useRef(null); // expose compute so other effects can trigger it safely
  const pendingCloseRef = useRef(false); // Track pending close for voice memo guard (4A fix)
  const closeGuardRef = useRef(makeCloseGuard()); // Single-shot guard so executeClose can't fire twice
  // BUG-04 Fix: Use high-res timestamp guard to prevent runaway touch events from previous views
  const mountTimeRef = useRef(performance.now());
  const {
    fitnessPlayQueue,
    setFitnessPlayQueue,
    sidebarSizeMode,
    videoPlayerPaused,
    setVideoPlayerPaused,
    setVideoLoading,
    setGovernanceMedia,
    governanceState,
    setGovernanceBypassed,
    plexConfig,
    fitnessSessionInstance,
    transportRecovery,
    transportPause,
    transportStopped,
    voiceMemoOverlayState, // 4A: Voice memo overlay state for exit guard
    voiceMemos, // 4B: Voice memos for 15-minute rule
    openVoiceMemoCapture, // 4B: Open voice memo prompt
    participantRoster: contextParticipantRoster,
    registerVideoPlayer,
    setCurrentMedia,
    setCaptureDisabled,
    trackRecentlyPlayed,
    emitAppEvent,
    fitnessConfiguration,
    playbackBudget,
  } = useFitness() || {};
  const refetchScreenData = useScreenDataRefetch();
  const playerRef = useRef(null); // imperative Player API
  // Fleet reporting needs the Player handle, not the raw video stored in fitness context.
  usePlayerSessionBinding(() => playerRef.current);

  // Realtime player-frame capture for the session time-lapse (role:'player').
  // Mirrors the webcam capture; reuses the same save_screenshot pipeline.
  const timelapseCfg = (fitnessConfiguration?.fitness || fitnessConfiguration || {})?.timelapse || {};
  // Study-mode layout config (footer share, etc). Task 9 reuses this exact binding.
  const studyCfg = (fitnessConfiguration?.fitness || fitnessConfiguration || {})?.study_mode || {};

  // Content mode drives capture suppression and the study UX. `resolved` is false while
  // labels are still being fetched for items that arrived without them — capture stays
  // off until then, so an unresolvable item fails safe rather than recording.
  const contentMode = useContentMode(currentItem, plexConfig);
  const captureAllowed = timelapseCfg.enabled !== false
    && contentMode.resolved
    && !contentMode.captureDisabled;

  usePlayerFrameCapture({
    sessionId: fitnessSessionInstance?.sessionId ?? null,
    intervalMs: Number.isFinite(timelapseCfg.capture_interval_ms) ? timelapseCfg.capture_interval_ms : 1000,
    enabled: captureAllowed
  });

  // Publish capture suppression so consumers OUTSIDE the player (the module menu, the
  // camera widget) can honour it. manifest.requires is decorative — it gates nothing —
  // so this is the actual mechanism. Unresolved content mode publishes as disabled to
  // preserve the fail-closed privacy invariant while labels are still loading.
  // The cleanup is load-bearing, not hygiene: this flag is app-wide context state, and
  // nothing else ever clears it. Without the reset, closing the player after an
  // Instructional item leaves `captureDisabled` true for the rest of the session — the
  // camera_view widget stays withheld everywhere until some other player happens to mount
  // and publish `false`. Suppression is scoped to a playing item, so it ends with the
  // player.
  //
  // The cleanup also runs between dep changes (e.g. `resolved` flipping false -> true),
  // which is harmless: React batches the cleanup's `false` and the re-run's `true` into a
  // single commit, so no consumer ever observes a transient `false` and no capture window
  // opens. In-player capture does not read this flag at all — `usePlayerFrameCapture`
  // above is gated on `captureAllowed` directly.
  useEffect(() => {
    setCaptureDisabled?.(contentMode.resolved ? contentMode.captureDisabled : true);
    return () => setCaptureDisabled?.(false);
  }, [contentMode.resolved, contentMode.captureDisabled, setCaptureDisabled]);

  const [mediaElement, setMediaElement] = useState(null);

  // Track media element replacements so boost can rebind after player remounts
  // MEMORY LEAK FIX: Empty dependency array - playerRef is a useRef (stable reference)
  // and should never be a dependency. This effect runs once on mount and cleans up on unmount.
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    let cancelled = false;
    const updateElement = () => {
      const next = playerRef?.current?.getMediaElement?.() || null;
      setMediaElement((prev) => (prev === next ? prev : next));
    };
    updateElement();
    const intervalId = window.setInterval(() => {
      if (!cancelled) updateElement();
    }, 500);
    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
    };
  }, []);  

  // Sync media element ref for context
  useEffect(() => {
    registerVideoPlayer(mediaElement);
  }, [mediaElement, registerVideoPlayer]);

  const seekIntentRef = useRef(null); // Track seek/resume intent to override actual time
  const [isSeeking, setIsSeeking] = useState(false);
  const seekTimeoutRef = useRef(null);
  const lastPauseToggleRef = useRef(0);
  const PAUSE_DEBOUNCE_MS = 150;
  const thumbnailsCommitRef = useRef(null); // will hold commit function from FitnessPlayerFooterSeekThumbnails
  const thumbnailsGetTimeRef = useRef(null); // will hold function to get current display time from thumbnails
  const renderCountRef = useRef(0);
  const loggedVideoMediaRef = useRef(null);
  const mediaDebounceRef = useRef(null);
  const currentMediaRef = useRef(null);
  const autoplayRef = useRef(false);
  const governanceRef = useRef(null);
  const queueSizeRef = useRef(0);
  const queue = useMemo(() => playQueue || fitnessPlayQueue || [], [playQueue, fitnessPlayQueue]);
  const queueSize = Array.isArray(queue) ? queue.length : 0;
  const setQueue = setPlayQueue || setFitnessPlayQueue;
  const {
    seek: seekTo,
    getCurrentTime: getPlayerTime,
    getDuration: getPlayerDuration,
    pause: pausePlayback,
    play: playPlayback
  } = usePlayerController(playerRef);
  const lastKnownTimeRef = useRef(0);
  const statusUpdateRef = useRef({ lastSent: 0, inflight: false, endSent: false });
  // Config-driven locks map (e.g. { governance_bypass: ['user_1'], skip_content: [...] }).
  // A lock is ACTIVE iff its value is a non-empty array of authorized usernames.
  // Mirrors FitnessShow (Task 4.2). Absent/empty lock ⇒ no in-player Skip/Unlock
  // button, so today's behavior is unchanged.
  const locks = useMemo(() => {
    const cfg = fitnessConfiguration || {};
    return cfg.locks || cfg.fitness?.locks || {};
  }, [fitnessConfiguration]);
  // Kiosk-bound: locks only apply on the garage kiosk (unlocked in dev/test).
  const isLockActive = useCallback(
    (lockName) => isKioskEnv() && Array.isArray(locks?.[lockName]) && locks[lockName].length > 0,
    [locks]
  );

  // Runtime governance bypass granted by an in-player fingerprint unlock. Unlike
  // the session-sticky `nogovern` prop, this releases only the CURRENTLY-PLAYING
  // lock — it is cleared when the next item starts (see effect below), so one
  // unlock cannot silently disable governance for the rest of the session.
  const [bypassActive, setBypassActive] = useState(false);
  const { registerUnlock, registerAdmin, unlockState, unlockedUser, clearUnlock, phase: emergencyPhase } = useIdentity();
  const [unlockPromptOpen, setUnlockPromptOpen] = useState(false);

  // GovernanceEngine is the sole authority for lock decisions (SSoT). Governance
  // is bypassed when the sticky `nogovern` prop is set, a runtime fingerprint
  // bypass is active, OR the current queue item was tagged `nogovern` by
  // FitnessShow after a granted governance_bypass unlock (completes the T4.2 seam).
  const governanceBypassed = shouldBypassGovernance({
    nogovernProp: nogovern,
    bypassActive,
    itemNogovern: Boolean(currentItem?.nogovern)
  });
  // Publish the bypass to FitnessContext, which applies it to the `governanceState`
  // every other consumer reads — above all the playback-budget meter, which holds
  // the media whenever it sees `videoLocked`. A bypass applied only here released
  // the lock screen while the meter kept pausing the video (2026-11-20).
  useEffect(() => {
    setGovernanceBypassed?.(governanceBypassed);
  }, [governanceBypassed, setGovernanceBypassed]);
  useEffect(() => () => { setGovernanceBypassed?.(false); }, [setGovernanceBypassed]);
  // Same function, same flag, applied to this render too, so the player never sees
  // a locked frame in the one render before the context catches up. Idempotent on
  // the context's already-bypassed state. Lock-driven side channels (audioDuck /
  // challenge / deadline) are nulled by applyGovernanceBypass.
  const effectiveGovernanceState = useMemo(
    () => applyGovernanceBypass(governanceState, governanceBypassed),
    [governanceBypassed, governanceState]
  );

  // Clear a runtime bypass when the playing item changes so it never leaks past
  // the lock it was granted for. (The per-item `currentItem.nogovern` flag is
  // naturally scoped; the sticky `nogovern` prop intentionally persists.)
  const currentItemId = currentItem ? currentItem.id : null;
  useEffect(() => {
    setBypassActive(false);
  }, [currentItemId]);
  // Track the current item id so an in-flight unlock that resolves after the
  // item changed can bail instead of granting a bypass to the wrong item.
  const currentItemIdRef = useRef(currentItemId);
  useEffect(() => {
    currentItemIdRef.current = currentItemId;
  }, [currentItemId]);

  // In-player Skip/Unlock: request a governance_bypass fingerprint. On match,
  // release the current lock by flipping the runtime bypass. Denied/cancel/
  // timeout leaves governance locked. Guarded so a tap is ignored while a prompt
  // is already open.
  const openGovernanceUnlock = useCallback(() => {
    if (unlockPromptOpen) return;
    const reqItemId = currentItemIdRef.current; // guard against a post-item-change resolve
    logger.info('governance.unlock_tap', { lock: 'governance_bypass', contentId: currentItem?.id || null });
    setUnlockPromptOpen(true);
    registerUnlock('governance_bypass').then((result) => {
      // The item changed while scanning — don't grant a bypass to the new item.
      if (currentItemIdRef.current !== reqItemId) {
        setUnlockPromptOpen(false);
        clearUnlock();
        return;
      }
      if (result?.matched) {
        logger.info('governance.bypass_granted', { userId: result.userId, contentId: currentItem?.id || null });
        setBypassActive(true);
        setUnlockPromptOpen(false);
        clearUnlock();
      } else {
        logger.info('governance.bypass_denied', { reason: result?.reason || null });
      }
      // matched:false — leave the prompt showing the denied state; the user
      // dismisses via cancel/close (closeGovernanceUnlock).
    });
  }, [unlockPromptOpen, registerUnlock, clearUnlock, currentItem, logger]);

  // Playback-budget admin unlock: the cover over a budget hold ("checking",
  // "unavailable", "exhausted") always offers it, so a child is never left on a
  // waiting screen with no way forward. Same admin fingerprint as the presence
  // gate (registerAdmin, any users.admin). A match lifts the budget for THIS
  // item only (usePlaybackBudget.grantOverride); the next item is metered again.
  const [budgetPromptOpen, setBudgetPromptOpen] = useState(false);
  const openBudgetUnlock = useCallback(() => {
    if (budgetPromptOpen || typeof registerAdmin !== 'function') return;
    const reqItemId = currentItemIdRef.current;
    logger.info('fitness.playback_budget.unlock_tap', { status: playbackBudget?.status ?? null, contentId: currentItem?.id || null });
    setBudgetPromptOpen(true);
    Promise.resolve(registerAdmin(PLAYBACK_BUDGET_LOCK)).then((verdict) => {
      setBudgetPromptOpen(false);
      if (currentItemIdRef.current !== reqItemId) { clearUnlock(); return; }
      if (verdict?.matched) {
        playbackBudget?.grantOverride?.({ userId: verdict.userId ?? null });
        logger.info('fitness.playback_budget.unlocked', { userId: verdict.userId ?? null, contentId: currentItem?.id || null });
        clearUnlock();
        return;
      }
      logger.info('fitness.playback_budget.unlock_dismissed', { reason: verdict?.reason || null });
    });
  }, [budgetPromptOpen, registerAdmin, clearUnlock, playbackBudget, currentItem, logger]);

  const closeGovernanceUnlock = useCallback(() => {
    setUnlockPromptOpen(false);
    clearUnlock();
  }, [clearUnlock]);

  // Gate the overlay button on a configured, active governance_bypass lock. When
  // the lock is absent/empty we pass no handler ⇒ no button ⇒ today's behavior.
  const governanceUnlockHandler = isLockActive('governance_bypass') ? openGovernanceUnlock : null;

  // Live content starts through exercise governance. Fingerprint content
  // authorization is reserved for Fitness Home session replays.
  const budgetBlocked = Boolean(playbackBudget?.blocked);

  // Presence gate (fitness config `presence_gate`): while the supervising adult
  // is away, STARTING an item needs an admin fingerprint. Admission is per item
  // and sticky — the adult leaving mid-video never pauses what is playing.
  const presenceGate = usePresenceGate('play');
  const presenceDismissRef = useRef(null);
  const presencePrompt = usePresenceGatePrompt(presenceGate, currentItemId != null ? String(currentItemId) : null, {
    kind: 'play',
    onDismiss: () => presenceDismissRef.current?.(),
  });
  const presenceBlocked = presencePrompt.blocked;
  // Holds that are not exercise governance: they pause and refuse autoplay alike.
  const transportHeld = !!transportPause || !!transportStopped || ['recovering', 'lost'].includes(transportRecovery?.state);
  const externalHold = budgetBlocked || presenceBlocked || transportHeld;
  const videoHeld = Boolean(effectiveGovernanceState?.videoLocked) || externalHold;

  const [showChart, setShowChart] = useState(true);

  // Use participantRoster from context, with session roster as fallback for immediate data
  // This eliminates brief "Waiting for participants" flash when roster exists but context hasn't updated
  const sessionRoster = fitnessSessionInstance?.roster;
  // Read at report time through a ref, so the riders on a play report are the
  // ones riding now without the roster churning postEpisodeStatus' identity.
  const playRosterRef = useRef(null);
  playRosterRef.current = Array.isArray(contextParticipantRoster) && contextParticipantRoster.length > 0
    ? contextParticipantRoster
    : sessionRoster;

  renderCountRef.current += 1;

  const govStatus = typeof effectiveGovernanceState?.status === 'string' ? effectiveGovernanceState.status.toLowerCase() : '';

  const playerContentClassName = useMemo(() => {
    const classes = ['fitness-player-content'];
    if (govStatus === 'locked') {
      classes.push('governance-filter-critical');
    }
    if (govStatus) {
      classes.push(`governance-status-${govStatus}`);
    }
    return classes.join(' ');
  }, [govStatus]);


  const pauseDecision = useMemo(() => resolvePause({
    seeking: { active: isSeeking },
    // Exercise and allowance are independent gates with stable telemetry ids.
    gates: [
      { blocked: Boolean(effectiveGovernanceState?.videoLocked), id: GATE_ID.GOVERNANCE, seekCeiling: null },
      { blocked: budgetBlocked, id: GATE_ID.PLAYBACK_BUDGET, seekCeiling: null },
      { blocked: presenceBlocked, id: GATE_ID.PRESENCE, seekCeiling: null },
      { blocked: transportHeld, id: 'sensor_transport', seekCeiling: null },
    ],
    resilience: {
      stalled: resilienceState?.stalled,
      waiting: resilienceState?.waitingToPlay
    },
    user: { paused: isPaused }
  }), [isSeeking, videoHeld, budgetBlocked, presenceBlocked, transportHeld, effectiveGovernanceState?.videoLocked, resilienceState?.stalled, resilienceState?.waitingToPlay, isPaused]);

  const governancePaused = pauseDecision.reason === PAUSE_REASON.GATE && pauseDecision.gate === GATE_ID.GOVERNANCE && pauseDecision.paused;
  // Live governance verdict for callbacks. Handlers handed to <Player> can
  // outlive the render that created them; they must use enforce/isGovernanceLocked,
  // never the captured `governancePaused` (2026-09-22: a dead closure kept pausing).
  const {
    enforce: enforceGovernance,
    isLocked: isGovernanceLocked,
  } = useGovernanceProgressEnforcer({
    governancePaused: governancePaused || externalHold,
    pausePlayback,
    setVideoPlayerPaused,
    logger,
    getContext: () => ({
      governanceStatus: effectiveGovernanceState?.status ?? null,
      videoLocked: Boolean(effectiveGovernanceState?.videoLocked),
    }),
    // Other owners of videoPlayerPaused: on unmount the enforcer must not clear
    // a pause the voice memo overlay or EmergencyPlaybackController still holds.
    // Module pause requests via useFitnessModule's `pauseVideo` (no callers
    // today) are NOT vetoed here.
    isPauseHeldElsewhere: () => Boolean(voiceMemoOverlayState?.open)
      || Boolean(emergencyPhase && emergencyPhase !== 'normal'),
  });

  // Drive the governance stall-pause off the live resilience state. GovernanceEngine
  // subscribes to playback:stalled/playback:recovered to pause its penalty timers
  // while video can't progress; previously the only emitter was a stall hook that
  // never fired, so this protection never engaged.
  //
  // resilienceState.stalled is isStalled||isBuffering, so it flips on routine
  // sub-second DASH buffering. Debounce the stalled edge so only a *sustained*
  // stall pauses governance timers (matching the ~3s threshold of the retired
  // detector); recovery is emitted immediately when the stall clears.
  const stallEmitTimerRef = useRef(null);
  const stallEmittedRef = useRef(false);
  const stallItemIdRef = useRef(null);
  useEffect(() => {
    const itemId = currentItem ? currentItem.id : null;
    const buildInfo = () => ({
      mediaKey: resolveContentId(resilienceState?.meta || currentItem),
      status: resilienceState?.status || null
    });
    // Media changed (e.g. queue advance): reset the debounce so the new item
    // starts clean. If a stall was outstanding for the outgoing item, emit
    // recovered first so governance timers don't stay paused across the swap.
    if (itemId !== stallItemIdRef.current) {
      stallItemIdRef.current = itemId;
      if (stallEmitTimerRef.current) {
        clearTimeout(stallEmitTimerRef.current);
        stallEmitTimerRef.current = null;
      }
      if (stallEmittedRef.current) {
        stallEmittedRef.current = false;
        emitAppEvent?.('playback:recovered', { mediaKey: null, status: 'media-change' }, 'fitness-player');
      }
    }
    const stalled = Boolean(resilienceState?.stalled);
    if (stalled) {
      if (stallEmitTimerRef.current || stallEmittedRef.current) return;
      stallEmitTimerRef.current = setTimeout(() => {
        stallEmitTimerRef.current = null;
        stallEmittedRef.current = true;
        emitAppEvent?.('playback:stalled', buildInfo(), 'fitness-player');
      }, 3000);
    } else {
      if (stallEmitTimerRef.current) {
        clearTimeout(stallEmitTimerRef.current);
        stallEmitTimerRef.current = null;
      }
      if (stallEmittedRef.current) {
        stallEmittedRef.current = false;
        emitAppEvent?.('playback:recovered', buildInfo(), 'fitness-player');
      }
    }
    // deliberately narrowed to .stalled/.status — .meta is only read inside a setTimeout
    // closure for an event payload; adding it would re-fire the stall-debounce on every
    // metadata update.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resilienceState?.stalled, resilienceState?.status, currentItem, emitAppEvent]);

  // Tell the music player when the video is struggling rather than paused, so
  // a loading, recovering or source-unavailable video does not silence the
  // workout music (2026-09-28: the music went down with every video failure).
  // `paused` is deliberately excluded — a real pause still pauses the music.
  const videoLoading = VIDEO_LOADING_STATUSES.has(resilienceState?.status);
  useEffect(() => {
    if (typeof setVideoLoading !== 'function') return undefined;
    setVideoLoading(videoLoading);
    return undefined;
  }, [videoLoading, setVideoLoading]);
  useEffect(() => () => { setVideoLoading?.(false); }, [setVideoLoading]);

  // Clear any pending debounce timer on unmount.
  useEffect(() => () => {
    if (stallEmitTimerRef.current) {
      clearTimeout(stallEmitTimerRef.current);
      stallEmitTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    lastKnownTimeRef.current = 0;
    statusUpdateRef.current = { lastSent: 0, inflight: false, endSent: false };
  }, [currentItemId]);

  useEffect(() => {
    if (!setGovernanceMedia) return;
    if (!currentItem) {
      setGovernanceMedia(null);
      return;
    }
    const contentId = currentItem.contentId || currentItem.assetId || currentItem.id || currentItem.plex || currentItem.videoUrl || currentItem.mediaUrl || currentItem.guid;
    setGovernanceMedia({
      id: contentId || `unknown-${currentItem.title || 'fitness'}`,
      labels: Array.isArray(currentItem.labels) ? currentItem.labels : [],
      type: currentItem.type || currentItem.mediaType || null
    });
  }, [currentItem, setGovernanceMedia]);

  // Closing the player must stop governance evaluating; the effect above only
  // clears when currentItem becomes null while still mounted.
  useEffect(() => () => {
    setGovernanceMedia?.(null);
  }, [setGovernanceMedia]);

  // Governance lock decision is now solely from GovernanceEngine.state.videoLocked (SSoT)
  // Removed: local label/type matching that duplicated GovernanceEngine._mediaIsGoverned()

  // Sync current item with global context for AI transcription context injection (BUG-07)
  useEffect(() => {
    setCurrentMedia(currentItem);
    if (currentItem) {
      trackRecentlyPlayed(currentItem);
    }
    return () => {
      // Don't clear on every item change, only when player actually closes or unmounts handled elsewhere
    };
  }, [currentItem, setCurrentMedia, trackRecentlyPlayed]);

  // Clear global media context on player unmount
  useEffect(() => {
    return () => {
      setCurrentMedia(null);
    };
  }, [setCurrentMedia]);

  // Simplified governance: just mute during lock, unmute and play on unlock
  const wasGovernancePausedRef = useRef(false);
  const governanceUnlockTimerRef = useRef(null);
  useEffect(() => {
    const api = playerRef?.current;
    const media = api?.getMediaElement?.();

    if (governancePaused) {
      wasGovernancePausedRef.current = true;
      if (media) {
        media.muted = true;
        if (!media.paused) {
          const elapsed = Date.now() - lastPauseToggleRef.current;
          if (elapsed < PAUSE_DEBOUNCE_MS) return;
          lastPauseToggleRef.current = Date.now();
          media.pause();
        }
      }
      // Clear any pending unlock timers
      if (governanceUnlockTimerRef.current) {
        clearTimeout(governanceUnlockTimerRef.current);
        governanceUnlockTimerRef.current = null;
      }
    } else if (wasGovernancePausedRef.current) {
      // Governance just unlocked - unmute and ensure playback
      wasGovernancePausedRef.current = false;

      // Wait a moment for resilience grace period to take effect, then try to play
      // The resilience system has a 5s grace period after governance unlock
      const tryPlay = (attempt = 0) => {
        if (isGovernanceLocked()) return;
        const currentMedia = playerRef?.current?.getMediaElement?.();
        if (!currentMedia) {
          // Media element not ready yet, retry later
          if (attempt < 10) {
            governanceUnlockTimerRef.current = setTimeout(() => tryPlay(attempt + 1), 500);
          }
          return;
        }

        currentMedia.muted = false;

        // Only call play() if video is actually ready (readyState >= 3)
        // This prevents AbortError from conflicting play() calls
        if (currentMedia.readyState >= 3 && currentMedia.paused) {
          const elapsed = Date.now() - lastPauseToggleRef.current;
          if (elapsed < PAUSE_DEBOUNCE_MS) {
            // Retry after debounce window expires
            governanceUnlockTimerRef.current = setTimeout(() => tryPlay(attempt), PAUSE_DEBOUNCE_MS - elapsed);
            return;
          }
          lastPauseToggleRef.current = Date.now();
          currentMedia.play?.().catch(() => {});
        } else if (currentMedia.readyState < 3 && attempt < 10) {
          // Not ready yet, wait for Shaka to load
          governanceUnlockTimerRef.current = setTimeout(() => tryPlay(attempt + 1), 500);
        }
      };

      // Start after a brief delay to let state settle
      governanceUnlockTimerRef.current = setTimeout(() => tryPlay(0), 100);
    }

    return () => {
      if (governanceUnlockTimerRef.current) {
        clearTimeout(governanceUnlockTimerRef.current);
        governanceUnlockTimerRef.current = null;
      }
    };
  }, [governancePaused]);
  
  // Handled manual pause/resume for voice memos (BUG-08), emergency, and module
  // pause requests. videoPlayerPaused is also a mirror of element state (the
  // enforcer writes it every tick), so only a false -> true TRANSITION pauses;
  // a new element or a governance change while it is already true does nothing.
  // See voiceMemoPauseDecision.js.
  const wasPlayingBeforeVoiceMemoRef = useRef(false);
  const prevVideoPlayerPausedRef = useRef(false);
  useEffect(() => {
    const requested = Boolean(videoPlayerPaused);
    const { action, wePausedIt, nextPrev } = decideVoiceMemoPause({
      prevRequested: prevVideoPlayerPausedRef.current,
      requested,
      hasElement: Boolean(mediaElement),
      elementPaused: Boolean(mediaElement?.paused),
      wePausedIt: wasPlayingBeforeVoiceMemoRef.current,
      // If governance is locked, the governance unlock effect will handle resume.
      governanceLocked: governancePaused || externalHold,
    });

    if (action === 'pause') {
      const elapsed = Date.now() - lastPauseToggleRef.current;
      // Debounced: leave the request unconsumed (prev stays false) so the next
      // run can still honour it, as the original effect did.
      if (elapsed < PAUSE_DEBOUNCE_MS) return;
      prevVideoPlayerPausedRef.current = nextPrev;
      lastPauseToggleRef.current = Date.now();
      wasPlayingBeforeVoiceMemoRef.current = wePausedIt;
      mediaElement.pause();
      return;
    }

    prevVideoPlayerPausedRef.current = nextPrev;
    wasPlayingBeforeVoiceMemoRef.current = wePausedIt;
    if (action === 'resume') {
      const elapsed = Date.now() - lastPauseToggleRef.current;
      if (elapsed < PAUSE_DEBOUNCE_MS) return;
      lastPauseToggleRef.current = Date.now();
      mediaElement.play().catch(() => {
        // Ignore play errors (e.g. user gesture requirements which should already be met)
      });
    }
  }, [videoPlayerPaused, mediaElement, governancePaused, externalHold]);

  const TimeDisplay = useMemo(() => React.memo(function TimeDisplay({ ct, dur }) {
    return <>{formatTime(ct)} / {formatTime(dur)}</>;
  }), []);

  const enhancedCurrentItem = useMemo(() => {
    if (!currentItem) return null;
    const totalDuration = currentItem.duration || currentItem.length || (currentItem.metadata && currentItem.metadata.duration) || 0;
    const resumableLabels = plexConfig?.resumable_labels || [];
    const itemLabels = Array.isArray(currentItem.labels) ? currentItem.labels : [];
    const normalizedResumableLabels = resumableLabels.map((l) => (typeof l === 'string' ? l.toLowerCase() : ''));
    const normalizedItemLabels = itemLabels.map((l) => (typeof l === 'string' ? l.toLowerCase() : ''));
    const isResumable = normalizedItemLabels.some((label) => normalizedResumableLabels.includes(label));

    let resumeSeconds = 0;
    if (isResumable) {
      const candidateSeconds = [
        currentItem.seconds,
        currentItem.watchSeconds,
        currentItem.resumeSeconds,
        currentItem.progressSeconds
      ].map((value) => {
        if (typeof value === 'string') {
          const parsed = parseFloat(value);
          return Number.isNaN(parsed) ? null : parsed;
        }
        return value;
      });
      const resolvedSeconds = candidateSeconds.find((value) => Number.isFinite(value) && value > 0);
      if (Number.isFinite(resolvedSeconds)) {
        resumeSeconds = resolvedSeconds;
      } else {
        const normalizedProgress = typeof currentItem.watchProgress === 'string'
          ? parseFloat(currentItem.watchProgress)
          : currentItem.watchProgress;
        if (Number.isFinite(normalizedProgress) && totalDuration > 0) {
          const pct = Math.max(0, Math.min(100, normalizedProgress));
          resumeSeconds = (pct / 100) * totalDuration;
        }
      }
    }

    if (resumeSeconds && totalDuration) {
      resumeSeconds = Math.min(resumeSeconds, totalDuration);
    }

    const enhanced = {
      ...currentItem,
      guid: currentItem.guid
        || currentItem.contentId
        || currentItem.assetId
        || currentItem.id
        || currentItem.plex
        || currentItem.mediaUrl
        || `fitness-${currentItem.id || ''}`,
      contentId: currentItem.contentId || (currentItem.plex ? `plex:${currentItem.plex}` : null),
      plex: currentItem.plex || currentItem.id,
      mediaUrl: currentItem.mediaUrl || currentItem.videoUrl,
      title: currentItem.title || currentItem.label,
      mediaType: 'video',
      type: currentItem.type || currentItem.mediaType || 'video',
      assetId: currentItem.id || currentItem.assetId || `fitness-${currentItem.id || ''}`,
      thumbId: currentItem.thumbId,
      grandparentId: currentItem.grandparentId || currentItem.grandparentRatingKey || currentItem.seriesId || currentItem.plex || null,
      parentId: currentItem.parentId || null,
      grandparentTitle: currentItem.grandparentTitle || null,
      parentTitle: currentItem.parentTitle || null,
      percent: (() => {
        const normalized = typeof currentItem.watchProgress === 'string'
          ? parseFloat(currentItem.watchProgress)
          : currentItem.watchProgress;
        return Number.isFinite(normalized) ? normalized : 0;
      })(),
      watchProgress: (() => {
        const normalized = typeof currentItem.watchProgress === 'string'
          ? parseFloat(currentItem.watchProgress)
          : currentItem.watchProgress;
        return Number.isFinite(normalized) ? normalized : undefined;
      })(),
      watchSeconds: (() => {
        const normalized = typeof currentItem.watchSeconds === 'string'
          ? parseFloat(currentItem.watchSeconds)
          : currentItem.watchSeconds;
        return Number.isFinite(normalized) ? normalized : undefined;
      })(),
      seconds: resumeSeconds,
      continuous: false
    };

    return enhanced;
  }, [currentItem, plexConfig]);

  const grandparentId = useMemo(
    () => enhancedCurrentItem?.grandparentId || currentItem?.grandparentId || currentItem?.seriesId || currentItem?.plex || 'fitness',
    [enhancedCurrentItem?.grandparentId, currentItem?.grandparentId, currentItem?.seriesId, currentItem?.plex]
  );

  const parentId = useMemo(
    () => enhancedCurrentItem?.parentId || currentItem?.parentId || 'unknown',
    [enhancedCurrentItem?.parentId, currentItem?.parentId]
  );

  const currentMediaIdentity = useMemo(
    () => resolveContentId(enhancedCurrentItem || currentItem),
    [enhancedCurrentItem, currentItem]
  );

  usePlaybackTimelineRecorder({
    session: fitnessSessionInstance,
    contentId: currentMediaIdentity,
    mediaElement,
    governance: effectiveGovernanceState,
    pauseDecision: {
      ...pauseDecision,
      holdReason: budgetBlocked ? GATE_ID.PLAYBACK_BUDGET : presenceBlocked ? GATE_ID.PRESENCE : voiceMemoOverlayState?.open ? 'voice_memo'
        : emergencyPhase && emergencyPhase !== 'normal' ? 'emergency' : null,
    },
    resilience: resilienceState,
    evidence: effectiveGovernanceState?.playbackEvidence,
  });

  const fitnessLogContext = useMemo(() => ({
    contentId: resolveContentId(currentItem),
    title: currentItem?.title,
    grandparentTitle: enhancedCurrentItem?.grandparentTitle,
    parentTitle: enhancedCurrentItem?.parentTitle,
    playerMode,
    isGoverned: Boolean(effectiveGovernanceState?.videoLocked)
  }), [currentItem, enhancedCurrentItem, playerMode, effectiveGovernanceState?.videoLocked]);

  const { videoVolume } = useFitnessVolumeControls({
    videoPlayerRef: playerRef,
    videoGrandparentId: grandparentId,
    videoParentId: parentId,
    videoTrackId: currentMediaIdentity
  });

  // WebAudio boost amplifier. It takes the UN-DUCKED level so normal playback
  // keeps its loudness while a governance duck scales the output by exactly
  // duck_to (see useMediaAmplifier and __docs/reference/fitness/audio-duck-cues.md).
  const { boostLevel, setBoost } = useMediaAmplifier(mediaElement, {
    grandparentId: currentItem?.grandparentId,
    parentId: currentItem?.parentId,
    trackId: currentItem?.id,
    level: videoVolume?.volume
  });

  // Apply persisted volume when media element becomes available or after recovery
  // This fixes race conditions and ensures volume persists after stall/restart
  useVolumeSync({
    mediaElement,
    resilienceStatus: resilienceState?.status,
    applyVolume: videoVolume?.applyToPlayer
  });

  // Audio-duck cues: play a configured SFX and briefly lower the video volume
  // (without pausing) when the governance engine signals a challenge is nearing
  // its lock threshold. Restores volume when the SFX ends.
  useGovernanceAudioDuck({
    videoVolume,
    audioDuck: effectiveGovernanceState?.audioDuck,
    suppress: !currentItem || governanceBypassed || govStatus === 'locked',
    suppressCycle: Boolean(effectiveGovernanceState?.challenge?.sensorUnavailable),
    itemKey: currentItemId
  });

  // Unlock the shared cue-audio element on the first user gesture (WebView
  // autoplay gate). installCueAudioUnlock self-removes once unlocked and is a
  // no-op thereafter. Returning it as cleanup detaches listeners on unmount.
  useEffect(() => installCueAudioUnlock(), []);

  const logFitnessEvent = useCallback((event, details = {}, options = {}) => {
    const { level: detailLevel, ...restDetails } = details || {};
    const resolvedOptions = typeof options === 'object' && options !== null ? options : {};
    const maxPerMinute = Number.isFinite(resolvedOptions.maxPerMinute)
      ? resolvedOptions.maxPerMinute
      : 20;
    getLogger().sampled(`fitness.player.${event}`, {
      ...fitnessLogContext,
      ...restDetails,
      detailLevel: resolvedOptions.level || detailLevel || null
    }, { maxPerMinute });
  }, [fitnessLogContext]);

  // IMPORTANT: Register player ref globally for coordination with overlays
  useEffect(() => {
    if (typeof registerVideoPlayer === 'function') {
      registerVideoPlayer(playerRef);
    }
  }, [registerVideoPlayer, playerRef]);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    if (mediaElement) {
      window.__fitnessVideoElement = mediaElement;
    } else if (window.__fitnessVideoElement) {
      window.__fitnessVideoElement = null;
    }
    return () => {
      if (window.__fitnessVideoElement === mediaElement) {
        window.__fitnessVideoElement = null;
      }
    };
  }, [mediaElement]);

  // Clear isSeeking when the media element fires 'seeked'
  useEffect(() => {
    if (!mediaElement) return undefined;
    const handleSeeked = () => {
      logger.debug('seek.cleared', { trigger: 'seeked-event' });
      setIsSeeking(false);
    };
    mediaElement.addEventListener('seeked', handleSeeked);
    return () => mediaElement.removeEventListener('seeked', handleSeeked);
  }, [logger, mediaElement]);

  // Safety timeout: auto-clear isSeeking if seeked event never fires (e.g. network failure)
  useEffect(() => {
    if (isSeeking) {
      seekTimeoutRef.current = setTimeout(() => {
        logger.warn('seek.timeout-cleared', { timeoutMs: 15000 });
        setIsSeeking(false);
      }, 15000);
    }
    return () => clearTimeout(seekTimeoutRef.current);
  }, [isSeeking, logger]);

  // Function to handle seeking to a specific point in the video
  const handleSeek = useCallback((seconds) => {
    if (isGovernanceLocked()) return;
    if (Number.isFinite(seconds)) {
      seekTo(seconds);
      setCurrentTime(seconds);
      seekIntentRef.current = { time: seconds, timestamp: performance.now() };
      setIsSeeking(true);
    }
  }, [seekTo, isGovernanceLocked]);

  // Study-mode loop engine (Task 8). Called unconditionally regardless of
  // contentMode.studyUx — contentMode resolves asynchronously (starts false, may flip
  // true mid-session) and hooks must never be gated behind that value. getMediaElement
  // and onSeek are memoized: useLoopWindow's effects key off their identity, so an
  // inline arrow here would tear down and rebuild the polling interval and the
  // timeupdate/ended listeners on every render. playerRef is a stable ref object, so an
  // empty dependency array is correct — its .current is read at call time, not closed
  // over. handleSeek is already its own useCallback, so it's passed straight through.
  const loopGetMediaElement = useCallback(() => playerRef.current?.getMediaElement?.() || null, []);
  // A loop belongs to the item it was armed on. Advancing the queue keeps this hook
  // instance alive, so without an item identity the armed window would follow the viewer
  // into the next episode and drag it back — resume positions are routinely non-zero, so
  // the stale window is usually reachable. Primitive on purpose: `currentItem` is a fresh
  // object on many unrelated re-renders and keying on it would release live loops.
  // `playPlayback` is usePlayerController's stable useCallback, so passing it straight
  // through keeps `loopApi` identity stable (handleUserSeek depends on it).
  const loopItemKey = currentItem?.contentId || currentItem?.id || null;
  const loopApi = useLoopWindow({
    getMediaElement: loopGetMediaElement,
    onSeek: handleSeek,
    itemKey: loopItemKey,
    onPlay: playPlayback
  });

  // Release the loop on USER seeks only — the loop's own boundary seek (jumping back to
  // win.start when playback reaches win.end) must not self-release. There is no flag to
  // check here: the loop's boundary re-seek calls `handleSeek` directly (see the
  // `onSeek: handleSeek` wiring above) and never goes through this wrapper, so by
  // construction every call that reaches `handleUserSeek` IS a genuine user seek — an
  // earlier version gated this on a sticky `isBoundarySeek()` flag, which went stale
  // after a loop repeated more than once and silently suppressed the next real release.
  // `releaseLoop()` itself is a no-op when nothing is armed, so this is safe to call
  // unconditionally for ordinary (non-study) seeks too.
  // Routed through here: the footer's seek, the jog buttons, and the keyboard
  // Arrow-seek handlers. `handleSeek` itself stays untouched for the loop engine's own
  // re-seek and for resume/seekPositions logic, which are not user seeks.
  const handleUserSeek = useCallback((seconds) => {
    loopApi.releaseLoop();
    handleSeek(seconds);
  }, [loopApi, handleSeek]);

  // Memoize keyboard overrides to prevent recreation on every render
  const keyboardOverrides = useMemo(() => ({
    'Escape': () => handleClose(),
    'ArrowLeft': (event) => {
      if (isGovernanceLocked()) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      // Use display time from thumbnails if available (includes pendingTime), otherwise fall back to player time
      const actualCurrentTime = thumbnailsGetTimeRef.current ? thumbnailsGetTimeRef.current() : getPlayerTime();
      const actualDuration = getPlayerDuration();
      const increment = actualDuration ? Math.max(5, Math.floor(actualDuration / 50)) : 10;
      const newTime = Math.max(actualCurrentTime - increment, 0);
      logFitnessEvent('keyboard-seek', {
        direction: 'left',
        currentTime: actualCurrentTime,
        newTime,
        increment,
        hasCommitRef: !!thumbnailsCommitRef.current
      });
      if (thumbnailsCommitRef.current) {
        thumbnailsCommitRef.current(newTime);
      } else {
        handleUserSeek(newTime);
      }
    },
    'ArrowRight': (event) => {
      if (isGovernanceLocked()) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      // Use display time from thumbnails if available (includes pendingTime), otherwise fall back to player time
      const actualCurrentTime = thumbnailsGetTimeRef.current ? thumbnailsGetTimeRef.current() : getPlayerTime();
      const actualDuration = getPlayerDuration();
      const increment = actualDuration ? Math.max(5, Math.floor(actualDuration / 50)) : 10;
      const newTime = Math.min(actualCurrentTime + increment, actualDuration || 0);
      logFitnessEvent('keyboard-seek', {
        direction: 'right',
        currentTime: actualCurrentTime,
        newTime,
        increment,
        hasCommitRef: !!thumbnailsCommitRef.current
      });
      if (thumbnailsCommitRef.current) {
        thumbnailsCommitRef.current(newTime);
      } else {
        handleUserSeek(newTime);
      }
    }
    // handleClose is large and deeply-dependent (session state, voice memo prompts, close
    // watchdog) — wrapping it in useCallback correctly is out of scope for a lint pass.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [getPlayerTime, getPlayerDuration, handleUserSeek, logFitnessEvent, isGovernanceLocked]);

  

  // Helper function to check if a plex object is valid for thumbnail generation
  
  // Container-based sizing with 16:9 invariant: we derive video FIRST then leftover height becomes footer.
  useLayoutEffect(() => {
    if (!viewportRef?.current) return;

    const compute = (_reason = 'resize') => {
      if (!viewportRef.current) return;
      if (stackEvalRef.current.pending) return;
      stackEvalRef.current.pending = true;
      if (measureRafRef.current) cancelAnimationFrame(measureRafRef.current);
      measureRafRef.current = requestAnimationFrame(() => {
        stackEvalRef.current.pending = false;

        const viewportEl = viewportRef.current;
        if (!viewportEl) return;
        const { width: totalW, height: totalH } = viewportEl.getBoundingClientRect();

        // Study mode: reserve the footer band FIRST and clamp video height to what
        // remains, instead of sizing width-first and giving the footer the leftover
        // (which is how the footer gets stranded to near-nothing on a 16:9 display).
        // No sidebar is reserved — there's no workout to monitor — and the sub-5%
        // fullscreen auto-snap below never runs for this branch.
        if (contentMode.studyUx) {
          const { videoW: sw, videoH: sh, footerHeight: sf } =
            computeStudyDims({ totalW, totalH, footerRatio: studyCfg.footer_height_ratio });
          hasInitializedLayoutRef.current = true;
          setVideoDims(prev => (prev.width === sw && prev.height === sh
            && prev.hideFooter === false && prev.footerHeight === sf)
            ? prev
            : { width: sw, height: sh, hideFooter: false, footerHeight: sf });
          return;
        }

        // Effective sidebar width based on sidebar size mode
        let effectiveSidebar = 0;
        if (playerMode === 'fullscreen') {
          effectiveSidebar = 0;
        } else {
          effectiveSidebar = sidebarSizeMode === 'large' ? Math.round(totalW * 0.45) : DEFAULT_SIDEBAR;
        }

        const availableW = Math.max(0, totalW - effectiveSidebar);
        // Start with width-driven sizing
        let videoW = availableW;
        let videoH = videoW * 9 / 16;
        // If too tall for viewport, clamp by height and recalc width
        if (videoH > totalH) {
          videoH = totalH;
          videoW = videoH * 16 / 9;
        }
        videoW = Math.max(0, Math.round(videoW));
        videoH = Math.max(0, Math.round(videoH));

        // Remaining space allocated to footer unless fullscreen
        let footerHeight = playerMode === 'fullscreen' ? 0 : Math.max(0, totalH - videoH);
        const footerRatio = totalH > 0 ? (footerHeight / totalH) : 0;

        // Snap to fullscreen if footer would be under 5% of viewport (per spec)
        // BUT skip auto-snap on initial render to prevent unwanted fullscreen default
        if (playerMode !== 'fullscreen' && footerRatio < 0.05 && hasInitializedLayoutRef.current) {
          setPlayerMode('fullscreen');
          return; // another effect run will size again
        }
        // Mark layout as initialized after first successful compute
        hasInitializedLayoutRef.current = true;

        const hideFooter = (playerMode === 'fullscreen');
        setVideoDims(prev => (prev.width === videoW && prev.height === videoH && prev.hideFooter === hideFooter && prev.footerHeight === footerHeight)
          ? prev
          : { width: videoW, height: videoH, hideFooter, footerHeight });

        // STACK MODE: evaluate based on thumbnail squish heuristic using footer *width/height* aspect
        if (!hideFooter && footerRef.current) {
          const footerEl = footerRef.current;
          if (footerEl && typeof footerEl.getBoundingClientRect === 'function') {
            const fr = footerEl.getBoundingClientRect();
            if (fr.width > 0) {
              const aspect = fr.width / Math.max(1, footerHeight || fr.height || 1);
              stackEvalRef.current.lastFooterAspect = aspect;
              setStackMode(prev => {
                if (prev) {
                  if (aspect > FOOTER_ASPECT_EXIT) return false;
                  return prev;
                } else {
                  if (aspect < FOOTER_ASPECT_ENTER) return true;
                  return prev;
                }
              });
            }
          }
        }
      });
    };

    computeRef.current = compute;

    const ro = new ResizeObserver(() => compute('viewport'));
    ro.observe(viewportRef.current);
    if (mainPlayerRef.current) ro.observe(mainPlayerRef.current);
    // Sidebar size mode changes already cause re-run via dep array
    compute('initial');
    return () => {
      ro.disconnect();
    };
    // contentMode.studyUx resolves asynchronously (starts false, may flip true once the
    // show-label lookup returns) — it must be a dep so the layout re-derives on that flip
    // without waiting for an unrelated resize.
  }, [viewportRef, sidebarSizeMode, playerMode, contentMode.studyUx, studyCfg.footer_height_ratio]);

  // Recompute when stackMode flips (its className may change per-thumb width) to allow exiting when space increases
  useEffect(() => {
    if (!computeRef.current) return;
    const id = requestAnimationFrame(() => computeRef.current('stackModeChange'));
    return () => cancelAnimationFrame(id);
  }, [stackMode]);

  // Resizer removed: no mouse/keyboard resize handlers
  
  // Handle image loading errors for thumbnails
  const handleThumbnailError = (e, _label) => {
    // thumbnail failed to load (warning suppressed)
    e.target.style.display = 'none';
    if (e.target.nextSibling) {
      e.target.nextSibling.style.display = 'flex';
    }
  };

  const computeEpisodeStatusPayload = useCallback(({ naturalEnd = false } = {}) => {
    if (!currentItem) return null;
    const durationSeconds = Math.max(0, Math.floor(Number.isFinite(duration) ? duration : (currentItem.duration || 0) || 0));
    const positionSeconds = Math.max(0, Math.floor(lastKnownTimeRef.current || currentTime || 0));
    const percent = durationSeconds > 0 ? Math.min(100, (positionSeconds / durationSeconds) * 100) : null;

    // Check if currently stalled (3C fix)
    const isStalled = Boolean(resilienceState?.stalled || resilienceState?.waitingToPlay);

    // Completion is the backend's call (the library's watch_completion rule);
    // this only reports a natural end as finished.
    let status = 'none';
    if (naturalEnd && !isStalled) {
      status = 'completed';
    } else if (percent != null && percent >= 90 && isStalled) {
      // Near the end but stalled - don't post at all (3C fix)
      status = 'stalled_near_end';
    } else if (percent != null && percent >= 10) {
      status = 'in_progress';
    }
    if (status === 'none') return null;

    const mediaKey = currentItem.contentId || currentItem.assetId || currentItem.plex || currentItem.id || currentItem.guid || null;
    if (!mediaKey) return null;

    return {
      episodeId: mediaKey,
      assetId: mediaKey,
      status,
      percent: percent != null ? Math.round(percent) : null,
      positionSeconds,
      durationSeconds,
      naturalEnd: Boolean(naturalEnd),
      isStalled, // Include stall state in payload (3C fix)
      title: currentItem.title || currentItem.label || 'Episode',
      type: currentItem.source || (currentItem.plex ? 'plex' : null) || currentItem.type || 'files',
      grandparentId: currentItem.grandparentId || null
    };
  }, [currentItem, currentTime, duration, resilienceState]);

  const postEpisodeStatus = useCallback(async ({ naturalEnd = false, reason = 'unknown' } = {}) => {
    const payload = computeEpisodeStatusPayload({ naturalEnd });
    if (!payload) return;
    // Skip API call for stalled_near_end to avoid false completion logs (3C fix)
    if (payload.status === 'stalled_near_end') {
      console.log('[FitnessPlayer] Skipping status post - stalled near end', payload);
      return;
    }
    const now = Date.now();
    if (statusUpdateRef.current.inflight) return;
    if (now - statusUpdateRef.current.lastSent < 500) return;
    statusUpdateRef.current.inflight = true;
    try {
      await DaylightAPI('api/v1/play/log', {
        title: payload.title,
        type: payload.type,
        assetId: payload.assetId,
        seconds: payload.positionSeconds,
        percent: payload.percent ?? undefined,
        status: payload.status,
        naturalEnd: payload.naturalEnd,
        duration: payload.durationSeconds,
        reason,
        // On every report: the ledger keeps the context of the report that
        // opened its row, so the first one is not enough.
        context: fitnessPlayContext({
          launchContext: currentItem?.launchContext ?? null,
          riderIds: riderIdsOf(playRosterRef.current),
        })
      }, 'POST');
      statusUpdateRef.current.lastSent = now;
      if (payload.grandparentId && typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('fitness-show-refresh', { detail: { showId: payload.grandparentId } }));
      }
    } catch (err) {
      console.error('Failed to post episode status', err);
    } finally {
      statusUpdateRef.current.inflight = false;
    }
  }, [computeEpisodeStatusPayload, currentItem]);

  // Fix 2 (bugbash 4B): Removed stale useMemo - now computed fresh in handleClose
  // The 15-minute check needs current time, not cached time from useMemo

  // Watchdog: if close.requested fires but close.completed doesn't arrive in 5s,
  // force-unmount the player so the user isn't stuck on a frozen screen.
  // See 2026-05-22 fitness audit §UX regression B.
  const closeWatchdog = useCloseWatchdog({
    timeoutMs: 5000,
    onTimeout: (ctx) => {
      // Force the same teardown the normal close path runs, minus the parts that
      // could be stuck (voice memo wait, redirect resolution). Mark as forced.
      statusUpdateRef.current.endSent = true;
      pendingCloseRef.current = false;
      // Unguarded by the stuck path: a stalled save only delays this refresh.
      landSessionAfterClose(fitnessSessionInstance).finally(() => refetchScreenData?.('sessions'));
      if (setQueue) setQueue([]);
      setCurrentItem(null);
      if (typeof onSessionEndRedirect === 'function') {
        // Same shape as the normal close: FitnessApp reads view/screenId, and a
        // bare { to: 'home' } set currentView to undefined — a blank screen.
        const sid = fitnessSessionInstance?.sessionId ?? null;
        const redirect = resolvePostEpisodeRedirect({ hasActiveSession: Boolean(sid), sessionId: sid });
        try {
          onSessionEndRedirect({
            ...redirect,
            reason: 'close-watchdog-fired',
            context: ctx,
          });
        } catch (err) {
          // best effort; we're already in a recovery path
        }
        // A forced close still finished a workout; the hook's per-session
        // guard keeps it from doubling a ceremony the normal path already showed.
        announceWorkoutFinished({ sessionId: sid, redirect, session: fitnessSessionInstance });
      }
    }
  });

  // 4A: Execute actual close (separated for voice memo guard)
  const executeClose = useCallback(() => {
    const sid = fitnessSessionInstance?.sessionId ?? null;
    const elapsedSeconds = Math.max(0, Number(currentTime) || 0);
    const durationSeconds = Math.max(0, Number(duration) || Number(currentItem?.duration) || 0);
    const itemCompletionRatio = durationSeconds > 0 ? Math.min(1, elapsedSeconds / durationSeconds) : 0;
    const identityIndex = queue.findIndex((item) => item === currentItem);
    const queueIndex = Math.max(0, identityIndex >= 0
      ? identityIndex
      : queue.findIndex((item) => item.id === currentItem?.id));
    const completionRatio = queue.length > 0
      ? Math.min(1, (queueIndex + itemCompletionRatio) / queue.length)
      : itemCompletionRatio;
    // Dedup: both the voice-memo onComplete callback and the overlay-transition
    // useEffect can race to call executeClose after one close gesture.
    if (!closeGuardRef.current.acquire(sid)) {
      logger.debug('fitness.player.close.deduped', { sessionId: sid });
      closeWatchdog.completed({ sessionId: sid });
      return;
    }
    logger.info('fitness.player.close.initiated', { sessionId: sid });

    statusUpdateRef.current.endSent = true;
    postEpisodeStatus({ naturalEnd: false, reason: 'close' });

    // Before the redirect, so the landing page mounts with the memo and the end
    // of playback in hand; this save is also what its refresh below reads.
    const landed = landSessionAfterClose(fitnessSessionInstance);

    // Short "browse" exit: the video never ran long enough to trigger the
    // voice-memo prompt (see handleClose's meetsPromptThreshold) and no memo was
    // recorded. In that case we return to the show the user was browsing instead
    // of bouncing to home, preserving FitnessShow's selection/scroll state.
    const sessionStartTime = fitnessSessionInstance?.startTime;
    const promptThreshold = plexConfig?.voice_memo_prompt_threshold_seconds ?? 480;
    const hasMemos = Array.isArray(voiceMemos) && voiceMemos.length > 0;
    const metPromptThreshold = Boolean(sessionStartTime)
      && ((Date.now() - sessionStartTime) / 1000 > promptThreshold);
    // Back to the screen it was launched from (a playlist included), which is
    // the launch context, not necessarily the episode's own show.
    const browseShowId = browseContainerIdOf(currentItem);
    const returnToShow = !metPromptThreshold && !hasMemos && Boolean(browseShowId);

    const redirect = resolvePostEpisodeRedirect({
      hasActiveSession: Boolean(sid),
      sessionId: sid,
      returnToShow,
      showId: browseShowId,
    });
    if (redirect && typeof onSessionEndRedirect === 'function') {
      try {
        onSessionEndRedirect(redirect);
      } catch (err) {
        logger.error('fitness.player.close.redirect_failed', { error: err?.message });
      }
    }

    // Refresh the sessions list once the final save has landed, so the just-saved
    // voice memo (and final stats) show on the session entry without a manual re-nav.
    if (typeof refetchScreenData === 'function') {
      landed
        .finally(() => {
          refetchScreenData('sessions');
          // The suggestions snapshot went stale with this workout's saves; this
          // request waits for its rebuild, so home lands on fresh Resume / Next Up.
          refetchScreenData('suggestions');
          // The home cards' silver and gem moved with this workout's rings.
          refetchScreenData('standings');
        });
    }

    // The coin ceremony: what the ride was worth. Only when the close lands on
    // the finished session (not a short browse-out back to the show). Closing
    // the player does not end the session, so this waits for the LAST AUTOSAVE
    // (≤15 s old), not a final save: the ride is priced as of then, and the
    // bank entry that lands later may be a few rings higher.
    announceWorkoutFinished({ sessionId: sid, redirect, session: fitnessSessionInstance });

    // School assessment starts only after Fitness has finished its own final
    // persistence. The callback carries playback coordination facts; the
    // backend independently re-derives HR, cadence, strength and memo evidence
    // from the saved Fitness session before deciding pass/remediation.
    if (typeof onSchoolAttemptClosed === 'function') {
      landed
        .then(
          () => onSchoolAttemptClosed({
            fitnessSessionId: sid,
            observations: {
              media: { elapsed_seconds: elapsedSeconds, completion_ratio: completionRatio },
              segments: {
                completed: queueIndex + (itemCompletionRatio >= 0.5 ? 1 : 0),
                in_order: true,
              },
            },
          }),
          (error) => logger.error('fitness.player.school-attempt.persist_failed', { sessionId: sid, error: error?.message }),
        );
    }

    if (setQueue) {
      setQueue([]);
    }
    // Trigger show refresh on manual exit
    if (currentItem?.grandparentId && typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('fitness-show-refresh', { detail: { showId: currentItem.grandparentId } }));
    }
    setCurrentItem(null);
    pendingCloseRef.current = false;

    logger.info('fitness.player.close.completed', { sessionId: sid });
    closeWatchdog.completed({ sessionId: sid });
  }, [postEpisodeStatus, setQueue, queue, currentItem, currentTime, duration, fitnessSessionInstance, plexConfig, voiceMemos, onSessionEndRedirect, onSchoolAttemptClosed, logger, closeWatchdog, refetchScreenData]);

  const handleClose = () => {
    // Note: media_end is logged by the useEffect cleanup when currentMediaIdentity changes to null
    // (triggered by setCurrentItem(null) in executeClose). No explicit media_end here to avoid duplicates.
    const closeRequestPayload = {
      sessionId: fitnessSessionInstance?.sessionId ?? null,
      voiceMemoOverlayOpen: Boolean(voiceMemoOverlayState?.open),
    };
    logger.info('fitness.player.close.requested', closeRequestPayload);

    // 4A: Guard - if voice memo overlay is open, pause video but don't unmount
    if (voiceMemoOverlayState?.open) {
      if (process.env.NODE_ENV === 'development') {
        console.log('[FitnessPlayer] Close blocked - voice memo overlay open, pausing instead');
      }
      pausePlayback();
      pendingCloseRef.current = true;
      return;
    }

    // Fix 2 (bugbash 4B): Compute fresh elapsed time on each close attempt (not stale useMemo)
    const sessionStartTime = fitnessSessionInstance?.startTime;
    const threshold = plexConfig?.voice_memo_prompt_threshold_seconds ?? 480; // 8 minutes default
    const hasMemos = Array.isArray(voiceMemos) && voiceMemos.length > 0;
    const meetsPromptThreshold = sessionStartTime
      && ((Date.now() - sessionStartTime) / 1000 > threshold)
      && !hasMemos;
    // Gate the auto-popup on configured eligibility (voice_memo_eligibility.users).
    // Manual recording via the icon/button is never gated by this check.
    const autoPromptEligible = fitnessSessionInstance?.voiceMemoManager?.isAutoPromptEligible?.() ?? true;
    const shouldPrompt = meetsPromptThreshold && autoPromptEligible;

    // Observability: the prompt would have fired but no eligible user is active.
    if (meetsPromptThreshold && !autoPromptEligible) {
      logger.debug('fitness.voice_memo.auto_prompt_suppressed', {
        sessionId: fitnessSessionInstance?.sessionId ?? null,
        reason: 'no-eligible-user-active',
      });
    }

    // 4B: Check 15-minute rule - prompt for voice memo if session is long and no memos
    if (shouldPrompt && openVoiceMemoCapture) {
      if (process.env.NODE_ENV === 'development') {
        console.log('[FitnessPlayer] 15-minute voice memo prompt triggered');
      }
      pausePlayback();
      pendingCloseRef.current = true;
      // Pass autoAccept: true so the review will auto-accept after recording
      // Pass fromFitnessVideoEnd: true to show "How did it go?" prompt
      // Watchdog arms inside the callback so it only guards the actual teardown, not the
      // time the user spends recording — which can legitimately exceed 5 s.
      openVoiceMemoCapture(null, {
        autoAccept: true,
        fromFitnessVideoEnd: true,
        onComplete: () => {
          closeWatchdog.requested(closeRequestPayload);
          executeClose();
        },
      });
      return;
    }

    // Watchdog only arms when executeClose is imminent — it guards the teardown
    // machinery, not the user's voice-memo interaction.
    closeWatchdog.requested(closeRequestPayload);
    executeClose();
  };

  // 4A: Track previous overlay state to detect true→false transition
  const prevOverlayOpenRef = useRef(voiceMemoOverlayState?.open);
  
  // 4A: Effect to execute pending close when voice memo overlay closes (true→false transition only)
  useEffect(() => {
    const wasOpen = prevOverlayOpenRef.current;
    const isOpen = voiceMemoOverlayState?.open;
    prevOverlayOpenRef.current = isOpen;
    
    // Only trigger on true → false transition with pending close
    if (wasOpen && !isOpen && pendingCloseRef.current) {
      if (process.env.NODE_ENV === 'development') {
        console.log('[FitnessPlayer] Voice memo overlay closed (transition detected), executing pending close');
      }
      closeWatchdog.requested({
        sessionId: fitnessSessionInstance?.sessionId ?? null,
        voiceMemoOverlayOpen: false,
        deferredVia: 'voice-memo-overlay-close-transition',
      });
      executeClose();
    }
  }, [voiceMemoOverlayState?.open, executeClose, closeWatchdog, fitnessSessionInstance?.sessionId]);

  const handleNext = () => {
    const naturalEnd = currentTime >= Math.max(1, (duration || 0) * 0.98);
    statusUpdateRef.current.endSent = statusUpdateRef.current.endSent || naturalEnd;
    postEpisodeStatus({ naturalEnd, reason: 'advance' });
    const currentIndex = queue.findIndex(item => item.id === currentItem?.id);
    if (currentIndex < queue.length - 1) {
      const nextItem = queue[currentIndex + 1];
      // Ensure the video URL is properly formatted
      if (nextItem && !nextItem.mediaUrl && nextItem.videoUrl) {
        nextItem.mediaUrl = nextItem.videoUrl;
      }
      setCurrentItem(nextItem);
    } else {
      // End of queue
      handleClose();
    }
  };

  const handlePrev = () => {
    const currentIndex = queue.findIndex(item => item.id === currentItem?.id);
    if (currentIndex > 0) {
      const prevItem = queue[currentIndex - 1];
      // Ensure the video URL is properly formatted
      if (prevItem && !prevItem.mediaUrl && prevItem.videoUrl) {
        prevItem.mediaUrl = prevItem.videoUrl;
      }
      setCurrentItem(prevItem);
    } else {
      // Already at first item
    }
  };


  // Effect: Set initial time from resume point (intent)
  useEffect(() => {
    const resumeSeconds = enhancedCurrentItem?.seconds || 0;
    setCurrentTime(resumeSeconds);
    if (resumeSeconds > 0) {
      seekIntentRef.current = { time: resumeSeconds, timestamp: performance.now() };
    } else {
      seekIntentRef.current = null;
    }
  }, [enhancedCurrentItem?.guid, enhancedCurrentItem?.seconds]);

  const playObject = useMemo(() => {
    if (!enhancedCurrentItem) return null;
    
    // SSoT: GovernanceEngine is sole authority for lock decisions.
    // videoLocked=true when media is governed AND phase is pending/locked.
    // Autoplay is allowed when video is not locked (ungoverned, unlocked, or warning phase).
    const canAutoplay = !videoHeld;
    const stableGuid = String(
      enhancedCurrentItem.guid
        || enhancedCurrentItem.contentId
        || enhancedCurrentItem.assetId
        || enhancedCurrentItem.plex
        || enhancedCurrentItem.id
        || enhancedCurrentItem.mediaUrl
        || `fitness-${enhancedCurrentItem.id || enhancedCurrentItem.assetId || 'entry'}`
    );

    return {
      guid: stableGuid,
      contentId: enhancedCurrentItem.contentId || (enhancedCurrentItem.plex ? `plex:${enhancedCurrentItem.plex}` : null),
      plex: enhancedCurrentItem.plex,
      mediaUrl: enhancedCurrentItem.mediaUrl,
      mediaType: 'video',
      assetId: enhancedCurrentItem.assetId,
      title: enhancedCurrentItem.title,
      seconds: enhancedCurrentItem.seconds,
      shader: 'minimal',
      // Use volumeRef for synchronous access to avoid race condition (3B fix)
      volume: videoVolume.volumeRef?.current ?? videoVolume.volume,
      playbackRate: currentItem?.playbackRate || 1.0,
      type: 'video',
      continuous: false,
      autoplay: canAutoplay,
      // The shared Player's own play/log reports forward this as `context`;
      // they usually open the ledger row, so it must match what
      // postEpisodeStatus sends. Riders are read through the same ref, current
      // as of the item being handed over.
      playContext: fitnessPlayContext({
        launchContext: currentItem?.launchContext ?? null,
        riderIds: riderIdsOf(playRosterRef.current),
      })
    };
  }, [enhancedCurrentItem, currentItem?.launchContext, videoVolume.volume, videoVolume.volumeRef, currentItem?.playbackRate, videoHeld]);

  const autoplayEnabled = Boolean(playObject?.autoplay);

  // Keep refs in sync so the debounce callback reads fresh values without
  // needing them in its dependency array (avoids spurious cleanup/re-runs).
  useEffect(() => {
    currentMediaRef.current = enhancedCurrentItem || currentItem;
  }, [enhancedCurrentItem, currentItem]);

  useEffect(() => {
    autoplayRef.current = autoplayEnabled;
  }, [autoplayEnabled]);

  useEffect(() => {
    governanceRef.current = effectiveGovernanceState;
  }, [effectiveGovernanceState]);

  useEffect(() => {
    queueSizeRef.current = queueSize;
  }, [queueSize]);

  useEffect(() => {
    const session = fitnessSessionInstance;
    if (!session || typeof session.logEvent !== 'function') {
      return;
    }
    if (!currentMediaIdentity) {
      loggedVideoMediaRef.current = null;
      return;
    }
    if (loggedVideoMediaRef.current === currentMediaIdentity) {
      return;
    }

    // Debounce: wait 10s before logging media_start.
    // If currentMediaIdentity changes within 10s (browse-past), the effect
    // cleanup cancels the timer and starts fresh for the new content.
    if (mediaDebounceRef.current) {
      clearTimeout(mediaDebounceRef.current);
      mediaDebounceRef.current = null;
    }

    const capturedIdentity = currentMediaIdentity;
    mediaDebounceRef.current = setTimeout(() => {
      mediaDebounceRef.current = null;

      // Read fresh values from refs (not stale closure captures)
      const media = currentMediaRef.current;
      if (!media) return;

      // All three are SECONDS — `PlayableItem.duration` is documented so
      // (Playable.mjs) and PlexAdapter divides Plex's native ms before it ever
      // reaches the frontend. Declaring the unit is what keeps a 32-minute
      // workout from being stored as `2`.
      const durationSeconds = durationFromSeconds(
        media.duration,
        media.length,
        media.metadata?.duration
      );
      const gov = governanceRef.current;
      const logged = session.logEvent('media_start', {
        source: 'video_player',
        contentId: capturedIdentity,
        title: media.title || media.label || null,
        grandparentTitle: media.grandparentTitle || null,
        parentTitle: media.parentTitle || null,
        grandparentId: media.grandparentId || null,
        parentId: media.parentId || null,
        plexId: media.plex || media.id || null,
        mediaKey: media.assetId || null,
        durationSeconds,
        resumeSeconds: Number.isFinite(media.seconds) ? Math.round(media.seconds) : null,
        autoplay: autoplayRef.current,
        governed: gov?.isGoverned ?? Boolean(gov?.videoLocked),
        labels: Array.isArray(media.labels) ? media.labels : [],
        type: media.type || media.mediaType || 'video',
        description: media.summary || media.episodeDescription || null,
        queueSize: queueSizeRef.current
      });

      getLogger().info('fitness.media_start.autoplay', {
        contentId: capturedIdentity,
        autoplay: autoplayRef.current,
        videoLocked: gov?.videoLocked ?? null,
        isGoverned: gov?.isGoverned ?? null,
        governancePhase: gov?.status ?? null,
        labels: Array.isArray(media.labels) ? media.labels : []
      });

      if (logged) {
        loggedVideoMediaRef.current = capturedIdentity;
      }
    }, 10_000);

    return () => {
      // Cleanup fires only when fitnessSessionInstance or currentMediaIdentity changes.
      // Cancel pending debounce timer.
      if (mediaDebounceRef.current) {
        clearTimeout(mediaDebounceRef.current);
        mediaDebounceRef.current = null;
      }
      // Log media_end for the previously logged content (if any).
      if (loggedVideoMediaRef.current && session) {
        session.logEvent('media_end', {
          contentId: loggedVideoMediaRef.current,
          source: 'video_player',
        });
      }
    };
  }, [fitnessSessionInstance, currentMediaIdentity]);

  const resilienceMediaIdentity = useMemo(
    () => resolveContentId(resilienceState?.meta),
    [resilienceState]
  );

  const stallStatus = useMemo(() => {
    if (!resilienceState) return null;
    if (currentMediaIdentity && resilienceMediaIdentity && currentMediaIdentity !== resilienceMediaIdentity) {
      return null;
    }

    const isResilienceStalled = Boolean(resilienceState.stalled || resilienceState.waitingToPlay);
    if (!isResilienceStalled) return null;

    return {
      isStalled: true,
      state: resilienceState
    };
  }, [resilienceState, currentMediaIdentity, resilienceMediaIdentity]);

  const seekPositions = useMemo(() => {
    if (!currentItem) return [];
    const totalDuration = currentItem.duration || currentItem.length || (currentItem.metadata && currentItem.metadata.duration) || 600;
    const positions = [0];
    for (let i = 1; i <= 8; i++) positions.push(Math.floor((i / 9) * totalDuration));
    positions.push(Math.floor(totalDuration * 0.95));
    return positions;
  }, [currentItem]);

  const seekButtons = useMemo(() => {
    if (!currentItem) return null;
    let activeIndex = 0;
    for (let i = 0; i < seekPositions.length; i++) {
      if (seekPositions[i] <= currentTime) activeIndex = i; else break;
    }
    const plexObj = {
      plex: currentItem.plex,
      id: currentItem.id,
      thumbId: currentItem.thumbId ? (typeof currentItem.thumbId === 'number' ? currentItem.thumbId : parseInt(currentItem.thumbId, 10)) : null,
      image: currentItem.image,
      assetId: currentItem.assetId,
      ratingKey: currentItem.ratingKey,
      metadata: currentItem.metadata
    };
    return seekPositions.map((pos, idx) => {
      const minutes = Math.floor(pos / 60);
      const seconds = pos % 60;
      const label = `${minutes}:${seconds.toString().padStart(2, '0')}`;
      const isOrigin = idx === 0;
      const isActive = idx === activeIndex;
      const isPast = idx < activeIndex;
      const classes = ["seek-button-container"]; if (isOrigin) classes.push('origin'); if (isPast) classes.push('past'); if (isActive) classes.push('active');
      // First tile: the item's own season/show art, never the launch context's.
      const originSrc = isOrigin ? (originTileImage(currentItem) || generateThumbnailUrl(plexObj, pos)) : null;
      const imgSrc = isOrigin ? originSrc : generateThumbnailUrl(plexObj, pos);
      return (
        <div className={classes.join(' ')} key={`seek-${idx}`} data-pos={pos}>
          <div className="thumbnail-wrapper">
            <img
              src={imgSrc}
              alt={`Thumbnail at ${label}`}
              className="seek-thumbnail"
              loading="lazy"
              onError={(e) => handleThumbnailError(e, `Position ${label}`)}
            />
            <span className="thumbnail-time">{label}</span>
            <div className="thumbnail-fallback">{label}</div>
          </div>
        </div>
      );
    });
  }, [currentItem, currentTime, seekPositions]);

  // Effect: initialize current item from queue
  useEffect(() => {
    if (queue.length > 0 && !currentItem) {
      // Normalize first item (ensure mediaUrl exists)
      const first = { ...queue[0] };
      if (!first.mediaUrl && first.videoUrl) first.mediaUrl = first.videoUrl;
      // Ground-truth the governance-bypass seam at the player side: did the queue
      // item arrive carrying nogovern? Pairs with FitnessShow's launch_episode log
      // to localize where the flag is lost when a bypassed re-entry stays governed.
      logger.info('fitness.player.init_item', {
        id: first.id ?? null,
        itemNogovern: Boolean(first.nogovern),
        nogovernProp: Boolean(nogovern)
      });
      setCurrentItem(first);
    }
  }, [queue, currentItem, logger, nogovern]);

  const progressMetaRef = useRef({ lastSetTime: 0, lastDuration: 0 });

  const handleResilienceState = useCallback((nextState, media) => {
    if (!nextState) {
      setResilienceState(null);
      return;
    }
    if (nextState.meta || !media) {
      setResilienceState(nextState);
    } else {
      setResilienceState({ ...nextState, meta: media });
    }
  }, []);

  const handlePlayerProgress = useCallback(({ currentTime: ct, duration: d, paused }) => {
    // Throttle currentTime updates to ~4Hz
    const now = performance.now();

    // Check intent to prevent jumping back
    if (seekIntentRef.current) {
      const { time: intentTime, timestamp: intentTs } = seekIntentRef.current;
      if (Math.abs(ct - intentTime) < 2) { // 2 seconds threshold
        seekIntentRef.current = null; // Caught up
      } else if (now - intentTs < 5000) { // 5 seconds timeout
        // Still waiting for seek to complete, ignore actual time for display
        // But update duration/paused
        if (d && d !== progressMetaRef.current.lastDuration) {
          progressMetaRef.current.lastDuration = d;
          setDuration(d);
        }
        setIsPaused(paused);
        enforceGovernance({ paused, currentTime: ct }, 'seek-intent');
        return;
      } else {
        seekIntentRef.current = null; // Timeout
      }
    }

    const last = progressMetaRef.current.lastSetTime;
    if (now - last > 250) {
      progressMetaRef.current.lastSetTime = now;
      // console.log('[FitnessPlayer] currentTime updated:', ct);
      setCurrentTime(ct);
    }
    lastKnownTimeRef.current = ct;
    if (d && d !== progressMetaRef.current.lastDuration) {
      progressMetaRef.current.lastDuration = d;
      setDuration(d);
    }
    // isPaused reflects actual video state - governance is handled separately via pauseDecision
    setIsPaused(paused);

    // Pause only if governance is locked NOW (live ref), and keep the context's
    // paused flag in sync for the music player / governance freeze.
    enforceGovernance({ paused, currentTime: ct }, 'tick');
  }, [enforceGovernance]);

  useEffect(() => {
    if (!currentItem) return;
    const total = Number.isFinite(duration) ? duration : (currentItem.duration || 0);
    if (!total || total <= 0) return;
    if (statusUpdateRef.current.endSent) return;
    const pos = Math.max(lastKnownTimeRef.current || 0, currentTime || 0);
    if (pos >= Math.max(1, total * 0.98)) {
      statusUpdateRef.current.endSent = true;
      postEpisodeStatus({ naturalEnd: true, reason: 'auto-end' });
    }
  }, [currentItem, currentTime, duration, postEpisodeStatus]);

  const handleReloadEpisode = useCallback(() => {
    const api = playerRef.current;
    if (!api) {
      return;
    }

    const seekSeconds = Math.max(0, lastKnownTimeRef.current || 0);
    const seekToIntentMs = Number.isFinite(seekSeconds) ? Math.round(seekSeconds * 1000) : null;

    if (api.forceMediaReload) {
      api.forceMediaReload({
        reason: 'fitness-manual-recovery',
        source: 'fitness-sidebar',
        seekToIntentMs
      });
      return;
    }

    if (api.resetMediaResilience) {
      api.resetMediaResilience();
    }
  }, []);

  const handlePlayerControllerUpdate = useCallback(() => {}, []);

  useCallback(({ duration: d }) => {
    if (d && !duration) setDuration(d);
  }, [duration]);

  // Removed manual JS aspect ratio enforcement in favor of pure CSS layout.

  // Track last non-fullscreen mode whenever mode changes (must be before any conditional return to keep hook order stable)
  useEffect(() => {
    if (playerMode !== 'fullscreen') {
      lastNonFullscreenRef.current = playerMode;
    }
  }, [playerMode]);

  // Study mode never uses fullscreen — the footer must stay reachable. contentMode.studyUx
  // can flip true mid-session (async label resolution), so this has to be a live effect
  // rather than a one-time check. It only ever pushes playerMode OUT of fullscreen, and
  // only when studyUx is true, so it cannot fight a user-initiated toggle back into
  // fullscreen while studyUx is false, nor loop (setPlayerMode('normal') is a no-op once
  // playerMode is already 'normal').
  useEffect(() => {
    if (contentMode.studyUx && playerMode === 'fullscreen') setPlayerMode('normal');
  }, [contentMode.studyUx, playerMode]);

  // Check if there are previous/next items in the queue
  const currentIndex = currentItem ? queue.findIndex(item => item.id === currentItem?.id) : -1;
  const hasPrev = currentIndex > 0;
  const hasNext = currentIndex >= 0 && currentIndex < queue.length - 1;

  // A Bluetooth remote's Playback buttons (Bluetooth screen → Edit buttons)
  // drive this player through the same controls as the footer and the
  // Settings volume strip (remoteButtonRuntime → registerPlaybackTarget).
  const remoteControlsRef = useRef(null);
  remoteControlsRef.current = {
    playIsGoverned: Boolean(effectiveGovernanceState?.videoLocked), hasNext, hasPrev, handleNext, handlePrev, videoVolume,
  };
  useEffect(() => registerPlaybackTarget({
    id: 'fitness-player',
    playPause: () => {
      const c = remoteControlsRef.current;
      if (c.playIsGoverned) { logger.info('fitness.remote-buttons.play-governed', {}); return; }
      const api = playerRef.current; if (!api) return;
      const media = api.getMediaElement?.() || null;
      const action = decideFooterPlayPause({
        elPaused: media ? media.paused : null,
        readyState: media ? media.readyState : null,
        hasToggle: typeof api.toggle === 'function',
      });
      logger.info('fitness.control.press', { control: 'remote-play-pause', action });
      if (action === 'play') api.play?.();
      else if (action === 'pause') api.pause?.();
      else if (action === 'toggle') api.toggle();
    },
    // Next at the end of the queue would close the player: a button press never does.
    next: () => { const c = remoteControlsRef.current; if (c.hasNext) c.handleNext(); },
    previous: () => { const c = remoteControlsRef.current; if (c.hasPrev) c.handlePrev(); },
    volumeUp: () => {
      const v = remoteControlsRef.current.videoVolume;
      const level = snapToTouchLevel(linearLevelFromVolume(v?.volume));
      v?.setVolume?.(linearVolumeFromLevel(Math.min(100, level + 10)));
    },
    volumeDown: () => {
      const v = remoteControlsRef.current.videoVolume;
      const level = snapToTouchLevel(linearLevelFromVolume(v?.volume));
      v?.setVolume?.(linearVolumeFromLevel(Math.max(0, level - 10)));
    },
  }), [logger]);

  // Prepare additional metadata that might be useful for the Player
  // const enhancedCurrentItem = { ... old implementation removed };
  
  // Sidebar width for render (mirrors compute logic; may lag first frame until measure)
  const viewportW = viewportRef?.current?.clientWidth || 0;
  let sidebarRenderWidth;
  // Study mode: no sidebar — there's no workout to monitor.
  if (playerMode === 'fullscreen' || contentMode.studyUx) sidebarRenderWidth = 0;
  else sidebarRenderWidth = (sidebarSizeMode === 'large' ? Math.round(viewportW * 0.45) : DEFAULT_SIDEBAR);

  const toggleFullscreen = useCallback(() => {
    setPlayerMode(m => m === 'fullscreen' ? (lastNonFullscreenRef.current || 'normal') : 'fullscreen');
  }, []);

  // Horizontal mirror for follow-along videos (e.g. martial arts) so the on-screen
  // instructor's left/right matches the viewer's. Toggled by the top-corner hotspots
  // (see mainContent) — those carry role="button" so shouldBlockFullscreenToggle
  // suppresses the fullscreen toggle and the hotspot flips the picture instead.
  // Flips ONLY the wrapped <Player> (scaleX(-1)); the vitals/chart/scrim overlays
  // are siblings and stay upright. Persists across episodes within the session.
  const [videoMirrored, setVideoMirrored] = useState(false);
  // `source` defaults to 'corner-hotspot' so the existing hotspot call sites (which pass
  // only the PointerEvent) keep reporting as before; StudyControls' mirror button passes
  // its own source explicitly so telemetry doesn't misattribute it to the hotspot.
  const toggleVideoMirror = useCallback((event, source = 'corner-hotspot') => {
    if (event && typeof event.button === 'number' && event.button !== 0) return;
    setVideoMirrored((m) => {
      logFitnessEvent('video-mirror-toggle', { source, mirrored: !m });
      return !m;
    });
  }, [logFitnessEvent]);

  const shouldBlockFullscreenToggle = useCallback((eventTarget) => {
    if (typeof Element === 'undefined') {
      return false;
    }
    if (!eventTarget || !(eventTarget instanceof Element)) {
      return false;
    }
    const interactive = eventTarget.closest('button, a, input, textarea, [role="button"]');
    if (interactive) {
      return true;
    }
    const guardMatch = eventTarget.closest('[data-no-fullscreen]');
    if (!guardMatch) {
      return false;
    }
    const loadingOverlay = guardMatch.closest('.loading-overlay.loading');
    return !loadingOverlay;
  }, []);

  const handleVideoContainerPointerDown = useCallback((event) => {
    // Study mode: taps must never toggle fullscreen — losing the footer mid-scrub is
    // the exact failure this mode exists to prevent. Suppressing the pause scrim also
    // removed the shield that used to block paused taps from reaching this handler.
    if (contentMode.studyUx) return;
    if (typeof event.button === 'number' && event.button !== 0) return;
    // BUG-04 Fix: Ignore events that occurred before this component was mounted
    const eventTime = event.nativeEvent?.timeStamp || performance.now();
    if (eventTime <= mountTimeRef.current) {
      return;
    }
    const target = event.target instanceof Element ? event.target : null;
    if (shouldBlockFullscreenToggle(target)) {
      return;
    }
    logFitnessEvent('fullscreen-pointerdown', {
      button: event.button,
      pointerType: event.pointerType,
      targetTag: event.target?.tagName || null,
      composedPath: typeof event.composedPath === 'function'
        ? event.composedPath().map((node) => node?.tagName || node?.className || node?.id).slice(0, 6)
        : null
    });
    logFitnessEvent('fullscreen-toggle-request', {
      source: 'video-container',
      pointerType: event.pointerType,
      button: event.button
    });
    toggleFullscreen();
  }, [toggleFullscreen, logFitnessEvent, shouldBlockFullscreenToggle, contentMode.studyUx]);

  const handleVideoContainerClickCapture = useCallback((event) => {
    logFitnessEvent('fullscreen-click-capture', {
      button: event.button,
      targetTag: event.target?.tagName || null
    });
  }, [logFitnessEvent]);

  const handleRootPointerDownCapture = useCallback((event) => {
    // Study mode: taps must never toggle fullscreen — losing the footer mid-scrub is
    // the exact failure this mode exists to prevent. Suppressing the pause scrim also
    // removed the shield that used to block paused taps from reaching this handler.
    if (contentMode.studyUx) return;
    if (typeof event.button === 'number' && event.button !== 0) return;
    // BUG-04 Fix: Ignore events that occurred before this component was mounted
    const eventTime = event.nativeEvent?.timeStamp || performance.now();
    if (eventTime <= mountTimeRef.current) {
      return;
    }
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;

    const contentEl = contentRef.current;
    if (!contentEl || !contentEl.contains(target)) return;
    if (shouldBlockFullscreenToggle(target)) {
      return;
    }

    logFitnessEvent('root-pointerdown', {
      targetTag: event.target?.tagName || null,
      button: event.button,
      pointerType: event.pointerType
    });

    logFitnessEvent('fullscreen-toggle-request', {
      source: 'root-capture',
      pointerType: event.pointerType,
      button: event.button
    });
    toggleFullscreen();
  }, [toggleFullscreen, logFitnessEvent, shouldBlockFullscreenToggle, contentMode.studyUx]);

  // Study mode: a stalled/buffering video must never let a tap fall through to
  // fullscreen — that is precisely the footer-vanishes failure this mode exists to
  // prevent, and buffering/stall state is generic Player state that applies to
  // study content exactly as much as to workouts. Gating the flag itself (rather
  // than only guarding inside the handler) means the global listener is never even
  // installed while study mode is active. See loadingOverlayFullscreenGate.js for
  // the exhaustively-tested pure decision.
  const allowLoadingOverlayFullscreen = computeAllowLoadingOverlayFullscreen({
    studyUx: contentMode.studyUx,
    waitingToPlay: resilienceState?.waitingToPlay,
    stalled: resilienceState?.stalled
  });

  useEffect(() => {
    if (typeof window === 'undefined') {
      return undefined;
    }
    if (!allowLoadingOverlayFullscreen) {
      return undefined;
    }
    const handleGlobalPointerDown = (event) => {
      // Belt-and-suspenders: allowLoadingOverlayFullscreen already keeps this
      // listener from being installed in study mode, but guard the handler body
      // too in case the flag is ever reused for another purpose.
      if (contentMode.studyUx) {
        return;
      }
      if (!contentRef.current) {
        return;
      }
      if (typeof event.button === 'number' && event.button !== 0) {
        return;
      }
      const target = event.target instanceof Element ? event.target : null;
      if (!target) {
        return;
      }
      const loadingOverlay = target.closest('.loading-overlay.loading');
      if (!loadingOverlay) {
        return;
      }
      if (shouldBlockFullscreenToggle(target)) {
        return;
      }
      const rect = contentRef.current.getBoundingClientRect();
      if (!rect || rect.width <= 0 || rect.height <= 0) {
        return;
      }
      const { clientX, clientY } = event;
      if (!Number.isFinite(clientX) || !Number.isFinite(clientY)) {
        return;
      }
      const withinBounds = clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom;
      if (!withinBounds) {
        return;
      }
      logFitnessEvent('fullscreen-toggle-request', {
        source: 'loading-overlay',
        pointerType: event.pointerType,
        button: event.button
      });
      toggleFullscreen();
    };
    window.addEventListener('pointerdown', handleGlobalPointerDown, true);
    return () => {
      window.removeEventListener('pointerdown', handleGlobalPointerDown, true);
    };
  }, [allowLoadingOverlayFullscreen, toggleFullscreen, shouldBlockFullscreenToggle, logFitnessEvent, contentMode.studyUx]);

  const reloadTargetSeconds = Math.max(0, lastKnownTimeRef.current || currentTime || 0);

  // Cycle challenge video-dim wiring (Task 20). Derive a CSS custom property
  // + optional `cycle-dim` class from the governance snapshot's `challenge`
  // field; the SCSS filter chain reads `--cycle-dim` to progressively
  // degrade the video during a maintain-state cycle challenge.
  const cycleDim = useMemo(
    () => computeCycleDimStyle(effectiveGovernanceState?.challenge),
    [effectiveGovernanceState?.challenge]
  );
  const playerRootClasses = useMemo(() => {
    const classes = [`fitness-player`, `mode-${playerMode}`];
    if (cycleDim.className) classes.push(cycleDim.className);
    return classes.join(' ');
  }, [playerMode, cycleDim.className]);

  const hasActiveItem = Boolean(currentItem && enhancedCurrentItem && playObject);
  const playerKey = hasActiveItem
    ? `${enhancedCurrentItem.contentId || enhancedCurrentItem.assetId || enhancedCurrentItem.plex || enhancedCurrentItem.id}:${currentItem?.seconds ?? 0}`
    : 'fitness-player-empty';

  // A dismissed (cancelled / timed-out) presence prompt leaves the player. The
  // gate hook sits with the other holds above, before handleClose exists.
  presenceDismissRef.current = handleClose;

  // Video content with overlay and chart
  const videoContent = (
    <div className="fitness-video-shell">
      <div className="player-controls-blocker"></div>
      {budgetBlocked && !budgetPromptOpen && (
        <PlaybackBudgetNotice status={playbackBudget?.status} onUnlock={openBudgetUnlock} onBack={handleClose} />
      )}
      {playbackBudget?.status === 'ready' && <span className="playback-budget-remaining" aria-label="Unattended playback remaining">
        {Math.ceil(playbackBudget.remainingMs / 60000)} min remaining
      </span>}
      {presenceBlocked && !presencePrompt.open && presenceGate.settled && (
        <PresenceGateNotice onUnlock={presencePrompt.retry} onBack={handleClose} />
      )}
      <FitnessPlayerOverlay
        playerRef={playerRef}
        showFullscreenVitals={playerMode === 'fullscreen'}
        onGovernanceUnlock={governanceUnlockHandler}
        governanceStateOverride={effectiveGovernanceState}
      />
      {hasActiveItem ? (
        <div className={`fitness-video-mirror-wrap${videoMirrored ? ' fitness-video-mirror-wrap--mirrored' : ''}`}>
          <Player
            key={playerKey}
            play={playObject}
            maxVideoBitrate={FITNESS_MAX_VIDEO_BITRATE}
            onResilienceState={handleResilienceState}
            keyboardOverrides={keyboardOverrides}
            clear={handleClose}
            advance={handleNext}
            playerType="fitness-video"
            onProgress={handlePlayerProgress}
            onController={handlePlayerControllerUpdate}
            onMediaRef={() => {/* media element captured internally by Player; use playerRef API */}}
            suppressPauseOverlay={contentMode.studyUx}
            ref={playerRef}
          />
        </div>
      ) : null}
      {showChart && govStatus !== 'locked' && govStatus !== 'pending' && (
        <div className="fitness-chart-overlay">
          <FitnessChartBackButton onReturn={() => setShowChart(false)} />
          <FitnessChart mode="sidebar" onClose={() => {}} />
        </div>
      )}
      {/* Fullscreen hides the sidebar, taking the red ● record button in the
          camera panel with it — so fullscreen needs its own memo affordance.
          In every other mode that sidebar button is the only one. */}
      {playerMode === 'fullscreen' && fitnessSessionInstance?.isActive && (
        <button
          type="button"
          className="fitness-player__voice-memo-fab"
          onClick={() => openVoiceMemoCapture?.(null)}
          aria-label="Record voice memo"
        >
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" />
            <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
            <line x1="12" y1="19" x2="12" y2="22" />
          </svg>
        </button>
      )}
    </div>
  );

  // Sidebar slot content
  // Study mode: no sidebar — there's no workout to monitor.
  const sidebarContent = (hasActiveItem && !contentMode.studyUx) ? (
    <FitnessSidebar
      playerRef={playerRef}
      videoVolume={videoVolume}
      onReloadVideo={handleReloadEpisode}
      reloadTargetSeconds={reloadTargetSeconds}
      onToggleChart={() => setShowChart(prev => !prev)}
      showChart={showChart}
      boostLevel={boostLevel}
      setBoost={setBoost}
    />
  ) : null;

  // Study-mode footer controls (jog, loop, mirror). Built only when studyUx is active —
  // contentMode.studyUx is false at render time for workout content and for the initial
  // paint of every session, so this stays null (no extra DOM) until labels resolve.
  const studyControlsNode = contentMode.studyUx ? (
    <StudyControls
      isPaused={isPaused}
      jogSteps={Array.isArray(studyCfg.jog_steps) ? studyCfg.jog_steps : [5, 10]}
      loopDurations={Array.isArray(studyCfg.loop_durations) ? studyCfg.loop_durations : [10, 15, 20, 30]}
      loop={loopApi.loop}
      onJog={(delta) => handleUserSeek((getPlayerTime?.() || 0) + delta)}
      onArmLoop={(direction, secs) =>
        loopApi.armLoop(direction, secs, getPlayerTime?.() || 0, getPlayerDuration?.() || 0)}
      onReleaseLoop={loopApi.releaseLoop}
      videoMirrored={videoMirrored}
      onToggleMirror={() => toggleVideoMirror(undefined, 'study-controls')}
    />
  ) : null;

  // Footer slot content
  const footerContent = (
    <FitnessPlayerFooter
      ref={footerRef}
      hidden={videoDims.hideFooter}
      height={videoDims.footerHeight}
      stackMode={stackMode}
      currentTime={currentTime}
      duration={duration}
      currentItem={currentItem}
      seekButtons={seekButtons}
      onSeek={handleUserSeek}
      studyControls={studyControlsNode}
      onPrev={handlePrev}
      onNext={handleNext}
      onClose={handleClose}
      hasPrev={hasPrev}
      hasNext={hasNext}
      isPaused={isPaused}
      stallInfo={stallStatus}
      playerRef={playerRef}
      TimeDisplay={TimeDisplay}
      renderCount={renderCountRef.current}
      generateThumbnailUrl={generateThumbnailUrl}
      thumbnailsCommitRef={thumbnailsCommitRef}
      thumbnailsGetTimeRef={thumbnailsGetTimeRef}
      playIsGoverned={Boolean(effectiveGovernanceState?.videoLocked)}
      mediaElementKey={playerElementKey}
    />
  );

  // Content wrapper with video sizing and event handlers
  const mainContent = (
    <div
      className={playerContentClassName}
      onPointerDownCapture={handleVideoContainerPointerDown}
      onMouseDownCapture={handleVideoContainerPointerDown}
      onClickCapture={handleVideoContainerClickCapture}
      style={{
        width: videoDims.width ? videoDims.width + 'px' : '100%',
        height: videoDims.height ? videoDims.height + 'px' : 'auto',
        margin: videoDims.width && videoDims.width < (mainPlayerRef.current?.clientWidth || 0) ? '0 auto' : '0',
        position: 'relative'
      }}
    >
      <div className="fitness-player-video-host">
        {hasActiveItem ? videoContent : null}
      </div>
      {hasActiveItem && !showChart && ['left', 'right'].map((side) => (
        <div
          key={side}
          className={`fitness-mirror-hotspot fitness-mirror-hotspot--${side}${videoMirrored ? ' is-active' : ''}`}
          role="button"
          tabIndex={-1}
          aria-label="Flip video horizontally (mirror)"
          aria-pressed={videoMirrored}
          title={videoMirrored ? 'Un-mirror video' : 'Mirror video (flip left–right)'}
          onPointerDown={toggleVideoMirror}
        >
          <span className="fitness-mirror-hotspot__icon" aria-hidden="true">⇄</span>
        </div>
      ))}
    </div>
  );

  return (
    <>
      <FitnessPlayerFrame
        className={playerRootClasses}
        mode={playerMode}
        sidebarSide={sidebarSide}
        sidebarWidth={sidebarRenderWidth}
        sidebar={sidebarContent}
        footer={footerContent}
        contentRef={contentRef}
        mainRef={mainPlayerRef}
        onRootPointerDownCapture={handleRootPointerDownCapture}
        style={cycleDim.style}
      >
        {mainContent}
      </FitnessPlayerFrame>
      {/* Always-on webcam capture for the session recap — the camera is the recap's
          primary feed and must record regardless of which panel/widget is visible,
          mirroring the always-on usePlayerFrameCapture above. */}
      <SessionCameraCapture
        sessionId={fitnessSessionInstance?.sessionId ?? null}
        intervalMs={Number.isFinite(timelapseCfg.capture_interval_ms) ? timelapseCfg.capture_interval_ms : 1000}
        enabled={captureAllowed}
      />
      <UnlockPrompt
        open={presencePrompt.open}
        state={presencePrompt.state}
        lockLabel="Grown-up needed"
        unlockedUser={presencePrompt.unlockedUser}
        onCancel={presencePrompt.cancel}
        timeoutMs={30000}
      />
      <UnlockPrompt
        open={budgetPromptOpen}
        state={unlockState}
        lockLabel="Grown-up needed"
        unlockedUser={unlockedUser}
        onCancel={clearUnlock}
        timeoutMs={30000}
      />
      <UnlockPrompt
        open={unlockPromptOpen}
        state={unlockState}
        lockLabel={currentItem?.title || currentItem?.label || 'Governed content'}
        unlockedUser={unlockedUser}
        onCancel={closeGovernanceUnlock}
      />
      {/* HRSimTrigger moved to FitnessApp top level so it's visible across
          the whole fitness app, not just when a video is playing. */}
    </>
  );
};

export default FitnessPlayer;
