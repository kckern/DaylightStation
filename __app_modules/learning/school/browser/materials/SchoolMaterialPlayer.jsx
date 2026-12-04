import { SchoolButton } from '../portal/SchoolButton.jsx';
/**
 * Real material player (Task 7). Wraps the shared Player the same way
 * PianoVideoPlayer does (lazy import, error boundary, a single `clear`
 * signal as "the Player wants out" — see
 * frontend/src/modules/Piano/PianoKiosk/modes/Videos/PianoVideoPlayer.jsx).
 * Deliberately imports NOTHING from __app_modules/Piano — School wraps the shared
 * Player directly (project rule: fix in consumer, a module is not an export
 * surface).
 *
 * The focused and minimal playback shaders leave transport controls to
 * SchoolPlayerChrome. The shared Player still resolves and plays the media.
 *
 * Progress: the Player's `onProgress` prop (fired every timeupdate tick —
 * see hooks/useCommonMediaController.js) throttled to <=1 write per 10s via
 * a ref (no interval polling), gated on a real userId (guests never write).
 * A final write flushes on unmount — which covers both the visible exit row
 * (tapping it calls onExit, which unmounts this component) and any
 * unmount that happens some other way (e.g. the header's own Back).
 *
 * Natural completion uses Player's onPlaybackCompleted contract. clear only
 * dismisses/cleans up playback; it cannot start a gate quiz. A quiz-bank
 * response belongs to the current unit lifetime and is ignored after exit.
 */
import { Component, Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSchoolApi } from "../runtime/useSchoolApi.js";
import { schoolLog } from "../schoolLog.js";
import QuizRunner from "../quiz/QuizRunner.jsx";
import useMediaChrome from "./useMediaChrome.js";
import { SchoolActivityFrame } from "../portal/SchoolActivityFrame.jsx";
import SchoolPlayerChrome from "./SchoolPlayerChrome.jsx";

// Player is heavy — code-split it so the grid/detail views don't pay for it.
const Player = lazy(() => import("../../../../media/media/browser/playback.mjs"));

const PROGRESS_THROTTLE_MS = 10000;
// CD-player rule for the leftmost transport button: past this point into the
// unit it restarts; at the very start it steps back to the previous unit.
const RESTART_WINDOW_S = 10;
// Tap-zone seek step. Same interval as the chrome's ∓15s buttons — the zones
// ARE those buttons, made the size of a third of the screen.
const TAP_SKIP_S = 15;

/** Error boundary so a Player crash drops back to the detail view, not a blank panel. */
class SchoolPlayerBoundary extends Component {
  constructor(props) { super(props); this.state = { failed: false }; }
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(error) {
    schoolLog.materialsError('player-crash', { error: error?.message });
  }
  render() {
    if (this.state.failed) {
      return (
        <div className="school-material-player__placeholder">
          Playback failed.
          <SchoolButton variant="plain" type="button" onClick={this.props.onBack}>Back</SchoolButton>
        </div>
      );
    }
    return this.props.children;
  }
}

