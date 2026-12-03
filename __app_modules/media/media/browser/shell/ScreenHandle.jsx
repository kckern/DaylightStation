// frontend/src/modules/Media/shell/ScreenHandle.jsx
// The handle's other half: the session on a screen, beside this device's own
// bar (MiniPlayer.jsx). Two cases, one bar:
//
//  - Addendum item 1 (2026-11-26) — one bar follows the play. After PLAY to a
//    screen the bar reads "▶ <title> · <screen>" at once: "Starting on
//    <screen>…" while it wakes and loads, then that screen's own session
//    with pause / next / stop. A start that fails or is pre-empted says why
//    ("Office Screen didn't start", "Office Screen is now playing Bluey")
//    with Retry and Play here (item 3). The start is the DispatchProvider's
//    outcome record; the session is the screen's SessionController — the
//    same one PeekPanel binds. No second transport, no second state.
//  - STEER.1a/AC4 (RQ-STEER-01): with no start to follow, the screen this
//    device most recently steered (or aims at) while it plays, so pausing the
//    TV when the phone rings is one tap from any part of the app.
//
// Tapping the title opens that screen's full controls; the bar steps aside
// while those are open, so it never duplicates them.
//
// Pause / Resume and Stop are the screen's intents (peek/intent.js), shared
// with Peek, the fleet and the Home rows: the bar shows the asked state at
// once, a quiet ring while it is pending, "Can't reach <screen> · trying"
// while the screen is out of touch (the bar stays for it), and plain words
// ("<screen> is still paused", "<screen> didn't stop") when it did not happen.
// Next is the screen's `item` intent: the next title shows at once ("Starting
// Two…"), a second Next steps on from it, and "<screen> stayed on One" says
// when it did not happen.
import React, { useContext, useEffect, useRef } from 'react';
import { UnstyledButton } from '@mantine/core';
import {
  IconPlayerPauseFilled, IconPlayerPlayFilled, IconPlayerSkipForwardFilled, IconPlayerStopFilled,
  IconRefresh, IconAlertCircle, IconX, IconDeviceLaptop, IconRotate,
} from '@tabler/icons-react';
import { useFleetContext } from "../fleet/useFleetContext.js";
import { useDevice } from "../fleet/useDevice.js";
import { PeekContext } from "../peek/PeekContext.js";
import { useIntent } from "../peek/useIntent.js";
import { playStateOf, shownQueueIndex } from "../peek/intentControls.js";
import { showsIntent, intentCue, intentWords } from "../peek/intent.js";
import { DispatchContext } from "../cast/DispatchProvider.jsx";
import { LocalSessionContext } from "../session/LocalSessionContext.js";
import { useCastTarget } from "../cast/useCastTarget.js";
import { deviceName } from "../fleet/deviceDisplay.js";
import { deviceKind, friendlyStepLabel, failureReason } from "../cast/castCopy.js";
import { executeItemAction } from "../actions/itemAction.js";
import { UndoAction } from "../cast/DispatchProgressTray.jsx";
import { useNav } from "./NavProvider.jsx";
import { presentTitle } from "../browse/tilePresentation.js";
import { pickHandleScreen, pickHandlePlay, handlePlayView } from "./screenHandleModel.js";
import { isHubSpeaker, SPEAKER_DID_NOT_CONNECT } from "../cast/speakerStart.js";
import { playbackStateLabel } from "./stateCopy.js";
import { handleStops, handleSuppressed, useHandleStops } from "./handleStop.js";
import mediaLog from "../logging/mediaLog.js";
import "./NowPlaying.scss";

/** Is there a next item after the one shown (the one asked for while a Next is open)? */
function hasNextIn(snapshot, itemView = null) {
  const items = Array.isArray(snapshot?.queue?.items) ? snapshot.queue.items : [];
  const index = shownQueueIndex(snapshot, itemView);
  const repeat = snapshot?.config?.repeat ?? 'off';
  return index >= 0 && (index < items.length - 1 || (repeat === 'all' && items.length > 1));
}

/**
 * The screen's play state and item as the bar draws them: the asked ones
 * while their intents are open, else the reported ones; `cue` is the gap's
 * words (none while sent). The item ("Starting Two…", "Office stayed on
 * One") speaks before play/pause: it is the bigger change.
 */
