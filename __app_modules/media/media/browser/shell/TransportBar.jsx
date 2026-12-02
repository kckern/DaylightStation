// shell/TransportBar.jsx
// The one control bar bound to any session controller — Now Playing (this
// device) and a screen's Remote (Peek). Now Playing ruling (2026-11-27): one
// row in three zones, aligned to the picture's edges —
//   lead:   what plays (title and subtitle), when the caller passes it;
//   centre: prev · back 10 s · play/pause (amber) · forward 10 s · next;
//   end:    volume (slider on a pointer device, −/+ on touch, never both) ·
//           subtitles/audio · ⚙ (Speed, then the caller's settings) ·
//           Play on… (the caller's) · More ⋯ (Stop, then the caller's items).
// Every command is issued through the selected session controller. The
// optional command adapter lets Peek retain its pending-state policy without
// creating a second surface.
import React, { useContext, useEffect, useRef, useState } from 'react';
import { ActionIcon, Menu, Tooltip, UnstyledButton } from '@mantine/core';
import {
  IconDots,
  IconMinus,
  IconPlus,
  IconPlayerStopFilled,
  IconPlayerSkipBackFilled,
  IconPlayerSkipForwardFilled,
  IconRewindBackward10,
  IconRewindForward10,
  IconSettings,
  IconVolume,
} from '@tabler/icons-react';
import { UiIcon } from '@/lib/ui/UiIcon.jsx';
import { ActionMenu } from '@/lib/ui/ActionMenu.jsx';
import { useSessionController } from "../controller/useSessionController.js";
import { useIntent } from "../peek/useIntent.js";
import { PeekContext } from "../peek/PeekContext.js";
import { shownQueueIndex } from "../peek/intentControls.js";
import { commandFailureCopy, playbackRateLabel } from "./stateCopy.js";
import { PlayerFeatureControls, TrackButtons, useSlideshowStopGuard, useTrackIntent } from "./PlayerFeatureControls.jsx";
import mediaLog from "../logging/mediaLog.js";
import "./NowPlaying.scss";

const PLAYING_STATES = new Set(['playing', 'buffering']);
// On a screen these are intents (peek/intent.js): their words name the screen
// and the control ("Office is still paused"), so the generic failure line
// stays out of their way.
// Next and Previous are the item intent: Peek's status line says what came of them.
const INTENT_ACTIONS = new Set(['play', 'pause', 'stop', 'setVolume', 'skipNext', 'skipPrev']);
const OPEN_PHASES = new Set(['sent', 'pending', 'catching-up', 'lost']);
const OFFLINE_COPY = commandFailureCopy({ code: 'DEVICE_OFFLINE' });
const SKIP_STEP_S = 10;
const VOLUME_STEP = 10;
// 1× → 1.25× → 1.5× → 2× → 0.75× → 1×
const RATE_CYCLE = [1, 1.25, 1.5, 2, 0.75];

function nextRate(rate) {
  const idx = RATE_CYCLE.indexOf(rate);
  return RATE_CYCLE[(idx + 1) % RATE_CYCLE.length] ?? 1;
}

/** True on a touch-first device (pointer: coarse), where drags are unreliable. */
export function useCoarsePointer() {
  const query = '(pointer: coarse)';
  const read = () => (typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia(query).matches : false);
  const [coarse, setCoarse] = useState(read);
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined;
    const list = window.matchMedia(query);
    const onChange = () => setCoarse(list.matches);
    list.addEventListener?.('change', onChange);
    return () => list.removeEventListener?.('change', onChange);
  }, []);
  return coarse;
}

/** At most one volume send per this many ms while a screen's slider is dragged. */
export const VOLUME_DRAG_THROTTLE_MS = 150;

/**
 * A drag on the volume slider is one gesture. While it lasts the thumb is the
 * finger's (local drag state), never a report or an intent that lags it.
 * Sends are rate-limited to one per `throttleMs` (an input-rate limit, not an
 * intent timing; each send opens a newer intent that supersedes the last), and
 * the last value always goes out. The gesture ends once the pointer is up and
 * that last value is sent; the thumb then shows the intent until confirmed.
 * `throttleMs` 0 sends every change (this device's own player).
 */
