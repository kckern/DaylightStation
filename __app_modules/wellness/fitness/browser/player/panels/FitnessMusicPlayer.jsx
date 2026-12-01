import React, { useState, useEffect, useRef, useCallback, useMemo, forwardRef, useImperativeHandle } from 'react';
import { ContentDisplayUrl } from '@/lib/api.mjs';
import { Player as Player } from "../../../../../media/media/browser/playback.mjs";
import { useFitnessContext } from "../../context/FitnessContext.jsx";
import { TouchVolumeButtons } from "../../../../../../__capabilities/playback/browser/volume/TouchVolumeButtons.jsx";
import { snapToTouchLevel, linearVolumeFromLevel, linearLevelFromVolume, logVolumeFromLevel, logLevelFromVolume } from "../../../../../../__capabilities/playback/browser/volume/touchVolumeModel.js";
import FitnessPlaylistSelector from "./FitnessPlaylistSelector.jsx";
import "../FitnessSidebar.scss";
import { usePersistentVolume } from "../../nav/usePersistentVolume.js";
import { durationFromSeconds } from "../../../../../../__capabilities/playback/browser/contracts.mjs";
import { guid } from "../../../../../../__capabilities/playback/browser/contracts.mjs";
import getLogger from '@/lib/logging/Logger.js';
import { musicPlaysThroughHold, musicShouldPause } from "./musicVideoSync.js";
import { marqueeScrollDistance } from "./marqueeDistance.js";
import { useMusicRecovery } from "./useMusicRecovery.js";
import { formatMusicErrorMessage, isRecoverableMusicError } from "./musicPlayerErrorFormat.js";

