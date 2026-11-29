// frontend/src/modules/Media/shell/MiniPlayer.jsx
// The handle on the ambient local session while one exists: a bottom bar with
// a thin live progress strip along its top edge, the current item (tap → Now
// Playing), queue position, play/pause, next, stop, and "Play on a screen"
// (FlingButton.jsx) while something plays here. A stopped session with
// retained queue items keeps a ready handle; an actually empty session renders
// nothing instead of wasting phone space on dead "Idle" chrome.
import React, { useCallback, useContext, useId, useRef, useSyncExternalStore } from 'react';
import { VisuallyHidden } from '@mantine/core';
import {
  IconPlayerPlayFilled,
  IconPlayerPauseFilled,
  IconPlayerStopFilled,
  IconPlayerSkipForwardFilled,
  IconAlertTriangle,
  IconMoon,
} from '@tabler/icons-react';
import { useSessionController } from "../controller/useSessionController.js";
import { usePlaybackPosition } from "../controller/usePlaybackPosition.js";
import { useNav } from "./NavProvider.jsx";
import { usePlayerHost } from "../session/usePlayerHost.js";
import { useDisplayClock } from '@/lib/hooks/useDisplayClock.js';
import { useSessionControls, secondsUntil, formatClock } from "../controller/useSessionControls.js";
import { useSlideshowStopGuard } from "./PlayerFeatureControls.jsx";
import { HandleHouseMenu } from "../house/HouseQuietControls.jsx";
import { FlingButton } from "./FlingButton.jsx";
import { ClientIdentityContext } from "../identity/ClientIdentityProvider.jsx";
import { displayDeviceName } from "../fleet/deviceDisplay.js";
import { presentTitle } from "../browse/tilePresentation.js";
import { handleStateLabel } from "./stateCopy.js";
import { heldForFileRepair } from "../cast/castCopy.js";
import { miniBarVisible } from "./nowPlayingModel.js";
import { stopLocalSession } from "./handleStop.js";
import { DispatchContext } from "../cast/DispatchProvider.jsx";
import { Button } from '@/lib/ui/Button.jsx';
import "./NowPlaying.scss";
import "./SessionControls.scss";

const PLAYING_STATES = new Set(['playing', 'buffering']);
const NO_PROBLEM = () => null;
const NO_SUBSCRIBE = () => () => {};

// RELY.5a/AC3: the local playback problem, until playback recovers.
function useLocalProblem(controller) {
  const subscribe = useCallback((cb) => controller?.problems?.subscribe?.(cb) ?? NO_SUBSCRIBE(), [controller]);
  const get = useCallback(() => controller?.problems?.get?.() ?? null, [controller]);
  return useSyncExternalStore(controller?.problems ? subscribe : NO_SUBSCRIBE, controller?.problems ? get : NO_PROBLEM, controller?.problems ? get : NO_PROBLEM);
}

function problemLabel(problem) {
  const title = problem.item?.title ?? 'An item';
  if (problem.kind === 'waiting') {
    return heldForFileRepair(problem.reason)
      ? `Playback problem: waiting for the file of ${title}`
      : `Playback problem: ${title} stopped loading`;
  }
  if (problem.kind === 'library-unavailable') return `Playback problem: library unavailable, ${title} is waiting`;
  return problem.kind === 'skipped'
    ? `Playback problem: ${title} was skipped${problem.replacement?.title ? `, now ${problem.replacement.title}` : ''}`
    : `Playback problem: ${title} could not play`;
}

// STEER.10a/AC2: the sleep timer's time left, on the handle. The words go into
// the handle button's own accessible name (an aria-label on a span inside a
// labelled button is not exposed); the visible span is decoration for AT.
function useSleepLeft() {
  const { controls } = useSessionControls('local');
  const sleepTimer = controls?.sleepTimer ?? null;
  const now = useDisplayClock(sleepTimer?.mode === 'minutes');
  if (!sleepTimer) return null;
  if (sleepTimer.mode === 'atEnd') return { text: 'end', label: 'Sleep timer: stops at the end of this item' };
  const left = formatClock(secondsUntil(sleepTimer.endsAt, now) ?? sleepTimer.remainingSeconds);
  return { text: left, label: `Sleep timer: ${left} left` };
}