export default function SchoolMaterialPlayer({ material, unit, userId, onExit, onNavigate }) {
  const schoolApi = useSchoolApi();
  const materialId = material?.id;
  const unitId = unit?.id;
  const contentId = unitId || null; // unit.id IS the plex:<key> content id (spec §2b)
  const isAudio = material?.medium === 'audio';

  const [quizBank, setQuizBank] = useState(null); // fetched bank once end-with-quiz resolves
  // Gate-quiz Try again (2026-10-21: on-screen quizzes retake until passed):
  // the same remount-by-key + fresh latch SchoolApp uses for its runners. The
  // gate reports nothing to this player on a fail — the sitting is the record
  // and Done refetches the unit — so a restart needs no extra plumbing.
  const [quizNonce, setQuizNonce] = useState(0);
  const [quizFresh, setQuizFresh] = useState(false);

  const playerRef = useRef(null);
  const chrome = useMediaChrome(playerRef, { autoHide: !isAudio });

  // Sibling units, for the chrome's prev/next-chapter controls. Fetched once
  // per material; `onNavigate` (from MaterialsSection) swaps the playing unit.
  const [siblings, setSiblings] = useState(null);
  useEffect(() => {
    let alive = true;
    schoolApi.materialUnits(materialId, userId).then(({ ok, data }) => {
      if (alive && ok && Array.isArray(data?.units)) setSiblings(data.units);
    });
    return () => { alive = false; };
  }, [materialId, userId, schoolApi]);
  const idx = siblings ? siblings.findIndex((u) => u.id === unitId) : -1;
  const prevUnit = idx > 0 ? siblings[idx - 1] : null;
  const nextUnit = idx >= 0 && siblings && idx < siblings.length - 1 ? siblings[idx + 1] : null;

  const lastWriteAtRef = useRef(0);
  const latestProgressRef = useRef(null); // {percent, playhead, durationMs}
  const endedRef = useRef(false); // natural completion and dismissal are mutually exclusive
  const lifetimeRef = useRef(0);

  useEffect(() => {
    schoolLog.materials('player-start', { materialId, unitId, medium: material?.medium });
  }, [materialId, unitId, material?.medium]);

  // The one write path both the throttled progress tick and the final
  // unmount/exit flush share — "same guard" (userId truthy, something to send).
  const commitProgress = useCallback(() => {
    if (!userId) return;
    const p = latestProgressRef.current;
    if (!p) return;
    schoolApi.unitProgress(materialId, unitId, {
      userId, percent: p.percent, playhead: p.playhead, durationMs: p.durationMs,
    });
  }, [userId, materialId, unitId, schoolApi]);

  // Final write on unmount. Exiting (manual back row, or the header's own
  // Back navigating away) always unmounts this component, so this single
  // effect covers every exit path except the quiz handoff, which stays
  // mounted (see handleEnded's own explicit commitProgress() below).
  useEffect(() => () => commitProgress(), [commitProgress]);

  const handleProgress = useCallback((payload) => {
    latestProgressRef.current = {
      percent: Number(payload?.percent) || 0,
      playhead: payload?.currentTime || 0,
      durationMs: payload?.duration ? Math.round(payload.duration * 1000) : null,
    };
    if (!userId) return;
    const now = Date.now();
    if (now - lastWriteAtRef.current < PROGRESS_THROTTLE_MS) return;
    lastWriteAtRef.current = now;
    commitProgress();
  }, [userId, commitProgress]);

  // Shared by the manual exit row, the no-quiz end path, and the post-quiz
  // exit — every road back to the detail view logs the same event and asks
  // for a refetch (lock state may have changed).
  const exitToDetail = useCallback(() => {
    schoolLog.materials('player-end', { materialId, unitId });
    onExit({ refetch: true });
  }, [materialId, unitId, onExit]);

  useEffect(() => {
    lifetimeRef.current += 1; endedRef.current = false;
    latestProgressRef.current = null; lastWriteAtRef.current = 0;
    setQuizBank(null);
    return () => { lifetimeRef.current += 1; };
  }, [materialId, unitId, userId]);

  const handleClear = useCallback(() => {
    if (endedRef.current) return;
    endedRef.current = true;
    commitProgress(); exitToDetail();
  }, [commitProgress, exitToDetail]);

  const handleEnded = useCallback(async () => {
    if (endedRef.current) return;
    endedRef.current = true;
    const lifetime = lifetimeRef.current;
    // Explicit here (not just the unmount effect): the quiz branch below
    // keeps this component mounted, so unmount-triggered flush never fires.
    commitProgress();
    const bankId = unit?.quiz?.bankId;
    if (!bankId) { exitToDetail(); return; }
    schoolLog.materials('quiz-handoff', { bankId });
    let response;
    try { response = await schoolApi.bank(bankId); } catch { response = { ok: false, data: null }; }
    if (lifetime !== lifetimeRef.current) return;
    const { ok, data } = response;
    if (!ok || !data) {
      schoolLog.materialsError('quiz-bank-load-failed', { bankId });
      exitToDetail();
      return;
    }
    setQuizBank(data);
  }, [commitProgress, unit, exitToDetail, schoolApi]);

  // THE critical fix (mirrors PianoVideoPlayer): memoize the heavy Player
  // element so the chrome's high-frequency re-renders (a setState every
  // `timeupdate`, ~4×/s) DON'T recreate it. Recreating it remounted the media
  // — which is what produced the DUPLICATE/lingering audio and the jank. It
  // changes only when the actual content or medium changes; the closures are
  // useCallback-stable. `play` is memoized alongside so its identity is stable.
  const playObj = useMemo(
    () => ({ contentId, shader: isAudio ? 'minimal' : 'focused' }),
    [contentId, isAudio],
  );
  const playerEl = useMemo(
    () => <Player ref={playerRef} play={playObj} clear={handleClear} onPlaybackCompleted={handleEnded} onProgress={handleProgress} />,
    [playObj, handleClear, handleEnded, handleProgress],
  );

  // Telemetry: count the audio/video elements actually in the DOM a moment
  // after mount, so a duplicate-media regression is visible in the logs
  // (mediaEls > 1 == the bug the memoization above prevents).
  useEffect(() => {
    if (!contentId) return undefined;
    const t = setTimeout(() => {
      schoolLog.materials('player-media-audit', {
        medium: material?.medium,
        audioEls: document.querySelectorAll('audio').length,
        videoEls: document.querySelectorAll('video').length,
      });
    }, 2500);
    return () => clearTimeout(t);
  }, [contentId, material?.medium]);

  // Mouse activity keeps the video chrome up: any movement over the stage
  // reveals it and re-arms the idle timer, so the bar never vanishes as you move
  // toward it (the old bug — only taps revealed, so an in-flight idle timer hid
  // it mid-approach). Throttled to ~4×/s. Declared BEFORE the early returns
  // below so the hook order stays stable across renders.
  const lastMoveRef = useRef(0);
  const onStageMove = useCallback(() => {
    const now = Date.now();
    if (now - lastMoveRef.current < 250) return;
    lastMoveRef.current = now;
    chrome.reveal();
  }, [chrome]);

  if (quizBank) {
    // The gate quiz is pass/fail — hand the runner the bar so the summary
    // says so and a fail offers Try again (advocacy M7 fix; a retake ask
    // until 2026-10-21). Only the threshold: no moduleId means no catalog
    // reflection prompt.
    const passingPercent = typeof unit?.quiz?.passingPercent === 'number' ? unit.quiz.passingPercent : null;
    return (
      <QuizRunner
        key={`gate:${quizBank.id}:${quizNonce}`}
        bank={quizBank}
        learning={passingPercent !== null ? { passingPercent } : null}
        fresh={quizFresh}
        onExit={exitToDetail}
        onRestart={({ fresh = true } = {}) => { setQuizFresh(fresh); setQuizNonce((n) => n + 1); }}
        // A pass unlocks the next chapter, which only Done → refetch reaches:
        // Try again after a pass would replay the chapter just passed.
        retakeAfterPass={false}
      />
    );
  }

  if (!contentId) {
    return (
      <div className="school-material-player">
        {/* Navigation is the header breadcrumb (…› material › unit). */}
        <p className="school-material-player__placeholder">This item can&apos;t be played.</p>
      </div>
    );
  }

  // One button, two jobs (the CD-player convention): once you're past
  // RESTART_WINDOW_S it takes you back to the start of THIS unit; tap it again
  // (now at 0:00) and it steps to the previous one. So it's enabled whenever
  // either job is available.
  const atStart = chrome.currentTime <= RESTART_WINDOW_S;
  const onPrev = () => {
    if (!atStart) { chrome.restart(); return; }
    if (prevUnit) onNavigate?.(prevUnit);
  };

  // Shared control props for the chrome (audio bar or video overlay).
  const chromeProps = {
    isPlaying: chrome.isPlaying,
    currentTime: chrome.currentTime,
    duration: chrome.duration,
    volume: chrome.volume,
    onToggle: chrome.toggle,
    onSeek: chrome.seek,
    onSkip: chrome.skip,
    onSetVolume: chrome.setVolume,
    onPrev,
    onNext: () => nextUnit && !nextUnit.locked && onNavigate?.(nextUnit),
    hasPrev: !atStart || Boolean(prevUnit),
    hasNext: Boolean(nextUnit && !nextUnit.locked),
  };

  // A video tap acts where it lands: rewind | play/pause | forward, in thirds.
  // Every zone also reveals the chrome, so one tap both does the thing and
  // shows the state it changed (the bar re-hides itself on idle while playing).
  const zoneTap = (fn) => () => { chrome.reveal(); fn(); };

  // Audio: minimal shader (cover art) + a PERSISTENT chrome bar below.
  // Video: focused shader (Player suppresses its own overlays) filling the
  // stage, with the chrome as a TAP-SUMMONED overlay that auto-hides.
  return (
    <SchoolActivityFrame layout="media" className={`school-material-player school-material-player--${isAudio ? 'audio' : 'video'}`}
      actions={isAudio ? <SchoolPlayerChrome variant="audio" {...chromeProps} onExit={exitToDetail} /> : null}
    >
      <div className="school-material-player__stage" onMouseMove={isAudio ? undefined : onStageMove}>
        <SchoolPlayerBoundary onBack={exitToDetail}>
          <Suspense fallback={<p className="school-material-player__loading">Loading player…</p>}>
            {playerEl}
          </Suspense>
        </SchoolPlayerBoundary>
        {/* Video: a full-stage overlay ALWAYS on top of the video, holding the
            three tap zones and, above them, the fading control bar. The zones
            are real <button>s — which is also what keeps a tap here from being
            read a second time as the screen framework's surface play/pause
            gesture (its TAP_EXEMPT_SELECTOR exempts buttons). The transport
            bar supplies the corresponding keyboard and screen reader actions. */}
        {!isAudio && (
          <div className={`school-material-player__overlay${chrome.visible ? ' is-visible' : ' is-hidden'}`}>
            <div className="school-material-player__zones" aria-hidden="true"
              onMouseDown={(event) => event.preventDefault()}>
              <SchoolButton variant="plain" tabIndex={-1}
                type="button" className="school-material-player__zone"
                aria-label={`Back ${TAP_SKIP_S} seconds`}
                onClick={zoneTap(() => chrome.skip(-TAP_SKIP_S))}
              />
              <SchoolButton variant="plain" tabIndex={-1}
                type="button" className="school-material-player__zone"
                aria-label={chrome.isPlaying ? 'Pause' : 'Play'}
                onClick={zoneTap(chrome.toggle)}
              />
              <SchoolButton variant="plain" tabIndex={-1}
                type="button" className="school-material-player__zone"
                aria-label={`Forward ${TAP_SKIP_S} seconds`}
                onClick={zoneTap(() => chrome.skip(TAP_SKIP_S))}
              />
            </div>
            <div className="school-material-player__overlay-chrome">
              <SchoolPlayerChrome variant="video" {...chromeProps} onExit={exitToDetail} onActivity={chrome.reveal} />
            </div>
          </div>
        )}
      </div>
    </SchoolActivityFrame>
  );
}