function usePlayStateView(deviceId, snapshot) {
  const play = useIntent(deviceId, 'playState');
  const stop = useIntent(deviceId, 'stop');
  const item = useIntent(deviceId, 'item');
  const state = play?.showIntent ? play.value : (snapshot?.state ?? null);
  // A line surface: it shows the pending cue and the words alike.
  const said = (v) => intentWords(v) ?? intentCue(v);
  // A stop speaks first: "Stopping <screen>…" (e.g. the source of a Move
  // to, M35) until the screen reports it, or "<screen> didn't stop".
  const cue = said(stop) ?? said(item) ?? said(play) ?? null;
  const itemTitle = item?.showIntent ? item.value?.title ?? null : null;
  return { state, cue, phase: play?.state ?? 'idle', stopPhase: stop?.state ?? 'idle', item, itemTitle };
}

/** A stop the screen did not carry out brings the bar back, with its words. */
function useStopContradicted(deviceId, stopPhase, stops) {
  useEffect(() => {
    if (stopPhase === 'contradicted' && stops.get(deviceId)) stops.dismiss(deviceId);
  }, [deviceId, stopPhase, stops]);
}

/** pause / next / stop on the screen's own session controller. */
function SessionButtons({ deviceId, name, snapshot, controller, onStopped, view }) {
  const shown = view?.state ?? snapshot?.state;
  const playing = !shown || playStateOf(shown) === 'playing';
  const intentPhase = showsIntent(view?.phase) ? view.phase : undefined;
  const run = (action, invoke) => {
    mediaLog.screenHandleCommand({ deviceId, action });
    let result;
    try { result = invoke(); } catch (error) { result = Promise.reject(error); }
    Promise.resolve(result)
      .then(() => { if (action === 'stop') onStopped?.(); })
      .catch((error) => mediaLog.screenHandleFailed({ deviceId, action, error: error?.message ?? String(error) }));
  };
  const transport = controller?.transport ?? {};
  // Steps on from the item asked for: a second Next while the first is open
  // is never disabled (the controller steps from the open intent).
  const hasNext = hasNextIn(snapshot, view?.item);
  const itemPhase = showsIntent(view?.item?.state) ? view.item.state : undefined;
  return (
    <>
      <UnstyledButton
        className={`np-icon-btn np-icon-btn--primary${playing ? '' : ' mini-resume'}`}
        data-testid="screen-handle-toggle"
        aria-label={playing ? `Pause ${name}` : `Resume ${name}`}
        data-intent={intentPhase}
        disabled={!controller}
        onClick={() => run(playing ? 'pause' : 'play', () => (playing ? transport.pause?.() : transport.play?.()))}
      >
        {playing ? <IconPlayerPauseFilled size={20} /> : <IconPlayerPlayFilled size={18} />}
      </UnstyledButton>
      <UnstyledButton
        className={`np-icon-btn${hasNext ? '' : ' mini-next--none'}`}
        data-testid="screen-handle-next"
        aria-label={`Next on ${name}`}
        data-intent={itemPhase}
        disabled={!controller || !hasNext}
        onClick={() => run('skipNext', () => transport.skipNext?.())}
      >
        <IconPlayerSkipForwardFilled size={18} />
      </UnstyledButton>
      <UnstyledButton
        className="np-icon-btn"
        data-testid="screen-handle-stop"
        aria-label={`Stop ${name}`}
        title={`Stop on ${name}`}
        disabled={!controller}
        onClick={() => {
          // Optimistic (owner ruling 2026-11-27): the handle goes at once; a
          // failed stop brings it back with Retry (handleStop.js).
          mediaLog.screenHandleCommand({ deviceId, action: 'stop' });
          handleStops.stop(deviceId, {
            contentId: snapshot?.currentItem?.contentId ?? null,
            name,
            run: () => transport.stop?.({ keepMusic: false }),
          }).then(() => { if (handleStops.get(deviceId)?.status === 'stopped') onStopped?.(); });
        }}
      >
        <IconPlayerStopFilled size={18} />
      </UnstyledButton>
    </>
  );
}

