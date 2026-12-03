import { buildCommandEnvelope } from '@shared-contracts/media/envelopes.mjs';
import { createPositionChannel } from "../session/positionChannel.js";
import { createPositionClock, clockAt } from "./positionClock.js";
import { normalizePlaybackQualityChange, normalizePlaybackQuality } from '@shared-contracts/media/playbackQuality.mjs';
import {
  CONTROL_SPECS, createSerializer, playStateOf, itemOf, itemTarget, stepItemTarget,
  queueOf, queueEditTarget,
} from "./intentControls.js";

function defaultUuid() {
  try { if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID(); } catch { /* noop */ }
  return `browser-command-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

/** Remote controller for another browser. State stays Fleet-owned; commands
 * use the registered stable client route and never touch a hardware API.
 * With `intentStore` (PeekProvider's), play/pause, Stop, volume and seek are intents
 * (peek/intent.js) like a screen's, so every surface shows the same one. */
export function createBrowserSessionController({
  deviceId, callerDeviceId, fleetStore, correlator, randomUuid = defaultUuid, intentStore = null,
  nowFn = () => Date.now(),
  tickerIntervalMs = 100,
  setIntervalFn = setInterval,
  clearIntervalFn = clearInterval,
}) {
  if (!String(deviceId).startsWith('browser:')) throw new Error('browser deviceId required');
  const targetControlClientId = deviceId.slice('browser:'.length);
  const snapshot = () => fleetStore.getEntry(deviceId)?.snapshot ?? null;
  // The position between the browser's reports (M15): the same clock a
  // screen's Remote draws (peek/positionClock.js), counting on at the rate
  // while it plays and gliding over small corrections. A seek or a ±10 s is
  // the `seek` intent (CONTROL_SPECS.seek) when there is an intent store: its
  // target is drawn, counting on the way the browser plays, until a report
  // meets it. Stale or offline, the clock (and a held seek) holds where it
  // is. Ticks only while a seek bar is watching.
  const position = createPositionChannel({ nowFn });
  const clock = createPositionClock();
  let held = null;
  let heldShowing = false;
  const rateOf = (snap) => (Number.isFinite(snap?.config?.playbackRate) && snap.config.playbackRate > 0
    ? snap.config.playbackRate : 1);
  const seekView = () => (intentStore ? intentStore.view(deviceId, 'seek') : null);
  const drawn = (at) => (seekView()?.showIntent && held ? Math.max(0, clockAt(held, at)) : clock.read(at));
  const publishPosition = (at = nowFn()) => {
    if (!clock.anchor() && !held) return;
    const view = seekView();
    const intent = view && view.state !== 'idle' ? view : null;
    const seconds = drawn(at);
    const prev = position.get();
    if (prev.ts && prev.seconds === seconds && (prev.intent ?? null) === intent) return;
    position.set(seconds, at, intent ? { intent } : null);
  };
  const reportPosition = (entry) => {
    const snap = entry?.snapshot;
    const at = nowFn();
    if (!snap || entry?.isStale || entry?.offline) {
      const anchor = clock.anchor();
      if (held?.playing) held = { ...held, position: clockAt(held, at), at, playing: false };
      if (anchor?.playing) clock.report({ position: clockAt(anchor, at), at, rate: anchor.rate, playing: false });
    } else if (Number.isFinite(snap.position)) {
      const rate = rateOf(snap);
      const playing = snap.state === 'playing';
      if (held) held = { position: clockAt(held, at), at, rate, playing };
      clock.report({ position: snap.position, at, rate, playing });
    }
    publishPosition(at);
  };
  // The seek intent changed: on closing, hand back to the clock (glide when
  // it matched, snap when it did not), as a screen's Remote does.
  const detachIntents = intentStore?.subscribe(deviceId, () => {
    const at = nowFn();
    const view = seekView();
    if (heldShowing && !view?.showIntent) {
      clock.absorb(view?.state === 'idle' && held ? clockAt(held, at) : NaN, at);
      held = null;
    }
    heldShowing = view?.showIntent === true;
    publishPosition(at);
  }) ?? (() => {});
  let posSubscribers = 0;
  let ticker = null;
  const stopTicker = () => { if (ticker) { clearIntervalFn(ticker); ticker = null; } };
  // A new item ends the old item's seek and quality intents with no words (as a screen's).
  let lastItemKey;
  const followItem = (entry) => {
    const snap = entry?.snapshot;
    if (!snap || entry?.isStale || entry?.offline) return;
    const current = itemOf(snap);
    const itemKey = current ? `${current.queueItemId ?? ''}|${current.contentId ?? ''}` : null;
    if (lastItemKey !== undefined && itemKey !== lastItemKey) {
      held = null;
      intentStore?.reset(deviceId, 'seek');
      intentStore?.reset(deviceId, 'quality');
    }
    lastItemKey = itemKey;
  };
  followItem(fleetStore.getEntry(deviceId));
  reportPosition(fleetStore.getEntry(deviceId));
  if (!clock.anchor()) position.set(0);
  const detachFleet = fleetStore.subscribeDevice(deviceId, (entry) => {
    followItem(entry);
    reportPosition(entry);
  });

  const send = (command, params) => correlator.send({
    targetControlClientId,
    command: buildCommandEnvelope({
      commandId: randomUuid(), command, params,
      origin: { kind: 'device', id: callerDeviceId },
    }),
  });
  const transport = (action, value) => send('transport', {
    action, ...(value !== undefined ? { value } : {}),
  });
  const queue = (op, fields = {}) => send('queue', { op, ...fields });

  // The intent store reads an `ack-timeout` as "no answer" (Lost while the
  // browser can't be reached) and a rejection as refused; this route answers
  // `{ ok: false }` and times out as `control-timeout`.
  const intentSend = (action) => acked(transport(action));
  const acked = (sending) => sending.then((ack) => {
    if (ack?.ok === false) {
      const error = new Error(ack.error ?? ack.code ?? 'ack-error');
      if (ack.code) error.code = ack.code;
      throw error;
    }
    return ack;
  }, (error) => {
    if (error?.message === 'control-timeout') throw new Error(`ack-timeout:${deviceId}`);
    throw error;
  });
  const serialize = createSerializer({ nowFn });
  const setPlayState = (target) => {
    const action = target === 'playing' ? 'play' : 'pause';
    if (!intentStore) return transport(action);
    intentStore.reset(deviceId, 'stop');
    return intentStore.open(deviceId, 'playState', {
      ...CONTROL_SPECS.playState, value: target,
      send: () => serialize(deviceId, 'playState', () => intentSend(action)),
    });
  };
  const stop = () => {
    if (!intentStore) return transport('stop');
    // A play/pause still waiting behind one in flight must not go out after the Stop.
    serialize.cancel(deviceId, 'playState');
    intentStore.reset(deviceId, 'playState');
    return intentStore.open(deviceId, 'stop', {
      ...CONTROL_SPECS.stop, value: true,
      send: () => intentSend('stop'),
    });
  };

  // A seek, like a screen's: the `seek` intent, held at the target at once.
  // Without an intent store it is a plain command.
  const clampToItem = (seconds) => {
    const duration = snapshot()?.currentItem?.duration;
    const upper = Number.isFinite(duration) && duration > 0 ? duration : Infinity;
    return Math.min(upper, Math.max(0, seconds));
  };
  const seekTo = (target, sendSeek) => {
    if (!intentStore) return sendSeek();
    const at = nowFn();
    const anchor = clock.anchor();
    held = { position: target, at, rate: anchor?.rate ?? 1, playing: anchor?.playing === true };
    heldShowing = true;
    return intentStore.open(deviceId, 'seek', {
      ...CONTROL_SPECS.seek, value: target, send: () => acked(sendSeek()),
    });
  };

  // Volume, like a screen's: an intent sent through Ser (CONTROL_SPECS.volume).
  const setVolume = (value) => {
    if (!intentStore) return send('config', { setting: 'volume', value });
    const level = Math.max(0, Math.min(100, Math.round(Number(value) || 0)));
    return intentStore.open(deviceId, 'volume', {
      ...CONTROL_SPECS.volume, value: level,
      send: () => serialize(deviceId, 'volume', () => acked(send('config', { setting: 'volume', value: level }))),
    });
  };

  // Shuffle and repeat, like a screen's: intents sent through Ser
  // (CONTROL_SPECS.shuffle / .repeat). The browser has no session controls.
  const setConfigIntent = (setting, value) => {
    if (!intentStore) return send('config', { setting, value });
    return intentStore.open(deviceId, setting, {
      ...CONTROL_SPECS[setting], value,
      send: () => serialize(deviceId, setting, () => acked(send('config', { setting, value }))),
    });
  };

  // Next, Previous and a jump, like a screen's: one `item` intent
  // (CONTROL_SPECS.item), not serialized (each Next is a step), and a second
  // Next steps from the open intent's target (else from what it stepped from).
  const stepItem = (dir, action) => {
    if (!intentStore) return transport(action);
    const snap = snapshot();
    const open = intentStore.valueOr(deviceId, 'item', null);
    const from = open ? (open.queueItemId ?? open.fromQueueItemId) : (itemOf(snap)?.queueItemId ?? null);
    return intentStore.open(deviceId, 'item', {
      ...CONTROL_SPECS.item, value: stepItemTarget(snap, from, dir), send: () => intentSend(action),
    });
  };
  const jump = (queueItemId) => {
    if (!intentStore) return queue('jump', { queueItemId });
    const snap = snapshot();
    const entry = (snap?.queue?.items ?? []).find((it) => it?.queueItemId === queueItemId) ?? { queueItemId };
    return intentStore.open(deviceId, 'item', {
      ...CONTROL_SPECS.item, value: itemTarget(entry, snap), send: () => acked(queue('jump', { queueItemId })),
    });
  };

  // Move, Remove and Clear, like a screen's: one `queue` intent
  // (CONTROL_SPECS.queue) stepping from the open order; every edit is sent.
  const queueEdit = (edit, op, fields) => {
    if (!intentStore) return queue(op, fields);
    const snap = snapshot();
    const base = intentStore.valueOr(deviceId, 'queue', queueOf(snap));
    return intentStore.open(deviceId, 'queue', {
      ...CONTROL_SPECS.queue, value: queueEditTarget(snap, base, edit), send: () => acked(queue(op, fields)),
    });
  };

  // An insertion or replacement sent from here is newer than an open edit and
  // changes its order: the edit's order ends quietly, not as refused.
  const queueChange = (op, fields) => {
    intentStore?.reset(deviceId, 'queue');
    return queue(op, fields);
  };

  return {
    kind: 'remote-browser', id: deviceId,
    getSnapshot: snapshot,
    subscribe: fn => fleetStore.subscribeDevice(deviceId, entry => fn(entry?.snapshot ?? null)),
    position: {
      get: position.get,
      subscribe: (fn) => {
        posSubscribers += 1;
        if (!ticker) ticker = setIntervalFn(() => publishPosition(), tickerIntervalMs);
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
    // Null until the browser has reported a position.
    clock: { read: (at = nowFn()) => (clock.anchor() || held ? drawn(at) : null) },
    transport: {
      play: () => setPlayState('playing'), pause: () => setPlayState('paused'),
      toggle: () => setPlayState((intentStore
        ? intentStore.valueOr(deviceId, 'playState', playStateOf(snapshot()?.state))
        : playStateOf(snapshot()?.state)) === 'playing' ? 'paused' : 'playing'),
      stop,
      seekAbs: (seconds) => seekTo(clampToItem(Number(seconds) || 0), () => transport('seekAbs', seconds)),
      // A ±10 s steps from the open seek intent's target, else the clock.
      seekRel: (delta) => seekTo(
        clampToItem((intentStore ? intentStore.valueOr(deviceId, 'seek', drawn(nowFn())) : drawn(nowFn())) + (Number(delta) || 0)),
        () => transport('seekRel', delta),
      ),
      goLive: () => transport('goLive'),
      skipNext: () => stepItem(1, 'skipNext'), skipPrev: () => stepItem(-1, 'skipPrev'),
      restartCurrent: () => transport('seekAbs', 0),
      retry: (target) => transport('retry', target),
    },
    queue: {
      playNow: (input, opts = {}) => queueChange('play-now', { contentId: input.contentId, ...normalizePlaybackQuality(input), clearRest: !!opts.clearRest }),
      playNext: input => queueChange('play-next', { contentId: input.contentId, ...normalizePlaybackQuality(input) }),
      addUpNext: input => queueChange('add-up-next', { contentId: input.contentId, ...normalizePlaybackQuality(input) }),
      add: input => queueChange('add', { contentId: input.contentId, ...normalizePlaybackQuality(input) }),
      remove: queueItemId => queueEdit({ kind: 'remove', queueItemId }, 'remove', { queueItemId }),
      jump,
      reorder: input => queueEdit({ kind: 'reorder', from: input?.from, to: input?.to, items: input?.items }, 'reorder', input),
      clear: () => queueEdit({ kind: 'clear' }, 'clear'),
    },
    config: {
      setShuffle: value => setConfigIntent('shuffle', value),
      setRepeat: value => setConfigIntent('repeat', value),
      setShader: value => send('config', { setting: 'shader', value }),
      setVolume,
    },
    // Quality, like a screen's: an intent (CONTROL_SPECS.quality) sent through
    // Ser, and a reopened sheet starts from the asked quality (`asked()`).
    quality: {
      setOverrides: (request) => {
        const change = normalizePlaybackQualityChange(request);
        if (!intentStore) return send('session', { action: 'set-quality', ...change });
        return intentStore.open(deviceId, 'quality', {
          ...CONTROL_SPECS.quality, value: change.quality,
          send: () => serialize(deviceId, 'quality', () => acked(send('session', { action: 'set-quality', ...change }))),
        });
      },
      asked: () => intentStore?.valueOr(deviceId, 'quality', null) ?? null,
    },
    lifecycle: { reset() {}, adoptSnapshot() {} },
    portability: { snapshotForHandoff: () => null, receiveClaim() {} },
    get capabilities() {
      const item = snapshot()?.currentItem;
      return { seekable: Number.isFinite(item?.duration) && item.duration > 0, live: item?.isLive === true, reason: null, acked: true,
        speed: { available: false, reason: 'Playback speed is not supported remotely' } };
    },
    destroy: () => { stopTicker(); detachFleet(); detachIntents(); },
  };
}

export default createBrowserSessionController;