function useVolumeDrag({ onSet, throttleMs }) {
  const [dragValue, setDragValue] = useState(null);
  const gesture = useRef({ down: false, latest: null, sent: null, lastAt: -Infinity, timer: null });
  const onSetRef = useRef(onSet);
  onSetRef.current = onSet;

  const settle = () => {
    const g = gesture.current;
    if (!g.down && g.timer == null && g.latest === g.sent) {
      g.latest = null;
      g.sent = null;
      setDragValue(null);
    }
  };
  const flush = () => {
    const g = gesture.current;
    g.timer = null;
    if (g.latest != null && g.latest !== g.sent) {
      g.sent = g.latest;
      g.lastAt = Date.now();
      onSetRef.current(g.latest);
    }
    settle();
  };
  const schedule = () => {
    const g = gesture.current;
    const wait = g.lastAt + throttleMs - Date.now();
    if (wait > 0) {
      if (g.timer == null) g.timer = setTimeout(flush, wait);
      return;
    }
    if (g.timer != null) { clearTimeout(g.timer); g.timer = null; }
    flush();
  };
  const releaseRef = useRef(null);
  releaseRef.current = () => {
    const g = gesture.current;
    if (!g.down) return;
    g.down = false;
    if (g.timer == null) flush(); else settle();
  };

  useEffect(() => {
    const onUp = () => releaseRef.current?.();
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    return () => {
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      // Closed within the throttle window: the last dragged level still goes out.
      const g = gesture.current;
      if (g.timer != null) {
        clearTimeout(g.timer);
        g.timer = null;
        if (g.latest != null && g.latest !== g.sent) {
          g.sent = g.latest;
          onSetRef.current(g.latest);
        }
      }
    };
  }, []);

  return {
    dragValue,
    onPointerDown: () => { gesture.current.down = true; },
    onChange: (value) => {
      gesture.current.latest = value;
      setDragValue(value);
      schedule();
    },
  };
}

/**
 * Volume (owner ruling 2026-11-27): a short slider on a pointer device, -/+
 * steps on touch, never both on one device. The level is a tooltip and an
 * aria value, never a printed number in the bar. `onStep(n)` counts from the
 * asked level on a screen (the intent), not the last report.
 */
function VolumeControl({ volume, disabled, onSet, onStep, coarse, throttleMs, intentAttr }) {
  const drag = useVolumeDrag({ onSet, throttleMs });
  const shown = drag.dragValue ?? volume;
  const label = `${shown}%`;
  const level = <span className="media-sr-only" data-testid="np-volume-level">{label}</span>;
  if (!coarse) {
    return (
      <Tooltip label={`Volume ${label}`} withinPortal>
        <span className="np-volume-group np-volume-group--slider" data-intent={intentAttr}>
          <IconVolume size={18} aria-hidden="true" className="np-volume-icon" />
          <input
            type="range"
            data-testid="np-volume"
            className="np-volume"
            min={0}
            max={100}
            step={1}
            value={shown}
            aria-label="Volume"
            aria-valuetext={label}
            disabled={disabled}
            data-intent={intentAttr}
            style={{ '--np-volume-fill': `${shown}%` }}
            onPointerDown={drag.onPointerDown}
            onChange={(e) => drag.onChange(Number(e.target.value))}
          />
          {level}
        </span>
      </Tooltip>
    );
  }
  return (
    <span className="np-volume-group np-volume-group--steps" role="group" aria-label="Volume" data-testid="np-volume" data-intent={intentAttr} title={`Volume ${label}`}>
      <ActionIcon
        className="np-volume-step"
        variant="subtle"
        color="gray"
        size={44}
        aria-label="Decrease volume"
        disabled={disabled || volume <= 0}
        onClick={() => onStep(-VOLUME_STEP)}
      >
        <IconMinus size={18} />
      </ActionIcon>
      <IconVolume size={18} aria-hidden="true" className="np-volume-icon" />
      {level}
      <ActionIcon
        className="np-volume-step"
        variant="subtle"
        color="gray"
        size={44}
        aria-label="Increase volume"
        disabled={disabled || volume >= 100}
        onClick={() => onStep(VOLUME_STEP)}
      >
        <IconPlus size={18} />
      </ActionIcon>
    </span>
  );
}

