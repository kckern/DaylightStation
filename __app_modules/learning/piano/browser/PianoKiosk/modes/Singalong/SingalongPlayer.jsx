// SingalongPlayer.jsx
import { useRef, useState, useEffect, useCallback, useMemo, Suspense, lazy } from 'react';
import { usePlayerController as usePlayerController } from "../../../../../../../__capabilities/playback/browser/controller.mjs";
import getLogger from '../../../../../../../frontend/src/lib/logging/Logger.js';
import { usePianoPlayback } from '../../usePianoPlayback.js';
import { usePianoMix } from '../../usePianoMix.js';
import { usePianoBreadcrumb } from '../../PianoBreadcrumbContext.jsx';
import PlayerBoundary from '../Videos/PlayerBoundary.jsx';
import useResolvedMediaEl from '../Videos/useResolvedMediaEl.js';
import usePauseMediaOnUnmount from '../Videos/usePauseMediaOnUnmount.js';
import usePianoWatchLog from '../Videos/usePianoWatchLog.js';
import { pianoPlayContext } from '../Videos/watchLog.js';
import { lectureContentId } from '../Videos/lectureMeta.js';
import { videoTapAction, TAP_SKIP_SECONDS } from '../Videos/videoTapAction.js';
import { createSkipGovernor, skipTarget } from '../Videos/skipGovernor.js';
import { useKeepScreenAwake } from '../../usePianoScreensaverHooks.js';
import { usePianoUser } from '../../PianoUserContext.jsx';
import useReloadGuard from '../../useReloadGuard.js';
import { SkeletonStage } from '../../Skeleton.jsx';
import TransportButton from '../../transport/TransportButton.jsx';
import VolumeControl from '../../transport/VolumeControl.jsx';
import KeyControl from './KeyControl.jsx';
import useKaraokeKeys from './useKaraokeKeys.js';
import { usePlayerSessionBinding } from "../../../../../../../__capabilities/playback/browser/sessions.mjs";

// Player is heavy — code-split it so the menu/other modes don't pay for it.
const Player = lazy(() => import("../../../../../../media/media/browser/playback.mjs"));

// How long the screen-awake hold outlives a song dropping out of "playing".
// Matches the Courses player's window (Videos.jsx VIDEO_WAKE_GRACE_MS).
const SING_WAKE_GRACE_MS = 150_000;

const fmt = (s) => {
  const v = Number.isFinite(s) && s > 0 ? Math.floor(s) : 0;
  const h = Math.floor(v / 3600), m = Math.floor((v % 3600) / 60), sec = v % 60;
  const mm = h ? String(m).padStart(2, '0') : String(m);
  return (h ? `${h}:` : '') + `${mm}:${String(sec).padStart(2, '0')}`;
};

/**
 * SingalongPlayer — a karaoke-flavoured lecture player. Reuses the Videos media
 * wiring (Player, resume, watch log) but drops every play-along affordance: no
 * keyboard, no staff, no circle of fifths, no MIDI. The video fills the stage and
 * a compact karaoke transport (restart · skip · play/pause · media volume ·
 * fullscreen) sits beneath it. Prop-compatible with PianoVideoPlayer so it drops
 * into the Videos grid→detail→player flow (see Singalong.jsx). `isSequential` and
 * `engagementTimeoutSeconds` are accepted for that contract but unused — karaoke
 * has no sequential lock or engagement gate.
 */