function Bar({ deviceId, status, title, name, stateLine, onOpen, children, icon = null }) {
  return (
    <div className={`mini-player screen-handle screen-handle--${status}${status === 'failed' || status === 'preempted' ? ' mini-player--wrap' : ''}`} data-testid="screen-handle" data-device-id={deviceId} data-status={status}>
      {icon}
      <UnstyledButton
        className="mini-player-title screen-handle-open"
        data-testid="screen-handle-open"
        aria-label={`Open controls for ${name}, ${title}. ${stateLine}`}
        onClick={onOpen}
      >
        <span className="mini-player-title-stack">
          <span className="mini-player-title-text" data-testid="screen-handle-title">▶ {title} · {name}</span>
          <span className="mini-player-state" data-testid="screen-handle-state" role="status">{stateLine}</span>
        </span>
      </UnstyledButton>
      <div className="mini-player-controls">{children}</div>
    </div>
  );
}

/** Addendum items 1 and 3: the start just sent to a screen, then its session. */
function PlayBar({ record }) {
  const deviceId = record.targetId ?? record.deviceId;
  const { device, entry } = useDevice(deviceId);
  const peek = useContext(PeekContext);
  const outcomes = useContext(DispatchContext);
  const localController = useContext(LocalSessionContext)?.controller ?? null;
  const { push, view: navView, params } = useNav();
  const controller = peek?.getController?.(deviceId) ?? null;
  const snapshot = entry && !entry.offline ? entry.snapshot ?? null : null;
  const seenActiveRef = useRef(false);
  const view = handlePlayView({ record, entry, seenActive: seenActiveRef.current });
  const stops = useHandleStops();
  const playView = usePlayStateView(deviceId, snapshot);
  useStopContradicted(deviceId, playView.stopPhase, stops);
  if (view.status === 'playing' || view.status === 'paused') {
    if (snapshot?.currentItem) seenActiveRef.current = true;
  }
  const attemptId = record.attemptId ?? record.dispatchId;
  const name = deviceName(device, deviceId);
  const title = record.item?.title ?? record.title ?? presentTitle(snapshot?.currentItem) ?? 'it';

  const lastStatus = useRef(null);
  useEffect(() => {
    if (lastStatus.current === view.status) return;
    mediaLog.screenHandlePlayState({ attemptId, deviceId, status: view.status, phase: view.phase, from: lastStatus.current });
    lastStatus.current = view.status;
  }, [attemptId, deviceId, view.status, view.phase]);
  // The play is over once the screen that had it goes idle: the record has
  // nothing left to say (a failure is never cleared this way).
  useEffect(() => {
    if (view.status === 'ended') outcomes?.removeDispatch?.(attemptId);
  }, [view.status, attemptId, outcomes]);

  if (view.status === 'ended') return null;
  // Stopped from this bar: gone at once, and not brought back by the screen's lagging state.
  if ((view.status === 'playing' || view.status === 'paused') && handleSuppressed(stops.get(deviceId), snapshot)) return null;
  // Its full controls are open: do not duplicate them.
  if ((view.status === 'playing' || view.status === 'paused') && navView === 'peek' && params?.deviceId === deviceId) return null;

  const open = () => push('peek', { deviceId });
  const playHere = () => {
    const item = record.command?.itemAction?.item ?? { contentId: record.item?.contentId ?? record.contentId, title: record.item?.title ?? record.title ?? null };
    mediaLog.screenHandlePlayHere({ attemptId, deviceId, contentId: item.contentId ?? null });
    outcomes?.removeDispatch?.(attemptId);
    executeItemAction({ kind: 'playNow', item, destination: localController })
      .then((result) => { if (result?.ok === false) mediaLog.screenHandleFailed({ deviceId: 'local', action: 'playHere', error: result.reason ?? result.code }); })
      .catch((error) => mediaLog.screenHandleFailed({ deviceId: 'local', action: 'playHere', error: error?.message ?? String(error) }));
  };
  const retry = () => { mediaLog.screenHandleRetry({ attemptId, deviceId, status: view.status }); outcomes?.retry?.(attemptId); };
  const dismiss = () => outcomes?.removeDispatch?.(attemptId);

  // A playback-hub speaker has no wake steps worth naming: it reads
  // "Starting on <name>…" until it plays, or "Didn't connect" (speakerStart.js).
  const hubSpeaker = isHubSpeaker(deviceId, device);
  if (view.status === 'starting') {
    const last = record.steps?.[record.steps.length - 1];
    const step = last && !hubSpeaker ? friendlyStepLabel(last.step, deviceKind(device)) : null;
    return (
      <Bar deviceId={deviceId} status="starting" title={title} name={name} onOpen={open}
        stateLine={`Starting on ${name}…${step ? ` ${step}` : ''}`}
        icon={<span className="cast-tray-spinner screen-handle-spinner" data-testid="screen-handle-spinner" aria-hidden />}>
        <UndoAction d={record} removeDispatch={outcomes?.removeDispatch} recordLocal={outcomes?.recordLocal} />
        <UnstyledButton className="np-icon-btn" data-testid="screen-handle-stop" aria-label={`Stop ${name}`}
          onClick={() => { mediaLog.screenHandleCommand({ deviceId, action: 'stop-start' }); outcomes?.stopAttempt?.(attemptId); }}>
          <IconPlayerStopFilled size={18} />
        </UnstyledButton>
      </Bar>
    );
  }

  if (view.status === 'failed' || view.status === 'preempted') {
    const didNotConnect = hubSpeaker && view.phase === 'unconfirmed' && record.reason === SPEAKER_DID_NOT_CONNECT;
    const headline = view.status === 'preempted'
      ? `${name} is now playing ${presentTitle(view.other) ?? view.other?.title ?? 'something else'}`
      : didNotConnect ? "Didn't connect"
        : view.phase === 'unconfirmed' ? `${name} may not have started` : `${name} didn't start`;
    const why = view.status === 'failed' && !didNotConnect ? failureReason(record, view.phase, deviceKind(device)) : null;
    return (
      <Bar deviceId={deviceId} status={view.status} title={title} name={name} onOpen={open}
        stateLine={why ? `${headline} · ${why}` : headline}
        icon={<span className="mini-player-problem" aria-hidden><IconAlertCircle size={18} /></span>}>
        <UnstyledButton className="screen-handle-action" data-testid="screen-handle-retry" onClick={retry}>
          <IconRefresh size={16} aria-hidden /> Retry
        </UnstyledButton>
        <UnstyledButton className="screen-handle-action" data-testid="screen-handle-play-here" onClick={playHere}>
          <IconDeviceLaptop size={16} aria-hidden /> Play here
        </UnstyledButton>
        <UnstyledButton className="np-icon-btn" data-testid="screen-handle-dismiss" aria-label="Dismiss" onClick={dismiss}>
          <IconX size={16} />
        </UnstyledButton>
      </Bar>
    );
  }

  const stateLine = playView.cue ?? (playView.state ? (playbackStateLabel(playView.state) || 'Playing') : 'Playing');
  return (
    <Bar deviceId={deviceId} status={view.status} title={title} name={name} onOpen={open} stateLine={stateLine}>
      {record.startOver === true && typeof outcomes?.startOver === 'function' && (
        <UnstyledButton className="screen-handle-action" data-testid="screen-handle-start-over" onClick={() => outcomes.startOver(attemptId)}>
          <IconRotate size={16} aria-hidden /> Start over
        </UnstyledButton>
      )}
      <SessionButtons deviceId={deviceId} name={name} snapshot={snapshot} controller={controller} onStopped={dismiss} view={playView} />
    </Bar>
  );
}