/**
 * The bar. `lead` (title block), `playOn` (the caller's Play on… / Move to…),
 * `moreItems` (Menu items after Stop) and `trailing` (e.g. Shrink) are
 * optional slots, so this device and a screen share one layout.
 */
export function TransportBar({
  target, snapshot: snapshotOverride = null, onCommand = null, pendingActions = {}, targetLabel = null,
  availability = null, lead = null, playOn = null, moreItems = null, settingsItems = null, trailing = null,
  seekReason = true,
}) {
  const coarse = useCoarsePointer();
  const session = useSessionController(target);
  const snapshot = snapshotOverride ?? session.snapshot;
  const { transport, config, capabilities } = session;
  const [commandFeedback, setCommandFeedback] = useState(null);
  const [guardStop, stopGuardDialog] = useSlideshowStopGuard(target, snapshotOverride);
  const commandGeneration = useRef(0);
  const targetKey = target === 'local' ? 'local' : target?.deviceId ?? 'unknown';
  const targetGeneration = useRef(0);
  const activeTargetKey = useRef(targetKey);
  const moreRef = useRef(null);
  // A rejection can arrive in the same commit that changes target, before an
  // effect has had a chance to run. Advance the generation during render as
  // well so an old target can never write feedback into the new surface.
  if (activeTargetKey.current !== targetKey) {
    activeTargetKey.current = targetKey;
    targetGeneration.current += 1;
    commandGeneration.current += 1;
  }
  useEffect(() => {
    setCommandFeedback(null);
  }, [targetKey]);

  const currentItem = snapshot?.currentItem ?? null;
  const queueItems = snapshot?.queue?.items ?? [];
  const hasReadyQueue = !currentItem && queueItems.length > 0;
  const hasPlayableItem = !!currentItem || hasReadyQueue;
  const remoteId = target === 'local' ? null : target?.deviceId;
  // A screen's play/pause and Stop: the asked state shows until the screen
  // reports it; the button stays live, a newer press supersedes.
  const playIntent = useIntent(remoteId, 'playState');
  const stopIntent = useIntent(remoteId, 'stop');
  const isPlaying = PLAYING_STATES.has(playIntent?.showIntent ? playIntent.value : snapshot?.state);
  const playIntentAttr = OPEN_PHASES.has(playIntent?.state) ? playIntent.state : undefined;
  const wordsOf = (v) => (v && v.state !== 'idle' && (v.state === 'lost' || !v.showIntent) ? v.cue : null);
  const transportWords = wordsOf(stopIntent) ?? wordsOf(playIntent);
  const transportCue = (stopIntent?.showIntent && stopIntent.state !== 'lost' ? stopIntent.cue : null)
    ?? (playIntent?.showIntent && playIntent.state !== 'lost' ? playIntent.cue : null);
  const repeat = snapshot?.config?.repeat ?? 'off';
  // A screen's volume is an intent (CONTROL_SPECS.volume): the asked level
  // shows, and a step counts from it, until the screen reports it within 2.
  const intents = useContext(PeekContext)?.intents ?? null;
  const reportedVolume = snapshot?.config?.volume ?? 100;
  const volumeIntent = useIntent(remoteId, 'volume');
  const volume = volumeIntent?.showIntent ? volumeIntent.value : reportedVolume;
  const volumeLost = volumeIntent?.state === 'lost';
  const volumeIntentAttr = OPEN_PHASES.has(volumeIntent?.state) ? volumeIntent.state : undefined;
  const volumeWords = wordsOf(volumeIntent);
  const volumeCue = volumeIntent?.showIntent && !volumeLost ? volumeIntent.cue : null;
  // A screen's speed is an intent (peek/intent.js): the asked rate shows, and
  // the next press steps from it, until the screen reports it. Three fast
  // presses all sent 1.25 when this read the snapshot alone (2026-12-02).
  const rateIntent = useIntent(target === 'local' ? null : target?.deviceId, 'rate');
  const rate = rateIntent?.showIntent ? rateIntent.value : (snapshot?.config?.playbackRate ?? 1);
  // Pending is quiet (announced only); Lost and the words after an unmet
  // change show. Lost greys the asked rate, like the seek bar's.
  const rateLost = rateIntent?.state === 'lost';
  const rateWords = rateIntent && rateIntent.state !== 'idle' && (rateLost || !rateIntent.showIntent) ? rateIntent.cue : null;
  const rateIntentAttr = rateLost ? 'lost' : undefined;
  // A screen's track pick (the bar's Subtitles / Audio chips, M28): a refusal
  // or an unmet change says why here, naming the screen; the chips show the
  // asked track meanwhile (TrackButtons).
  const trackWords = useTrackIntent(target).words;
  const speedCapability = capabilities?.speed;
  const canSetRate = typeof config.setPlaybackRate === 'function'
    && speedCapability?.available !== false;
  const speedUnavailableReason = speedCapability?.reason
    ?? 'Playback speed is not available for this screen';
  const controlsAvailable = availability?.available !== false;
  const unavailableReason = availability?.reason ?? 'Playback controls are unavailable for this screen';

  const items = queueItems;
  // A screen's Next / Previous is an item intent: the neighbours are the
  // asked item's while it is open, so a second press steps on from it.
  const itemIntent = useIntent(remoteId, 'item');
  const itemIntentAttr = OPEN_PHASES.has(itemIntent?.state) ? itemIntent.state : undefined;
  const currentIndex = shownQueueIndex(snapshot, itemIntent);
  // Neighbor checks mirror advancement.js: skipPrev never wraps; skipNext
  // wraps only under repeat='all'.
  const hasPrev = currentIndex > 0;
  const hasNext = currentIndex >= 0
    && (currentIndex < items.length - 1 || (repeat === 'all' && items.length > 1));

  const isLive = capabilities?.live === true || currentItem?.isLive === true;
  const showSeek = !!currentItem && !isLive;
  const canSeek = !!capabilities?.seekable;
  const seekUnavailableReason = capabilities?.reason ?? 'Seeking is not available for this playback';

  const runCommand = (action, operation) => {
    // Disabled controls are the normal UI boundary; retain this guard for
    // synthetic events and delayed callbacks while a target is unavailable.
    if (!controlsAvailable) return;
    const operationGeneration = ++commandGeneration.current;
    const operationTargetGeneration = targetGeneration.current;
    setCommandFeedback(null);
    const reportFailure = (error) => {
      // A screen's play/pause/stop intent says what went wrong, naming the
      // screen; only "Not sent — device is offline" is more specific.
      if (playIntent && INTENT_ACTIONS.has(action) && commandFailureCopy(error) !== OFFLINE_COPY) return;
      if (commandGeneration.current === operationGeneration
        && targetGeneration.current === operationTargetGeneration) {
        setCommandFeedback(commandFailureCopy(error));
      }
    };
    let pending;
    try {
      pending = onCommand ? onCommand(action, operation) : operation();
    } catch (error) {
      reportFailure(error);
      return;
    }
    if (pending && typeof pending.catch === 'function') {
      pending.catch(reportFailure);
    }
  };
  const isPending = (action) => pendingActions?.[action] === true;
  const setVolume = (next) => runCommand('setVolume', () => config.setVolume?.(
    Math.max(0, Math.min(100, Math.round(next)))
  ));
  // Steps count from the asked level (Newest), read at the press, not the render.
  const stepVolume = (delta) => setVolume(
    (remoteId && intents ? intents.valueOr(remoteId, 'volume', reportedVolume) : volume) + delta,
  );
  const volumeDisabled = !controlsAvailable || typeof config.setVolume !== 'function';
  const stopDisabled = !controlsAvailable || typeof transport.stop !== 'function' || isPending('stop');
  const speedReasonId = `np-rate-reason-${targetKey}`;

  return (
    <div className="np-transport" data-testid="np-transport">
      {targetLabel && <span className="media-sr-only" data-testid="np-target-label">{targetLabel}</span>}
      <div className={`np-bar${lead ? ' np-bar--lead' : ''}`}>
        {lead && <div className="np-bar-lead">{lead}</div>}
        <div className="np-bar-centre" role="group" aria-label="Playback">
          <UnstyledButton
            data-testid="np-prev"
            className="np-icon-btn"
            aria-label="Previous"
            data-intent={itemIntentAttr}
            disabled={!controlsAvailable || !hasPrev || isPending('skipPrev')}
            onClick={() => runCommand('skipPrev', () => transport.skipPrev?.())}
          >
            <IconPlayerSkipBackFilled size={20} />
          </UnstyledButton>
          {showSeek && (
            <UnstyledButton
              data-testid="np-rew"
              className="np-icon-btn"
              aria-label="Back 10 seconds"
              disabled={!controlsAvailable || !canSeek || isPending('seekRel')}
              onClick={() => runCommand('seekRel', () => transport.seekRel?.(-SKIP_STEP_S))}
            >
              <IconRewindBackward10 size={20} />
            </UnstyledButton>
          )}
          <UnstyledButton
            data-testid="np-toggle"
            className="np-icon-btn np-icon-btn--primary"
            aria-label={isPlaying ? 'Pause' : 'Play'}
            data-intent={playIntentAttr}
            disabled={!controlsAvailable || !hasPlayableItem || typeof (isPlaying ? transport.pause : transport.play) !== 'function' || isPending(isPlaying ? 'pause' : 'play')}
            onClick={() => runCommand(isPlaying ? 'pause' : 'play', () => (isPlaying ? transport.pause?.() : transport.play?.()))}
          >
            <UiIcon name={isPlaying ? 'pause' : 'play'} size={26} />
          </UnstyledButton>
          {showSeek && (
            <UnstyledButton
              data-testid="np-ffw"
              className="np-icon-btn"
              aria-label="Forward 10 seconds"
              disabled={!controlsAvailable || !canSeek || isPending('seekRel')}
              onClick={() => runCommand('seekRel', () => transport.seekRel?.(SKIP_STEP_S))}
            >
              <IconRewindForward10 size={20} />
            </UnstyledButton>
          )}
          <UnstyledButton
            data-testid="np-next"
            className="np-icon-btn"
            aria-label="Next"
            data-intent={itemIntentAttr}
            disabled={!controlsAvailable || !hasNext || isPending('skipNext')}
            onClick={() => runCommand('skipNext', () => transport.skipNext?.())}
          >
            <IconPlayerSkipForwardFilled size={20} />
          </UnstyledButton>
        </div>

        <div className="np-bar-end">
          {/* Speed is rare: it lives in the ⚙ menu; the bar shows it only when it is not 1×. */}
          {rate !== 1 && <span className="np-rate-chip" data-testid="np-rate-chip" data-intent={rateIntentAttr}>{playbackRateLabel(rate)}</span>}
          <VolumeControl
            volume={volume}
            disabled={volumeDisabled}
            onSet={setVolume}
            onStep={stepVolume}
            coarse={coarse}
            throttleMs={remoteId ? VOLUME_DRAG_THROTTLE_MS : 0}
            intentAttr={volumeIntentAttr}
          />
          <TrackButtons target={target} snapshot={snapshotOverride} />
          <ActionMenu
            position="top-end"
            withinPortal={false}
            shadow="md"
            dropdownProps={{ 'data-testid': 'np-settings-menu', className: 'np-more-menu' }}
            trigger={
              <ActionIcon
                data-testid="np-settings"
                className="np-icon-btn"
                variant="default"
                size={44}
                radius="xl"
                aria-label="Playback settings"
                title="Playback settings"
              >
                <IconSettings size={20} />
              </ActionIcon>
            }
          >
            <Menu.Item
              data-testid="np-rate"
              className="np-more-explained"
              aria-label={`Playback speed: ${playbackRateLabel(rate)}`}
              aria-describedby={controlsAvailable && !canSetRate ? speedReasonId : undefined}
              closeMenuOnClick={false}
              disabled={!controlsAvailable || !canSetRate || isPending('setPlaybackRate')}
              rightSection={<span className="np-menu-aside" data-intent={rateIntentAttr}>{playbackRateLabel(rate)}</span>}
              onClick={() => runCommand('setPlaybackRate', () => config.setPlaybackRate?.(nextRate(rate)))}
            >
              <span className="np-more-label">Speed</span>
              {controlsAvailable && !canSetRate && (
                <span id={speedReasonId} className="np-more-explain np-control-unavailable">{speedUnavailableReason}</span>
              )}
            </Menu.Item>
            {settingsItems}
          </ActionMenu>
          {playOn}
          <ActionMenu
            position="top-end"
            withinPortal={false}
            shadow="md"
            dropdownProps={{ 'data-testid': 'np-more-menu', className: 'np-more-menu' }}
            trigger={
              <ActionIcon
                ref={moreRef}
                data-testid="np-more"
                className="np-icon-btn"
                variant="default"
                size={44}
                radius="xl"
                aria-label="More"
                title="More"
                onClick={() => mediaLog.nowPlayingMoreOpened?.({ target: targetKey })}
              >
                <IconDots size={20} />
              </ActionIcon>
            }
          >
            <Menu.Item
              data-testid="np-stop"
              aria-label="Stop"
              leftSection={<IconPlayerStopFilled size={16} />}
              disabled={stopDisabled}
              onClick={() => guardStop((opts) => runCommand('stop', () => transport.stop?.(opts)), moreRef.current)}
            >
              Stop
            </Menu.Item>
            {moreItems && <Menu.Divider />}
            {moreItems}
          </ActionMenu>
          {trailing}
        </div>
      </div>

      {/* The seek bar says it itself where one is shown (seekReason=false): never twice. */}
      {(seekReason || isLive) && !!currentItem && !canSeek && (
        <div className="np-control-unavailable" role="status">{seekUnavailableReason}</div>
      )}
      {(!controlsAvailable || !hasPlayableItem) && (
        <div className="np-control-unavailable" role="status">{unavailableReason}</div>
      )}
      {commandFeedback && <div className="np-command-feedback" data-testid="np-command-feedback" role="status">{commandFeedback}</div>}
      {/* A screen's play/pause or Stop gap: the pending cue is announced (the
          button already shows the asked state); Lost and the words after an
          unmet change show. */}
      {transportCue && <span className="media-sr-only" role="status" data-testid="np-play-cue">{transportCue}</span>}
      {!commandFeedback && transportWords && (
        <div className="np-command-feedback" data-testid="np-play-words" role="status">{transportWords}</div>
      )}
      {/* A screen's volume gap: the pending cue is announced (the level
          already shows the asked value); Lost and the words after an unmet
          change show. */}
      {volumeCue && <span className="media-sr-only" role="status" data-testid="np-volume-cue">{volumeCue}</span>}
      {!commandFeedback && volumeWords && (
        <div className="np-command-feedback" data-testid="np-volume-words" role="status">{volumeWords}</div>
      )}
      {/* A screen's speed gap: the pending cue is announced (the label already
          shows the asked rate); the words after a gap closes unmet show, unless
          a command failure already says why. */}
      {rateIntent?.showIntent && !rateLost && rateIntent.cue && (
        <span className="media-sr-only" role="status" data-testid="np-rate-cue">{rateIntent.cue}</span>
      )}
      {!commandFeedback && rateWords && (
        <div className="np-command-feedback" data-testid="np-rate-words" role="status">{rateWords}</div>
      )}
      {!commandFeedback && trackWords && (
        <div className="np-command-feedback" data-testid="pf-track-words" role="status">{trackWords}</div>
      )}
      <PlayerFeatureControls target={target} snapshot={snapshotOverride} withTracks={false} />
      {stopGuardDialog}
    </div>
  );
}

export default TransportBar;
