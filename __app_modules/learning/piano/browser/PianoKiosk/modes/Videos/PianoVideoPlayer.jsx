// PianoVideoPlayer.jsx
import { useRef, useState, useEffect, useLayoutEffect, useCallback, useMemo, Suspense, lazy } from 'react';
import { usePlayerController as usePlayerController } from "../../../../../../../__capabilities/playback/browser/controller.mjs";
import getLogger from '../../../../../../../frontend/src/lib/logging/Logger.js';
import { usePianoMidi, usePianoMidiNotes } from '../../PianoMidiContext.jsx';
import { usePianoPlayback } from '../../usePianoPlayback.js';
import { usePianoMix } from '../../usePianoMix.js';
import { usePianoBreadcrumb } from '../../PianoBreadcrumbContext.jsx';
import { PianoKeyboard } from '../../../components/PianoKeyboard.jsx';
import { TheoryPanel } from '../../../components/TheoryPanel.jsx';
import PlayerBoundary from './PlayerBoundary.jsx';
import PianoVideoChrome from './PianoVideoChrome.jsx';
import useResolvedMediaEl from './useResolvedMediaEl.js';
import FullscreenTransportOverlay from './FullscreenTransportOverlay.jsx';
import { videoTapAction, TAP_SKIP_SECONDS } from './videoTapAction.js';
import { createSkipGovernor, skipTarget } from './skipGovernor.js';
import { createSeekIntentQueue } from './seekIntentQueue.js';
import { usePlayerSessionBinding } from "../../../../../../../__capabilities/playback/browser/sessions.mjs";
import Icon from '../../../ui/icons/Icon.jsx';
import usePauseMediaOnUnmount from './usePauseMediaOnUnmount.js';
import useABLoop from './useABLoop.js';
import usePianoWatchLog from './usePianoWatchLog.js';
import { pianoPlayContext } from './watchLog.js';
import { useLessonPractice } from './useLessonPractice.js';
import useSyncedPlaybackRate from './useSyncedPlaybackRate.js';
import { lectureContentId, resumeSecondsFor } from './lectureMeta.js';
import useReloadGuard from '../../useReloadGuard.js';
import EngagementGate from './EngagementGate.jsx';
import LessonDrill from './LessonDrill.jsx';
import { DaylightAPI } from '../../../../../../../frontend/src/lib/api.mjs';
import { ladderConfig } from '../../../../portable/practice/presenceLadder.mjs';
import { useEngagementGate } from './useEngagementGate.js';
import { checkInRoots } from '../../../../portable/practice/lessonKey.mjs';
import { useHumanNotes, humanActiveNotes } from '../../useHumanNotes.js';
import { usePianoUser } from '../../PianoUserContext.jsx';
import { isPersistentUser } from '../../pianoUser.js';
import { SkeletonStage } from '../../Skeleton.jsx';

// Player is heavy — code-split it so the menu/other modes don't pay for it.
const Player = lazy(() => import("../../../../../../media/media/browser/playback.mjs"));

const EMPTY_NOTES = new Map();
/** How long the end of a lesson waits for the credit answer before ending as before. */
export const END_POST_DEADLINE_MS = 10000;