/** A stop from the handle that did not take: the bar comes back to say so, with Retry. */
function StopFailedBar({ stop, stops }) {
  const { device } = useDevice(stop.deviceId);
  const { push } = useNav();
  const name = deviceName(device, stop.deviceId) || stop.name;
  return (
    <Bar deviceId={stop.deviceId} status="failed" title="Stop" name={name} onOpen={() => push('peek', { deviceId: stop.deviceId })}
      stateLine={`Couldn't stop on ${name}`}
      icon={<span className="mini-player-problem" aria-hidden><IconAlertCircle size={18} /></span>}>
      <UnstyledButton className="screen-handle-action" data-testid="screen-handle-stop-retry"
        onClick={() => { mediaLog.screenHandleRetry({ deviceId: stop.deviceId, status: 'stop-failed' }); stops.retry(stop.deviceId); }}>
        <IconRefresh size={16} aria-hidden /> Retry
      </UnstyledButton>
      <UnstyledButton className="np-icon-btn" data-testid="screen-handle-dismiss" aria-label="Dismiss" onClick={() => stops.dismiss(stop.deviceId)}>
        <IconX size={16} />
      </UnstyledButton>
    </Bar>
  );
}

/** STEER.1a/AC4: the screen most recently steered, or aimed at, while it plays. */
function HandleBar({ deviceId, why }) {
  const { device, entry } = useDevice(deviceId);
  const peek = useContext(PeekContext);
  const { push, view, params } = useNav();
  const snapshot = entry?.snapshot ?? null;
  const item = snapshot?.currentItem ?? null;
  const name = deviceName(device, deviceId);
  const stops = useHandleStops();
  const playView = usePlayStateView(deviceId, snapshot);
  useStopContradicted(deviceId, playView.stopPhase, stops);
  const shownRef = useRef(false);
  useEffect(() => {
    if (shownRef.current) return undefined;
    shownRef.current = true;
    mediaLog.screenHandleShown({ deviceId, why });
    return () => { mediaLog.screenHandleHidden({ deviceId }); };
  }, [deviceId, why]);

  // Its full controls are open: do not duplicate them.
  if (view === 'peek' && params?.deviceId === deviceId) return null;
  if (!item) return null;
  if (handleSuppressed(stops.get(deviceId), snapshot)) return null;
  // The item asked for (Next) shows at once, until the screen answers.
  const title = playView.itemTitle ?? presentTitle(item) ?? item.contentId;
  return (
    <Bar deviceId={deviceId} status={playView.state === 'paused' ? 'paused' : 'playing'} title={title} name={name}
      stateLine={playView.cue ?? playbackStateLabel(playView.state)} onOpen={() => push('peek', { deviceId })}>
      <SessionButtons deviceId={deviceId} name={name} snapshot={snapshot} controller={peek?.getController?.(deviceId) ?? null} view={playView} />
    </Bar>
  );
}

