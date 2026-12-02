// peek/intentControls.js
// One place for what each screen control is to the intent store
// (peek/intent.js): where a report keeps its value (`read`), when that value
// is the one asked for (`matches`, the control's tolerance) and the words for
// its gap (`words`, naming the screen: "Office is still paused").
//
//   store.open(deviceId, control, { ...CONTROL_SPECS[control], value, send })
//
// Plus Ser (`serialize`): per screen and control, one send in flight; of the
// presses made meanwhile only the newest is sent once it settles, and one
// older than INTENT_SER_DROP_MS is dropped (the intent then reads "Too slow to
// send; try again"). Used for play/pause, volume and toggles.
//
// Wired so far: playState, stop, music (the music behind a slideshow, its
// play/pause), volume. Later controls add their entries here in the same shape.
import { INTENT_SER_DROP_MS, INTENT_SEND_DROPPED } from "./intent.js";

/** States a screen passes through on its way to playing. */
const PLAYING_STATES = new Set(['playing', 'buffering', 'loading', 'stalled']);
const STOPPED_STATES = new Set(['stopped', 'idle']);
/** Volume's tolerance (Tol): a report within this of the asked level meets it. */
export const VOLUME_TOLERANCE = 2;

/** A reported state as play/pause sees it: the in-between states count as playing. */
export function playStateOf(state) {
  return PLAYING_STATES.has(state) ? 'playing' : state;
}

/** Equal, with buffering / loading / stalled counting as playing. */
export function playStateMatches(actual, target) {
  return actual != null && playStateOf(actual) === target;
}

const playWords = (what = (screen) => screen) => ({
  pending: ({ value, screen }) => (value === 'paused' ? `Pausing ${what(screen)}…` : `Resuming ${what(screen)}…`),
  contradicted: ({ value, actual, screen }) => {
    const now = playStateOf(actual);
    if (value === 'playing') return now === 'paused' ? `${what(screen)} is still paused` : `${what(screen)} didn't resume`;
    return now === 'playing' ? `${what(screen)} is still playing` : `${what(screen)} didn't pause`;
  },
});

export const CONTROL_SPECS = Object.freeze({
  /** Play / pause: `'playing' | 'paused'`. */
  playState: Object.freeze({
    read: (snap) => snap?.state ?? undefined,
    matches: playStateMatches,
    words: Object.freeze(playWords()),
  }),
  /** Stop: `true`, met when nothing is current or the screen says stopped / idle. */
  stop: Object.freeze({
    read: (snap) => (snap ? (!snap.currentItem || STOPPED_STATES.has(snap.state)) : undefined),
    matches: (actual, target) => actual === target,
    words: Object.freeze({
      pending: ({ screen }) => `Stopping ${screen}…`,
      contradicted: ({ screen }) => `${screen} didn't stop`,
    }),
  }),
  /** Volume, 0–100: met within ±2 of the asked level (`snapshot.config.volume`). */
  volume: Object.freeze({
    read: (snap) => (Number.isFinite(snap?.config?.volume) ? snap.config.volume : undefined),
    matches: (actual, target) => Number.isFinite(actual) && Math.abs(actual - target) <= VOLUME_TOLERANCE,
    words: Object.freeze({
      pending: ({ value, screen }) => `Setting ${screen}'s volume to ${value}%…`,
      contradicted: ({ screen }) => `${screen}'s volume didn't change`,
    }),
  }),
  /** The music behind a slideshow, play / pause (`snapshot.controls.musicBehind.state`). */
  music: Object.freeze({
    read: (snap) => snap?.controls?.musicBehind?.state ?? undefined,
    matches: playStateMatches,
    words: Object.freeze(playWords((screen) => `the music on ${screen}`)),
  }),
});

function droppedError() {
  const error = new Error('intent-send-dropped');
  error.code = INTENT_SEND_DROPPED;
  return error;
}

/**
 * Ser. `serialize(deviceId, control, fn)` runs `fn` (the send) at once when
 * nothing is in flight for that screen and control, and returns its promise.
 * Otherwise the press waits; a newer press replaces it (the replaced one
 * resolves `{ ok: true, superseded: true }`, its intent already superseded).
 */
export function createSerializer({ nowFn = () => Date.now(), dropAfterMs = INTENT_SER_DROP_MS } = {}) {
  const lanes = new Map();

  function serialize(deviceId, control, fn) {
    const key = `${deviceId}\u0000${control}`;
    let lane = lanes.get(key);
    if (!lane) {
      lane = { busy: false, queued: null };
      lanes.set(key, lane);
    }
    const next = () => {
      const job = lane.queued;
      lane.queued = null;
      lane.busy = false;
      if (!job) return;
      if (nowFn() - job.at > dropAfterMs) { job.reject(droppedError()); return; }
      start(job.fn).then(job.resolve, job.reject);
    };
    const start = (send) => {
      lane.busy = true;
      let pending;
      try { pending = Promise.resolve(send()); } catch (error) { pending = Promise.reject(error); }
      pending.then(next, next);
      return pending;
    };
    if (!lane.busy) return start(fn);
    lane.queued?.resolve({ ok: true, superseded: true });
    return new Promise((resolve, reject) => { lane.queued = { fn, at: nowFn(), resolve, reject }; });
  }

  /**
   * Drop the press waiting in a lane (it resolves as superseded, never sent);
   * the one in flight is left to settle. A Stop calls this for play/pause, so
   * a Resume queued behind a Pause cannot go out after the Stop.
   */
  serialize.cancel = (deviceId, control) => {
    const lane = lanes.get(`${deviceId}\u0000${control}`);
    const job = lane?.queued;
    if (!job) return;
    lane.queued = null;
    job.resolve({ ok: true, superseded: true });
  };

  return serialize;
}

/** The shared Ser for callers without their own (one lane per screen and control; `serialize.cancel`). */
export const serialize = createSerializer();

export default CONTROL_SPECS;