/** Custom student video player for a single piano lecture, with MIDI play-along. */
export default function PianoVideoPlayer({ lecture, source, course = null, onBack, isSequential = false, speedEnabled = false, engagementTimeoutSeconds = 90, engagementGateEnabled = true, onAutoAdvance = null, completionThresholdPercent = 90, presenceLadder = null }) {
  const playerRef = useRef(null);
  const ctrl = usePlayerController(playerRef);
  const { el: mediaEl, timedOut } = useResolvedMediaEl(playerRef);
  // Read through a ref, not a dep: `mediaEl` is republished by the 100ms poll
  // on every element swap, and a [mediaEl] dep on the clear callback rebuilds
  // the memoized player element below — which hands Player a new `play` object
  // and remounts the video. That loop is self-sustaining (2026-08-16 storm).
  const mediaElRef = useRef(null);
  mediaElRef.current = mediaEl;
  // Fleet visibility: register this player so the tablet's DeviceStatePublisher
  // reports live playing/paused state to the /media Devices view.
  usePlayerSessionBinding(() => playerRef.current);
  usePauseMediaOnUnmount(mediaEl);
  // Belt-and-suspenders: also pause the live element/controller at unmount, in
  // case the engine swapped elements within the poll window before we left.
  // Depend on the stable pause callback, NOT the ctrl wrapper object — ctrl is
  // a fresh object every render, so a [ctrl] dep runs this cleanup (and pauses
  // playback) on every re-render, freezing the video within one timeupdate.
  const ctrlPause = ctrl.pause;
  useEffect(() => () => {
    try { ctrlPause?.(); } catch { /* torn down */ }
    try { playerRef.current?.getMediaElement?.()?.pause?.(); } catch { /* torn down */ }
  }, [ctrlPause]);
  const { pressNote, releaseNote } = usePianoMidi();
  const { activeNotes } = usePianoMidiNotes();
  const { mediaLevel } = usePianoMix();
  const [isPlaying, setIsPlaying] = useState(true);
  // Played time counts from the first frame (`playing`), not from mount: an
  // autoplay block or a slow Plex start is not minutes watched. Reset per lesson.
  const [hasStarted, setHasStarted] = useState(false);
  const mountedAtRef = useRef(Date.now());
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [aspect, setAspect] = useState(16 / 9); // intrinsic video AR → sizes the box (no pillarbox)
  const bodyRef = useRef(null);
  const [stackW, setStackW] = useState(null);   // px width of the video+controls column

  // Size the left column to exactly the video's aspect at the available height, so
  // the contained video fills it edge-to-edge (no pillar bars) and the staff gets
  // ALL the remaining width. Recomputed on aspect change and on resize.
  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (!body) return undefined;
    const compute = () => {
      const chrome = body.querySelector('.piano-video-chrome');
      const H = body.clientHeight;
      const C = chrome ? chrome.offsetHeight : 0;
      const vidH = Math.max(0, H - C);
      const maxW = body.clientWidth - 200; // keep a usable minimum staff width
      setStackW(Math.round(Math.min(vidH * aspect, maxW)));
    };
    compute();
    const ro = new ResizeObserver(compute);
    ro.observe(body);
    return () => ro.disconnect();
  }, [aspect]);

  const contentId = lectureContentId(lecture);
  const title = lecture?.label || lecture?.title || '';
  const resumeSeconds = resumeSecondsFor(lecture);

  const { currentUser } = usePianoUser();
  const engagedRef = useRef(false);

  // This sitting's practice tally: human, practice-like notes and played time,
  // reported on every play/log. The server marks a judged lesson on the item
  // (`expectation: { enforced, preschool }`); past the watch threshold its
  // reports carry the sitting's good-faith state for the session judge.
  const expectation = lecture?.expectation ?? null;
  // Check-in scales: the lesson's key when its title names one, else the
  // household's drill_roots, else C/G/F — rotated by the ladder's scaleIndex.
  const checkIn = useMemo(() => checkInRoots({ title, drillRoots: expectation?.drillRoots }), [title, expectation]);
  const enforced = Boolean(expectation && currentUser && currentUser !== 'guest' && !lecture?.userWatched);
  const practice = useLessonPractice({
    enabled: true,
    external: true, // fed by useHumanNotes' onNote below: one classifier per player
    isPlaying: isPlaying && hasStarted,
    enforced,
    preschool: !!expectation?.preschool,
    thresholdPercent: completionThresholdPercent,
    getPercent: () => {
      const el = mediaElRef.current;
      return el && el.duration > 0 ? (el.currentTime / el.duration) * 100 : 0;
    },
    getDurationSec: () => {
      const el = mediaElRef.current;
      return el && el.duration > 0 ? el.duration : 0;
    },
    contentId,
  });
  // A lesson judged for good faith: it is in a judged course, a real learner is
  // watching, and it has not counted yet. Its end waits for the server's
  // answer — credit, or a warm-up first.
  const enforcedRef = useRef(enforced);
  enforcedRef.current = enforced;
  const [drill, setDrill] = useState(null);
  const endingRef = useRef(false);

  // Per-user auto-advance: fire once per lecture from the `ended` event. The
  // shared Player ALSO reacts to `ended` (its end-of-content advance calls
  // `clear` → onBack); the route's goBack ignores that call while an
  // auto-advance navigation is in flight (see Videos.jsx LecturePlayerRoute).
  const onAutoAdvanceRef = useRef(onAutoAdvance);
  onAutoAdvanceRef.current = onAutoAdvance;
  const endedHandledRef = useRef(false);
  const endLessonRef = useRef(() => {});
  const proceedRef = useRef(() => {});
  useEffect(() => { endedHandledRef.current = false; }, [contentId]);
  useEffect(() => { setHasStarted(false); mountedAtRef.current = Date.now(); }, [contentId]);
  const [furthestWatched, setFurthestWatched] = useState(resumeSeconds || 0);

  // Only notes a person played count for presence and engagement — the piano's
  // rhythm/drum loop and accompaniment stream notes too (humanNoteClassifier).
  // One classifier per player: the presence gate and the practice tally read
  // the same verdicts (the tally's `ingest` is stable; held in a ref anyway).
  const ingestRef = useRef(practice.ingest);
  ingestRef.current = practice.ingest;
  const onNote = useCallback((evt, verdict, loop) => ingestRef.current?.(evt, verdict, loop), []);
  const { humanNoteAt, humanHeld, loopPitches } = useHumanNotes({ context: { contentId }, onNote });
  const humanNotes = useMemo(() => humanActiveNotes(activeNotes, humanHeld), [activeNotes, humanHeld]);

  // Engagement for completion = ANY human play-along. Once the student plays a
  // key this session, the lecture counts as engaged (the inactivity gate's note
  // also lands here). engagedRef is read at each play/log post (Part 2).
  useEffect(() => {
    if (humanNoteAt) engagedRef.current = true;
  }, [humanNoteAt]);

  // The ladder asks the legitimacy judge about an ambiguous burst between
  // check-ins — async, never awaited by the video.
  const judgeBurst = useCallback((req) => {
    if (!currentUser || currentUser === 'guest') return Promise.resolve({ legit: null, source: 'disabled' });
    practice.noteLegitCheck();
    return DaylightAPI(`api/v1/piano/users/${encodeURIComponent(currentUser)}/lesson-legit`, {
      ...req, sittingId: practice.sittingId, preschool: !!expectation?.preschool,
    });
  }, [currentUser, practice, expectation]);
  // The presence ladder's rules for this lesson (presenceLadder.mjs): preschool
  // courses stay on one note; every interval is capped at the idle timeout.
  // A guest stays on the note too: a scale check-in runs as a challenge, which
  // needs a saved profile, so a guest could never finish one.
  const preschoolCourse = !!expectation?.preschool || !isPersistentUser(currentUser);
  const ladder = useMemo(
    () => ladderConfig(presenceLadder, { baseTimeoutSeconds: engagementTimeoutSeconds, preschool: preschoolCourse }),
    [presenceLadder, engagementTimeoutSeconds, preschoolCourse],
  );
  const { gateOpen, step: gateStep, dismissGate } = useEngagementGate({
    burstSince: practice.burstSince,
    judgeBurst,
    recordCheckIn: practice.recordCheckIn,
    ladder,
    humanNoteAt,
    pause: ctrl.pause,
    play: ctrl.play,
    isPaused: () => !isPlaying,
    // Per-user policy (piano.yml videos.user_policies): a user with
    // engagement_gate:false watches passively — the anti-AFK gate never opens.
    isSequential: isSequential && engagementGateEnabled,
    onEngagementConfirmed: () => { engagedRef.current = true; },
  });

  const leaveRef = useRef(() => onBack());
  // Header breadcrumb: the source show (tap → back to the course) › this lecture.
  usePianoBreadcrumb(useMemo(() => [
    ...(source ? [{ label: source, onClick: () => leaveRef.current() }] : []),
    ...(title ? [{ label: title }] : []),
  ], [source, title]));
  const loop = useABLoop(mediaEl, ctrl.seek, ctrl.getCurrentTime);
  const { rate, cycleRate: handleCycleRate } = useSyncedPlaybackRate(mediaEl, playerRef);
  const { postNow } = usePianoWatchLog({
    mediaEl, contentId, title, resumeSeconds, userId: currentUser, engagedRef,
    practiceReport: practice.report,
    course,
    // The gate's own timeout: a lecture shorter than this is never asked.
    askAfterSeconds: isSequential && engagementGateEnabled ? engagementTimeoutSeconds : undefined,
  });
  useReloadGuard(isPlaying);

  // Player's clear callback is registered before this component's ended
  // listener. When a completion coordinator exists, suppress only that natural
  // end clear so the route can choose checkpoint, next lesson, or course end.
  const handlePlayerClear = useCallback(() => {
    if (mediaElRef.current?.ended && (onAutoAdvanceRef.current || enforcedRef.current)) return;
    onBack();
  }, [onBack]);

  // After the lesson: on to the next one (auto-advance) or back to the course.
  const proceed = useCallback(() => {
    if (onAutoAdvanceRef.current) onAutoAdvanceRef.current();
    else onBack();
  }, [onBack]);

  // The end of an enforced lesson (natural end, or leaving past the watch
  // threshold): one post, and the server says whether a warm-up comes first.
  const endLesson = useCallback((reason, then) => {
    if (endingRef.current) return;
    endingRef.current = true;
    // A stalled post must never strand a finished lesson: past the deadline the
    // lesson ends as it always has (the server still judges the posts it gets).
    let timer;
    const deadline = new Promise((resolve) => { timer = setTimeout(() => resolve('timeout'), END_POST_DEADLINE_MS); });
    Promise.race([postNow(reason), deadline]).then((credit) => {
      clearTimeout(timer);
      endingRef.current = false;
      if (credit === 'timeout') {
        getLogger().child({ component: 'piano-lesson-drill' }).warn('piano.lesson-credit.end-post-timeout', { contentId, reason });
        then();
        return;
      }
      if (credit?.outcome === 'drill-owed' && credit.drill) {
        getLogger().child({ component: 'piano-lesson-drill' }).info('piano.lesson-drill.offered', {
          contentId, score: credit.score ?? null, reps: credit.drill.reps, sets: credit.drill.sets,
          roots: credit.drill.roots ?? [], kind: credit.drill.spec?.kind ?? null,
        });
        setDrill(credit.drill);
        return;
      }
      then();
    });
  }, [postNow, contentId]);

  // Back/breadcrumb: past the watch threshold, an enforced lesson asks first.
  const leave = useCallback(() => {
    const el = mediaElRef.current;
    const pct = el && el.duration > 0 ? (el.currentTime / el.duration) * 100 : 0;
    // A second Back while the answer is still coming leaves at once.
    if (endingRef.current) { onBack(); return; }
    if (enforcedRef.current && pct >= completionThresholdPercent) endLesson('close', onBack);
    else onBack();
  }, [completionThresholdPercent, endLesson, onBack]);
  leaveRef.current = leave;
  endLessonRef.current = endLesson;
  proceedRef.current = proceed;

  // Own memo, keyed on content plus `playContext` (so on the current user and
  // course), never on anything render-frequency. A new object for the same
  // lecture is safe: the Player's key and queue signature come from a content
  // hash (ensureEntryGuid in Player.jsx), so it neither remounts the video nor
  // re-fetches. The user and course do not change during a lecture anyway.
  // The shared Player's own play/log reports forward `playContext` as the
  // report's context; they usually open the ledger row, so it is the same
  // context usePianoWatchLog sends.
  const playContext = useMemo(() => pianoPlayContext({ userId: currentUser, course }), [currentUser, course]);
  const playSpec = useMemo(
    () => ({ contentId, shader: 'focused', seconds: resumeSeconds, resume: false, playContext }),
    [contentId, resumeSeconds, playContext]
  );

  // Memoize the heavy Player element so high-frequency re-renders (timeupdate
  // ticks, MIDI play-along notes) DON'T recreate it — recreating it remounted
  // the video, which caused the per-keypress skips, the restart loop, and audio
  // that kept playing after navigating away. An unstable `onBack` still rebuilds
  // this element, but `playSpec` above survives that, so the media no longer
  // re-keys and the rebuild costs a render rather than a remount.
  const playerEl = useMemo(() => (
    <PlayerBoundary onBack={onBack}>
      <Suspense fallback={<SkeletonStage />}>
        {/* focused = the minimal shader (Player suppresses its own overlays; the
            piano chrome provides the controls). `seconds` carries OUR computed
            resumeSecondsFor(lecture) explicitly, and `resume:false` suppresses
            the Player's own implicit Plex-viewOffset resume — otherwise a
            completed lecture (resumeSeconds 0) could still open at Plex's tail
            playhead and auto-exit seconds later when `ended` fires (the
            re-watch "jumpscare"). Passing our value for BOTH the completed and
            in-progress cases means there's only ever one source of truth. */}
        <Player ref={playerRef} play={playSpec} clear={handlePlayerClear} />
      </Suspense>
    </PlayerBoundary>
  ), [playSpec, handlePlayerClear, onBack]);

  // Fullscreen is entered from the chrome strip's button; a tap never enters it.
  // While fullscreen the strip is offscreen, so taps summon the transport
  // overlay instead (which also carries the way back out).
  const videoWrapRef = useRef(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [fsOverlayOpen, setFsOverlayOpen] = useState(false);
  const toggleFullscreen = useCallback(() => {
    const el = videoWrapRef.current;
    if (!el) return;
    if (document.fullscreenElement) document.exitFullscreen?.();
    else el.requestFullscreen?.().catch(() => {});
  }, []);
  const exitFullscreen = useCallback(() => { document.exitFullscreen?.(); }, []);
  useEffect(() => {
    const onFsChange = () => {
      const fs = !!document.fullscreenElement;
      setIsFullscreen(fs);
      if (!fs) setFsOverlayOpen(false);
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  // Transient tap feedback — an indicator of what the tap did, not a button.
  const [tapFlash, setTapFlash] = useState(null);
  const tapFlashSeq = useRef(0);
  const flash = useCallback((icon) => {
    tapFlashSeq.current += 1;
    setTapFlash({ icon, seq: tapFlashSeq.current });
  }, []);

  // Report active playback to the kiosk context so the inactivity timer stays alive.
  const { setPlaying: setGlobalPlaying, setVideoActive } = usePianoPlayback();
  useEffect(() => {
    setGlobalPlaying(isPlaying);
    return () => setGlobalPlaying(false);
  }, [isPlaying, setGlobalPlaying]);

  // Mark the video player mounted (survives pause, unlike `playing`) so the chrome
  // locks player-switching and the "who's playing?" re-prompt until the lesson is
  // left — a mid-lesson user change would mis-credit the watch.
  useEffect(() => {
    setVideoActive(true);
    return () => setVideoActive(false);
  }, [setVideoActive]);

  const notes = activeNotes || EMPTY_NOTES;

  useEffect(() => {
    getLogger().child({ component: 'piano-video-player' }).info('piano.video.open', { contentId, resumeSeconds });
  }, [contentId, resumeSeconds]);

  // Mirror media-element state into React for the chrome.
  useEffect(() => {
    if (!mediaEl) return undefined;
    const onTime = () => {
      const t = mediaEl.currentTime || 0;
      setCurrentTime(t);
      setFurthestWatched((prev) => (t > prev ? t : prev));
    };
    const onPlay = () => setIsPlaying(true);
    const onPause = () => setIsPlaying(false);
    const onPlaying = () => setHasStarted((was) => {
      if (!was) {
        getLogger().child({ component: 'piano-video-player' }).debug('piano.lesson-practice.first-frame', {
          contentId, msFromMount: Date.now() - mountedAtRef.current,
        });
      }
      return true;
    });
    const onMeta = () => {
      setDuration(mediaEl.duration || 0);
      if (mediaEl.videoWidth && mediaEl.videoHeight) setAspect(mediaEl.videoWidth / mediaEl.videoHeight);
    };
    const onEnded = () => {
      if (enforcedRef.current && !endedHandledRef.current) {
        endedHandledRef.current = true;
        endLessonRef.current('ended', proceedRef.current);
        return;
      }
      if (!onAutoAdvanceRef.current || endedHandledRef.current) return;
      endedHandledRef.current = true;
      getLogger().child({ component: 'piano-video-player' }).info('piano.video.auto-advance', { contentId });
      onAutoAdvanceRef.current();
    };
    mediaEl.addEventListener('timeupdate', onTime);
    mediaEl.addEventListener('play', onPlay);
    mediaEl.addEventListener('pause', onPause);
    mediaEl.addEventListener('playing', onPlaying);
    // Resolved after frames were already flowing: the `playing` event is gone.
    if (!mediaEl.paused && mediaEl.readyState >= 3) onPlaying();
    mediaEl.addEventListener('loadedmetadata', onMeta);
    mediaEl.addEventListener('ended', onEnded);
    onMeta();
    return () => {
      mediaEl.removeEventListener('timeupdate', onTime);
      mediaEl.removeEventListener('play', onPlay);
      mediaEl.removeEventListener('pause', onPause);
      mediaEl.removeEventListener('playing', onPlaying);
      mediaEl.removeEventListener('loadedmetadata', onMeta);
      mediaEl.removeEventListener('ended', onEnded);
    };
  }, [mediaEl, contentId]);

  // Apply the shared media level to the resolved element (mirrors MusicPlayer).
  useEffect(() => { if (mediaEl) mediaEl.volume = mediaLevel; }, [mediaEl, mediaLevel]);

  // The resolved element AND content identify a generation. Check the live
  // controller too: it can swap elements before the 100ms resolver sees it.
  const seekWorkRef = useRef(null);
  const seekMedia = ctrl.seek;
  useLayoutEffect(() => {
    if (!mediaEl) return undefined;
    const work = { inFlightTarget: null, queue: null };
    const isCurrent = () => seekWorkRef.current === work
      && playerRef.current?.getMediaElement?.() === mediaEl;
    work.queue = createSeekIntentQueue({
      seek: ({ target }) => {
        if (!isCurrent()) return;
        work.inFlightTarget = target;
        seekMedia(target);
      },
    });
    seekWorkRef.current = work;
    work.queue.reset(work);
    const onSeeked = () => {
      if (!isCurrent() || work.inFlightTarget === null
        || Math.abs(mediaEl.currentTime - work.inFlightTarget) > 1) return;
      work.inFlightTarget = null;
      work.queue.complete({ mediaKey: work });
    };
    mediaEl.addEventListener('seeked', onSeeked);
    return () => {
      mediaEl.removeEventListener('seeked', onSeeked);
      work.queue.dispose();
      if (seekWorkRef.current === work) seekWorkRef.current = null;
    };
  }, [contentId, mediaEl, seekMedia]);

  const requestSeek = useCallback((target) => {
    const work = seekWorkRef.current;
    if (!work) return;
    // Pending relative skips start at the latest intent, preserving +30,+30
    // while decoding is slow; completion/timeout releases that cursor.
    if (work.queue.getTarget() === null && target === ctrl.getCurrentTime()) return;
    work.queue.request({ mediaKey: work, target });
  }, [ctrl.getCurrentTime]);

  const handleRestart = useCallback(() => {
    requestSeek(0);
    getLogger().child({ component: 'piano-video-player' }).info('piano.video.restart');
  }, [requestSeek]);

  // A held/mashed skip can't fly through the lesson, and a sequential lesson
  // can't skip past what was watched (the scrubber already clamps; the skip
  // buttons did not). See skipGovernor.js — 2026-10-28.
  const skipGovernorRef = useRef(null);
  if (!skipGovernorRef.current) skipGovernorRef.current = createSkipGovernor();
  const furthestWatchedRef = useRef(furthestWatched);
  furthestWatchedRef.current = furthestWatched;
  const handleSkip = useCallback((delta) => {
    const admitted = skipGovernorRef.current.admit(delta);
    if (admitted === 0) {
      getLogger().child({ component: 'piano-video-player' }).sampled('piano.video.skip-dropped', { contentId, delta }, { maxPerMinute: 10, aggregate: true });
      return;
    }
    const cur = seekWorkRef.current?.queue.getTarget() ?? (ctrl.getCurrentTime() || 0);
    requestSeek(skipTarget({ current: cur, delta: admitted, duration, isSequential, furthestWatched: furthestWatchedRef.current }));
  }, [ctrl, duration, isSequential, contentId, requestSeek]);

  // Sequential: can't skip forward past the furthest point already reached
  // (1s tolerance) — mirrors the chrome's own calc (PianoVideoChrome.jsx:28).
  const forwardDisabled = isSequential && currentTime >= furthestWatched - 1;

  // Bare tap on the video surface. Fullscreen: summon the transport overlay.
  // Otherwise the tap IS the transport: left third −15s, middle toggles
  // pause, right third +15s (held back by the sequential forward-lock).
  const handleSurfaceTap = useCallback((e) => {
    if (isFullscreen) { setFsOverlayOpen(true); return; }
    const rect = videoWrapRef.current?.getBoundingClientRect();
    const action = videoTapAction((e.clientX ?? 0) - (rect?.left ?? 0), rect?.width ?? 0);
    if (action === 'back') {
      handleSkip(-TAP_SKIP_SECONDS);
      flash('skip-back-15');
    } else if (action === 'forward') {
      if (forwardDisabled) return;
      handleSkip(TAP_SKIP_SECONDS);
      flash('skip-forward-15');
    } else {
      ctrl.toggle();
      flash(isPlaying ? 'pause' : 'play');
    }
  }, [isFullscreen, handleSkip, forwardDisabled, ctrl, isPlaying, flash]);

  if (!contentId) {
    return (
      <div className="piano-mode__placeholder">
        This lecture cannot be played. <button type="button" onClick={onBack}>Back</button>
      </div>
    );
  }

  if (timedOut && !mediaEl) {
    getLogger().child({ component: 'piano-video-player' }).warn('piano.video.mount-timeout', { contentId });
    return (
      <div className="piano-mode__placeholder">
        This video did not start. <button type="button" onClick={onBack}>Back to course</button>
      </div>
    );
  }

  if (drill) {
    return (
      <div className="piano-video-player piano-video-player--drill">
        <LessonDrill
          drill={drill}
          context={{ contentId }}
          onRepPassed={(n) => { practice.setDrillsPassed(n); postNow('drill'); }}
          confirmLastRep={(n) => {
            practice.setDrillsPassed(n);
            return postNow('drill').then((credit) => credit?.outcome === 'credited-after-drills' || credit?.outcome === 'credited');
          }}
          onComplete={proceed}
          onLeave={() => onBack()}
        />
      </div>
    );
  }

  return (
    <div className="piano-video-player piano-video-player--playalong">
      {/* Upper row: video + transport (left, sized to the video aspect) and the
          chord-theory column (fills all leftover width to the right). */}
      <div className="piano-video-player__body" ref={bodyRef}>
        <div className="piano-video-player__stack" style={stackW ? { width: `${stackW}px` } : undefined}>
          <div className="piano-video-player__video" ref={videoWrapRef} onClick={gateOpen ? undefined : handleSurfaceTap} style={{ position: 'relative' }}>
            {playerEl}
            {gateOpen && <EngagementGate open={gateOpen} step={gateStep} onDismiss={dismissGate} humanNotes={humanNotes} avoidPitches={loopPitches} roots={checkIn.roots} rotation={gateStep?.scaleIndex ?? 0} rootsSource={checkIn.source} />}
            {isFullscreen && fsOverlayOpen && !gateOpen && (
              <FullscreenTransportOverlay
                isPlaying={isPlaying}
                onSkip={handleSkip}
                onToggle={ctrl.toggle}
                onExitFullscreen={exitFullscreen}
                onDismiss={() => setFsOverlayOpen(false)}
                forwardDisabled={forwardDisabled}
              />
            )}
            {tapFlash && (
              <div key={tapFlash.seq} className="piano-tap-flash" onAnimationEnd={() => setTapFlash(null)}>
                <Icon name={tapFlash.icon} />
              </div>
            )}
          </div>

          <PianoVideoChrome
            isPlaying={isPlaying}
            currentTime={currentTime}
            duration={duration}
            rate={rate}
            loop={loop}
            isSequential={isSequential}
            speedEnabled={speedEnabled}
            furthestWatched={furthestWatched}
            gateOpen={gateOpen}
            onToggle={ctrl.toggle}
            onRestart={handleRestart}
            onSkip={handleSkip}
            onCycleRate={handleCycleRate}
            onMarkA={loop.markA}
            onMarkB={loop.markB}
            onToggleLoop={loop.toggle}
            onClearLoop={loop.clear}
            onSeek={requestSeek}
            onToggleFullscreen={toggleFullscreen}
          />
        </div>

        {/* Right sidebar: circle of fifths (top) · live grand staff (centered) ·
            chord-name badge (bottom). Always visible. */}
        <aside className="piano-video-player__staff">
          <TheoryPanel activeNotes={notes} layout="column" />
        </aside>
      </div>

      {/* Full-width playable keyboard footer — always visible on the main view. */}
      <div className="piano-video-player__keys">
        <PianoKeyboard activeNotes={notes} onNoteOn={pressNote} onNoteOff={releaseNote} />
      </div>
    </div>
  );
}
