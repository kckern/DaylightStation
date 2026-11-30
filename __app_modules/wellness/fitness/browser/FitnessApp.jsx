import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { PlaybackSurfaceProvider } from '../../../../__capabilities/playback/browser/public.mjs';
import { MantineProvider, Text } from '@mantine/core';
import '@mantine/core/styles.css';
import "./FitnessApp.scss";
import { DaylightAPI, DaylightMediaPath } from "../../../../frontend/src/lib/api.mjs";
import useDocumentTitle from "../../../../frontend/src/hooks/useDocumentTitle.js";
import FitnessMenu from "./nav/FitnessMenu.jsx";
import FitnessAppLoading from "./nav/FitnessAppLoading.jsx";
import FitnessNavbar from "./nav/FitnessNavbar.jsx";
import FitnessShow from "./player/FitnessShow.jsx";
import FitnessPlayer from "./player/FitnessPlayer.jsx";
import HRSimTrigger from "./nav/HRSimTrigger.jsx";
import FitnessModuleContainer from "./player/FitnessModuleContainer.jsx";
import { GarageHumanActivityPublisher } from "./GarageHumanActivityPublisher.jsx";
import { getModuleManifest } from "./index.js";
import { parseDirectLaunch } from "./widgets/EmulatorGame/directLaunch.js";
import { VolumeProvider } from "./nav/VolumeProvider.jsx";
import { FitnessProvider } from "./context/FitnessContext.jsx";
import getLogger, { configure as configureLogger } from "../../../../frontend/src/lib/logging/Logger.js";
import { guardedReload } from "../../../../frontend/src/lib/reloadGuard.js";
import { readHeap, heapFields, heapSnapshotFields, reportMemoryMonitoringAvailability } from "../../../../frontend/src/lib/perf/memoryProbe.js";
import { sortNavItems, filterNavItemsByDay, isNavItemActive, shouldPlayMenuMusic } from "./lib/navigationUtils.js";
import useDayOfWeek from "../../../../frontend/src/hooks/useDayOfWeek.js";
import useLocalDate from "../../../../frontend/src/hooks/useLocalDate.js";
import { useFitnessCastReceiver } from "./hooks/fitness/useFitnessCastReceiver.js";
import VoiceMemoOverlay from "./player/overlays/VoiceMemoOverlay.jsx";
import FitnessToast from "./player/overlays/FitnessToast.jsx";
import { DeviceStatePublisher } from "../../../../__capabilities/screen-host/browser/publishers.mjs";
import { useDeviceAudience } from "../../../../__capabilities/playback/browser/sessions.mjs";
import { rosterAudience } from "./fitnessAudience.js";
import EmergencyLockdownOverlay from "./player/overlays/EmergencyLockdownOverlay.jsx";
import { IdentityProvider } from "./identity/IdentityProvider.jsx";
import { RemoteButtonsHost } from "./lib/remoteButtons/RemoteButtonsHost.jsx";
import { useFitnessContext, useFitnessSelector } from "./context/FitnessContext.jsx";
import ImmersiveFrame from "./nav/ImmersiveFrame.jsx";
import { useFitnessUrlParams } from "./hooks/fitness/useFitnessUrlParams.js";
import { useFitnessLaunch } from "./hooks/fitness/useFitnessLaunch.js";
import { computeVideoFpsSample, deriveVideoState, pickProfiledVideo } from "./hooks/fitness/videoFpsSample.js";
import { useNavigate, useLocation } from 'react-router-dom';
import { ScreenDataProvider, ScreenDataActionsContext } from "../../../../__capabilities/screen-host/browser/data.mjs";
import { ScreenProvider } from "../../../../__capabilities/screen-host/browser/providers.mjs";
import { PanelRenderer } from "../../../../__capabilities/screen-host/browser/public.mjs";
import { FitnessScreenProvider } from "./FitnessScreenProvider.jsx";
import { sessionDetailSeed } from "./widgets/FitnessSessionsWidget/sessionDetailPane.js";
import { registerBuiltinWidgets } from "../../../../frontend/src/composition/screens/widgets/builtins.js";
// Ensure fitness modules are registered in widget registry
import "./index.js";
import {
  saveActiveSession, loadActiveSession, clearActiveSession,
  saveActiveSchoolAttempt, loadActiveSchoolAttempt, clearActiveSchoolAttempt,
} from "./fitnessSessionPersistence.js";
import MenuMusicController from "./nav/MenuMusicController.jsx";
import EmergencyPlaybackController from "./player/EmergencyPlaybackController.jsx";
import { FitnessFeedback, FeedbackCornerButton } from "./feedback/index.js";
import { installRingCelebrationAudioUnlock, playRingCelebrationCue } from "./player/overlays/ringCelebrationAudio.js";
import WorkoutCoinCeremony from "./player/overlays/WorkoutCoinCeremony.jsx";
import GemCeremony from '@/lib/economy/GemBoard/GemCeremony.jsx';
import { useGemCeremony } from '@/lib/economy/GemBoard/useGemCeremony.js';
import { GAME_ACHIEVEMENT_RECORDED_EVENT } from "../../../../__capabilities/gaming/browser/platform/realtime/index.js";
import { useWorkoutCoinCeremony, isRunOnScreen, WORKOUT_FINISHED_EVENT } from "./player/overlays/useWorkoutCoinCeremony.js";

registerBuiltinWidgets();

// Screen data sources cached in localStorage (stale-while-revalidate) so they
// render on the first frame instead of after a fetch. `sessions` feeds the
// momentum chart, the sessions list and the calendar — all of which otherwise
// showed skeletons on every return from the player. Deliberately NOT
// `suggestions`: a stale "up next" flashing then changing is worse than a wait.
const SCREEN_PERSISTED_SOURCES = ['sessions', 'standings'];
// Widgets that read the injected `dashboard` screen-data source.
const DASHBOARD_WIDGETS = new Set(['fitness:coach', 'fitness:upnext']);
// 30 s at the provider's 4/s sensor throttle is 120; see the profiler below.
const EXCESSIVE_PROVIDER_UPDATES_PER_30S = 125;
const FITNESS_CHART_WIDGETS = new Set(['fitness:chart']);
// The momentum cards' bank silver + week's gem (economy standings).
const MOMENTUM_WIDGETS = new Set(['fitness:momentum']);

function layoutUsesWidget(node, widgets) {
  if (!node || typeof node !== 'object') return false;
  if (node.widget && widgets.has(node.widget)) return true;
  return Array.isArray(node.children) && node.children.some((child) => layoutUsesWidget(child, widgets));
}