export default function SingalongPlayer({ lecture, source, onBack, startFresh = true }) {
  const playerRef = useRef(null);
  const ctrl = usePlayerController(playerRef);
  const { el: mediaEl, timedOut } = useResolvedMediaEl(playerRef);
  // Fleet visibility: register this player so the tablet's DeviceStatePublisher
  // reports live playing/paused state to the /media Devices view.
  usePlayerSessionBinding(() => playerRef.current);
  usePauseMediaOnUnmount(mediaEl);
  const ctrlPause = ctrl.pause;
  useEffect(() => () => {
    try { ctrlPause?.(); } catch { /* torn down */ }
    try { playerRef.current?.getMediaElement?.()?.pause?.(); } catch { /* torn down */ }
  }, [ctrlPause]);

  const { mediaLevel } = usePianoMix();
  const [isPlaying, setIsPlaying] = useState(true);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);

  const contentId = lectureContentId(lecture);
  const title = lecture?.label || lecture?.title || '';
  // startFresh (karaoke & play-along): a song/backing track has no resume concept —
  // always start at 0. Otherwise resume from the saved playhead like a lecture.
  const resumeSeconds = startFresh
    ? 0
    : (lecture?.userPlayhead != null ? lecture.userPlayhead : 0);
  const { currentUser } = usePianoUser();
  const engagedRef = useRef(true); // karaoke: opening the song counts as engaged

  // Header breadcrumb: the source collection (tap → back) › this song.
  usePianoBreadcrumb(useMemo(() => [
    ...(source ? [{ label: source, onClick: onBack }] : []),
    ...(title ? [{ label: title }] : []),
  ], [source, title, onBack]));
  // The song collection this was played from. The same context goes on the
  // item handed to the shared Player, whose reports usually open the ledger row.
  const collection = source || null;
  usePianoWatchLog({ mediaEl, contentId, title, resumeSeconds, userId: currentUser, engagedRef, collection });
  const playContext = useMemo(() => pianoPlayContext({ userId: currentUser, collection }), [currentUser, collection]);
  useReloadGuard(isPlaying);

  // Memoize the heavy Player element so timeupdate ticks don't recreate (remount) it.
  const playerEl = useMemo(() => (
    <PlayerBoundary onBack={onBack}>
      <Suspense fallback={<SkeletonStage />}>
        {/* Karaoke/play-along NEVER resume — always start from the top. `resume:false`
            tells the backend to return NO resume_position (api.js → ?resume=false), so
            there's nothing for the Player's recovery-seek to fall back to (that chain
            treats an explicit seconds:0 as falsy and would otherwise re-grab the Plex
            viewOffset). `seconds:0` stays as belt-and-suspenders. Lectures (startFresh
            false) omit both, so their resume is unchanged. */}
        <Player
          ref={playerRef}
          play={startFresh
            ? { contentId, shader: 'focused', seconds: 0, resume: false, playContext }
            : { contentId, shader: 'focused', playContext }}
          clear={onBack}
        />
      </Suspense>
    </PlayerBoundary>
  ), [contentId, onBack, startFresh, playContext]);

  // Fullscreen (mirrors PianoVideoPlayer): entered from the chrome button; a bare
  // tap in fullscreen just toggles pause here (no play-along overlay to summon).
  const videoWrapRef = useRef(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const toggleFullscreen = useCallback(() => {
    const el = videoWrapRef.current;
    if (!el) return;
    if (document.fullscreenElement) document.exitFullscreen?.();
    else el.requestFullscreen?.().catch(() => {});
  }, []);
  useEffect(() => {
    const onFsChange = () => setIsFullscreen(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  const { setPlaying: setGlobalPlaying, setVideoActive } = usePianoPlayback();
  useEffect(() => {
    setGlobalPlaying(isPlaying);
    return () => setGlobalPlaying(false);
  }, [isPlaying, setGlobalPlaying]);
  useEffect(() => {
    setVideoActive(true);
    return () => setVideoActive(false);
  }, [setVideoActive]);

  // Keep the tablet screen awake while a song is actively playing, holding the
  // lock across brief drops out of "playing" (rebuffering, stall recovery). A
  // singer's hands are off the keys and off the glass, so MIDI and touch — the
  // screensaver's only other activity signals — never fire here; if this lock
  // lapses the panel goes dark mid-song with no way back but a deliberate tap.
  useKeepScreenAwake('video', isPlaying, SING_WAKE_GRACE_MS);

  useEffect(() => {
    getLogger().child({ component: 'piano-singalong-player' }).info('piano.singalong.open', { contentId, resumeSeconds });
  }, [contentId, resumeSeconds]);

  // Mirror media-element state into React for the chrome.
  useEffect(() => {
    if (!mediaEl) return undefined;
    const onTime = () => setCurrentTime(mediaEl.currentTime || 0);
    const onPlay = () => setIsPlaying(true);
    const onPause = () => setIsPlaying(false);
    const onMeta = () => setDuration(mediaEl.duration || 0);
    mediaEl.addEventListener('timeupdate', onTime);
    mediaEl.addEventListener('play', onPlay);
    mediaEl.addEventListener('pause', onPause);
    mediaEl.addEventListener('loadedmetadata', onMeta);
    onMeta();
    return () => {
      mediaEl.removeEventListener('timeupdate', onTime);
      mediaEl.removeEventListener('play', onPlay);
      mediaEl.removeEventListener('pause', onPause);
      mediaEl.removeEventListener('loadedmetadata', onMeta);
    };
  }, [mediaEl]);

  // Apply the shared media level to the resolved element.
  useEffect(() => { if (mediaEl) mediaEl.volume = mediaLevel; }, [mediaEl, mediaLevel]);

  const handleRestart = useCallback(() => ctrl.seek(0), [ctrl]);
  // A held/mashed skip can't fly through the song (see Videos/skipGovernor.js).
  const skipGovernorRef = useRef(null);
  if (!skipGovernorRef.current) skipGovernorRef.current = createSkipGovernor();
  const handleSkip = useCallback((delta) => {
    const admitted = skipGovernorRef.current.admit(delta);
    if (admitted === 0) return;
    const cur = ctrl.getCurrentTime() || 0;
    ctrl.seek(skipTarget({ current: cur, delta: admitted, duration, isSequential: false }));
  }, [ctrl, duration]);

  // Karaoke keyboard vocabulary (capture-phase overrides of the shared
  // Player's defaults — see useKaraokeKeys). keyCtlRef reaches the KeyControl
  // stepper so ArrowUp/Down share the buttons' clamp/log/engine-gate path.
  const keyCtlRef = useRef(null);
  useKaraokeKeys({
    onSkip: handleSkip,
    onRestart: handleRestart,
    onEndSong: onBack,
    onToggleFullscreen: toggleFullscreen,
    keyControlRef: keyCtlRef,
  });

  // Bare tap on the video: left third −15s · middle toggles pause · right third +15s.
  const handleSurfaceTap = useCallback((e) => {
    const rect = videoWrapRef.current?.getBoundingClientRect();
    const action = videoTapAction((e.clientX ?? 0) - (rect?.left ?? 0), rect?.width ?? 0);
    if (action === 'back') handleSkip(-TAP_SKIP_SECONDS);
    else if (action === 'forward') handleSkip(TAP_SKIP_SECONDS);
    else ctrl.toggle();
  }, [handleSkip, ctrl]);

  const barRef = useRef(null);
  const dur = duration > 0 ? duration : 0;
  const pct = dur ? Math.min(100, (currentTime / dur) * 100) : 0;
  const seekFromEvent = useCallback((e) => {
    const el = barRef.current;
    if (!el || !dur) return;
    const rect = el.getBoundingClientRect();
    const x = (e.clientX ?? 0) - rect.left;
    ctrl.seek(Math.max(0, Math.min(dur, (x / rect.width) * dur)));
  }, [ctrl, dur]);

  if (!contentId) {
    return (
      <div className="piano-mode__placeholder">
        This song can’t be played. <button type="button" onClick={onBack}>Back</button>
      </div>
    );
  }
  if (timedOut && !mediaEl) {
    getLogger().child({ component: 'piano-singalong-player' }).warn('piano.singalong.mount-timeout', { contentId });
    return (
      <div className="piano-mode__placeholder">
        This song didn’t start. <button type="button" onClick={onBack}>Back</button>
      </div>
    );
  }

  return (
    <div className="piano-singalong-player">
      <div
        className="piano-singalong-player__video"
        ref={videoWrapRef}
        onClick={handleSurfaceTap}
        style={{ position: 'relative' }}
      >
        {playerEl}
      </div>

      {/* Karaoke transport — no play-along controls, no rate/loop clutter. */}
      <div className="piano-singalong-chrome" data-testid="piano-singalong-chrome">
        <div className="piano-singalong-chrome__bar" ref={barRef} onPointerDown={seekFromEvent}>
          <div className="piano-singalong-chrome__progress" style={{ width: `${pct}%` }} />
        </div>
        <div className="piano-singalong-chrome__row">
          <TransportButton icon="previous" ariaLabel="Restart from beginning" className="piano-singalong-chrome__btn" onPress={handleRestart} />
          <span className="piano-singalong-chrome__time">{fmt(currentTime)} / {fmt(dur)}</span>
          <div className="piano-singalong-chrome__spacer" />
          <TransportButton icon="skip-back-15" ariaLabel="Back 15 seconds" className="piano-singalong-chrome__btn" onPress={() => handleSkip(-15)} />
          <TransportButton icon={isPlaying ? 'pause' : 'play'} ariaLabel={isPlaying ? 'Pause' : 'Play'} emphasis="primary" className="piano-singalong-chrome__btn" onPress={ctrl.toggle} />
          <TransportButton icon="skip-forward-15" ariaLabel="Forward 15 seconds" className="piano-singalong-chrome__btn" onPress={() => handleSkip(15)} />
          <div className="piano-singalong-chrome__spacer" />
          {/* key={contentId}: remount per song so every track opens in its natural key */}
          <KeyControl key={contentId} mediaEl={mediaEl} apiRef={keyCtlRef} className="piano-singalong-chrome__keyctl" />
          <VolumeControl className="piano-singalong-chrome__btn" />
          <TransportButton icon={isFullscreen ? 'fullscreen-exit' : 'fullscreen'} ariaLabel="Toggle fullscreen" className="piano-singalong-chrome__btn" onPress={toggleFullscreen} />
        </div>
      </div>
    </div>
  );
}
