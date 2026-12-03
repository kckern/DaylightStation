// frontend/src/modules/Media/peek/RemoteSessionController.js
// The remote half of the controller symmetry seam: same interface as the
// local controller, but commands go over HTTP to the device session API
// (§4.3–4.5) and state comes from the fleet store's device-state feed —
// the device's broadcast is ground truth; this controller holds no session
// state of its own. Returned promises resolve on device ack.
import { DaylightAPI } from "../../../../../frontend/src/lib/api.mjs";
import { createPositionChannel } from "../session/positionChannel.js";
import { createPositionClock, clockAt } from "./positionClock.js";
import { createIntentStore, rateMatches } from "./intent.js";
import { logIntentEvent } from "./intentLog.js";
import {
  CONTROL_SPECS, createSerializer, playStateOf, itemOf, itemTarget, stepItemTarget,
  queueOf, queueEditTarget, tracksAsked, putBackSpec, PUT_BACK_PREFIX, seekTarget, elsewhereNotes, selfOriginIds,
} from "./intentControls.js";
import { playbackRateLabel } from "../shell/stateCopy.js";
import { addResultFromSnapshot } from "../session/queueOps.js";
import mediaLog from "../logging/mediaLog.js";
import { normalizePlaybackQuality, normalizePlaybackQualityChange } from '@shared-contracts/media/playbackQuality.mjs';
import { hasNativePlaybackRenderer } from '@shared-contracts/media/playback-owner.mjs';
import { lockedControls } from "../controller/lockedControls.js";