const FitnessApp = () => {
  useDocumentTitle('Fitness');
  // NOTE: This app targets a large touchscreen TV device. To reduce perceived latency
  // all interactive controls inside the Fitness modules use onPointerDown instead of onClick.
  // onClick fires after pointerup + potential capture delays; pointerDown gives immediate
  // feedback for tap interactions while we still provide keyboard accessibility (Enter/Space)
  // on focusable elements. If adding new buttons/interactive divs, prefer onPointerDown.
  // Security / compliance: start with empty config; all data must come from /api/fitness
  // Sticky governance bypass — persists across route changes within the session
  const [nogovern] = useState(() => new URLSearchParams(window.location.search).has('nogovern'));
  const [fitnessConfiguration, setFitnessConfiguration] = useState({});
  const [fetchError, setFetchError] = useState(null);
  const [loading, setLoading] = useState(true);
  const [currentView, setCurrentView] = useState('menu'); // 'screen', 'menu', 'users', 'show', 'module'
  const [activeCollection, setActiveCollection] = useState(null);
  const [selectedShow, setSelectedShow] = useState(null);
  const [selectedEpisodeId, setSelectedEpisodeId] = useState(null);
  const [activeModule, setActiveModule] = useState(null); // { id, ...manifest }
  const [moduleReturnTo, setModuleReturnTo] = useState(null); // collection/menu a module was launched from
  const [activeScreen, setActiveScreen] = useState(null); // screen_id from screens config
  const [pendingSelectedSessionId, setPendingSelectedSessionId] = useState(null); // pre-select just-ended session on home
  const [fitnessPlayQueue, setFitnessPlayQueue] = useState([]);
  // A School attempt is owned by School but executed and evidenced here. This
  // pointer contains no grade; it only lets the final Fitness session save be
  // reconciled against the frozen attempt prepared by the backend.
  const [activeSchoolAttempt, setActiveSchoolAttempt] = useState(() => loadActiveSchoolAttempt());
  const activeSchoolAttemptRef = useRef(activeSchoolAttempt);
  const [menuMusicTracks, setMenuMusicTracks] = useState([]);
  // Quiet pre-fetch default: the configured menu_music.volume arrives async from
  // /menu-music. Defaulting low means a fetch failure/latency degrades quieter
  // rather than blasting at the old 0.15. useMenuMusic re-applies the real value
  // live once it arrives.
  const [menuMusicVolume, setMenuMusicVolume] = useState(0.05);
  const [feedbackOpen, setFeedbackOpen] = useState(false);

  // Mirror the active play queue to sessionStorage so an F5 reload can resume it.
  useEffect(() => {
    if (fitnessPlayQueue.length > 0) saveActiveSession(fitnessPlayQueue);
    else clearActiveSession();
  }, [fitnessPlayQueue]);
  useEffect(() => {
    activeSchoolAttemptRef.current = activeSchoolAttempt;
    if (activeSchoolAttempt) saveActiveSchoolAttempt(activeSchoolAttempt);
    else clearActiveSchoolAttempt();
  }, [activeSchoolAttempt]);
  const [kioskUI, setKioskUI] = useState(() => {
    const isLocalhost = window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';
    if (isLocalhost) return false;
    // Check if Firefox on initial load - use more robust detection
    const isFirefox = typeof InstallTrigger !== 'undefined' ||
                     (navigator.userAgent && navigator.userAgent.toLowerCase().indexOf('firefox') > -1);
    return isFirefox;
  });
  const viewportRef = useRef(null);
  // The player overlay renders beside the home screen's ScreenDataProvider, not
  // inside it, so its useScreenDataRefetch() would get the no-op default. Route
  // it through the mounted provider's actions instead (the provider may mount
  // after the player closes; the refetch fires only after the final save).
  const screenDataActionsRef = useRef(null);
  const playerScreenDataActions = useMemo(() => ({
    refetch: (key) => screenDataActionsRef.current?.refetch(key),
  }), []);
  const logger = useMemo(() => getLogger().child({ app: 'fitness', sessionLog: true }), []);

  // URL-based navigation
  const { urlState } = useFitnessUrlParams();
  const navigate = useNavigate();
  const location = useLocation();
  const [urlInitialized, setUrlInitialized] = useState(false);

  // Configure root logger so child components using getLogger() directly
  // also get sessionLog: true (routes their events to the JSONL session file)
  useEffect(() => {
    // Session logging runs at 'info'. Per-component debug can be enabled at
    // runtime via window.DAYLIGHT_LOG_LEVEL='debug' when investigating.
    configureLogger({ level: 'info', context: { app: 'fitness', sessionLog: true } });
    return () => {
      configureLogger({ level: 'info', context: { sessionLog: false } });
    };
  }, []);

  useEffect(() => {
    logger.info('fitness-app-mount');
  }, [logger]);
  useEffect(() => {
    logger.info('fitness-kiosk-state', { kiosk: kioskUI });
  }, [kioskUI, logger]);
  // Toasts, modals and overlays portal to <body> or render beside the app
  // container, so the container's cursor rule never reaches them. Mark <body>
  // too (FitnessApp.scss hides the cursor under it).
  useEffect(() => {
    if (!kioskUI) return undefined;
    document.body.classList.add('fitness-kiosk-ui');
    return () => document.body.classList.remove('fitness-kiosk-ui');
  }, [kioskUI]);

  // Reload diagnostics - capture what triggers page unloads
  useEffect(() => {
    if (typeof window === 'undefined') return;

    const handleBeforeUnload = () => {
      logger.error('page_unload_triggered', {
        timestamp: Date.now(),
        url: window.location.href,
        stack: new Error('Unload stack trace').stack,
        governancePhase: window.__fitnessGovernance?.phase || null,
        sessionStats: window.__fitnessSession?.getMemoryStats?.() || null,
        performanceMemory: heapSnapshotFields({ precision: 1 })
      });
    };

    const handleVisibilityChange = () => {
      logger.info('page_visibility_changed', {
        hidden: document.hidden,
        visibilityState: document.visibilityState,
        governancePhase: window.__fitnessGovernance?.phase || null
      });
    };

    window.addEventListener('beforeunload', handleBeforeUnload);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [logger]);

  // Memory/timer/FPS profiling for crash debugging and performance correlation
  useEffect(() => {
    const startTime = Date.now();
    let sampleCount = 0;
    let baselineMemory = null;
    let baselineTimers = null;
    let lastFpsCheck = null; // previous {totalFrames, droppedFrames, currentTime, timestamp}, null until the first sample
    let currentIntervalId = null;
    let heapSamples = []; // For growth rate calculation

    // Count active intervals (approximate via window inspection)
    const countTimers = () => {
      if (window.__timerTracker) {
        return window.__timerTracker.getStats?.() || { activeIntervals: -1, activeTimeouts: -1 };
      }
      return { activeIntervals: -1, activeTimeouts: -1 };
    };

    // Announce once whether heap monitoring works at all in this browser. The
    // garage kiosk is Firefox, which implements neither performance.memory nor
    // (outside cross-origin isolation) measureUserAgentSpecificMemory — so the
    // growth thresholds below can never fire. Saying so beats logging a null
    // that reads like "no growth".
    const memoryAvailable = reportMemoryMonitoringAvailability({ monitor: 'fitness-profile' });

    const getMemoryMB = () => {
      const { heapMB, heapTotalMB, heapLimitMB, heapSource } = readHeap({ precision: 1 });
      if (heapMB === null) return null;
      return {
        usedMB: heapMB,
        totalMB: heapTotalMB,
        limitMB: heapLimitMB === null ? null : Math.round(heapLimitMB),
        source: heapSource
      };
    };

    // Get video FPS metrics using getVideoPlaybackQuality API
    const getVideoFps = () => {
      const globalVideo = typeof window !== 'undefined' ? window.__fitnessVideoElement : null;
      const video = pickProfiledVideo(document, globalVideo);
      if (!video) return null;

      const quality = video.getVideoPlaybackQuality?.();
      if (!quality) return null;

      // fps is frames / MEDIA seconds, not frames / wall clock: a video that
      // started mid-window would otherwise read low once and trip a false
      // fitness.video_fps_degraded (2026-09-01, fps=14.5 dropRate=0). A forward
      // seek is the one case media time gets wrong, and is screened separately.
      const nowSample = {
        totalFrames: quality.totalVideoFrames,
        droppedFrames: quality.droppedVideoFrames,
        currentTime: Number(video.currentTime) || 0,
        timestamp: performance.now(),
        // Lets the seek guard tell "media time legitimately ran fast because we
        // are playing at 2x" from "the user skipped forward".
        playbackRate: Number(video.playbackRate) || 1
      };
      const { fps, dropRate } = computeVideoFpsSample(lastFpsCheck, nowSample);
      lastFpsCheck = nowSample;

      return {
        fps,
        totalFrames: quality.totalVideoFrames,
        droppedFrames: quality.droppedVideoFrames,
        corruptedFrames: quality.corruptedVideoFrames || 0,
        dropRate,
        // Derived from the FRAMES as well as the flags — see deriveVideoState.
        videoState: deriveVideoState({ paused: video.paused, readyState: video.readyState, fps })
      };
    };

    // Calculate heap growth rate from recent samples
    const calculateHeapGrowthRate = () => {
      if (heapSamples.length < 2) return null;
      const oldest = heapSamples[0];
      const newest = heapSamples[heapSamples.length - 1];
      const durationMin = (newest.ts - oldest.ts) / 60000;
      if (durationMin < 0.5) return null;
      return Math.round((newest.heap - oldest.heap) / durationMin * 10) / 10;
    };

    const logProfile = () => {
      sampleCount++;
      const now = Date.now();
      const elapsed = Math.round((now - startTime) / 1000);
      const mem = getMemoryMB();
      const timers = countTimers();
      const videoFps = getVideoFps();

      // Capture baseline on first sample
      if (!baselineMemory && mem) baselineMemory = mem.usedMB;
      if (!baselineTimers) baselineTimers = timers.activeIntervals;

      const growthMB = mem ? Math.round((mem.usedMB - baselineMemory) * 10) / 10 : null;
      const timerGrowth = timers.activeIntervals >= 0 ? timers.activeIntervals - baselineTimers : null;

      // Track heap samples for growth rate (keep last 10 samples)
      if (mem) {
        heapSamples.push({ ts: now, heap: mem.usedMB });
        if (heapSamples.length > 10) heapSamples.shift();
      }
      const heapGrowthRateMBperMin = calculateHeapGrowthRate();

      // Get governance state from global exposure
      const governance = window.__fitnessGovernance || {};
      const governancePhase = governance.phase || null;
      const governanceWarningDurationMs = governance.warningDuration || 0;
      const challengeActive = !!governance.activeChallenge;

      // Get session-level stats
      const sessionStats = window.__fitnessSession?.getMemoryStats?.() || {};
      const chartStats = window.__fitnessChartStats?.() || {};
      const renderStats = window.__fitnessRenderStats?.() || {};

      // Determine video state with governance awareness
      let videoState = videoFps?.videoState || null;
      if (governance.videoLocked) {
        videoState = 'governance-locked';
      }

      // Dynamic rate limiting - more frequent during warning phase
      const maxPerMinute = governancePhase === 'warning' ? 12 : 2;

      logger.sampled('fitness-profile', {
        sample: sampleCount,
        elapsedSec: elapsed,
        heapMB: mem?.usedMB ?? null,
        heapSource: mem?.source ?? 'unavailable',
        heapGrowthMB: growthMB,
        heapGrowthRateMBperMin,
        timers: timers.activeIntervals,
        timerGrowth,
        timeouts: timers.activeTimeouts,
        // Governance correlation
        governancePhase,
        governanceWarningDurationMs,
        challengeActive,
        // Video FPS correlation
        videoFps: videoFps?.fps,
        videoDroppedFrames: videoFps?.droppedFrames,
        videoDropRate: videoFps?.dropRate,
        videoState,
        // Session stats
        sessionActive: sessionStats.sessionActive,
        tickTimerRunning: sessionStats.tickTimerRunning,
        rosterSize: sessionStats.rosterSize,
        deviceCount: sessionStats.deviceCount,
        seriesCount: sessionStats.seriesCount,
        totalSeriesPoints: sessionStats.totalSeriesPoints,
        maxSeriesLength: sessionStats.maxSeriesLength,
        eventLogSize: sessionStats.eventLogSize,
        // Snapshot series stats
        snapshotSeriesPoints: sessionStats.snapshotSeriesPoints,
        maxSnapshotSeriesLength: sessionStats.maxSnapshotSeriesLength,
        // TreasureBox stats
        treasureBoxCumulativeLen: sessionStats.treasureBoxCumulativeLen,
        treasureBoxPerColorPoints: sessionStats.treasureBoxPerColorPoints,
        voiceMemoCount: sessionStats.voiceMemoCount,
        // Cumulative trackers
        cumulativeBeatsSize: sessionStats.cumulativeBeatsSize,
        cumulativeRotationsSize: sessionStats.cumulativeRotationsSize,
        // Chart stats
        chartCacheSize: chartStats.participantCacheSize,
        chartDropoutMarkers: chartStats.dropoutMarkerCount,
        // Render stats
        forceUpdateCount: renderStats.forceUpdateCount,
        renderCount: renderStats.renderCount,
        renderRatePer5s: renderStats.ratePer5s
      }, { maxPerMinute });

      // === WARNING THRESHOLDS ===

      // Memory warnings. Guarded on availability so the absence of a warning
      // means "measured, and fine" rather than "never measured" — the
      // distinction the Firefox kiosk logs could not previously express.
      if (memoryAvailable && growthMB > 20) {
        logger.warn('fitness-profile-memory-warning', { growthMB, elapsed, ...heapFields() });
      }
      if (timerGrowth > 5) {
        logger.warn('fitness-profile-timer-warning', { timerGrowth, elapsed });
      }

      // FPS + Governance correlation warning (key diagnostic)
      if (videoFps && videoFps.fps !== null && videoFps.fps < 24 && governancePhase === 'warning') {
        logger.warn('fitness.video_fps_warning_correlation', {
          fps: videoFps.fps,
          dropRate: videoFps.dropRate,
          droppedFrames: videoFps.droppedFrames,
          governancePhase,
          governanceWarningDurationMs,
          heapMB: mem?.usedMB ?? null,
          heapSource: mem?.source ?? 'unavailable',
          rosterSize: sessionStats.rosterSize,
          forceUpdateCount: renderStats.forceUpdateCount
        });
      }

      // FPS degradation warning (regardless of governance)
      if (videoFps && videoFps.fps !== null && videoFps.fps < 20 && videoState === 'playing') {
        logger.warn('fitness.video_fps_degraded', {
          fps: videoFps.fps,
          dropRate: videoFps.dropRate,
          videoState,
          governancePhase,
          heapMB: mem?.usedMB ?? null,
          heapSource: mem?.source ?? 'unavailable'
        });
      }

      // Memory + Governance correlation
      if (memoryAvailable && growthMB > 15 && governancePhase === 'warning') {
        logger.warn('fitness-profile-memory-governance-correlation', {
          growthMB,
          heapGrowthRateMBperMin,
          governancePhase,
          governanceWarningDurationMs,
          elapsed
        });
      }

      // Memory + Render correlation
      if (memoryAvailable && growthMB > 15 && (renderStats.ratePer5s || 0) > 50) {
        logger.warn('fitness-profile-memory-render-correlation', {
          growthMB,
          heapGrowthRateMBperMin,
          renderRatePer5s: renderStats.ratePer5s,
          forceUpdateCount: renderStats.forceUpdateCount,
          elapsed
        });
      }

      // Session data warnings
      if (sessionStats.maxSeriesLength > 1500) {
        logger.warn('fitness-profile-series-warning', {
          maxSeriesLength: sessionStats.maxSeriesLength,
          seriesCount: sessionStats.seriesCount
        });
      }
      if (sessionStats.maxSnapshotSeriesLength > 2500) {
        logger.warn('fitness-profile-snapshot-series-warning', {
          maxSnapshotSeriesLength: sessionStats.maxSnapshotSeriesLength,
          snapshotSeriesPoints: sessionStats.snapshotSeriesPoints
        });
      }
      if (sessionStats.treasureBoxCumulativeLen > 800) {
        logger.warn('fitness-profile-treasurebox-warning', {
          cumulativeLen: sessionStats.treasureBoxCumulativeLen,
          perColorPoints: sessionStats.treasureBoxPerColorPoints
        });
      }
      if (sessionStats.tickTimerRunning && !sessionStats.sessionActive) {
        logger.error('fitness-profile-orphan-timer', {
          tickTimerRunning: true,
          sessionActive: false,
          elapsed
        });
      }
      // Sensor-driven provider updates are throttled to one per 250 ms and,
      // since 2026-11-11, only fire when a reading actually changed (plus a
      // 1 s keepalive). Four or more sensors each changing once a second can
      // legitimately fill that budget (~120 per 30 s), so "excessive" means
      // ABOVE the throttle ceiling: some path is updating unthrottled.
      if (renderStats.forceUpdateCount > EXCESSIVE_PROVIDER_UPDATES_PER_30S) {
        logger.warn('fitness-profile-excessive-renders', {
          forceUpdateCount: renderStats.forceUpdateCount,
          renderCount: renderStats.renderCount,
          elapsed
        });
      }
    };

    // Adaptive interval: 5s during warning phase, 30s otherwise
    const updateInterval = () => {
      const governance = window.__fitnessGovernance || {};
      const isWarning = governance.phase === 'warning';
      const targetInterval = isWarning ? 5000 : 30000;

      // Only recreate interval if needed
      if (currentIntervalId) {
        clearInterval(currentIntervalId);
      }
      currentIntervalId = setInterval(() => {
        logProfile();
        // Check if we need to change interval
        const nowGov = window.__fitnessGovernance || {};
        const nowWarning = nowGov.phase === 'warning';
        const currentTarget = nowWarning ? 5000 : 30000;
        if (currentTarget !== targetInterval) {
          updateInterval(); // Recursively update interval
        }
      }, targetInterval);
    };

    // Log immediately, then start adaptive interval
    logProfile();
    updateInterval();

    logger.info('fitness-profile-started', {
      intervalSec: 30, adaptiveWarningIntervalSec: 5,
      // The script this tab actually loaded, not a freshly fetched server version.
      entryAsset: document.querySelector('script[type="module"][src]')?.getAttribute('src') || null,
    });

    return () => {
      if (currentIntervalId) {
        clearInterval(currentIntervalId);
      }
      logger.info('fitness-profile-stopped', { samples: sampleCount });
    };
  }, [logger]);
  
  // In kiosk mode, block right-click/context menu and secondary button actions
  useEffect(() => {
    if (!kioskUI) return;
    const preventContext = (e) => {
      try {
        e.preventDefault();
        e.stopPropagation();
        return false;
      } catch (err) {
        // Firefox sometimes throws on preventDefault in certain contexts
        logger.warn('fitness-contextmenu-prevention-failed', { message: err?.message });
        return false;
      }
    };
    const preventSecondary = (e) => {
      try {
        // 2 = secondary button for mouse; also cover auxiliary (1) just in case
        if (e.button === 2 || e.button === 1) {
          e.preventDefault();
          e.stopPropagation();
          return false;
        }
      } catch (err) {
        // Firefox compatibility
        logger.warn('fitness-secondary-button-prevention-failed', { message: err?.message });
        return false;
      }
    };
    
    // Disable tooltips and alt text popups in kiosk mode
    const disableTooltips = () => {
      try {
        // Add CSS to hide all tooltips and alt text
        const style = document.createElement('style');
        style.textContent = `
          /* Hide all tooltips and title attributes */
          *[title] { 
            --tooltip-display: none !important; 
          }
          *[title]:hover::after,
          *[title]:focus::after { 
            display: none !important; 
          }
          /* Hide video controls tooltips - WebKit browsers */
          video::-webkit-media-controls,
          video::-webkit-media-controls-enclosure,
          video::-webkit-media-controls-panel,
          video::-webkit-media-controls-play-button,
          video::-webkit-media-controls-timeline,
          video::-webkit-media-controls-current-time-display,
          video::-webkit-media-controls-time-remaining-display,
          video::-webkit-media-controls-mute-button,
          video::-webkit-media-controls-volume-slider,
          video::-webkit-media-controls-fullscreen-button {
            -webkit-appearance: none !important;
          }
          /* Hide Firefox video controls and tooltips */
          video::-moz-media-controls {
            display: none !important;
          }
          video {
            -moz-user-select: none;
            user-select: none;
          }
        `;
        if (document.head) {
          document.head.appendChild(style);
        } else {
          // Fallback for edge cases where head isn't ready
          document.documentElement.appendChild(style);
        }
      } catch (err) {
        logger.warn('fitness-tooltip-style-failed', { message: err?.message });
      }
      
      // Remove title attributes from all elements to prevent alt text popups
      const removeTooltips = () => {
        try {
          // Use more conservative approach for Firefox
          const titleElements = document.querySelectorAll('*[title]');
          titleElements.forEach(el => {
            try {
              el.removeAttribute('title');
            } catch (e) {
              // Ignore errors on individual elements
            }
          });
          
          const altElements = document.querySelectorAll('*[alt]');
          altElements.forEach(el => {
            try {
              el.setAttribute('alt', '');
            } catch (e) {
              // Ignore errors on individual elements
            }
          });
        } catch (err) {
          logger.warn('fitness-tooltip-remove-failed', { message: err?.message });
        }
      };
      
      // Run immediately and on DOM changes
      removeTooltips();
      
      // MEMORY LEAK FIX: Properly track debounce timer to prevent stacking timeouts
      let observer = null;
      let debounceTimer = null;
      try {
        observer = new MutationObserver(() => {
          // Skip if already pending to prevent timeout stacking
          if (debounceTimer) return;
          
          debounceTimer = setTimeout(() => {
            debounceTimer = null;
            removeTooltips();
          }, 500);
        });
        
        if (document.body) {
          observer.observe(document.body, { 
            childList: true, 
            subtree: true, 
            attributes: true, 
            attributeFilter: ['title', 'alt'] 
          });
        }
      } catch (err) {
        logger.warn('fitness-tooltip-observer-failed', { message: err?.message });
      }
      
      return () => {
        if (debounceTimer) {
          try {
            clearTimeout(debounceTimer);
            debounceTimer = null;
          } catch (e) {
            // Ignore clear errors
          }
        }
        if (observer) {
          try {
            observer.disconnect();
          } catch (e) {
            // Ignore disconnect errors
          }
        }
      };
    };
    
    const cleanupTooltips = disableTooltips();
    
    // Add event listeners with Firefox-compatible error handling
    try {
      window.addEventListener('contextmenu', preventContext, { capture: true, passive: false });
      window.addEventListener('mousedown', preventSecondary, { capture: true, passive: false });
      
      // Only add pointer events if supported (Firefox has some quirks)
      if ('onpointerdown' in window) {
        window.addEventListener('pointerdown', preventSecondary, { capture: true, passive: false });
      }
    } catch (err) {
      logger.warn('fitness-event-listener-add-failed', { message: err?.message });
    }
    
    return () => {
      try {
        window.removeEventListener('contextmenu', preventContext, { capture: true });
        window.removeEventListener('mousedown', preventSecondary, { capture: true });
        if ('onpointerdown' in window) {
          window.removeEventListener('pointerdown', preventSecondary, { capture: true });
        }
      } catch (err) {
        logger.warn('fitness-event-listener-remove-failed', { message: err?.message });
      }
      
      if (cleanupTooltips) {
        try {
          cleanupTooltips();
        } catch (err) {
          logger.warn('fitness-tooltip-cleanup-failed', { message: err?.message });
        }
      }
    };
  }, [kioskUI, logger]);
  
  // Detect touch events and switch to kiosk mode (hides cursor)
  useEffect(() => {
    const handleFirstTouch = () => {
      try {
        setKioskUI(true);
        logger.info('fitness-kiosk-touch-detected');
        // Remove listener after first touch detected
        window.removeEventListener('touchstart', handleFirstTouch);
      } catch (err) {
        logger.warn('fitness-touch-handle-failed', { message: err?.message });
      }
    };
    
    try {
      window.addEventListener('touchstart', handleFirstTouch, { passive: true });
    } catch (err) {
      logger.warn('fitness-touch-listener-add-failed', { message: err?.message });
    }
    
    return () => {
      try {
        window.removeEventListener('touchstart', handleFirstTouch);
      } catch (err) {
        logger.warn('fitness-touch-listener-remove-failed', { message: err?.message });
      }
    };
  }, [logger]);
  
  // Expose the queue setter globally for emergency access
  useEffect(() => {
    if (window) {
      window.addToFitnessQueue = (item) => {
        // silent queue append (debug log removed)
        // Boundary normalize: caller may not set contentId; derive from plex/id if absent.
        const normalized = item && item.contentId
          ? item
          : { ...item, contentId: item?.plex
              ? `plex:${item.plex}`
              : (item?.id != null && /^[0-9]+$/.test(String(item.id)) ? `plex:${item.id}` : null) };
        setFitnessPlayQueue(prev => [...prev, normalized]);
      };
    }
    return () => {
      if (window && window.addToFitnessQueue) {
        delete window.addToFitnessQueue;
      }
    };
  }, []);

  // Sim-panel seam: let the simulation popup open a module (e.g. the cycle game)
  // via SPA navigation — NO page reload, so window.__fitnessSimController and the
  // popup's reference to it survive.
  useEffect(() => {
    const launch = (moduleId) => {
      if (!moduleId) return;
      setActiveModule({ id: moduleId });
      setActiveCollection(null);
      setSelectedShow(null);
      setCurrentView('module');
      navigate(`/fitness/module/${moduleId}`, { replace: true });
    };
    window.__fitnessLaunchModule = launch;
    return () => {
      // Only clear if it's still ours (guards a StrictMode/remount interleave).
      if (window.__fitnessLaunchModule === launch) delete window.__fitnessLaunchModule;
    };
  }, [navigate]);

  // Extract content source from config (default: 'plex')
  const contentSource = useMemo(() => {
    const root = fitnessConfiguration?.fitness || fitnessConfiguration || {};
    return root?.content_source || 'plex';
  }, [fitnessConfiguration]);

  // Best-effort primary user id for feedback context (don't over-couple — null is fine).
  const primaryUserId = useMemo(() => {
    const root = fitnessConfiguration?.fitness || fitnessConfiguration || {};
    const primary = root?.users?.primary?.[0];
    return primary?.id || primary?.profileId || null;
  }, [fitnessConfiguration]);

  // Roster + household label for the Momentum widget (same config object the
  // primaryUserId memo reads `users.primary` from, honoring the optional `.fitness` wrapper).
  const momentumRoster = useMemo(() => {
    const root = fitnessConfiguration?.fitness || fitnessConfiguration || {};
    const primary = root?.users?.primary;
    return Array.isArray(primary)
      ? primary.map((u) => ({
          id: u.id,
          name: u.name || u.display_name || u.id,
          groupLabel: u.group_label || u.groupLabel || null,
        }))
      : [];
  }, [fitnessConfiguration]);
  const householdLabel = useMemo(() => {
    const root = fitnessConfiguration?.fitness || fitnessConfiguration || {};
    return root?.household_label || '';
  }, [fitnessConfiguration]);
  // Number of Monday-aligned weekly bars to compare. Config-driven; defaults to 4.
  const momentumCompareWeeks = useMemo(() => {
    const root = fitnessConfiguration?.fitness || fitnessConfiguration || {};
    const n = Number(root?.momentum?.compare_weeks);
    return Number.isFinite(n) && n > 0 ? n : 4;
  }, [fitnessConfiguration]);
  // The colored bands use the same relative ring award rates as TreasureBox.
  // `coins` is the still-supported pre-rename config field.
  const momentumZoneRingRates = useMemo(() => {
    const root = fitnessConfiguration?.fitness || fitnessConfiguration || {};
    const zones = Array.isArray(root?.zones) ? root.zones : [];
    return Object.fromEntries(zones
      .filter((zone) => zone?.id)
      .map((zone) => [zone.id, Number(zone.rings ?? zone.coins)]));
  }, [fitnessConfiguration]);
  // Fullscreen modules (e.g. the Game Boy emulator) render as a full app-viewport
  // overlay — like the player — instead of inside the frame.
  const activeModuleFullscreen = useMemo(() => {
    if (currentView !== 'module' || !activeModule?.id) return false;
    return !!getModuleManifest(activeModule.id)?.fullscreen;
  }, [currentView, activeModule]);

  // Reactive day-of-week — updates itself at local midnight WITHOUT a reload, so
  // day-gated nav items re-evaluate live on a long-running kiosk session.
  const dayOfWeek = useDayOfWeek();
  const localDate = useLocalDate();

  // Derive navItems from the API response (source-agnostic: uses contentConfig section)
  // Items may carry a `days` array (0=Sun..6=Sat) to gate them to certain days
  // of the week — e.g. a "TV Shows" tab that only appears on Saturdays. The
  // filter applies to both the rendered navbar and the default-first-item
  // auto-init below, so a hidden tab is never auto-selected. Keyed on dayOfWeek
  // so the tab disappears the instant the clock rolls past midnight — no stale
  // overnight "stowaway" tab.
  const navItems = useMemo(() => {
    const root = fitnessConfiguration?.fitness || fitnessConfiguration || {};
    const contentConfig = root?.content || root?.plex || root?.[contentSource] || {};
    const src = contentConfig?.nav_items || [];
    return filterNavItemsByDay(Array.isArray(src) ? src : [], dayOfWeek, localDate);
  }, [fitnessConfiguration, contentSource, dayOfWeek, localDate]);

  // Derive screens config map from fitness configuration
  const screensConfig = useMemo(() => {
    const root = fitnessConfiguration?.fitness || fitnessConfiguration || {};
    return root?.screens || {};
  }, [fitnessConfiguration]);

  // Resolve data sources for active screen. The health dashboard source is
  // injected only when the layout has a widget that reads it — fetching it for a
  // layout without one is a request (often a 404: no dashboard generated today)
  // every refresh for nothing.
  const screenSources = useMemo(() => {
    const screenCfg = activeScreen ? screensConfig[activeScreen] : null;
    if (!screenCfg?.data) return {};
    const sources = { ...screenCfg.data };
    const root = fitnessConfiguration?.fitness || fitnessConfiguration || {};
    const primaryUser = root?.users?.primary?.[0];
    if (primaryUser && layoutUsesWidget(screenCfg.layout, DASHBOARD_WIDGETS)) {
      const userId = primaryUser.id || primaryUser.profileId;
      sources.dashboard = { source: `/api/v1/health-dashboard/${userId}`, refresh: 300 };
    }
    if (layoutUsesWidget(screenCfg.layout, MOMENTUM_WIDGETS)) {
      sources.standings = { source: '/api/v1/earnings/standings', refresh: 300 };
    }
    return sources;
  }, [activeScreen, screensConfig, fitnessConfiguration]);

  // Stable layout config for ScreenProvider. Built inline it was a new object on
  // every FitnessApp render, which re-annotated and re-merged the whole layout
  // tree and re-rendered every home widget each time the app ticked.
  const activeScreenLayout = useMemo(() => {
    const screenCfg = activeScreen ? screensConfig[activeScreen] : null;
    if (!screenCfg) return null;
    return { ...screenCfg.layout, theme: screenCfg.theme };
  }, [activeScreen, screensConfig]);
  const handleCtaAction = useCallback((cta) => logger.info('fitness-cta-action', { action: cta.action }), [logger]);
  const handleSelectedSessionConsumed = useCallback(() => setPendingSelectedSessionId(null), []);

  // Derive sequential labels config for route-based play blocking
  const sequentialLabelSet = useMemo(() => {
    const root = fitnessConfiguration?.fitness || fitnessConfiguration || {};
    const contentConfig = root?.content || root?.plex || root?.[contentSource] || {};
    const labels = contentConfig?.sequential_labels;
    return Array.isArray(labels)
      ? new Set(labels.map(l => l.toLowerCase()))
      : new Set();
  }, [fitnessConfiguration, contentSource]);

  // Handle /fitness/play/:id route
  const handlePlayFromUrl = async (episodeId, { nogovern = false, append = false, schoolSegment = null } = {}) => {
    try {
      // Fetch episode metadata from API to get labels for governance
      const response = await DaylightAPI(`api/v1/info/${contentSource}/${episodeId}`);

      if (!response || response.error) {
        logger.warn('fitness-play-url-no-metadata', { episodeId, error: response?.error });
        // Fallback to basic queue item without labels
        const contentId = String(episodeId);
        const fallbackItem = {
          id: contentId,
          contentId: contentSource ? `${contentSource}:${contentId}` : null,
          contentSource,
          type: 'episode',
          title: `Episode ${episodeId}`,
          videoUrl: DaylightMediaPath(`api/v1/play/${contentSource}/${episodeId}`),
          thumbId: episodeId,
          image: DaylightMediaPath(`api/v1/display/${contentSource}/${episodeId}`),
          ...(schoolSegment ? { schoolSegment } : {}),
        };
        setFitnessPlayQueue((previous) => append ? [...previous, fallbackItem] : [fallbackItem]);
        logger.info('fitness-play-url-started-fallback', { episodeId, contentSource });
        return true;
      }

      // Block route-based play for sequential shows — redirect to show UI
      const episodeLabels = (response.labels || response.metadata?.labels || [])
        .map(l => typeof l === 'string' ? l.toLowerCase() : '');
      const isInSequentialShow = sequentialLabelSet.size > 0 &&
        episodeLabels.some(l => sequentialLabelSet.has(l));
      if (isInSequentialShow && !nogovern) {
        const showId = response.metadata?.grandparentId || response.metadata?.grandparentRatingKey;
        if (showId) {
          logger.info('fitness-play-url-sequential-blocked', { episodeId, showId });
          setSelectedShow(String(showId));
          setCurrentView('show');
          navigate(`/fitness/show/${showId}`, { replace: true });
          return false;
        }
      }

      // Build queue item from API response (includes labels for governance)
      const contentId = String(response.key || episodeId);
      const queueItem = {
        id: contentId,
        contentId: contentSource ? `${contentSource}:${contentId}` : null,
        contentSource,
        type: response.type || 'episode',
        title: response.title || `Episode ${episodeId}`,
        grandparentTitle: response.metadata?.grandparentTitle || null,
        parentTitle: response.metadata?.parentTitle || null,
        videoUrl: response.mediaUrl || DaylightMediaPath(`api/v1/play/${contentSource}/${episodeId}`),
        thumbId: response.metadata?.thumbId || response.thumbId || episodeId,
        image: response.image || DaylightMediaPath(`api/v1/display/${contentSource}/${episodeId}`),
        labels: response.labels || response.metadata?.labels || [],
        summary: response.metadata?.summary || null,
        duration: Number(response.duration ?? response.metadata?.duration ?? 0) || null,
        ...(schoolSegment ? { schoolSegment } : {}),
      };

      setFitnessPlayQueue((previous) => append ? [...previous, queueItem] : [queueItem]);
      logger.info('fitness-play-url-started', { episodeId, contentSource, hasLabels: queueItem.labels.length > 0 });
      return true;
    } catch (err) {
      logger.error('fitness-play-url-error', { episodeId, contentSource, error: err.message });
      navigate('/fitness', { replace: true });
      return false;
    }
  };

  // DoNow reachability (spec §5, surface `garage-fitness`): a parent-dispatched
  // Media app "Play on <this kiosk>": the receiver acks the homeline command
  // and hands over a Plex id. Close any open module first (an ambience keeps
  // its own music playing underneath otherwise), then take the same path as
  // /fitness/play/:id so governance, presence gate and unlock still apply.
  const handlePlayFromUrlRef = useRef(null);
  const playQueueLengthRef = useRef(0);
  playQueueLengthRef.current = fitnessPlayQueue.length;
  handlePlayFromUrlRef.current = handlePlayFromUrl;
  const handleCastPlay = useCallback((plexId, { commandId } = {}) => {
    logger.info('fitness-cast-play', { plexId, commandId });
    setActiveModule(null);
    setActiveCollection(null);
    setSelectedShow(null);
    setCurrentView('menu');
    navigate(`/fitness/play/${plexId}`, { replace: true });
    // With an empty queue the /fitness/play effect starts it; calling here as
    // well fetched and queued it twice (2026-10-31). Something already playing
    // keeps that effect quiet, so replace it directly.
    if (playQueueLengthRef.current > 0) handlePlayFromUrlRef.current?.(plexId);
  }, [logger, navigate]);
  useFitnessCastReceiver({ deviceId: FLEET_DEVICE_ID, onPlay: handleCastPlay });

  // `fitness.launch` arrives on the shared WS bus with just an episodeId — no
  // pre-fetched metadata — so it plays exactly like a manually-typed
  // /fitness/play/:id URL: navigate there and let handlePlayFromUrl fetch the
  // episode's info (governance/labels included) and populate the queue. This
  // is the surface's FIRST remote reachability (previously zero).
  //
  // `busy: fitnessPlayQueue.length > 0` mirrors the URL-restore effect above
  // (the one guarding `if (fitnessPlayQueue.length > 0) return`, ~line 1157):
  // a launch must not clobber an already-loaded queue — fail toward not
  // interrupting, the household's busy-surface posture.
  const handleFitnessLaunch = async (episodeId, { learnerId, schoolActivity = null } = {}) => {
    logger.info('fitness-launch-dispatched', {
      episodeId, learnerId, workSessionId: schoolActivity?.workSessionId ?? null,
    });
    if (!schoolActivity?.workSessionId) {
      navigate(`/fitness/play/${episodeId}`, { replace: true });
      await handlePlayFromUrl(episodeId, { nogovern });
      return;
    }

    try {
      const workSessionId = schoolActivity.workSessionId;
      const plan = await DaylightAPI(`api/v1/fitness/school-attempts/${workSessionId}/plan`);
      await DaylightAPI(`api/v1/fitness/school-attempts/${workSessionId}/accept`, { learnerId }, 'POST');
      setActiveSchoolAttempt({ ...plan, learnerId });
      // An explicit School launch is already sequence-authorized by School.
      // It must not bounce back to the Plex show browser's ordinary sequential
      // gate, so load it with the same bypass used by vetted resume traffic.
      const playableSegments = (plan.segments ?? []).filter((segment) => segment.kind === 'plex-video');
      const workoutSegments = (plan.segments ?? []).filter((segment) => segment.kind === 'saved-workout');
      if (!playableSegments.length && workoutSegments.length === 1) {
        setFitnessPlayQueue([]);
        setActiveModule({
          id: 'fitness_instruction',
          config: {
            initialWorkoutId: workoutSegments[0].workoutId,
            onSchoolWorkoutComplete: async ({ fitnessSessionId }) => {
              const reconciled = await handleSchoolAttemptClosed({
                fitnessSessionId,
                observations: { segments: { completed: 1, in_order: true } },
              });
              if (reconciled) {
                setActiveModule(null);
                setCurrentView('menu');
                navigate('/fitness', { replace: true });
              }
            },
          },
        });
        setCurrentView('module');
        navigate('/fitness/module/fitness_instruction', { replace: true });
        logger.info('school-fitness-workout-started', {
          workSessionId, learnerId, workoutId: workoutSegments[0].workoutId,
        });
        return;
      }
      if (!playableSegments.length) throw new Error('School Fitness plan has no playable video or saved workout segment');
      for (const [index, segment] of playableSegments.entries()) {
        // Preserve authored warmup/main/cooldown order in one Fitness queue.
         
        const loaded = await handlePlayFromUrl(segment.sourceId, {
          nogovern: true, append: index > 0, schoolSegment: segment,
        });
        if (!loaded) throw new Error(`School Fitness segment ${segment.id} could not be loaded`);
        if (index === 0) navigate(`/fitness/play/${segment.sourceId}`, { replace: true });
      }
      logger.info('school-fitness-attempt-started', {
        workSessionId, learnerId, episodeId: playableSegments[0].sourceId,
        playableSegments: playableSegments.length,
      });
    } catch (error) {
      logger.error('school-fitness-attempt-start-failed', {
        workSessionId: schoolActivity.workSessionId, learnerId, error: error?.message,
      });
    }
  };
  const handleSchoolLaunchDecline = async (schoolActivity, { learnerId } = {}) => {
    try {
      await DaylightAPI(`api/v1/fitness/school-attempts/${schoolActivity.workSessionId}/decline`, { learnerId }, 'POST');
    } catch (error) {
      logger.warn('school-fitness-attempt-decline-failed', {
        workSessionId: schoolActivity.workSessionId, learnerId, error: error?.message,
      });
    }
  };
  useFitnessLaunch({
    onLaunch: handleFitnessLaunch,
    onSchoolDecline: handleSchoolLaunchDecline,
    busy: fitnessPlayQueue.length > 0,
  });

  const handleSchoolAttemptClosed = useCallback(async ({ fitnessSessionId, observations }) => {
    const attempt = activeSchoolAttemptRef.current;
    if (!attempt?.workSessionId) return false;
    try {
      const assessed = await DaylightAPI(
        `api/v1/fitness/school-attempts/${attempt.workSessionId}/assess`,
        {
          learnerId: attempt.learnerId,
          fitnessSessionIds: fitnessSessionId ? [fitnessSessionId] : [],
          observations,
        },
        'POST',
      );
      logger.info('school-fitness-attempt-assessed', {
        workSessionId: attempt.workSessionId,
        assessmentId: assessed?.assessment?.assessmentId ?? null,
        result: assessed?.assessment?.result ?? null,
      });
      setActiveSchoolAttempt(null);
      return true;
    } catch (error) {
      // Keep the pointer so a retry/recovery path can still reconcile the
      // already-persisted Fitness session; never manufacture a School result.
      logger.error('school-fitness-attempt-assess-failed', {
        workSessionId: attempt.workSessionId, fitnessSessionId, error: error?.message,
      });
      return false;
    }
  }, [logger]);

  const handleHomePlay = useCallback((queueItem) => {
    // Boundary normalize: queueItem comes from upstream caller (widgets that
    // parse compound contentIds). Use queueItem.contentSource when present —
    // do NOT hardcode 'plex:' since widgets are source-agnostic.
    const src = queueItem?.contentSource || 'plex';
    const normalized = queueItem && queueItem.contentId
      ? queueItem
      : {
          ...queueItem,
          contentId:
            (typeof queueItem?.id === 'string' && /^[a-z]+:/i.test(queueItem.id))
              ? queueItem.id
              : (queueItem?.plex
                  ? `plex:${queueItem.plex}`
                  : (queueItem?.id != null && /^[0-9]+$/.test(String(queueItem.id))
                      ? `${src}:${queueItem.id}`
                      : null))
        };
    setFitnessPlayQueue(prev => [...prev, normalized]);
    const episodeId = String(queueItem.id).replace(/^[a-z]+:/i, '');
    if (episodeId) {
      navigate(`/fitness/play/${episodeId}`, { replace: true });
    }
  }, [navigate]);

  const handleNavigate = (type, target, _item) => {
    logger.info('fitness-navigate', { type, target });

    switch (type) {
      case 'collection':
      case 'plex_collection':
        setActiveCollection(target.collection_id);
        setActiveModule(null);
        setCurrentView('menu');
        setSelectedShow(null);
        navigate(`/fitness/menu/${target.collection_id}`, { replace: true });
        break;

      case 'collection_group':
      case 'plex_collection_group':
        setActiveCollection(target.collection_ids);
        setActiveModule(null);
        setCurrentView('menu');
        setSelectedShow(null);
        navigate(`/fitness/menu/${target.collection_ids.join(',')}`, { replace: true });
        break;

      case 'module_menu':
        setActiveCollection(target.menu_id);
        setActiveModule(null);
        setCurrentView('menu');
        setSelectedShow(null);
        navigate(`/fitness/menu/${target.menu_id}`, { replace: true });
        break;

      case 'module_direct':
        // target.config is the widget's config (e.g. the Bank's `screens`);
        // its keys also stay spread on the module record as before.
        setActiveModule({
          id: target.module_id,
          ...(target.config || {}),
          config: target.config || {},
        });
        setActiveCollection(null);
        setCurrentView('module');
        setSelectedShow(null);
        navigate(`/fitness/module/${target.module_id}`, { replace: true });
        break;

      case 'module':
        // Launched from FitnessModuleMenu — remember the menu we came from so the
        // module's exit returns there (e.g. app_menu1), not the default home.
        setModuleReturnTo(target.return_to ?? activeCollection ?? null);
        setActiveModule({
          id: target.id,
          ...(target || {})
        });
        setActiveCollection(null);
        setCurrentView('module');
        setSelectedShow(null);
        navigate(`/fitness/module/${target.id}`, { replace: true });
        break;

      case 'ambience':
        // An ambience is the Dance Party screen run from the nav item's own
        // video / playlist / HA script (no strobe, no workout).
        setActiveModule({ id: 'dance_party', config: { ambience: { ...target, name: _item?.name ?? target.id } } });
        setActiveCollection(null);
        setCurrentView('module');
        setSelectedShow(null);
        navigate(`/fitness/ambience/${target.id}`, { replace: true });
        break;

      case 'screen':
        setActiveScreen(target.screen_id);
        setActiveCollection(null);
        setActiveModule(null);
        setSelectedShow(null);
        setCurrentView('screen');
        navigate(`/fitness/${target.screen_id}`, { replace: true });
        break;

      case 'view_direct':
        setActiveCollection(null);
        setActiveModule(null);
        setSelectedShow(null);
        if (target.view === 'users') {
          setCurrentView('users');
          navigate('/fitness/users', { replace: true });
        } else if (target.view === 'home') {
          // Backward compat: view_direct home → screen
          setActiveScreen('home');
          setCurrentView('screen');
          navigate('/fitness/home', { replace: true });
        } else {
          setCurrentView(target.view);
        }
        break;

      case 'show': {
        // Extract local ID from contentId or legacy plex key
        const showId = String(target.contentId || target.plex || target.id).replace(/^[a-z]+:/i, '');
        setSelectedShow(showId);
        setSelectedEpisodeId(target.episodeId || null);
        setCurrentView('show');
        navigate(`/fitness/show/${showId}`, { replace: true });
        break;
      }

      case 'movie': {
        //send directly to player queue
        const movieId = String(target.contentId || target.plex || target.id).replace(/^[a-z]+:/i, '');
        // Boundary normalize: prefer existing prefixed id, else synthesize from plex
        // field, else from a bare numeric id. Otherwise leave null and rely on the
        // read-side fallback chain.
        const movieNormalized = target?.contentId
          ? target
          : {
              ...target,
              contentId:
                (typeof target?.id === 'string' && /^[a-z]+:/i.test(target.id))
                  ? target.id
                  : (target?.plex
                      ? `plex:${target.plex}`
                      : (target?.id != null && /^[0-9]+$/.test(String(target.id))
                          ? `plex:${target.id}`
                          : null))
            };
        setFitnessPlayQueue(prev => [...prev, movieNormalized]);
        navigate(`/fitness/play/${movieId}`, { replace: true });
        break;
      }

      case 'custom_action':
        logger.warn('custom_action not implemented', { action: target.action });
        break;

      default:
        logger.warn('fitness-navigate-unknown', { type });
    }
  };

  // Stable identity for the screen widgets' context: handleNavigate is rebuilt
  // every render, and passing it directly changed FitnessScreenContext on every
  // FitnessApp render, re-rendering every home widget with it.
  const handleNavigateRef = useRef(handleNavigate);
  handleNavigateRef.current = handleNavigate;
  const handleScreenNavigate = useCallback((...args) => handleNavigateRef.current(...args), []);

  const handleBackToMenu = () => {
    setCurrentView('menu');
    setSelectedShow(null);
    if (activeCollection) {
      const colId = Array.isArray(activeCollection) ? activeCollection.join(',') : activeCollection;
      navigate(`/fitness/menu/${colId}`, { replace: true });
    } else {
      navigate('/fitness', { replace: true });
    }
  };

  // Close an active module and return to the menu it was launched from (e.g. the
  // Game Boy emulator's exit goes back to app_menu1), falling back to home.
  const handleModuleClose = () => {
    setActiveModule(null);
    setSelectedShow(null);
    setCurrentView('menu');
    if (moduleReturnTo) {
      setActiveCollection(moduleReturnTo);
      const colId = Array.isArray(moduleReturnTo) ? moduleReturnTo.join(',') : moduleReturnTo;
      navigate(`/fitness/menu/${colId}`, { replace: true });
    } else {
      navigate('/fitness', { replace: true });
    }
    setModuleReturnTo(null);
  };

  useEffect(() => {
    const fetchFitnessData = async () => {
      try {
        logger.info('fitness-config-request');
        const response = await DaylightAPI('/api/v1/fitness');
        
        // Validate response structure
        if (!response || typeof response !== 'object') {
          throw new Error('Invalid API response format');
        }
        
        // Always ensure nested fitness object (the context prefers nested if present)
        if (!response.fitness) response.fitness = {};

        // Normalize: move top-level domain keys into response.fitness if not already nested
        // NOTE: every top-level fitness.yml block consumed by the frontend MUST
        // be listed here, or FitnessContext (which roots at response.fitness)
        // will never see it — that's how dance_party silently went missing.
        // Both spellings: `coin_time_unit_ms` is what the config still says.
        const unifyKeys = ['ant_devices','equipment','selectors','users','ring_time_unit_ms','coin_time_unit_ms','ring_celebrations','zones','plex','governance','ambient_led','device_colors','devices','home_screen','screens','cycle_game','dance_party','sessions','voice_memo_eligibility','content','content_source','guest_profiles','locks','playback_unlock','presence_gate','emergency','household_label','momentum'];
        unifyKeys.forEach(k => {
          if (response[k] !== undefined && response.fitness[k] === undefined) {
            response.fitness[k] = response[k];
          }
        });

        // Backward compat: wrap legacy home_screen into screens map
        if (response.fitness.home_screen && !response.fitness.screens) {
          response.fitness.screens = { home: response.fitness.home_screen };
        }
        if (response.fitness.screens) {
          delete response.fitness.home_screen;
        }

        // Backward compat: normalize legacy nav item types
        const contentSection = response.fitness.content || response.fitness.plex || {};
        if (Array.isArray(contentSection.nav_items)) {
          contentSection.nav_items.forEach(item => {
            if (item.type === 'plugin_direct') {
              item.type = 'screen';
              if (item.target?.plugin_id && !item.target.screen_id) {
                item.target = { screen_id: item.target.plugin_id };
              }
            } else if (item.type === 'plugin_menu') {
              item.type = 'module_menu';
              if (item.target?.plugin_id && !item.target.menu_id) {
                item.target = { menu_id: item.target.plugin_id };
              }
            }
          });
        }

        // Diagnostics for user + HR color availability
                        // diagnostics removed

        // Provide the normalized config to provider
        setFitnessConfiguration(response);
        // Fetch menu music track list (non-blocking — silent on failure)
        DaylightAPI('/api/v1/fitness/menu-music').then(music => {
          if (!music || !Array.isArray(music.tracks)) return;
          setMenuMusicTracks(music.tracks.map(t => DaylightMediaPath(t)));
          if (typeof music.volume === 'number') setMenuMusicVolume(music.volume);
        }).catch(() => {});
        logger.info('fitness-config-loaded', {
          navItems: (response?.fitness?.content?.nav_items || response?.fitness?.plex?.nav_items || []).length || 0,
          users: (response?.fitness?.users?.primary || []).length || 0,
          sensors: Array.isArray(response?.fitness?.ant_devices) ? response.fitness.ant_devices.length : 0
        });
        const antDevices = Array.isArray(response?.fitness?.ant_devices) ? response.fitness.ant_devices : [];
        if (antDevices.length) {
          logger.info('fitness-sensor-connected', { count: antDevices.length });
        } else {
          logger.debug('fitness-sensor-none-detected');
        }
      } catch (error) {
        logger.error('fitness-config-failed', { name: error?.name, message: error?.message });
        
        setFetchError(error);
      } finally {
        setLoading(false);
      }
    };

    // Add a small delay to ensure DOM is ready in Firefox
    const timeoutId = setTimeout(() => {
      fetchFitnessData();
    }, 100);
    
    return () => clearTimeout(timeoutId);
  }, [logger]);

  // After init: ensure a /fitness/play/{id} URL with an empty queue gets a queue.
  // Two paths feed this effect:
  //   1. Restore-on-mount (F5 reload of an in-progress session): if sessionStorage
  //      holds an active session, restore it directly via setFitnessPlayQueue — this
  //      bypasses the sequential-show redirect because the session was already vetted.
  //   2. In-app navigation (e.g. cycle-demo launcher, show-list onPlay) to a play URL
  //      without a pre-populated queue: fall back to handlePlayFromUrl, which still
  //      applies governance (including the sequential-show redirect).
  useEffect(() => {
    if (!urlInitialized || loading) return;
    if (urlState.view !== 'play' || !urlState.id) return;
    if (fitnessPlayQueue.length > 0) return;
    const restored = loadActiveSession();
    if (restored) {
      setFitnessPlayQueue(restored);
      logger.info('fitness-session-restored-from-storage', { id: restored[0]?.id, size: restored.length });
      return;
    }
    handlePlayFromUrl(urlState.id, { nogovern });
    // handlePlayFromUrl intentionally excluded: it's redefined every render and
    // including it would re-fire this effect on every render too.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [urlState.view, urlState.id, urlInitialized, loading, fitnessPlayQueue.length, logger, nogovern]);

  // Initialize state from URL on mount
  useEffect(() => {
    if (urlInitialized || loading) return;

    const { view, id, ids, music, fullscreen, simulate } = urlState;

    logger.info('fitness-url-init', { view, id, ids, music, fullscreen, simulate });

    // Handle simulation trigger
    if (simulate) {
      if (simulate.stop) {
        fetch('/api/v1/fitness/simulate', { method: 'DELETE' })
          .then(r => r.json())
          .then(data => logger.info('fitness-simulate-stopped', data))
          .catch(err => logger.error('fitness-simulate-stop-failed', { error: err.message }));
      } else {
        fetch('/api/v1/fitness/simulate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(simulate)
        })
          .then(r => r.json())
          .then(data => logger.info('fitness-simulate-started', data))
          .catch(err => logger.error('fitness-simulate-start-failed', { error: err.message }));
      }

      // Clear simulate param from URL after triggering
      const newParams = new URLSearchParams(location.search);
      newParams.delete('simulate');
      const newUrl = newParams.toString() ? `${location.pathname}?${newParams}` : location.pathname;
      navigate(newUrl, { replace: true });
    }

    // Handle fullscreen
    if (fullscreen && document.documentElement.requestFullscreen) {
      document.documentElement.requestFullscreen().catch(() => {});
    }

    // /fitness/cycle-demo — pick a random episode from cycling show 674139
    // (VirtualCycling) via /api/v1/fitness/show/674139/playable, then
    // redirect to /fitness/play/{id}?cycle-demo=1 so the demo overlay
    // mounts on top of a real video.
    if (view === 'cycle-demo') {
      (async () => {
        try {
          const resp = await fetch('/api/v1/fitness/show/674139/playable')
            .then((r) => r.json())
            .catch(() => null);
          const episodes = (resp?.items || resp?.episodes || []).filter((e) => e?.id || e?.key);
          if (episodes.length === 0) {
            logger.warn('cycle-demo-no-episodes', { showId: 674139 });
            navigate('/fitness', { replace: true });
            return;
          }
          const pick = episodes[Math.floor(Math.random() * episodes.length)];
          const episodeId = String(pick.id || pick.key).replace(/^[a-z]+:/i, '');
          logger.info('cycle-demo-redirect', { episodeId, showId: 674139, title: pick.title, choices: episodes.length });
          navigate(`/fitness/play/${episodeId}?cycle-demo=1&nogovern`, { replace: true });
        } catch (err) {
          logger.error('cycle-demo-discover-failed', { error: err?.message });
          navigate('/fitness', { replace: true });
        }
      })();
      setUrlInitialized(true);
      return;
    }

    // Set view based on URL
    if (view === 'users') {
      setCurrentView('users');
    } else if (screensConfig[view]) {
      setActiveScreen(view);
      setCurrentView('screen');
      // Deep link: /fitness/{screen}/session-{id} pre-opens that session's detail.
      const sessionMatch = typeof id === 'string' && id.match(/^session-(.+)$/);
      if (sessionMatch) setPendingSelectedSessionId(sessionMatch[1]);
    } else if (view === 'show' && id) {
      setSelectedShow(id);
      setCurrentView('show');
    } else if (view === 'module' && id) {
      setActiveModule({ id });
      setCurrentView('module');
    } else if (view === 'ambience' && id) {
      // Reload on /fitness/ambience/:id — only while its tab is visible today.
      const item = navItems.find((n) => n?.type === 'ambience' && String(n?.target?.id) === String(id));
      if (item) {
        setActiveModule({ id: 'dance_party', config: { ambience: { ...item.target, name: item.name ?? id } } });
        setCurrentView('module');
      } else {
        logger.warn('fitness-ambience-url-unavailable', { id });
        navigate('/fitness', { replace: true });
      }
    } else if (view === 'games' && id) {
      // /fitness/games/:system/:game — testing deep link into the arcade; the
      // emulator widget launches the game past its admin gate (and logs it).
      setActiveModule({ id: 'emulator', config: { directLaunch: parseDirectLaunch(id) } });
      setCurrentView('module');
    } else if (view === 'play' && id) {
      handlePlayFromUrl(id, { nogovern });
    } else if (view === 'menu' && ids) {
      if (ids.length === 1) {
        setActiveCollection(ids[0]);
      } else {
        setActiveCollection(ids);
      }
      setCurrentView('menu');
    }

    setUrlInitialized(true);
    // handlePlayFromUrl intentionally excluded: it's redefined every render and
    // including it would re-fire this effect on every render too.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [urlState, loading, urlInitialized, navigate, location, screensConfig, logger, nogovern, navItems]);

  // Initialize to the first nav item once navItems arrive
  useEffect(() => {
    // Don't auto-navigate if we're on a special view like 'users', 'show', or 'screen'
    if (currentView === 'users' || currentView === 'show' || currentView === 'screen') {
      return;
    }
    // Don't auto-navigate if URL already set up the initial state
    // Skip auto-redirect whenever the URL clearly specifies a non-default
    // intent. Don't gate on urlInitialized — that races with the URL-init
    // effect and causes /fitness/menu/{id} to bounce to /fitness/home on
    // first render before activeCollection gets set.
    if (urlState.view !== 'menu' || urlState.id || urlState.ids) {
      return;
    }
    // Default to first screen if screens config exists and nothing else is active
    const screenIds = Object.keys(screensConfig);
    if (screenIds.length > 0 && activeCollection == null && activeModule == null && activeScreen == null && currentView === 'menu') {
      setActiveScreen(screenIds[0]);
      setCurrentView('screen');
      navigate(`/fitness/${screenIds[0]}`, { replace: true });
      return;
    }
    if (activeCollection == null && activeModule == null && navItems.length > 0) {
      // Sort items to match navbar display order
      const sortedItems = sortNavItems(navItems);
      const firstItem = sortedItems[0];

      if (firstItem) {
        logger.info('fitness-nav-init', {
          type: firstItem.type,
          name: firstItem.name,
          target: firstItem.target
        });
        handleNavigate(firstItem.type, firstItem.target, firstItem);
      }
    }
    // handleNavigate intentionally excluded: it's redefined every render and
    // including it would re-fire this effect on every render too.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [navItems, activeCollection, activeModule, activeScreen, currentView, urlInitialized, urlState, screensConfig, navigate, logger]);

  // Stowaway guard: when the day rolls over at midnight, a day-gated collection
  // the user is already sitting in (e.g. a Saturday-only "TV Shows" menu) gets
  // filtered out of navItems but its content stays on screen — the auto-init
  // above won't recover it because activeCollection is still set. So on any day
  // change, if the active menu collection no longer maps to a visible nav item,
  // bounce to the first available tab. Bounded to menu view; module/screen/users
  // views are untouched. Fires only on actual day transitions, never on config
  // reloads (guarded by prevDayRef).
  const prevDayRef = useRef(dayOfWeek);
  useEffect(() => {
    if (prevDayRef.current === dayOfWeek) return;
    prevDayRef.current = dayOfWeek;
    if (currentView !== 'menu' || activeCollection == null) return;
    const stillVisible = navItems.some((item) =>
      isNavItemActive(item, { currentView, activeCollection, activeModule, activeScreen })
    );
    if (stillVisible) return;
    const first = sortNavItems(navItems)[0];
    if (first) {
      logger.info('fitness-nav-day-rollover-redirect', { day: dayOfWeek });
      handleNavigate(first.type, first.target, first);
    }
    // handleNavigate intentionally excluded: it's redefined every render and
    // including it would re-fire this effect on every render too.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dayOfWeek, navItems, currentView, activeCollection, activeModule, activeScreen, logger]);

  const queueSize = fitnessPlayQueue.length;
  useEffect(() => {
    logger.debug('fitness-view-state', { view: currentView, queueSize });
  }, [currentView, queueSize, logger]);

  // Menu music: active while browsing (not playing a video, not in a module)
  const screenHasFitnessChart = currentView === 'screen'
    && layoutUsesWidget(screensConfig[activeScreen]?.layout, FITNESS_CHART_WIDGETS);
  const menuMusicActive = shouldPlayMenuMusic({
    currentView,
    screenHasFitnessChart,
    queueSize: fitnessPlayQueue.length,
    hasActiveModule: activeModule != null,
    loading,
    hasTracks: menuMusicTracks.length > 0,
  });

  // Track changes on collection nav; stays stable when entering FitnessShow so music plays through.
  // Normalize to a primitive so an array activeCollection (collection_group) can't mint a
  // same-contents-new-reference key that triggers a spurious crossfade.
  const menuMusicTrackKey = Array.isArray(activeCollection) ? activeCollection.join(',') : activeCollection;

  // Menu music is driven by <MenuMusicController> (rendered inside FitnessProvider)
  // so it can read the voice-memo overlay state and duck while a memo is up.

  // render diagnostics removed
  
  return (
    <MantineProvider theme={{ colorScheme: 'dark' }}>
      <VolumeProvider>
        <FitnessProvider
          deviceId={FLEET_DEVICE_ID}
          fitnessConfiguration={fitnessConfiguration}
          fitnessPlayQueue={fitnessPlayQueue}
          setFitnessPlayQueue={setFitnessPlayQueue}
          kioskMode={kioskUI}
        >
          <IdentityProvider>
          <RemoteButtonsHost>
          <GlobalOverlays moduleLive={currentView === 'module' && Boolean(activeModule)} />
          <PressureMatEventBridge logger={logger} />
          <FitnessFleetPublisher />
          <FitnessAudienceDeclarer />
          {urlInitialized && <GarageHumanActivityPublisher
            deviceId={FLEET_DEVICE_ID}
            emulationOpen={currentView === 'module' && activeModule?.id === 'emulator'}
          />}
          {feedbackOpen && (
            <FitnessFeedback
              onClose={() => setFeedbackOpen(false)}
              view={currentView}
              userId={primaryUserId}
            />
          )}
          <EmergencyLockdownOverlay />
          <MenuMusicController
            isActive={menuMusicActive}
            trackChangeKey={menuMusicTrackKey}
            volume={menuMusicVolume}
            trackUrls={menuMusicTracks}
          />
          <EmergencyPlaybackController />
          {/* HR simulation panel trigger — available across the entire fitness
              app (history, suggestions, chart, menu, player). Self-gated to
              localhost or Chrome UA; hidden everywhere else. */}
          <HRSimTrigger />
          <div className={`fitness-app-container ${kioskUI ? 'kiosk-ui' : ''}`}>
            <div className="fitness-app-viewport" style={{ position: 'relative', height: '100%' }} ref={viewportRef}>
              {loading && (
                <FitnessAppLoading
                  onReload={() => {
                    try {
                      guardedReload({ reason: 'fitness-loading-stuck' });
                    } catch (err) {
                      logger.warn('fitness-reload-fallback', { message: err?.message });
                      window.location.replace(window.location.href);
                    }
                  }}
                />
              )}
            {fetchError && !loading && (
              <div style={{padding:'2rem',color:'tomato',textAlign:'center'}}>
                <Text size="lg" style={{marginBottom:'1rem'}}>Failed to load fitness configuration</Text>
                <Text size="sm" style={{marginBottom:'0.5rem'}}>
                  {fetchError.message || 'Unknown error occurred'}
                </Text>
                {fetchError.name === 'TypeError' && fetchError.message.includes('NetworkError') && (
                  <Text size="xs" style={{marginBottom:'1rem',opacity:0.8}}>
                    Firefox NetworkError: Check CORS settings, SSL certificates, or network connectivity
                  </Text>
                )}
                <button 
                  style={{
                    marginTop: '1rem',
                    padding: '0.75rem 1.5rem',
                    fontSize: '1rem',
                    backgroundColor: '#fa5252',
                    color: 'white',
                    border: 'none',
                    borderRadius: '0.5rem',
                    cursor: 'pointer',
                    fontWeight: 'bold'
                  }}
                  onClick={() => {
                    try {
                      guardedReload({ reason: 'fitness-fetch-error' });
                    } catch (err) {
                      logger.warn('fitness-reload-fallback', { message: err?.message });
                    }
                  }}
                >
                  Retry
                </button>
              </div>
            )}
            {/* Base UI - Using FitnessFrame layout shell */}
            <ImmersiveFrame
              nav={
                <FitnessNavbar 
                  navItems={navItems}
                  currentState={{
                    currentView,
                    activeCollection,
                    activeModule,
                    activeScreen
                  }}
                  onNavigate={handleNavigate}
                />
              }
              hideNav={fitnessPlayQueue.length > 0 || loading}
              className={fitnessPlayQueue.length > 0 || loading ? 'fitness-frame--hidden' : ''}
            >
              <div className={`fitness-main-content ${currentView === 'users' ? 'fitness-cam-active' : ''}`}>
                {currentView === 'screen' && activeScreen && screensConfig[activeScreen] && (
                  <div className="screen-app">
                    <FitnessScreenProvider
                      onPlay={handleHomePlay}
                      onNavigate={handleScreenNavigate}
                      onCtaAction={handleCtaAction}
                      initialSelectedSessionId={pendingSelectedSessionId}
                      onSelectedSessionConsumed={handleSelectedSessionConsumed}
                      roster={momentumRoster}
                      householdLabel={householdLabel}
                      compareWeeks={momentumCompareWeeks}
                      zoneRingRates={momentumZoneRingRates}
                    >
                      <ScreenDataProvider
                        sources={screenSources}
                        persistKey={`fitness:${activeScreen}`}
                        persist={SCREEN_PERSISTED_SOURCES}
                        actionsRef={screenDataActionsRef}
                      >
                        <ScreenProvider
                          config={activeScreenLayout}
                          initialReplacements={sessionDetailSeed(pendingSelectedSessionId)}
                        >
                          <PanelRenderer />
                        </ScreenProvider>
                      </ScreenDataProvider>
                    </FitnessScreenProvider>
                  </div>
                )}
                {currentView === 'users' && (
                  <FitnessModuleContainer moduleId="fitness_session" mode="standalone" deviceId={FLEET_DEVICE_ID} />
                )}
                {currentView === 'show' && selectedShow && (
                  <FitnessShow
                    showId={selectedShow}
                    episodeId={selectedEpisodeId}
                    onBack={handleBackToMenu}
                    viewportRef={viewportRef}
                    setFitnessPlayQueue={setFitnessPlayQueue}
                    onPlay={(episode) => {
                      const episodeId = String(episode.contentId || episode.plex || episode.id).replace(/^[a-z]+:/i, '');
                      if (episodeId) {
                        navigate(`/fitness/play/${episodeId}`, { replace: true });
                      }
                    }}
                  />
                )}
                {currentView === 'menu' && (
                  <>
                    <FitnessMenu
                      activeCollection={activeCollection}
                      onContentSelect={handleNavigate}
                    />
                    {/* Unobtrusive corner mic — opens the voice-feedback overlay.
                        Only on the home/menu view so it never overlaps player or
                        screen controls. */}
                    <FeedbackCornerButton onOpen={() => setFeedbackOpen(true)} />
                  </>
                )}
                {currentView === 'module' && activeModule && !activeModuleFullscreen && (
                  <FitnessModuleContainer
                    moduleId={activeModule.id}
                    mode="standalone"
                    deviceId={FLEET_DEVICE_ID}
                    config={activeModule.config ?? {}}
                    onClose={handleModuleClose}
                  />
                )}
              </div>
            </ImmersiveFrame>

            {/* Fullscreen module overlay (e.g. the Game Boy emulator) — fills the
                whole .fitness-app-viewport over the nav, mirroring the player. */}
            {currentView === 'module' && activeModule && activeModuleFullscreen && (
              <div className="fitness-module-fullscreen-overlay" style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, zIndex: 1000 }}>
                <FitnessModuleContainer
                  moduleId={activeModule.id}
                  mode="standalone"
                  deviceId={FLEET_DEVICE_ID}
                  config={activeModule.config ?? {}}
                  onClose={handleModuleClose}
                />
              </div>
            )}

            {/* Player overlay - only rendered when needed */}
            {fitnessPlayQueue.length > 0 && (
              <div style={{
                position: 'absolute', 
                top: 0, 
                left: 0, 
                right: 0, 
                bottom: 0,
                backgroundColor: 'rgba(0,0,0,0.9)',
                zIndex: 1000
              }}>
                <ScreenDataActionsContext.Provider value={playerScreenDataActions}>
                <FitnessPlayer
                  playQueue={fitnessPlayQueue}
                  setPlayQueue={setFitnessPlayQueue}
                  viewportRef={viewportRef}
                  nogovern={nogovern}
                  onSchoolAttemptClosed={activeSchoolAttempt ? handleSchoolAttemptClosed : null}
                  onSessionEndRedirect={(redirect) => {
                    if (!redirect) return;
                    // Short browse-out from a show: the FitnessShow is still mounted
                    // behind the player overlay (currentView stayed 'show'), so just
                    // drop the player and reveal it with its preserved season/scroll
                    // state instead of clearing selectedShow and bouncing to home.
                    if (redirect.returnToShow && currentView === 'show' && selectedShow) {
                      navigate(`/fitness/show/${selectedShow}`, { replace: true });
                      return;
                    }
                    if (redirect.clearActiveModule) setActiveModule(null);
                    if (redirect.clearActiveCollection) setActiveCollection(null);
                    if (redirect.clearSelectedShow) {
                      setSelectedShow(null);
                      setSelectedEpisodeId(null);
                    }
                    setCurrentView(redirect.view);
                    if (redirect.view === 'screen' && redirect.screenId) {
                      setActiveScreen(redirect.screenId);
                      // Land directly on the session: the pending id seeds the home
                      // layout's detail pane at mount (no default-content-then-swap),
                      // and the URL is the same /session-{id} deep link a reload restores.
                      if (redirect.sessionId) {
                        setPendingSelectedSessionId(redirect.sessionId);
                      }
                      logger.info('fitness-post-session-redirect', {
                        screenId: redirect.screenId, sessionId: redirect.sessionId ?? null,
                      });
                      navigate(
                        redirect.sessionId
                          ? `/fitness/${redirect.screenId}/session-${redirect.sessionId}`
                          : `/fitness/${redirect.screenId}`,
                        { replace: true },
                      );
                    } else if (redirect.view === 'users') {
                      navigate('/fitness/users', { replace: true });
                    }
                  }}
                />
                </ScreenDataActionsContext.Provider>
              </div>
            )}
          </div>
        </div>
          </RemoteButtonsHost>
          </IdentityProvider>
      </FitnessProvider>
    </VolumeProvider>
    </MantineProvider>
  );
};

// Fleet visibility: when the kiosk URL carries ?device=<id> (garage display:
// ?device=garage-tv, set in start-browser-kiosk.sh), publish live
// device-state so the /media Devices view shows what's playing here. The id
// must be explicit — a laptop opening /fitness must not impersonate the
// garage display. FitnessPlayer binds its own imperative Player handle into
// the session registry; when no player is mounted the published state is idle.
// Device identity is captured at MODULE LOAD and persisted: the router
// immediately rewrites the URL to /fitness/home, dropping ?device=…, and
// every subsequent same-tab reload starts from the rewritten URL — reading
// location.search at mount time therefore silently loses the identity
// (2026-07-14: garage display connected but never published). localStorage
// re-asserts it across reloads; the kiosk launch URL re-asserts it across
// browser restarts.
const FLEET_DEVICE_KEY = 'fitness.fleetDeviceId';
const FLEET_DEVICE_ID = (() => {
  try {
    const fromUrl = new URLSearchParams(window.location.search).get('device');
    if (fromUrl) {
      localStorage.setItem(FLEET_DEVICE_KEY, fromUrl);
      return fromUrl;
    }
    return localStorage.getItem(FLEET_DEVICE_KEY);
  } catch {
    return null;
  }
})();

// Who is in the garage: the workout's riders, on the fleet heartbeat
// (snapshot.audience). Nothing while no session is running.
const sameAudience = (a, b) => a === b || (a != null && b != null && JSON.stringify(a) === JSON.stringify(b));
const FitnessAudienceDeclarer = () => {
  // Selected: re-render only when the audience itself changes, not per sensor update.
  const audience = useFitnessSelector((c) => rosterAudience(c?.participantRoster), sameAudience);
  useDeviceAudience(audience);
  return null;
};

const FitnessFleetPublisher = () => {
  return <DeviceStatePublisher deviceId={FLEET_DEVICE_ID} />;
};

// Modules/challenges consume FitnessContext events; this bridge also exposes
// the same stream at the Fitness app shell for future app-level modes.
const PressureMatEventBridge = ({ logger }) => {
  const subscribeToAppEvent = useFitnessSelector((c) => c?.subscribeToAppEvent);
  useEffect(() => subscribeToAppEvent?.('pressure-mat', (event) => {
    // Every mat edge (step, stomp, release) lands here — several a second while
    // someone is on the mat. The ingest limiter refills 3/min per event, so
    // sample at that rate and let the per-minute aggregate carry the rest.
    logger.sampled('fitness.pressure-mat', {
      matId: event.payload.id,
      event: event.payload.event,
      steps: event.payload.steps,
      stomps: event.payload.stomps,
      voltage: event.payload.voltage,
      restVoltage: event.payload.restVoltage,
      deltaV: event.payload.deltaV,
      gradientVps: event.payload.gradientVps,
      peakDeltaV: event.payload.peakDeltaV,
      peakGradientVps: event.payload.peakGradientVps,
      pressDurationMs: event.payload.pressDurationMs,
      classifiedStomp: event.payload.classifiedStomp,
    }, { maxPerMinute: 3, aggregate: true });
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('fitness:pressure-mat', { detail: event }));
    }
  }), [logger, subscribeToAppEvent]);
  return null;
};

const GEM_EVENTS = [GAME_ACHIEVEMENT_RECORDED_EVENT, WORKOUT_FINISHED_EVENT];
const GEM_SOUND = { sound: 'school/_ux/coin.mp3', volume: 0.8 };

const GlobalOverlays = ({ moduleLive = false }) => {
  const fitnessCtx = useFitnessContext();
  useEffect(() => installRingCelebrationAudioUnlock(), []);
  // Silver the bank actually minted for a workout (ledger entries, not a projection).
  // It waits (parked, unstamped) while a video or a game is on screen, so it
  // never pops over another rider's live run; it plays when they are done.
  const location = useLocation();
  const runOnScreen = isRunOnScreen({ moduleLive, queueLength: fitnessCtx?.fitnessPlayQueue?.length || 0, pathname: location?.pathname });
  const { ceremony, dismiss: dismissCeremony } = useWorkoutCoinCeremony({ hold: runOnScreen });
  // A gem that just landed (a race of the week taken, an act completed, a ring
  // mark): looked for right after a race/flight saves or a workout ends, and
  // shown after any coin ceremony. The garage celebrates what happens in front
  // of it, so it learns the board silently on load.
  const gems = useGemCeremony({ surface: 'fitness', events: GEM_EVENTS, learnOnMount: true });
  if (!fitnessCtx) return null;

  return (
    <>
      <VoiceMemoOverlay
        overlayState={fitnessCtx.voiceMemoOverlayState}
        voiceMemos={fitnessCtx.voiceMemos}
        onClose={fitnessCtx.closeVoiceMemoOverlay}
        onOpenReview={fitnessCtx.openVoiceMemoReview}
        onOpenList={fitnessCtx.openVoiceMemoList}
        onOpenRedo={fitnessCtx.openVoiceMemoCapture}
        onRemoveMemo={fitnessCtx.removeVoiceMemoFromSession}
        onAddMemo={fitnessCtx.addVoiceMemoToSession}
        onReplaceMemo={fitnessCtx.replaceVoiceMemoInSession}
        sessionId={fitnessCtx.fitnessSession?.sessionId || fitnessCtx.fitnessSessionInstance?.sessionId}
        playerRef={fitnessCtx.videoPlayerRef}
        preferredMicrophoneId={fitnessCtx.preferredMicrophoneId}
      />
      <FitnessToast toast={fitnessCtx.fitnessToast} onDone={fitnessCtx.dismissFitnessToast} />
      {ceremony && (
        <WorkoutCoinCeremony
          key={ceremony.txnIds.join(',')}
          sessionId={ceremony.sessionId}
          learners={ceremony.learners}
          txnIds={ceremony.txnIds}
          onDone={dismissCeremony}
        />
      )}
      {!ceremony && gems.ceremony && (
        <GemCeremony
          key={gems.ceremony.id}
          surface="fitness"
          awards={gems.ceremony.awards}
          onShow={() => playRingCelebrationCue(GEM_SOUND)}
          onDone={gems.done}
        />
      )}
    </>
  );
};

// The garage display is a touch screen: the Player's held card offers tap
// targets and leaves exit to the fitness player's own ✕.
const FitnessAppOnTouch = () => (
  <PlaybackSurfaceProvider input="touch"><FitnessApp /></PlaybackSurfaceProvider>
);

export default FitnessAppOnTouch;
