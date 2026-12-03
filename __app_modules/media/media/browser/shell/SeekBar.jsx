// frontend/src/modules/Media/shell/SeekBar.jsx
// Live seek bar bound to any session controller. Reads the hot position tier
// (tick-rate updates re-render only this component), holds a local scrub
// value while dragging, commits transport.seekAbs on release. Fully
// keyboard-operable (role="slider", arrow keys / Home / End). Live content
// gets a LIVE badge instead of a scrubber.
import React, { useContext, useLayoutEffect, useRef, useState } from 'react';
import { useSessionController } from "../controller/useSessionController.js";
import { usePlaybackPosition } from "../controller/usePlaybackPosition.js";
import { PeekContext } from "../peek/PeekContext.js";
import { intentCue, intentWords } from "../peek/intent.js";
import { useKeyedSubmission } from '@/lib/ui/useKeyedSubmission.js';
import { formatTime } from "./formatTime.js";
import { commandFailureCopy } from "./stateCopy.js";
import { Button } from '@/lib/ui/Button.jsx';
import "./NowPlaying.scss";

const KEYBOARD_STEP_S = 5;

export function SeekBar({ target, availability = null, onCommand = null, pendingAction = false }) {
  const { controller, snapshot, transport, capabilities } = useSessionController(target);
  const live = usePlaybackPosition(controller);
  const intents = useContext(PeekContext)?.intents ?? null;
  const remoteId = target === 'local' ? null : target?.deviceId ?? null;
  const { pending: pendingGoLive, run: runGoLive } = useKeyedSubmission();
  const [scrub, setScrub] = useState(null);
  const trackRef = useRef(null);
  const draggingRef = useRef(false);
  const dragRectRef = useRef(null);
  const dragBindingRef = useRef(null);
  const contextRef = useRef(null);
  const latestSeekAttemptRef = useRef(0);

  const item = snapshot?.currentItem;
  const hasItem = Boolean(item);
  const liveItem = capabilities.live === true || item?.isLive === true;
  const duration = Number.isFinite(item?.duration) && item.duration > 0 ? item.duration : 0;
  const canSeek = hasItem && !liveItem && availability?.available !== false && capabilities.seekable && duration > 0 && !pendingAction;
  const owner = snapshot?.meta?.playbackOwner;
  const contextKey = JSON.stringify([
    target === 'local' ? 'local' : target?.deviceId,
    snapshot?.sessionId, item?.contentId,
    snapshot?.queue?.items?.[snapshot?.queue?.currentIndex]?.queueItemId,
    owner?.ownerInstanceId, owner?.playbackRevision,
  ]);
  // Canvas may reuse this component across screens or queue visits. Keep a
  // distinct context even for A→B→A, without tying a drag to metadata objects.
  if (contextRef.current?.key !== contextKey || contextRef.current?.controller !== controller) {
    contextRef.current = { key: contextKey, controller };
  }
  const context = contextRef.current;
  const [commandFeedback, setCommandFeedback] = useState(null);

  useLayoutEffect(() => {
    if (canSeek) return;
    draggingRef.current = false;
    dragRectRef.current = null;
    dragBindingRef.current = null;
    setScrub(null);
  }, [canSeek]);

  if (!item) return null;

  if (liveItem) {
    const canGoLive = availability?.available !== false
      && typeof transport.goLive === 'function'
      && !pendingAction
      && !pendingGoLive.has(context);
    const goLive = () => {
      setCommandFeedback(null);
      const operation = () => transport.goLive();
      const commandContext = context;
      const reportFailure = (error) => {
        if (contextRef.current === commandContext) {
          setCommandFeedback({ message: commandFailureCopy(error), context: commandContext });
        }
      };
      const command = () => onCommand ? onCommand('goLive', operation) : operation();
      Promise.resolve(runGoLive(context, command)).catch(reportFailure);
    };
    return (
      <div className="np-seekbar np-seekbar--live">
        <span className="np-live-badge">LIVE</span>
        {typeof transport.goLive === 'function' && (
          <Button bare
            type="button"
            data-testid="np-go-live"
            className="np-go-live"
            disabled={!canGoLive}
            onClick={goLive}
          >
            Go to live
          </Button>
        )}
        {capabilities.reason && (
          <span className="np-control-unavailable" role="status">{capabilities.reason}</span>
        )}
        {commandFeedback?.context === context && (
          <div className="np-command-feedback" data-testid="np-seek-command-feedback" role="status">{commandFeedback.message}</div>
        )}
      </div>
    );
  }

  const position = (scrub?.context === context ? scrub.seconds : null) ?? live.seconds ?? snapshot.position ?? 0;
  const clamped = Math.min(Math.max(0, position), duration || 0);
  const fraction = duration > 0 ? clamped / duration : 0;
  const pct = `${(fraction * 100).toFixed(3)}%`;
  const ownsGesture = () => dragBindingRef.current?.context === contextRef.current
    && dragBindingRef.current?.duration === duration
    && dragBindingRef.current?.node === (controller?.getMediaElement?.() ?? null);
  const ownsPointer = (event) => draggingRef.current && dragBindingRef.current?.pointerId === event.pointerId;

  // Pointer x → seconds. Bails (null) when the track has no measurable width
  // (e.g. display:none) so a degenerate layout can never commit a bogus seek.
  const secondsFromPointer = (e, rect = trackRef.current?.getBoundingClientRect?.()) => {
    if (!rect || !(rect.width > 0) || !(duration > 0)) return null;
    if (!Number.isFinite(e.clientX)) return null;
    const frac = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    return Math.round(frac * duration);
  };

  const commitSeek = (seconds) => {
    const seekAttempt = ++latestSeekAttemptRef.current;
    setCommandFeedback(null);
    const operation = () => transport.seekAbs?.(seconds);
    const commandContext = context;
    const reportFailure = (error) => {
      if (contextRef.current === commandContext && latestSeekAttemptRef.current === seekAttempt) {
        setCommandFeedback({ message: commandFailureCopy(error), context: commandContext });
      }
    };
    let result;
    try {
      result = onCommand ? onCommand('seekAbs', operation, seconds) : operation();
    } catch (error) {
      reportFailure(error);
      return;
    }
    Promise.resolve(result).catch(reportFailure);
  };

  const onPointerDown = (e) => {
    if (!canSeek || e.button !== 0 || draggingRef.current) return;
    const rect = trackRef.current?.getBoundingClientRect?.();
    const secs = secondsFromPointer(e, rect);
    if (secs == null) return;
    draggingRef.current = true;
    dragBindingRef.current = { context, duration, node: controller?.getMediaElement?.() ?? null, pointerId: e.pointerId };
    // Preview time can widen its label and reflow this flex track. A pointer
    // gesture represents coordinates in the geometry where it began, so keep
    // that rect through pointerup rather than remapping the same x afterward.
    dragRectRef.current = rect;
    try { e.currentTarget.setPointerCapture?.(e.pointerId); } catch { /* ignore */ }
    setScrub({ seconds: secs, context });
  };

  const onPointerMove = (e) => {
    if (!ownsPointer(e) || !canSeek || !ownsGesture()) return;
    const secs = secondsFromPointer(e, dragRectRef.current);
    if (secs != null) setScrub({ seconds: secs, context });
  };

  const onPointerUp = (e) => {
    if (!ownsPointer(e)) return;
    // Fleet availability can change during a captured pointer gesture. Do not
    // commit a remote seek that was valid when pressed but unsafe at release.
    if (!canSeek || !ownsGesture()) {
      draggingRef.current = false;
      dragRectRef.current = null;
      dragBindingRef.current = null;
      setScrub(null);
      return;
    }
    draggingRef.current = false;
    const secs = secondsFromPointer(e, dragRectRef.current) ?? scrub?.seconds;
    dragRectRef.current = null;
    dragBindingRef.current = null;
    setScrub(null);
    // Remote seekAbs resolves on device-ack and can reject on ack timeout;
    // correctness comes from device-state, so never leak an unhandled
    // rejection. (Local seekAbs returns undefined — Promise.resolve is safe.)
    if (secs != null) commitSeek(secs);
  };

  const onPointerCancel = (e) => {
    if (!ownsPointer(e)) return;
    draggingRef.current = false;
    dragRectRef.current = null;
    dragBindingRef.current = null;
    setScrub(null);
  };

  const onKeyDown = (e) => {
    if (!canSeek) return;
    let next = null;
    // A screen's arrows step from its open seek intent (the spot asked for),
    // else from the clock drawn here, so presses during the gap add up
    // (Global Constraints: relative commands step from valueOr).
    const from = remoteId && intents ? intents.valueOr(remoteId, 'seek', clamped) : clamped;
    if (e.key === 'ArrowRight' || e.key === 'ArrowUp') next = Math.min(duration, from + KEYBOARD_STEP_S);
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') next = Math.max(0, from - KEYBOARD_STEP_S);
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = duration;
    if (next == null) return;
    e.preventDefault();
    commitSeek(next);
  };

  // A screen's seek is an intent (peek/intent.js), riding on the position
  // tier: while its gap is open the bar, thumb and time already show the
  // target, the cue takes the time-remaining slot and the elapsed time pulses;
  // when it closes unmet, the words say so below. This device has none.
  const intent = scrub?.context === context ? null : (live.intent ?? null);
  // The cue slot carries the open gap's cue, Lost's "trying" included; the
  // words below, only what follows a closed gap.
  const seekCue = intent?.showIntent ? (intentCue(intent) ?? intentWords(intent)) : null;
  const seekWords = intent?.showIntent ? null : intentWords(intent);

  return (
    <div className="np-seekbar" data-intent={intent?.state ?? undefined}>
      <span className="np-seek-time np-seek-elapsed" data-testid="np-seek-elapsed">{formatTime(clamped)}</span>
      <div
        data-testid="np-seek"
        ref={trackRef}
        className="np-seek-track"
        role="slider"
        tabIndex={0}
        aria-label="Seek"
        aria-valuemin={0}
        aria-valuemax={Math.round(duration)}
        aria-valuenow={Math.round(clamped)}
        aria-valuetext={`${formatTime(clamped)} of ${duration ? formatTime(duration) : 'unknown length'}`}
        aria-disabled={canSeek ? undefined : 'true'}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerCancel}
        onLostPointerCapture={onPointerCancel}
        onKeyDown={onKeyDown}
      >
        <div className="np-seek-rail" />
        <div className="np-seek-fill" style={{ width: pct }} />
        {duration > 0 && <div className="np-seek-thumb" style={{ left: pct }} />}
      </div>
      <span className={`np-seek-time${seekCue ? ' np-seek-cue' : ''}`} data-testid="np-seek-remaining" role={seekCue ? 'status' : undefined}>
        {seekCue ?? (duration ? `-${formatTime(Math.max(0, duration - clamped))}` : '–:––')}
      </span>
      {!canSeek && capabilities.reason && (
        <div className="np-control-unavailable" role="status">{capabilities.reason}</div>
      )}
      {commandFeedback?.context === context && (
        <div className="np-command-feedback" data-testid="np-seek-command-feedback" role="status">{commandFeedback.message}</div>
      )}
      {seekWords && commandFeedback?.context !== context && (
        <div className="np-command-feedback" data-testid="np-seek-intent-words" role="status">{seekWords}</div>
      )}
    </div>
  );
}

export default SeekBar;