function SleepTimeLeft({ sleep }) {
  if (!sleep) return null;
  return (
    <span className="mini-player-sleep" data-testid="mini-sleep" data-sleep-label={sleep.label} aria-hidden="true">
      <IconMoon size={14} aria-hidden /> {sleep.text}
    </span>
  );
}

export function MiniPlayer() {
  const queuePositionId = useId();
  const { controller, snapshot, transport } = useSessionController('local');
  const live = usePlaybackPosition(controller);
  const problem = useLocalProblem(controller);
  const sleepLeft = useSleepLeft();
  const identity = useContext(ClientIdentityContext);
  const outcomes = useContext(DispatchContext);
  const { push, view } = useNav();
  const item = snapshot?.currentItem;
  const queueItems = Array.isArray(snapshot?.queue?.items) ? snapshot.queue.items : [];
  const queueCount = queueItems.length;
  const displayItem = item ?? queueItems[0] ?? null;
  // One status (Now Playing ruling 2026-11-27): the handle never repeats the
  // hero, so it hides on Now Playing whatever the session holds.
  const isNowPlayingOpen = view === 'nowPlaying';
  const hasActiveFullLocalControls = !miniBarVisible({ view, hasItem: !!item, queueCount });
  const [guardStop, stopGuardDialog] = useSlideshowStopGuard('local', null, {
    available: Boolean(displayItem) && !hasActiveFullLocalControls,
  });


  const dockRef = useRef(null);
  // `format` is the canonical signal (set by resultToQueueInput/formatForChild);
  // `mediaType` is a defensive fallback for items that carry only the raw type.
  const isVideo = item?.format === 'video'
    || item?.format === 'dash_video'
    || item?.format === 'hls_video'
    || item?.mediaType === 'video'
    || item?.mediaType === 'dash_video'
    || item?.mediaType === 'hls_video';
  const showVideoDock = !!item && isVideo && view !== 'nowPlaying';
  usePlayerHost(dockRef, 1, showVideoDock);

  if (!displayItem) {
    return null;
  }

  const isPlaying = PLAYING_STATES.has(snapshot.state);
  const queuePos = snapshot.queue?.currentIndex ?? -1;
  const endedItemCanReplay = snapshot.state === 'ended' && !!item && !!queueItems[queuePos];
  const toggleLabel = isPlaying ? 'Pause' : endedItemCanReplay ? 'Play again' : item ? 'Resume' : 'Play';
  // The handle names what is there: the item, and in words what it is doing —
  // "Ready to play", "Paused", "Playing on <this browser>". Never a bare count.
  const shownTitle = presentTitle(displayItem) ?? displayItem.contentId;
  const stateLine = handleStateLabel(snapshot.state, {
    hasItem: !!item,
    where: displayDeviceName(identity?.displayName ?? identity?.name ?? null, { fallback: 'this device' }),
  });
  const repeat = snapshot.config?.repeat ?? 'off';
  const hasNext = queuePos >= 0
    && (queuePos < queueCount - 1 || (repeat === 'all' && queueCount > 1));
  const duration = item?.duration ?? 0;
  const positionSeconds = live.seconds ?? snapshot.position ?? 0;
  const progressFraction = duration > 0
    ? Math.min(1, Math.max(0, positionSeconds / duration))
    : null;

  // Keep the host hook mounted (host priority/renderer lifetime stay exactly
  // as before), but do not render a second handle over the Now Playing hero.
  if (hasActiveFullLocalControls) return null;

  return (
    <div
      data-testid="media-mini-player"
      className={`mini-player ${isNowPlayingOpen ? 'mini-player--active' : ''}${problem ? ' mini-player--problem' : ''}`}
    >
      {problem && (
        <span className="mini-player-problem" data-testid="mini-problem" role="img" aria-label={problemLabel(problem)} title={problemLabel(problem)}>
          <IconAlertTriangle size={18} aria-hidden />
        </span>
      )}
      {progressFraction != null && (
        <div className="mini-player-progress" aria-hidden="true">
          <div
            className="mini-player-progress-fill"
            data-testid="mini-progress"
            style={{ width: `${(progressFraction * 100).toFixed(2)}%` }}
          />
        </div>
      )}
      {showVideoDock ? (
        <Button bare
          type="button"
          data-testid="mini-player-video-dock"
          className="mini-player-video-dock"
          aria-label="Expand video"
          onClick={() => { if (view !== 'nowPlaying') push('nowPlaying', {}); }}
        >
          <div
            ref={dockRef}
            className={`mini-player-video-dock-host${displayItem.thumbnail ? ' mini-player-video-dock-host--poster' : ''}`}
            style={displayItem.thumbnail ? { backgroundImage: `url("${displayItem.thumbnail}")` } : undefined}
          />
        </Button>
      ) : (
        displayItem.thumbnail && (
          <img className="mini-player-thumb" src={displayItem.thumbnail} alt="" loading="lazy" />
        )
      )}
      <Button bare
        type="button"
        data-testid="mini-player-open-nowplaying"
        className="mini-player-title"
        aria-label={`${item ? `Open now playing, ${shownTitle}` : `Open queue, ${shownTitle}`}. ${stateLine}${sleepLeft ? `. ${sleepLeft.label}` : ''}`}
        aria-describedby={queueCount > 1 ? queuePositionId : undefined}
        onClick={() => { if (view !== 'nowPlaying') push('nowPlaying', {}); }}
      >
        <span className="mini-player-title-stack">
          <span className="mini-player-title-text">{shownTitle}</span>
          <span className="mini-player-state" data-testid="mini-state">{stateLine}</span>
        </span>
        {queueCount > 1 && (
          // Playing: "2/5". Ready (nothing started yet): "5 queued" — the count is never lost.
          <>
            <span className="mini-queue-count" data-testid="mini-queue-count">
              {queuePos >= 0 ? `${queuePos + 1}/${queueCount}` : `${queueCount} queued`}
            </span>
            <VisuallyHidden id={queuePositionId}>
              {queuePos >= 0 ? `Item ${queuePos + 1} of ${queueCount}` : `${queueCount} items queued`}
            </VisuallyHidden>
          </>
        )}
        <SleepTimeLeft sleep={sleepLeft} />
      </Button>
      <div className="mini-player-controls">
        <Button bare
          type="button"
          data-testid="mini-toggle"
          className={`np-icon-btn np-icon-btn--primary${isPlaying ? '' : ' mini-resume'}`}
          aria-label={toggleLabel}
          onClick={() => (isPlaying ? transport.pause() : transport.play())}
        >
          {isPlaying
            ? <IconPlayerPauseFilled size={20} />
            : <><IconPlayerPlayFilled size={18} /><span className="mini-resume-label">{toggleLabel}</span></>}
        </Button>
        <Button bare
          type="button"
          data-testid="mini-next"
          // Nowhere to go: a phone hides it (MediaShell.scss) so the title keeps its width.
          className={`np-icon-btn${hasNext ? '' : ' mini-next--none'}`}
          aria-label="Next"
          disabled={!hasNext}
          onClick={() => transport.skipNext?.()}
        >
          <IconPlayerSkipForwardFilled size={18} />
        </Button>
        <Button bare
          type="button"
          data-testid="mini-stop"
          className="np-icon-btn"
          aria-label="Stop"
          title="Stop and clear what is playing here"
          onClick={event => guardStop((opts) => stopLocalSession(controller, { outcomes, opts }), event.currentTarget)}
        >
          <IconPlayerStopFilled size={18} />
        </Button>
        {/* Fling: the same item on a screen, one step (only while it plays here). */}
        <FlingButton position="top-end" />
        {/* RQ-STEER-13: Pause all / Stop all / Resume all on the handle. */}
        <HandleHouseMenu />
      </div>
      {stopGuardDialog}
    </div>
  );
}

export default MiniPlayer;