const FitnessMusicPlayer = forwardRef(({ selectedPlaylistId, videoPlayerRef, videoVolume }, ref) => {
  const [currentTrack, setCurrentTrack] = useState(null);
  const [progress, setProgress] = useState(0);
  const [duration, setDuration] = useState(0);
  const [isPlaying, setIsPlaying] = useState(true);
  const [playerError, setPlayerError] = useState(null);
  const isPlayingRef = useRef(true); // Track current playing state for sync effects
  const audioPlayerRef = useRef(null);
  const wasPlayingBeforePauseRef = useRef(false);
  const loggedTrackRef = useRef(null);
  const titleContainerRef = useRef(null);
  const marqueeTextRef = useRef(null);
  const [scrollDistance, setScrollDistance] = useState(0);
  const [controlsOpen, setControlsOpen] = useState(false);
  const [playlistModalOpen, setPlaylistModalOpen] = useState(false);
  const [isVideoAvailable, setIsVideoAvailable] = useState(false);
  useRef(false);
  useRef(false);
  // BUG-04 Fix: Precise timestamp guarding for interaction transitions
  useRef(performance.now());
  const interactionLockRef = useRef(0); // stores timestamp of last major UI transition
  
  const fitnessContext = useFitnessContext();
  const { videoPlayerPaused, videoLoading, emergencyPlaybackHold, voiceMemoOverlayState } = fitnessContext || {};
  const voiceMemoOpen = Boolean(voiceMemoOverlayState?.open);
  const playlists = useMemo(
    () => fitnessContext?.plexConfig?.music_playlists || [],
    [fitnessContext?.plexConfig?.music_playlists],
  );
  const setGlobalPlaylistId = fitnessContext?.setSelectedPlaylistId;
  const setMusicOverride = fitnessContext?.setMusicOverride;
  const musicEnabled = fitnessContext?.musicEnabled ?? true;
  const sessionInstance = fitnessContext?.fitnessSessionInstance;

  const hasTrack = Boolean(currentTrack);
  const recoverableError = isRecoverableMusicError(playerError?.kind);
  const recovery = useMusicRecovery({
    hasTrack,
    playlistId: selectedPlaylistId,
    recoverableError,
    thresholdMs: 15_000,
    retryDelayMs: 1_000,
    maxAutoRetries: 3,
  });

  // Each retry (auto or manual) bumps recovery.attempt → the inner <Player>
  // remounts and re-fetches. Clear the previous error so the recovery loop
  // isn't immediately re-triggered by a stale error on the fresh attempt.
  const recoveryAttemptRef = useRef(recovery.attempt);
  useEffect(() => {
    if (recoveryAttemptRef.current !== recovery.attempt) {
      recoveryAttemptRef.current = recovery.attempt;
      setPlayerError(null);
    }
  }, [recovery.attempt]);

  // Log once when auto-recovery is exhausted — i.e. the player retried and
  // still could not load a track. This is the actionable signal; transient
  // stalls that self-heal on retry are intentionally not logged as failures.
  const exhaustionLoggedRef = useRef(false);
  useEffect(() => {
    if (!recovery.exhausted) {
      exhaustionLoggedRef.current = false;
      return;
    }
    if (exhaustionLoggedRef.current) return;
    exhaustionLoggedRef.current = true;
    const hasExplicitError = Boolean(playerError);
    getLogger().warn('fitness.music.stuck_loading', {
      playlistId: selectedPlaylistId || null,
      attempt: recovery.attempt,
      thresholdMs: 15_000,
      musicEnabled: Boolean(musicEnabled),
      hasExplicitError,
      silentFailure: !hasExplicitError,
    });
  }, [recovery.exhausted, recovery.attempt, selectedPlaylistId, musicEnabled, playerError]);

  // Stable Plex client session ID - ensures music player has distinct X-Plex-Client-Identifier from video player
  const musicPlexSession = useMemo(() => `fitness-music-${guid()}`, []);

  // Expose pause/resume API for external callers (e.g., voice memo recording)
  useImperativeHandle(ref, () => ({
    pause: () => {
      if (audioPlayerRef.current) {
        wasPlayingBeforePauseRef.current = isPlaying;
        audioPlayerRef.current.pause();
        setIsPlaying(false);
      }
    },
    resume: () => {
      if (audioPlayerRef.current && wasPlayingBeforePauseRef.current) {
        audioPlayerRef.current.play();
        setIsPlaying(true);
      }
    },
    isPlaying: () => isPlaying
  }), [isPlaying]);

  // Keep isPlayingRef in sync with state for use in effects
  useEffect(() => {
    isPlayingRef.current = isPlaying;
  }, [isPlaying]);

  // Sync music player with video player pause state AND voice memo overlay
  // Music pauses when: the video is PAUSED (a press, a governance lock, an
  // emergency) OR voice memo opens
  // Music resumes when: video resumes AND voice memo is closed (if was playing before)
  //
  // A video that is loading, recovering or waiting on an unreadable file also
  // reads as paused (videoPlayerPaused mirrors the element), but nobody chose
  // that — so it does NOT take the music down. On 2026-09-28 every video
  // failure silenced the workout music with it.
  const shouldPauseForVideo = musicShouldPause({
    videoPlayerPaused, videoLoading, voiceMemoOpen, emergencyHold: Boolean(emergencyPlaybackHold),
  });
  const shouldPauseRef = useRef(shouldPauseForVideo);
  shouldPauseRef.current = shouldPauseForVideo;
  useEffect(() => {
    if (!audioPlayerRef.current) return;

    const shouldPause = shouldPauseForVideo;
    getLogger().debug('fitness.music.video_sync', {
      shouldPause, videoPlayerPaused: Boolean(videoPlayerPaused), videoLoading: Boolean(videoLoading), voiceMemoOpen,
    });

    if (shouldPause) {
      // Store playing state before pausing (only if currently playing)
      if (isPlayingRef.current) {
        wasPlayingBeforePauseRef.current = true;
      }
      audioPlayerRef.current.pause();
      setIsPlaying(false);
    } else if (wasPlayingBeforePauseRef.current) {
      // Resume only if it was playing before AND both video is playing and voice memo is closed
      audioPlayerRef.current.play();
      setIsPlaying(true);
      wasPlayingBeforePauseRef.current = false;
    }
  }, [shouldPauseForVideo]);

  useEffect(() => {
    if (!selectedPlaylistId) {
      setControlsOpen(false);
    }
  }, [selectedPlaylistId]);

  // Measure text overflow for marquee scroll distance. Re-measured whenever the
  // title box or the text changes size — not only on a new title: the sidebar
  // sits at width 0 in fullscreen and is resized by the size mode, and a
  // measurement taken there must not outlive it. Text changes (new track,
  // loading, error copy, late web font) resize the span, so they count too.
  useEffect(() => {
    const container = titleContainerRef.current;
    const text = marqueeTextRef.current;
    if (!container || !text) return undefined;

    let rafId = null;
    const measureOverflow = () => {
      rafId = null;
      setScrollDistance(marqueeScrollDistance(container.offsetWidth, text.scrollWidth));
    };
    // Coalesce bursts (both elements resizing in one frame) into one measure.
    const scheduleMeasure = () => {
      if (rafId === null) rafId = requestAnimationFrame(measureOverflow);
    };

    scheduleMeasure();
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(scheduleMeasure) : null;
    observer?.observe(container);
    observer?.observe(text);

    return () => {
      observer?.disconnect();
      if (rafId !== null) cancelAnimationFrame(rafId);
    };
  }, [selectedPlaylistId, currentTrack?.title, currentTrack?.label]);

  const currentTrackIdentity = useMemo(() => {
    if (!currentTrack) return null;
    return currentTrack.contentId
      || currentTrack.key
      || currentTrack.plex
      || currentTrack.assetId
      || currentTrack.ratingKey
      || currentTrack.id
      || null;
  }, [currentTrack]);

  // One level per playlist. Keying by track let any song adjusted weeks ago
  // come back at its old level when shuffle reached it (2026-10-20: a 0.0631
  // track from Oct 5 played at 4x the session's 0.0158). The track only
  // re-applies the playlist level to each new audio element.
  const musicVolumeState = usePersistentVolume({
    grandparentId: 'fitness-music',
    parentId: selectedPlaylistId || 'global',
    trackId: 'playlist',
    reapplyKey: currentTrackIdentity,
    playerRef: audioPlayerRef
  });

  const handlePlayerError = useCallback((err) => {
    setPlayerError(err);
    getLogger().warn('fitness.music.player_error', {
      kind: err?.kind,
      contentRef: err?.contentRef,
      httpStatus: err?.httpStatus,
      timeoutMs: err?.timeoutMs,
      code: err?.code,
      playlistId: selectedPlaylistId || null,
    });
  }, [selectedPlaylistId]);

  const handleRetry = useCallback(() => {
    setPlayerError(null);
    recovery.retry();
  }, [recovery]);

  // Memoize Player props to prevent unnecessary useEffect re-runs in useQueueController
  // Without this, inline objects like queue={{}} and play={{}} are new refs on every render
  const playerQueueProp = useMemo(() => ({
    contentId: selectedPlaylistId ? `plex:${selectedPlaylistId}` : null,
    plex: selectedPlaylistId,
    shuffle: true
  }), [selectedPlaylistId]);

  const playerPlayProp = useMemo(() => ({
    volume: musicVolumeState.volume
  }), [musicVolumeState.volume]);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    
    if (!videoPlayerRef) {
      setIsVideoAvailable(false);
      return;
    }

    let frameId = null;
    // Poll until the fitness video exposes its media element so the slider can mirror the live volume.
    const probeVideoElement = () => {
      if (!videoPlayerRef?.current) {
        setIsVideoAvailable(false);
        frameId = window.requestAnimationFrame(probeVideoElement);
        return;
      }
      const media = videoPlayerRef.current.getMediaElement?.();
      if (!media) {
        setIsVideoAvailable(false);
        frameId = window.requestAnimationFrame(probeVideoElement);
        return;
      }
      setIsVideoAvailable(true);
      videoVolume?.applyToPlayer?.();
    };
    probeVideoElement();
    return () => {
      if (frameId) window.cancelAnimationFrame(frameId);
    };
  }, [videoPlayerRef, videoVolume]);

  // Clear current track when playlist changes (including switching between playlists)
  const prevPlaylistIdRef = useRef(selectedPlaylistId);
  useEffect(() => {
    if (prevPlaylistIdRef.current !== selectedPlaylistId) {
      if (process.env.NODE_ENV === 'development') {
        console.log('[Playlist Change] Clearing artwork:', {
          from: prevPlaylistIdRef.current,
          to: selectedPlaylistId
        });
      }
      setCurrentTrack(null);
      setPlayerError(null);
      prevPlaylistIdRef.current = selectedPlaylistId;
    }
  }, [selectedPlaylistId]);

  const handleProgress = (progressData) => {
    // The sync effect above only acts on a CHANGE of the hold. Audio that
    // started while the video was already paused (this player just mounted,
    // or a new track autoplayed) is caught here, on its first tick, and
    // resumes with the video.
    if (musicPlaysThroughHold({ shouldPause: shouldPauseRef.current, musicPaused: progressData?.paused })) {
      getLogger().debug('fitness.music.hold_enforced', { reason: 'video-paused' });
      wasPlayingBeforePauseRef.current = true;
      audioPlayerRef.current?.pause?.();
      setIsPlaying(false);
    }
    // Update current track from progress data (Player handles queue internally)
    if (progressData?.media) {
      const mediaData = progressData.media;
      const newKey = mediaData.contentId || mediaData.key || mediaData.plex || mediaData.assetId;

      setCurrentTrack(prev => {
        const prevKey = prev?.contentId || prev?.key || prev?.plex || prev?.assetId;
        // Only update if track actually changed
        if (newKey && newKey !== prevKey) {
          if (process.env.NODE_ENV === 'development') {
            console.log('[Track Change] Detected via progress callback:', {
              prevKey,
              newKey,
              prevTitle: prev?.title,
              newTitle: mediaData?.title,
              artist: mediaData?.artist
            });
          }
          return mediaData;
        }
        return prev;
      });
    }

    // Update progress bar
    if (progressData?.currentTime !== undefined) {
      setProgress(progressData.currentTime);
    }
    if (progressData?.duration !== undefined) {
      setDuration(progressData.duration);
    }
  };

  useEffect(() => {
    if (!sessionInstance || typeof sessionInstance.logEvent !== 'function') {
      return;
    }
    if (!currentTrackIdentity) {
      loggedTrackRef.current = null;
      return;
    }
    if (loggedTrackRef.current === currentTrackIdentity) {
      return;
    }
    loggedTrackRef.current = currentTrackIdentity;
    // Seconds, same PlayableItem contract as the video path.
    const durationSeconds = durationFromSeconds(
      currentTrack?.duration,
      currentTrack?.length,
      currentTrack?.Duration
    );
    sessionInstance.logEvent('media_start', {
      source: 'music_player',
      contentId: currentTrackIdentity,
      title: currentTrack?.title || currentTrack?.label || null,
      artist: currentTrack?.artist || currentTrack?.albumArtist || currentTrack?.grandparentTitle || currentTrack?.metadata?.grandparentTitle || null,
      album: currentTrack?.album || currentTrack?.parentTitle || null,
      playlistId: selectedPlaylistId || null,
      plexId: currentTrack?.plex || null,
      mediaKey: currentTrack?.key || currentTrack?.assetId || null,
      durationSeconds,
      volume: Math.round((musicVolumeState.volume || 0) * 100) / 100,
      musicEnabled: Boolean(musicEnabled)
    });

    return () => {
      if (currentTrackIdentity && sessionInstance) {
        sessionInstance.logEvent('media_end', {
          contentId: currentTrackIdentity,
          source: 'music_player',
        });
      }
    };
  }, [sessionInstance, currentTrackIdentity, currentTrack, selectedPlaylistId, musicVolumeState.volume, musicEnabled]);

  const handleNext = (e) => {
    // Interaction Isolation
    if (e && typeof e.preventDefault === 'function') {
      e.preventDefault();
      interactionLockRef.current = e.nativeEvent?.timeStamp || performance.now();
      try { e.currentTarget.setPointerCapture(e.pointerId); } catch (_) {}
    }

    if (process.env.NODE_ENV === 'development') {
      console.log('[Next] Button clicked');
    }
    // Use Player's advance API instead of mutating local queue state
    // This keeps the Player's internal index in sync with our state
    if (typeof audioPlayerRef.current?.advance === 'function') {
      audioPlayerRef.current.advance(1);
      // Reset progress display - currentTrack will be updated via handleProgress callback
      setProgress(0);
      setDuration(0);
    } else {
      // Log warning - Player.advance() should always be available
      // DO NOT mutate queue here - it causes desync between Player internal state and local state
      // Instead, let handleProgress() handle track updates when Player auto-advances
      if (process.env.NODE_ENV === 'development') {
        getLogger().warn('fitness.music.advance_not_available');
      }
    }
  };

  const handleTogglePlayPause = (e) => {
    // Interaction Isolation
    if (e && typeof e.preventDefault === 'function') {
      e.preventDefault();
      try { e.currentTarget.setPointerCapture(e.pointerId); } catch (_) {}
    }

    if (audioPlayerRef.current) {
      const el = audioPlayerRef.current.getMediaElement?.();
      const elPausedBefore = el ? el.paused : null;
      audioPlayerRef.current.toggle();
      // Show what the element actually did, not a guess: play()/pause() update
      // `paused` synchronously. The old blind flip drifted from reality whenever
      // the element was stalled or remounting (2026-09-28 postmortem).
      const elPausedAfter = el ? el.paused : null;
      setIsPlaying(elPausedAfter === null ? (prev) => !prev : !elPausedAfter);
      // A deliberate press also releases any hold the video coupling placed, so
      // the next video transition does not undo it.
      wasPlayingBeforePauseRef.current = false;
      getLogger().info('fitness.control.press', {
        control: 'music-play-pause',
        elPausedBefore,
        elPausedAfter,
        readyState: el?.readyState ?? null,
        currentTime: Number.isFinite(el?.currentTime) ? Math.round(el.currentTime) : null,
        videoPlayerPaused: Boolean(videoPlayerPaused),
        videoLoading: Boolean(videoLoading),
      });
    }
  };

  const videoDisplayLevel = useMemo(
    () => snapToTouchLevel(linearLevelFromVolume(videoVolume?.volume)),
    [videoVolume?.volume]
  );
  const musicDisplayLevel = useMemo(
    () => snapToTouchLevel(logLevelFromVolume(musicVolumeState.volume)),
    [musicVolumeState.volume]
  );

  const handleVideoLevelSelect = (level) => {
    videoVolume?.setVolume?.(linearVolumeFromLevel(level));
  };

  const handleMusicLevelSelect = (level) => {
    musicVolumeState.setVolume(logVolumeFromLevel(level));
    getLogger().info('fitness.music.volume_select', {
      level, volume: logVolumeFromLevel(level), playlistId: selectedPlaylistId || null,
    });
  };

  const toggleControls = (e = null) => {
    if (e && typeof e.preventDefault === 'function') {
      e.preventDefault();
      // Removed setPointerCapture - not needed for simple toggle and can interfere with touch events
    }

    setControlsOpen(prev => {
      const opening = !prev;
      // Mark transition timestamp to guard newly revealed UI
      interactionLockRef.current = e?.nativeEvent?.timeStamp || performance.now();
      return opening;
    });
  };

  // Auto-collapse expanded controls after 15s of inactivity. Any pointer
  // interaction inside the expanded panel resets the timer.
  const INACTIVITY_MS = 15_000;
  const inactivityTimerRef = useRef(null);
  const scheduleCollapse = useCallback(() => {
    if (inactivityTimerRef.current) clearTimeout(inactivityTimerRef.current);
    inactivityTimerRef.current = setTimeout(() => {
      setControlsOpen(false);
      inactivityTimerRef.current = null;
    }, INACTIVITY_MS);
  }, []);
  const cancelCollapse = useCallback(() => {
    if (inactivityTimerRef.current) {
      clearTimeout(inactivityTimerRef.current);
      inactivityTimerRef.current = null;
    }
  }, []);
  useEffect(() => {
    if (controlsOpen) scheduleCollapse();
    else cancelCollapse();
    return cancelCollapse;
  }, [controlsOpen, scheduleCollapse, cancelCollapse]);

  const handlePlaylistButtonClick = (e) => {
    if (e && typeof e.preventDefault === 'function') {
      e.preventDefault();
      // Removed setPointerCapture - not needed for button click
    }

    // Ignore events that triggered before a transition (not during - allow same timestamp)
    const eventTime = e?.nativeEvent?.timeStamp || performance.now();
    if (eventTime < interactionLockRef.current) {
      return;
    }

    setPlaylistModalOpen(true);
  };

  const hasAutoSelectedRef = useRef(false);
  useEffect(() => {
    if (hasAutoSelectedRef.current) return;
    if (selectedPlaylistId) {
      hasAutoSelectedRef.current = true;
      return;
    }
    const firstPlaylistId = playlists[0]?.id;
    if (!firstPlaylistId) return;
    hasAutoSelectedRef.current = true;
    // Selecting a default playlist is automatic, not a manual request to keep
    // music enabled. The provider owns the playback policy.
    if (setGlobalPlaylistId) {
      setGlobalPlaylistId(firstPlaylistId);
    }
  }, [selectedPlaylistId, playlists, setGlobalPlaylistId]);

  const handleInfoTap = (e) => {
    e.stopPropagation();
    e.preventDefault();
    setControlsOpen(prev => {
      // Mark transition timestamp to guard newly revealed UI from accidental taps
      interactionLockRef.current = e?.nativeEvent?.timeStamp || performance.now();
      return !prev;
    });
  };

  const handleInfoKeyDown = (event) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      toggleControls();
    }
  };

  Boolean(videoPlayerRef?.current?.getMediaElement?.());
  const musicMediaAvailable = Boolean(audioPlayerRef.current?.getMediaElement?.());

  useEffect(() => {
    if (musicMediaAvailable) {
      musicVolumeState.applyToPlayer();
    }
  }, [musicMediaAvailable, musicVolumeState]);

  const formatTime = (seconds) => {
    if (!seconds || !isFinite(seconds)) return '0:00';
    const hours = Math.floor(seconds / 3600);
    const mins = Math.floor((seconds % 3600) / 60);
    const secs = Math.floor(seconds % 60);
    if (hours > 0) {
      return `${hours}:${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
    }
    return `${mins}:${secs.toString().padStart(2, '0')}`;
  };

  if (!selectedPlaylistId) {
    return null;
  }

  return (
    <div className={`fitness-music-player-container${controlsOpen ? ' controls-open' : ''}`}>
      <div className="music-player-content">
        {/* Album Art */}
        <div
          className={`music-player-artwork ${!isPlaying ? 'paused' : ''}`}
          onPointerDown={handleTogglePlayPause}
          style={{ cursor: 'pointer' }}
        >
          {(() => {
            const trackKey = currentTrack?.contentId || currentTrack?.key || currentTrack?.plex || currentTrack?.assetId;
            const artworkKey = trackKey ? `${selectedPlaylistId}-${trackKey}` : null;
            if (process.env.NODE_ENV === 'development' && trackKey) {
              console.log('[Artwork Render]', { selectedPlaylistId, trackKey, artworkKey });
            }
            return trackKey ? (
              <img
                key={artworkKey}
                src={ContentDisplayUrl(trackKey)}
                alt="Album artwork"
                className="artwork-image"
              />
            ) : (
              <div className="artwork-placeholder">
                <span className="artwork-icon">🎵</span>
              </div>
            );
          })()}
          {/* Play/Pause Overlay - only shows play icon when paused */}
          <div className="playback-overlay">
            <span className="playback-icon">▶</span>
          </div>
        </div>

        {/* Track Info & Progress */}
        <div
          className="music-player-info"
          onPointerDown={handleInfoTap}
          onKeyDown={handleInfoKeyDown}
          role="button"
          tabIndex={0}
          aria-expanded={controlsOpen}
        >
          <div className="track-details">
            <div className="track-title" ref={titleContainerRef}>
              <span
                className="marquee-text"
                ref={marqueeTextRef}
                style={{
                  '--scroll-distance': `${scrollDistance}px`,
                  '--marquee-play-state': scrollDistance < 0 ? 'running' : 'paused'
                }}
              >
                {currentTrack?.title || currentTrack?.label || (() => {
                  // A non-recoverable error (e.g. an empty playlist) is shown at
                  // once; recoverable failures are retried silently and only
                  // surface once the recovery budget is exhausted.
                  const terminalError = playerError && !isRecoverableMusicError(playerError.kind)
                    ? playerError
                    : (recovery.exhausted ? { kind: 'unknown' } : null);
                  if (!terminalError) return 'Loading…';
                  const text = formatMusicErrorMessage(terminalError);
                  return (
                    <span
                      className="music-player-retry"
                      role="button"
                      tabIndex={0}
                      onPointerDown={(e) => { e.stopPropagation(); handleRetry(); }}
                      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); handleRetry(); } }}
                    >
                      {text} — tap to retry
                    </span>
                  );
                })()}
              </span>
            </div>
            <div className="track-artist">
              {(() => {
                const artist = currentTrack?.artist || currentTrack?.albumArtist || currentTrack?.grandparentTitle || currentTrack?.parentTitle || '';
               // console.log('[Artist Debug]', { currentTrack, artist });
                return artist;
              })()}
            </div>
          </div>
          
          <div className="track-progress">
            <div className="progress-bar">
              <div 
                className="progress-fill"
                style={{ width: duration > 0 ? `${(progress / duration) * 100}%` : '0%' }}
              />
            </div>
            <div className="progress-time">
              <span>{formatTime(progress)}</span>
              <span>/</span>
              <span>{formatTime(duration)}</span>
            </div>
          </div>
        </div>

          <div className="music-player-controls">
            <button 
              className="control-button next-button"
              onPointerDown={handleNext}
              title="Next track"
            >
              <span className="control-icon">⏭</span>
            </button>
          </div>
              </div>

              {controlsOpen && (
          <div className="music-player-expanded" onPointerDownCapture={scheduleCollapse}>

            <div className="expanded-section">
              {isVideoAvailable && (
                <div className="mix-row">
                  <label id="video-volume-label" className="mix-label">Video Volume: {Math.round((videoVolume?.volume || 0) * 100)}%

                  </label>
                  <div className="mix-controls">
                    <TouchVolumeButtons
                      controlId="video-volume"
                      currentLevel={videoDisplayLevel}
                      disabled={!isVideoAvailable}
                      onSelect={(level) => { handleVideoLevelSelect(level); scheduleCollapse(); }}
                    />
                  </div>
                </div>
              )}
              <div className="mix-row">
                <label id="music-volume-label" className="mix-label">Music Volume: {Math.round((musicVolumeState.volume || 0) * 100)}%

                </label>
                <div className="mix-controls">
            <TouchVolumeButtons
              controlId="music-volume"
              currentLevel={musicDisplayLevel}
              disabled={!musicMediaAvailable}
              onSelect={(level) => { handleMusicLevelSelect(level); scheduleCollapse(); }}
            />
                </div>
              </div>
            </div>
            <div className="expanded-section">
              {playlists.length > 0 ? (
                <button
                  className="current-playlist-button"
                  onPointerDown={(e) => { handlePlaylistButtonClick(e); cancelCollapse(); }}
                >
                  <span className="playlist-icon">🎵</span>
                  <span className="playlist-name">
                    {playlists.find(p => p.id === selectedPlaylistId)?.name || 'Select Playlist'}
                  </span>
                  <span className="playlist-arrow">▼</span>
                </button>
              ) : (
                <div className="empty-state">No playlists configured.</div>
              )}
            </div>
          </div>
              )}

      {/* Picker lives outside the collapsible panel: the 15s auto-collapse
          would otherwise unmount it while someone is still choosing. */}
      <FitnessPlaylistSelector
        playlists={playlists}
        selectedPlaylistId={selectedPlaylistId}
        isOpen={playlistModalOpen}
        onSelect={(id) => {
          if (!id) {
            if (setMusicOverride) setMusicOverride(false);
            else if (setGlobalPlaylistId) setGlobalPlaylistId(null);
          } else if (setGlobalPlaylistId) {
            setGlobalPlaylistId(id);
          }
          setControlsOpen(false);
        }}
        onClose={() => {
          setPlaylistModalOpen(false);
          if (controlsOpen) scheduleCollapse();
        }}
      />

      {/* Hidden Player Component - Player handles queue fetching and flattening.
          Auxiliary: music behind the workout is not what was played (the workout
          is), and a second reporting Player on this screen would make the play
          ledger open a row on every heartbeat, alternating song and workout. */}
      <div style={{ position: 'absolute', left: '-9999px' }}>
        <Player
          auxiliary
          ref={audioPlayerRef}
          key={`${selectedPlaylistId}-${recovery.attempt}`}
          queue={playerQueueProp}
          play={playerPlayProp}
          onProgress={handleProgress}
          onError={handlePlayerError}
          mediaLoadTimeoutMs={15_000}
          playerType="audio"
          plexClientSession={musicPlexSession}
        />
      </div>
    </div>
  );
});

FitnessMusicPlayer.displayName = 'FitnessMusicPlayer';

export default FitnessMusicPlayer;