function uuid() {
  try { if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID(); } catch { /* ignore */ }
  return `c-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

const PLAYING = 'playing';
// The actual-position channel's cadence (the seek bar's drawn channel ticks faster).
const ACTUAL_TICK_MS = 1000;
// A remote state change is published after the receiver's 500ms change
// debounce, then regular state publication is covered by its 5s heartbeat.
// Start the bounded observation at the positive device ack: command dispatch
// itself can precede the permitted 5s ack interval, so it is not evidence that
// the receiver has accepted the Play (media-app-technical §§4.3, 6.4).
const PLAY_PUBLICATION_WINDOW_MS = 5_500;
const QUEUE_PUBLICATION_WINDOW_MS = 5_500;
// How long an item action (and so a queue edit) can be undone: the outcome's
// Undo window, and how long an edit stays in the log its Undo is shown from.
const UNDO_WINDOW_MS = 10_000;
// Intents that belong to the item playing, reset when it changes.
const ITEM_SCOPED_CONTROLS = ['seek', 'tracks', 'quality'];

export function createRemoteSessionController({
  deviceId,
  fleetStore,
  ackRouter,
  http = DaylightAPI,
  randomUuid = uuid,
  tickerIntervalMs = 100,
  nowFn = () => Date.now(),
  // The per-device intent store PeekProvider owns (peek/intent.js), so every
  // surface reads the same intent. A controller made alone gets its own.
  intentStore = null,
  setIntervalFn = setInterval,
  clearIntervalFn = clearInterval,
  onSteeringActivity = null,
  // Optional `{ kind: 'device', id, name? }` naming this controller, sent on
  // every command so the screen can say who changed it (RQ-STEER-21).
  origin = null,
}) {
  const base = `api/v1/device/${deviceId}/session`;
  const position = createPositionChannel({ nowFn });

  const snapshot = () => fleetStore.getEntry(deviceId)?.snapshot ?? null;

  // Hot position tier for remote sessions. Between the screen's reports the
  // position counts on at the rate and absorbs small corrections
  // (positionClock). A seek or a ±10 s is an intent in the per-device intent
  // store (peek/intent.js): its target is drawn, counting on the way the
  // screen plays, until the screen reports it. Ticks only while a seek bar
  // is watching.
  let posSubscribers = 0;
  let ticker = null;
  let pendingSteering = null;
  let steeringGeneration = 0;
  const clock = createPositionClock();
  const store = intentStore ?? createIntentStore({
    fleetStore, nowFn, setIntervalFn, clearIntervalFn, log: logIntentEvent,
    elsewhere: elsewhereNotes, selfIds: () => selfOriginIds(origin?.id),
  });
  // A held seek: its target, counting on the way the screen plays.
  let held = null;
  let heldShowing = false;
  let lastItemKey;

  const seekView = () => store.view(deviceId, 'seek');
  const drawn = (at) => {
    const view = seekView();
    return view.showIntent && held ? Math.max(0, clockAt(held, at)) : clock.read(at);
  };
  const publishPosition = (at = nowFn()) => {
    const view = seekView();
    const seconds = drawn(at);
    const intent = view.state === 'idle' ? null : view;
    const prev = position.get();
    if (prev.seconds === seconds && (prev.intent ?? null) === intent) return;
    position.set(seconds, at, intent ? { intent } : null);
  };
  // The seek intent changed: on closing, hand back to the screen's clock,
  // gliding when it matched and snapping when it did not.
  const onIntents = () => {
    const at = nowFn();
    const view = seekView();
    if (heldShowing && !view.showIntent) {
      clock.absorb(view.state === 'idle' && held ? clockAt(held, at) : NaN, at);
      held = null;
    }
    heldShowing = view.showIntent;
    publishPosition(at);
  };
  const detachIntents = store.subscribe(deviceId, onIntents);

  const rateOf = (snap) => (Number.isFinite(snap?.config?.playbackRate) && snap.config.playbackRate > 0
    ? snap.config.playbackRate : 1);
  const holdClock = (at) => {
    const anchor = clock.anchor();
    if (!anchor?.playing && !held?.playing) return;
    if (held) held = { ...held, position: clockAt(held, at), at, playing: false };
    if (anchor?.playing) clock.report({ position: clockAt(anchor, at), at, rate: anchor.rate, playing: false });
    publishPosition(at);
    publishActual(at);
  };
  const syncFromSnapshot = (entry) => {
    const snap = entry?.snapshot;
    if (!snap || entry?.isStale || entry?.offline) {
      // Out of touch: the clock (and a held seek) stops where it stands
      // until the screen is heard again (Review Focus 2).
      if (entry && (entry.isStale || entry.offline)) holdClock(nowFn());
      return;
    }
    const at = nowFn();
    // A new item (the item intent's close, or any other change): the old
    // item's seek, tracks and quality intents end with no words. Play/pause
    // and volume belong to the screen, not the item, and stay (Review Focus 4).
    const current = itemOf(snap);
    const itemKey = current ? `${current.queueItemId ?? ''}|${current.contentId ?? ''}` : null;
    if (lastItemKey !== undefined && itemKey !== lastItemKey) {
      held = null;
      for (const control of ITEM_SCOPED_CONTROLS) store.reset(deviceId, control);
    }
    lastItemKey = itemKey;
    if (typeof snap.position !== 'number' || !Number.isFinite(snap.position)) return;
    const rate = rateOf(snap);
    const playing = snap.state === PLAYING;
    if (held) held = { position: clockAt(held, at), at, rate, playing };
    clock.report({ position: snap.position, at, rate, playing });
    publishPosition(at);
    publishActual(at);
  };

  const startTicker = () => {
    if (ticker) return;
    ticker = setIntervalFn(() => publishPosition(), tickerIntervalMs);
  };
  const stopTicker = () => {
    if (ticker) { clearIntervalFn(ticker); ticker = null; }
  };

  // Where the screen actually is: its last report, counted on at its rate,
  // never a held intent and never a glide. A reader that must not be fooled
  // by what was asked (the content-filter rehearsal checks a part only once
  // the TV is really in it) reads this, at 1 Hz.
  const actualPosition = createPositionChannel({ nowFn });
  let actualSubscribers = 0;
  let actualTicker = null;
  const publishActual = (at = nowFn()) => {
    const anchor = clock.anchor();
    if (!anchor) return;
    const seconds = Math.max(0, clockAt(anchor, at));
    if (actualPosition.get().seconds === seconds && actualPosition.get().ts) return;
    actualPosition.set(seconds, at);
  };
  const stopActualTicker = () => {
    if (actualTicker) { clearIntervalFn(actualTicker); actualTicker = null; }
  };

  const rateWords = {
    pending: ({ value }) => `Setting speed to ${playbackRateLabel(value)}…`,
    contradicted: ({ screen }) => `${screen} didn't change speed`,
  };

  /** Hold the bar at `target` and send the seek; the intent follows the screen's answer. */
  const seekTo = (target, send) => {
    const at = nowFn();
    const anchor = clock.anchor();
    held = { position: target, at, rate: anchor?.rate ?? 1, playing: anchor?.playing === true };
    heldShowing = true;
    return store.open(deviceId, 'seek', { ...CONTROL_SPECS.seek, value: target, send });
  };

  const samePlayback = (left, right) => left?.sessionId === right?.sessionId
    && left?.contentId === right?.contentId
    && (left?.queueItemId == null || left.queueItemId === right?.queueItemId);

  const freshPlayback = (entry, { playingOnly = false } = {}) => {
    const current = entry?.snapshot?.currentItem;
    const sessionId = entry?.snapshot?.sessionId;
    if (entry?.isStale || entry?.offline || (playingOnly && entry?.snapshot?.state !== PLAYING)
      || typeof sessionId !== 'string' || !sessionId
      || typeof current?.contentId !== 'string' || !current.contentId) return null;
    return {
      sessionId,
      contentId: current.contentId,
      ...(typeof current.queueItemId === 'string' && current.queueItemId
        ? { queueItemId: current.queueItemId }
        : {}),
    };
  };

  const reportSteering = (playback) => onSteeringActivity?.({ deviceId, playback });

  const isCurrentSteeringAttempt = (attempt) => pendingSteering === attempt;

  const clearPendingSteering = (attempt = pendingSteering) => {
    if (!attempt || !isCurrentSteeringAttempt(attempt)) return;
    if (attempt.timer) clearTimeout(attempt.timer);
    pendingSteering = null;
  };

  const finishPendingSteering = (attempt) => {
    if (!isCurrentSteeringAttempt(attempt)
      || !attempt.acknowledged || !attempt.httpAccepted || !attempt.observedPlaying) return;
    const playback = attempt.observedPlaying;
    clearPendingSteering(attempt);
    reportSteering(playback);
  };

  const reconcilePendingSteering = (entry) => {
    const attempt = pendingSteering;
    if (!attempt) return;
    if (entry?.offline || entry?.isStale) {
      clearPendingSteering(attempt);
      return;
    }
    const identity = freshPlayback(entry);
    // A fresh different identity is evidence that another command or person
    // took over; it invalidates this attempt even while HTTP or its ack is
    // still in flight, so a delayed continuation cannot revive the old Play.
    if (identity && !samePlayback(attempt.expectedPlayback, identity)) {
      clearPendingSteering(attempt);
      return;
    }
    const playing = freshPlayback(entry, { playingOnly: true });
    if (playing && samePlayback(attempt.expectedPlayback, playing)) {
      attempt.observedPlaying = playing;
      finishPendingSteering(attempt);
    }
  };

  const beginPlayAttempt = () => {
    clearPendingSteering();
    const generation = ++steeringGeneration;
    const expectedPlayback = freshPlayback(fleetStore.getEntry(deviceId));
    if (!expectedPlayback) return null;
    const attempt = {
      generation,
      expectedPlayback,
      acknowledged: false,
      httpAccepted: false,
      observedPlaying: null,
      timer: null,
    };
    pendingSteering = attempt;
    return attempt;
  };

  const acknowledgePlayAttempt = (attempt) => {
    if (!isCurrentSteeringAttempt(attempt)) return;
    attempt.acknowledged = true;
    attempt.timer = setTimeout(() => {
      // Matching paused heartbeats never renew this one-debounce-plus-one-
      // heartbeat window, so it cannot become an idle-style long lease.
      if (isCurrentSteeringAttempt(attempt) && attempt.generation === steeringGeneration) {
        clearPendingSteering(attempt);
      }
    }, PLAY_PUBLICATION_WINDOW_MS);
    reconcilePendingSteering(fleetStore.getEntry(deviceId));
  };

  const acceptPlayHttp = (attempt) => {
    if (!isCurrentSteeringAttempt(attempt)) return;
    attempt.httpAccepted = true;
    reconcilePendingSteering(fleetStore.getEntry(deviceId));
  };

  const detachFleet = fleetStore.subscribeDevice(deviceId, (entry) => {
    syncFromSnapshot(entry);
    reconcilePendingSteering(entry);
  });
  syncFromSnapshot(fleetStore.getEntry(deviceId));

  const logCommand = (action, value) => {
    mediaLog.peekCommand({ deviceId, action, ...(value !== undefined ? { value } : {}) });
  };

  // A remote-control panel opening is observation, not steering. Only a
  // command that has made the full HTTP + device-ack round trip earns a
  // steering lease, and even then only against a fresh, currently playing
  // snapshot with a concrete playback identity. `meta.ownerId` names the
  // receiving screen, so it is deliberately not used as source provenance.
  const observedPlayback = () => freshPlayback(fleetStore.getEntry(deviceId), { playingOnly: true });

  const send = (method, path, body, action, { onPositiveAck = null } = {}) => {
    // The next remote command is newer user intent. It supersedes a pending
    // Play before either request leg can settle, even if that newer command
    // later fails; only a current command may earn steering activity.
    if (action !== 'play') clearPendingSteering();
    // Create the Play attempt before either request leg can settle. Every
    // later Play starts a new generation and invalidates this one, including
    // while its HTTP request or device ack remains in flight.
    const playAttempt = action === 'play' ? beginPlayAttempt() : null;
    const commandId = randomUuid();
    const ackPromise = ackRouter.register(commandId, { action, deviceId });
    const httpPromise = http(path, { ...body, commandId, ...(origin ? { origin } : {}) }, method);
    if (typeof onPositiveAck === 'function') {
      ackPromise.then(
        () => onPositiveAck(),
        () => {},
      );
    }
    if (playAttempt) {
      ackPromise.then(
        () => acknowledgePlayAttempt(playAttempt),
        () => clearPendingSteering(playAttempt)
      );
      httpPromise.then(
        () => acceptPlayHttp(playAttempt),
        () => clearPendingSteering(playAttempt)
      );
    }
    // HTTP failure rejects immediately; otherwise the ack decides.
    return Promise.all([httpPromise, ackPromise]).then(([httpRes, ack]) => {
      const playback = observedPlayback();
      if (action === 'play') {
        // Both continuation legs verify their generation before recording or
        // reporting. This check also covers an old Promise completion that
        // follows a newer Play.
        if (playAttempt && isCurrentSteeringAttempt(playAttempt)
          && playback && samePlayback(playAttempt.expectedPlayback, playback)) {
          playAttempt.observedPlaying = playback;
          finishPendingSteering(playAttempt);
        }
      } else if (playback) reportSteering(playback);
      // `appliedAt` (the screen's clock) stamps an intent (peek/intent.js).
      return { ok: true, http: httpRes, commandId, ...(ack?.appliedAt ? { appliedAt: ack.appliedAt } : {}) };
    });
  };

  const transportPost = (action, value, extra = null) => {
    logCommand(action, value);
    return send('POST', `${base}/transport`, { action, ...(value !== undefined ? { value } : {}), ...(extra ?? {}) }, action);
  };

  // Play/pause and Stop are intents (peek/intent.js, specs in
  // peek/intentControls.js): every surface shows the asked state until the
  // screen reports it. Play/pause sends are serialized (Ser): one in flight,
  // only the newest press queued behind it.
  const serialize = createSerializer({ nowFn });
  const setPlayState = (target) => {
    // A play or pause after a Stop is the newer intent: the stop's gap ends quietly.
    store.reset(deviceId, 'stop');
    return store.open(deviceId, 'playState', {
      ...CONTROL_SPECS.playState,
      value: target,
      send: () => serialize(deviceId, 'playState', () => transportPost(target === PLAYING ? 'play' : 'pause')),
    });
  };
  const togglePlayState = () => setPlayState(
    store.valueOr(deviceId, 'playState', playStateOf(snapshot()?.state)) === PLAYING ? 'paused' : PLAYING,
  );
  // Shuffle, repeat, the session toggles, sleep and the end-of-queue choice:
  // an intent per control (CONTROL_SPECS[control]) whose sends go through Ser,
  // so fast presses show the newest at once and only the newest goes out.
  // `post` runs only when the press is actually sent (logged there).
  const setIntent = (control, value, post) => store.open(deviceId, control, {
    ...CONTROL_SPECS[control],
    value,
    send: () => serialize(deviceId, control, post),
  });

  const stopIntent = (opts) => {
    // A play/pause still waiting behind one in flight must not go out after the Stop.
    serialize.cancel(deviceId, 'playState');
    // A play/pause, Next or queue edit still open is older than the Stop: it
    // ends quietly, not as "stayed on" once the screen stops (as a Move to's
    // source does, cast/screenMove.js).
    for (const control of ['playState', 'item', 'queue']) store.reset(deviceId, control);
    return store.open(deviceId, 'stop', {
      ...CONTROL_SPECS.stop,
      value: true,
      send: () => transportPost('stop', undefined, typeof opts?.keepMusic === 'boolean' ? { keepMusic: opts.keepMusic } : null),
    });
  };

  // Next, Previous, a queue jump and the countdown's Play now are one `item`
  // intent (CONTROL_SPECS.item): the item asked for shows at once, until the
  // screen reports it (or, when it could not be known, any other item). They
  // are not serialized: each Next is a step, so every press goes out.
  const openItem = (value, post) => store.open(deviceId, 'item', { ...CONTROL_SPECS.item, value, send: post });
  const stepItem = (dir, action) => {
    const snap = snapshot();
    // A second Next steps from the open intent: from its target when known,
    // else from the item the first stepped from (it still means "not that one").
    const open = store.valueOr(deviceId, 'item', null);
    const from = open ? (open.queueItemId ?? open.fromQueueItemId) : (itemOf(snap)?.queueItemId ?? null);
    return openItem(stepItemTarget(snap, from, dir), () => transportPost(action));
  };
  const jumpTo = (queueItemId) => {
    const snap = snapshot();
    const entry = (snap?.queue?.items ?? []).find((it) => it?.queueItemId === queueItemId) ?? { queueItemId };
    return openItem(itemTarget(entry, snap), () => send('POST', `${base}/queue/jump`, { queueItemId }, 'queue.jump'));
  };
  const startNextNow = () => {
    const post = () => send('POST', `${base}/countdown/start-now`, {}, 'startNextNow');
    const snap = snapshot();
    const next = snap?.controls?.countdown?.next;
    return next ? openItem(itemTarget(next, snap), post) : post();
  };
  const cancelCountdown = () => store.open(deviceId, 'countdown', {
    ...CONTROL_SPECS.countdown,
    value: false,
    send: () => send('POST', `${base}/countdown/cancel`, {}, 'cancelCountdown'),
  });

  // Move up / Move down, Remove and Clear are one `queue` intent
  // (CONTROL_SPECS.queue): the new order shows at once, until the screen
  // reports that order. Each edit steps from the open intent's order and each
  // is sent (not serialized: every move counts).
  const QUEUE_EDITS = new Set(['reorder', 'remove', 'clear']);
  // The recent edits, oldest first: `{ operationId, base, edit, expiresAt }`,
  // `base` being the order each stepped from. An Undo replays the screen's own
  // undo (it restores the queue before that edit, then re-applies the later
  // ones, session/undoLedger.js + itemActionOwner.js): the order shown is that
  // edit's base with the later edits applied again. Each is kept for its Undo
  // window (`expiresAt`, the outcome's: tappedAt + UNDO_WINDOW_MS).
  let editLog = [];
  const openQueueEdit = (edit, post, operationId = null, expiresAt = nowFn() + UNDO_WINDOW_MS) => {
    const snap = snapshot();
    const base = store.valueOr(deviceId, 'queue', queueOf(snap));
    const at = nowFn();
    editLog = [...editLog.filter((e) => e.expiresAt > at), { operationId, base, edit, expiresAt }];
    return store.open(deviceId, 'queue', { ...CONTROL_SPECS.queue, value: queueEditTarget(snap, base, edit), send: post });
  };
  // An insertion or a replacement this controller sends (Add, Play next, Play
  // now, an item action) is newer than any open edit and changes the order the
  // edit asked for: the edit's order ends quietly instead of reading as refused.
  const queueChange = (post) => {
    editLog = [];
    store.reset(deviceId, 'queue');
    return post();
  };
  // The order an Undo of the logged edit at `index` leaves, and the log as it
  // would be once the screen takes it (the later edits rebased onto that
  // order). Nothing changes here: the caller commits `log` only when the
  // screen accepts the Undo, so a refused one leaves every base as it was.
  const undoTarget = (index) => {
    const snap = snapshot();
    const undone = editLog[index];
    let order = undone.base;
    const later = editLog.slice(index + 1).map((e) => {
      const rebased = { ...e, base: order };
      order = queueEditTarget(snap, order, e.edit);
      return rebased;
    });
    return {
      // The restored row (a removed or moved one) carries the intent ring.
      value: { ...order, edited: undone.edit.kind === 'clear' ? null : (undone.edit.queueItemId ?? undone.edit.from ?? null) },
      undone,
      log: [...editLog.slice(0, index), ...later],
    };
  };

  const observeQueueAdd = (input) => {
    const before = snapshot();
    const beforeLength = before?.queue?.items?.length ?? 0;
    const beforeCurrent = before?.currentItem ?? null;
    const beforeIndex = before?.queue?.currentIndex;
    const beforeSessionId = before?.sessionId;
    const beforeOwner = before?.meta?.playbackOwner;
    const beforeRevision = before?.meta?.playbackOwner?.queueRevision;
    let detach = null;
    let timer = null;
    let settled = false;
    let deadlineStarted = false;
    let finish = () => {};
    let reconcile = () => {};
    const promise = new Promise((resolve, reject) => {
      finish = (result, error = null) => {
        if (settled) return;
        settled = true;
        detach?.();
        if (timer) clearTimeout(timer);
        if (error) reject(error);
        else resolve(result);
      };
      reconcile = (entry = fleetStore.getEntry(deviceId)) => {
        if (entry?.offline || entry?.isStale) {
          finish(null, new Error('queue-state-unavailable'));
          return;
        }
        const next = entry?.snapshot;
        const items = next?.queue?.items;
        const result = addResultFromSnapshot(next);
        const current = next?.currentItem ?? null;
        const playbackPreserved = next?.sessionId === beforeSessionId
          && next?.queue?.currentIndex === beforeIndex
          && (beforeCurrent == null
            ? current == null
            : current?.contentId === beforeCurrent.contentId
              && current?.queueItemId === beforeCurrent.queueItemId)
          && (beforeOwner?.ownerInstanceId == null
            || next?.meta?.playbackOwner?.ownerInstanceId === beforeOwner.ownerInstanceId)
          && (beforeOwner?.playbackRevision == null
            || next?.meta?.playbackOwner?.playbackRevision === beforeOwner.playbackRevision);
        if (!result || !Array.isArray(items) || items.length <= beforeLength
          || !playbackPreserved
          || items.at(-1)?.contentId !== input.contentId
          || (Number.isInteger(beforeRevision) && result.queueRevision <= beforeRevision)) return;
        finish(result);
      };
      detach = fleetStore.subscribeDevice(deviceId, reconcile);
      if (settled) {
        detach?.();
        detach = null;
        return;
      }
      reconcile();
    });
    const startDeadline = () => {
      if (settled || deadlineStarted) return;
      deadlineStarted = true;
      timer = setTimeout(
        () => finish(null, new Error('queue-state-timeout')),
        QUEUE_PUBLICATION_WINDOW_MS,
      );
      reconcile();
    };
    return {
      promise,
      startDeadline,
      cancel: () => finish(null, new Error('queue-observation-cancelled')),
    };
  };

  return {
    kind: 'remote',
    id: deviceId,

    getSnapshot: snapshot,
    subscribe: (fn) => fleetStore.subscribeDevice(deviceId, (entry) => fn(entry?.snapshot ?? null)),

    execute: (command) => {
      const post = () => send('POST', `${base}/queue/item-action`, {
        kind: command.kind, item: command.item, collectionItems: command.collectionItems,
        operationId: command.operationId, tappedAt: command.tappedAt, clearRest: command.clearRest, queueItemId: command.queueItemId,
      }, 'item-action').then(result => ({ ...result, operationId: command.operationId, expiresAt: command.tappedAt + UNDO_WINDOW_MS }));
      // A queue edit through the item-action route (Remove, Clear, with its Undo) is a queue intent too.
      if (!QUEUE_EDITS.has(command?.kind)) return queueChange(post);
      return openQueueEdit(
        { kind: command.kind, queueItemId: command.queueItemId, from: command.from, to: command.to, items: command.items },
        post,
        command.operationId ?? null,
        Number.isFinite(command.tappedAt) ? command.tappedAt + UNDO_WINDOW_MS : nowFn() + UNDO_WINDOW_MS,
      );
    },
    undo: (operationId) => {
      const run = async () => {
        const cancelled = await http(`${base}/item-action/${encodeURIComponent(operationId)}/cancel`, {}, 'POST');
        if (cancelled?.ok === false || cancelled?.pending) return cancelled;
        return send('POST', `${base}/queue/undo`, { operationId }, 'undo');
      };
      const index = operationId != null ? editLog.findIndex((e) => e.operationId === operationId) : -1;
      // Not a logged queue edit (a Play now's Undo, or one past the log): sent as is.
      if (index < 0) return run();
      // An Undo of a queue edit is the newest queue intent: its row is back at
      // once and any later edit still holds; it closes on the screen's report
      // of that order. A screen that refuses (a later edit already applied:
      // UNDO_SUPERSEDED) contradicts it, which puts its order back with words.
      const plan = undoTarget(index);
      const logAtUndo = editLog;
      const result = run();
      store.open(deviceId, 'queue', {
        ...CONTROL_SPECS.queue,
        value: plan.value,
        send: () => result.then((r) => {
          if (r?.ok === false) {
            const error = new Error(r.reason ?? r.code ?? 'undo-refused');
            if (r.code) error.code = r.code;
            throw error;
          }
          // Taken: the later edits now step from the order without the undone
          // one. (Should an edit have been logged meanwhile, only the undone
          // entry is dropped.)
          editLog = editLog === logAtUndo ? plan.log : editLog.filter((e) => e !== plan.undone);
          return r;
        }),
      }).catch(() => { /* the Undo's caller gets `result` itself */ });
      return result;
    },

    position: {
      get: position.get,
      subscribe: (fn) => {
        posSubscribers += 1;
        startTicker();
        const unsub = position.subscribe(fn);
        let done = false;
        return () => {
          if (done) return;
          done = true;
          unsub();
          posSubscribers -= 1;
          if (posSubscribers <= 0) stopTicker();
        };
      },
    },

    // The drawn position read on demand (a held seek while open, else the
    // screen's clock): what a low-rate surface (a fleet card, Home "Playing
    // now") reads on its own 1 Hz tick, so it needs no position subscription.
    // Null until the screen has reported a position.
    clock: { read: (at = nowFn()) => (clock.anchor() || held ? drawn(at) : null) },

    // The screen's actual position at 1 Hz (no held intent, no glide).
    actualPosition: {
      get: actualPosition.get,
      subscribe: (fn) => {
        actualSubscribers += 1;
        if (!actualTicker) actualTicker = setIntervalFn(() => publishActual(), ACTUAL_TICK_MS);
        const unsub = actualPosition.subscribe(fn);
        let done = false;
        return () => {
          if (done) return;
          done = true;
          unsub();
          actualSubscribers -= 1;
          if (actualSubscribers <= 0) stopActualTicker();
        };
      },
    },

    transport: {
      play: () => setPlayState(PLAYING),
      pause: () => setPlayState('paused'),
      // From what the surfaces show: the open intent, else the screen's state.
      toggle: togglePlayState,
      // `keepMusic` is the sender's explicit answer to "Keep the music?" for a
      // slideshow with music behind it; omitted, the screen infers from origin.
      stop: stopIntent,
      seekAbs: (seconds) => seekTo(seekTarget(snapshot(), seconds), () => transportPost('seekAbs', seconds)),
      // A relative step starts from what the bar shows: the held intent while
      // one is open, else the screen's clock (intent.value ?? actual).
      seekRel: (delta) => seekTo(
        seekTarget(snapshot(), drawn(nowFn()) + (Number(delta) || 0)),
        () => transportPost('seekRel', delta),
      ),
      goLive: () => transportPost('goLive'),
      // Item intents (CONTROL_SPECS.item); a second press steps from the first.
      skipNext: () => stepItem(1, 'skipNext'),
      skipPrev: () => stepItem(-1, 'skipPrev'),
      restartCurrent: () => transportPost('seekAbs', 0),
      retry: (target) => transportPost('retry', target),
    },

    queue: {
      playNow: (input, opts = {}) => queueChange(() =>
        send('POST', `${base}/queue/play-now`, { contentId: input.contentId, ...normalizePlaybackQuality(input), clearRest: !!opts.clearRest }, 'queue.playNow')),
      playNext: (input) => queueChange(() => send('POST', `${base}/queue/play-next`, { contentId: input.contentId, ...normalizePlaybackQuality(input) }, 'queue.playNext')),
      addUpNext: (input) => queueChange(() => send('POST', `${base}/queue/add-up-next`, { contentId: input.contentId, ...normalizePlaybackQuality(input) }, 'queue.addUpNext')),
      add: (input) => {
        editLog = [];
        store.reset(deviceId, 'queue');
        const observation = observeQueueAdd(input);
        const request = send(
          'POST',
          `${base}/queue/add`,
          { contentId: input.contentId, ...normalizePlaybackQuality(input) },
          'queue.add',
          { onPositiveAck: observation.startDeadline },
        );
        return Promise.all([request, observation.promise]).then(([, result]) => result, (error) => {
          observation.cancel();
          throw error;
        });
      },
      // Queue intents (CONTROL_SPECS.queue); a second move steps from the first.
      reorder: (input) => openQueueEdit({ kind: 'reorder', from: input?.from, to: input?.to, items: input?.items },
        () => send('POST', `${base}/queue/reorder`, input, 'queue.reorder')),
      remove: (queueItemId) => openQueueEdit({ kind: 'remove', queueItemId },
        () => send('POST', `${base}/queue/remove`, { queueItemId }, 'queue.remove')),
      // An item intent: the row asked for shows as now playing at once.
      jump: jumpTo,
      clear: () => openQueueEdit({ kind: 'clear' }, () => send('POST', `${base}/queue/clear`, {}, 'queue.clear')),
    },

    config: {
      // Shuffle and repeat are intents (CONTROL_SPECS.shuffle / .repeat). The
      // queue toggles from the open intent (`valueOr`), so two quick Shuffle
      // taps send true then false and two Repeat taps all then one.
      setShuffle: (enabled) => setIntent('shuffle', !!enabled, () => {
        logCommand('setShuffle', !!enabled);
        return send('PUT', `${base}/shuffle`, { enabled: !!enabled }, 'setShuffle');
      }),
      setRepeat: (mode) => setIntent('repeat', mode, () => {
        logCommand('setRepeat', mode);
        return send('PUT', `${base}/repeat`, { mode }, 'setRepeat');
      }),
      setShader: (shader) => {
        logCommand('setShader', shader ?? null);
        return send('PUT', `${base}/shader`, { shader: shader ?? null }, 'setShader');
      },
      // Volume is an intent (CONTROL_SPECS.volume): the asked level shows, and
      // the next step counts from it, until the screen reports it within ±2.
      // Sends go through Ser, so a drag or fast steps send only the newest.
      setVolume: (level) => {
        const clamped = Math.max(0, Math.min(100, Math.round(Number(level) || 0)));
        return store.open(deviceId, 'volume', {
          ...CONTROL_SPECS.volume,
          value: clamped,
          send: () => serialize(deviceId, 'volume', () => {
            logCommand('setVolume', clamped);
            return send('PUT', `${base}/volume`, { level: clamped }, 'setVolume');
          }),
        });
      },
      // Playback speed: transport `rate` (0.25..4 in 0.05 steps, the Player's
      // own range). The screen refuses a live stream, or an item no native
      // renderer plays, with RATE_UNSUPPORTED. (PUT /session/rate, the config
      // path, stays for other senders.)
      setPlaybackRate: (rate) => {
        const value = Math.round(Math.max(0.25, Math.min(4, Number(rate) || 1)) * 20) / 20;
        // An intent: the asked rate shows (and the next step counts from it)
        // until the screen reports it (peek/intent.js).
        return store.open(deviceId, 'rate', {
          value,
          read: (snap) => snap?.config?.playbackRate,
          matches: rateMatches,
          send: () => transportPost('rate', value),
          words: rateWords,
        });
      },
    },

    // Screen session controls (P1, tech doc §4.9). Additive: published state
    // arrives in `snapshot.controls`; each call resolves on the device ack.
    sessionControls: {
      // The sleep timer is an intent (`sleep`: { mode, minutes } or null for
      // off), so the asked timer shows at once ("Sleep in 30:00").
      setSleepTimer: ({ minutes, atEnd } = {}) => setIntent(
        'sleep',
        atEnd !== undefined ? { mode: 'atEnd' } : { mode: 'minutes', minutes },
        () => send('POST', `${base}/sleep-timer`, atEnd !== undefined ? { atEnd } : { minutes }, 'sleepTimer'),
      ),
      cancelSleepTimer: () => setIntent('sleep', null, () => send('POST', `${base}/sleep-timer/cancel`, {}, 'cancelSleepTimer')),
      resumeSleep: () => send('POST', `${base}/sleep-timer/resume`, {}, 'resumeSleep'),
      // A note's Put it back is an intent (`putBack:<noteId>`, false = the
      // offer gone): every surface hides its button at once, until the
      // screen's note drops the offer; a refusal brings it back with words.
      // Single-shot (no Ser). Without a note id it is sent as before.
      putBack: (noteId) => {
        const post = () => send('POST', `${base}/put-back`, noteId ? { noteId } : {}, 'putBack');
        if (!noteId) return post();
        return store.open(deviceId, `${PUT_BACK_PREFIX}${noteId}`, { ...putBackSpec(noteId), value: false, send: post });
      },
      // Cancel hides the banner at once (a `countdown` intent); Play now asks
      // for the countdown's next item (an `item` intent).
      cancelCountdown,
      startNextNow,
      // Toggles and the end-of-queue choice are intents: the check or the dot
      // shows the asked value until the screen publishes it.
      setAddOnly: (enabled) => setIntent('toggle:addOnly', !!enabled,
        () => send('PUT', `${base}/add-only`, { enabled: !!enabled }, 'setAddOnly')),
      setEndOfQueue: (mode) => setIntent('endOfQueue', mode,
        () => send('PUT', `${base}/end-of-queue`, { mode }, 'setEndOfQueue')),
      setStopAfterCurrent: (enabled) => setIntent('toggle:stopAfterCurrent', !!enabled,
        () => send('PUT', `${base}/stop-after-current`, { enabled: !!enabled }, 'setStopAfterCurrent')),
      // Player features (P2, tech doc §4.11). State arrives in
      // snapshot.controls.tracks / .brief / .musicBehind.
      // Tracks are an intent (`tracks`, CONTROL_SPECS.tracks): the chip shows
      // the asked ids at once, a pick merges into the open ask, and it closes
      // when `controls.tracks.selected` has them. Sends go through Ser, one
      // lane per kind, so only the newest subtitle (or audio) pick goes out.
      setTracks: ({ audio, subtitle } = {}) => {
        const body = { ...(audio !== undefined ? { audio } : {}), ...(subtitle !== undefined ? { subtitle } : {}) };
        const lane = audio !== undefined && subtitle !== undefined ? 'tracks'
          : audio !== undefined ? 'tracks:audio' : 'tracks:subtitle';
        return store.open(deviceId, 'tracks', {
          ...CONTROL_SPECS.tracks,
          value: tracksAsked(store.valueOr(deviceId, 'tracks', null), { audio, subtitle }),
          send: () => serialize(deviceId, lane, () => send('POST', `${base}/tracks`, body, 'setTracks')),
        });
      },
      closeBrief: () => send('POST', `${base}/brief/close`, {}, 'closeBrief'),
      musicBehind: (op, { contentId, title } = {}) => {
        const post = () => send('POST', `${base}/music-behind`, {
          op, ...(contentId ? { contentId } : {}), ...(title ? { title } : {}),
        }, 'musicBehind');
        // Next song is an intent (`musicTrack`, met by any other track); a
        // second Next during the gap still steps from the song it left.
        if (op === 'next') {
          const asked = store.valueOr(deviceId, 'musicTrack', null);
          const fromTrack = asked ? asked.fromTrack : (snapshot()?.controls?.musicBehind?.trackTitle ?? null);
          return store.open(deviceId, 'musicTrack', { ...CONTROL_SPECS.musicTrack, value: { fromTrack }, send: post });
        }
        // The music's play/pause is an intent of its own, keyed 'music'.
        if (op !== 'play' && op !== 'pause') return post();
        return store.open(deviceId, 'music', {
          ...CONTROL_SPECS.music,
          value: op === 'play' ? PLAYING : 'paused',
          send: () => serialize(deviceId, 'music', post),
        });
      },
    },

    // Playback quality is an intent (`quality`, CONTROL_SPECS.quality): a
    // reopened sheet starts from the asked quality (`asked()`) until the
    // screen's current item reports it. Sends go through Ser (newest only).
    quality: {
      setOverrides: (request) => {
        const change = normalizePlaybackQualityChange(request);
        return store.open(deviceId, 'quality', {
          ...CONTROL_SPECS.quality,
          value: change.quality,
          send: () => serialize(deviceId, 'quality', () => send('POST', `${base}/quality`, change, 'setQuality')),
        });
      },
      asked: () => store.valueOr(deviceId, 'quality', null),
    },

    lifecycle: {
      reset: () => {}, // remote sessions are reset on the device, not from here
      adoptSnapshot: () => {}, // hand-off goes through the dispatch adopt path
    },

    portability: {
      snapshotForHandoff: () => null, // claiming a remote uses the claim endpoint
      receiveClaim: () => {},
    },

    get capabilities() {
      const item = snapshot()?.currentItem;
      // Nothing playing: speed stays offered (the screen's rate for what plays next).
      if (!item) {
        const rateLocked = lockedControls(snapshot()).has('rate');
        return { seekable: false, live: false, reason: 'Nothing is playing', acked: true,
          speed: rateLocked ? { available: false, reason: 'This speaker plays at normal speed' } : { available: true, reason: null } };
      }
      if (item.isLive === true) {
        return {
          seekable: false, live: true,
          reason: 'Live playback has no seekable position', acked: true,
          speed: { available: false, reason: 'Playback speed cannot change on a live stream' },
        };
      }
      // Only a native video or audio renderer applies a rate (the screen refuses the
      // rest), and never where the snapshot locks it (a playback-hub speaker).
      // A screen that does not report its rate could never confirm a change.
      const speed = lockedControls(snapshot()).has('rate')
        ? { available: false, reason: 'This speaker plays at normal speed' }
        : !hasNativePlaybackRenderer(item.format ?? 'video')
        ? { available: false, reason: "Playback speed can't change for this item" }
        : !Number.isFinite(snapshot()?.config?.playbackRate)
        ? { available: false, reason: "This screen doesn't report its speed" }
        : { available: true, reason: null };
      if (!Number.isFinite(item.duration) || item.duration <= 0) {
        return {
          seekable: false, live: false,
          reason: 'Playback duration is unavailable', acked: true, speed,
        };
      }
      return { seekable: true, live: false, reason: null, acked: true, speed };
    },

    // The intent store this controller opens its intents in (shared when
    // PeekProvider made it).
    intents: store,

    destroy() {
      clearPendingSteering();
      detachFleet();
      detachIntents();
      stopTicker();
      stopActualTicker();
      if (!intentStore) store.destroy();
    },
  };
}

export default createRemoteSessionController;