export function ScreenHandle() {
  const fleet = useFleetContext();
  const peek = useContext(PeekContext);
  const outcomes = useContext(DispatchContext)?.outcomes ?? null;
  const { targetIds } = useCastTarget();
  const lastSteeredId = peek?.lastSteeredId ?? null;
  const store = fleet?.store ?? null;
  const devices = fleet?.devices ?? [];
  // Re-render as screens report: the bar appears and disappears with their state.
  const watched = [lastSteeredId, ...(targetIds ?? [])].filter(Boolean);
  const intents = peek?.intents ?? null;
  const [, force] = React.useReducer((n) => n + 1, 0);
  useEffect(() => {
    if (!store?.subscribeDevice) return undefined;
    const ids = [...new Set(watched)];
    const unsubs = [
      ...ids.map((id) => store.subscribeDevice(id, force)),
      ...(intents?.subscribe ? ids.map((id) => intents.subscribe(id, force)) : []),
    ];
    return () => unsubs.forEach((unsub) => unsub?.());
  // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed by the ids
  }, [store, intents, watched.join('|')]);
  // A screen out of touch while a play/pause is open keeps its bar, so the
  // asked state shows greyed with "Can't reach <screen> · trying".
  const heldOpen = (id) => intents?.view?.(id, 'playState')?.showIntent === true;
  const stops = useHandleStops();
  const failedStop = stops.firstFailed();
  if (failedStop) return <StopFailedBar key={`stop-${failedStop.deviceId}`} stop={failedStop} stops={stops} />;
  const play = pickHandlePlay(outcomes ? outcomes.values() : []);
  if (play) return <PlayBar key={play.attemptId ?? play.dispatchId} record={play} />;
  const picked = pickHandleScreen({
    lastSteeredId,
    aimIds: targetIds ?? [],
    entryFor: (id) => {
      const entry = store?.getEntry?.(id) ?? null;
      return entry?.offline && heldOpen(id) ? { ...entry, offline: false } : entry;
    },
    isLocal: (id) => devices.find((d) => d.id === id)?.isLocal === true,
  });
  if (!picked) return null;
  return <HandleBar key={picked.deviceId} deviceId={picked.deviceId} why={picked.why} />;
}

export default ScreenHandle;
