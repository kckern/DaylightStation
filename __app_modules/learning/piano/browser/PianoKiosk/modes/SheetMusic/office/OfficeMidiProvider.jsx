import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import PianoMidiContext from '../../../PianoMidiContext.jsx';
import getLogger from '../../../../../../../../frontend/src/lib/logging/Logger.js';

const NO_OP = () => {};
const NO_UNSUBSCRIBE = () => () => {};
const EMPTY = new Map();

/** Every key: the menu is open and the music is paused. */
const ALL_KEYS = Object.freeze({ size: Infinity, has: () => true });

const NOTHING = Object.freeze(new Set());

/** The board's two edge keys, when both are real and distinct; else null. */
function edgePair(edges) {
  const [low, high] = Array.isArray(edges) ? edges : [];
  return Number.isFinite(low) && Number.isFinite(high) && low !== high ? [low, high] : null;
}

/**
 * The keys that are not music right now, given the keys `held`.
 *
 * The board's two edge keys are music on their own: a score may well ask for
 * its lowest or highest note (E1 under a left-hand line on the 76-key board).
 * Held TOGETHER they are the menu gesture, so while both are down neither is
 * music. While the menu is open, no key is.
 */
// eslint-disable-next-line react-refresh/only-export-components -- pure rule is exported for its own tests
export function musicClaim({ menuOpen = false, edges = [], held = null } = {}) {
  if (menuOpen) return ALL_KEYS;
  const pair = edgePair(edges);
  const live = held instanceof Map ? held : EMPTY;
  return pair && live.has(pair[0]) && live.has(pair[1]) ? new Set(pair) : NOTHING;
}

/**
 * How long a lone edge key's note waits for the other edge before it is music.
 * Two hands landing on E1 and G7 for the menu are never quite together; inside
 * this window the pair is the gesture and neither key reaches a take, so the
 * hold cannot fail a check with a stray wrong note. Only the two edge keys wait.
 */
// eslint-disable-next-line react-refresh/only-export-components -- shared with the tests
export const EDGE_GRACE_MS = 150;

let _logger;
function defaultLog(event, data) {
  if (!_logger) _logger = getLogger().child({ component: 'office-sheet-music' });
  _logger.info(event, data);
}

/** Notes the gate heard within this long are never swept by `settle` (the held map lags the events). */
const SETTLE_GUARD_MS = 250;

/**
 * The note-event side of the claim, deciding each event once for every listener
 * and handing what is music to `emit` (now, or after the grace window).
 *
 * - An edge key's note-on waits `graceMs`. If the other edge's note-on comes
 *   inside it, both are the menu gesture: nothing is delivered. Otherwise it is
 *   delivered as it came (its own `time`), or at once if the key comes up first.
 * - An edge landing while the other edge is already music (past its grace) claims
 *   both; the delivered one is let go with a note-off (`synthetic: 'edge-hold'`).
 * - A claimed key goes into `sticky` and stays out of the music until released.
 * - A note-off reaches the music only for a key whose note-on did.
 * - While the menu is open no note-on is music.
 *
 * The gate keeps its own record of which edges are down, from the events (the
 * held-note map arrives a render later), seeded from the keys held at creation.
 * `isDelivered(note)` tells the held-note map whether an edge key is music yet;
 * `onChange` fires when that changes on a timer. `settle(held)` forgets keys the
 * held map no longer has, so a lost note-off cannot wedge the gate.
 */
// eslint-disable-next-line react-refresh/only-export-components -- pure rule is exported for its own tests
export function createEdgeGate({
  edges, sticky, menuOpen = () => false, emit = () => {}, onChange = () => {},
  held = null, graceMs = EDGE_GRACE_MS, now = () => Date.now(), log = defaultLog,
}) {
  const pair = edgePair(edges);
  const isEdge = (note) => !!pair && pair.includes(note);
  const down = new Map(); // edge note -> when it went down
  const delivered = new Map(); // note -> when its note-on was delivered
  const pending = new Map(); // edge note -> { event, timer }
  if (pair && held instanceof Map) for (const edge of pair) if (held.has(edge)) down.set(edge, 0);

  // One line per completed gesture: how far apart the two presses really were, so the window can be tuned.
  const logGesture = (note, other) => {
    const at = down.get(other);
    if (at && !sticky.has(other)) log('office-sheet-music.edge-gesture', { offsetMs: Math.abs(down.get(note) - at) });
  };
  const deliver = (event) => { delivered.set(event.note, now()); emit(event); };
  const flush = (note) => {
    const entry = pending.get(note);
    if (!entry) return;
    clearTimeout(entry.timer);
    pending.delete(note);
    if (!menuOpen() && !sticky.has(note)) deliver(entry.event);
  };

  function handle(event) {
    const note = event?.note;
    const on = event?.type === 'note_on' && !!event.velocity;
    const off = event?.type === 'note_off' || (event?.type === 'note_on' && !event.velocity);
    if (off) {
      if (isEdge(note)) down.delete(note);
      if (pending.has(note)) flush(note); // a tap shorter than the grace is still a note
      if (delivered.delete(note)) emit(event);
      return;
    }
    if (!on) return;
    if (!isEdge(note)) {
      if (menuOpen() || sticky.has(note)) return;
      deliver(event);
      return;
    }
    down.set(note, now());
    if (menuOpen() || sticky.has(note)) return;
    const other = pair[0] === note ? pair[1] : pair[0];
    if (pending.has(other)) {
      logGesture(note, other);
      clearTimeout(pending.get(other).timer);
      pending.delete(other);
      sticky.add(note); sticky.add(other);
      return;
    }
    if (down.has(other)) {
      logGesture(note, other);
      sticky.add(note); sticky.add(other);
      if (delivered.delete(other)) emit({ type: 'note_off', note: other, velocity: 0, time: now(), synthetic: 'edge-hold' });
      onChange();
      return;
    }
    const stamped = Number.isFinite(event.time) ? event : { ...event, time: now() };
    pending.set(note, { event: stamped, timer: setTimeout(() => { flush(note); onChange(); }, graceMs) });
  }

  return {
    handle,
    isDelivered: (note) => delivered.has(note),
    settle(heldNotes) {
      const live = heldNotes instanceof Map ? heldNotes : EMPTY;
      const cutoff = now() - SETTLE_GUARD_MS;
      for (const [note, at] of [...down]) if (!live.has(note) && at < cutoff) down.delete(note);
      for (const [note, at] of [...delivered]) if (!live.has(note) && at < cutoff) delivered.delete(note);
    },
    dispose() { for (const { timer } of pending.values()) clearTimeout(timer); pending.clear(); },
  };
}

/**
 * Which held notes Learn may see, given the keys claimed away from the music.
 *
 * A claimed key never reaches the music, and neither does a key that was struck
 * WHILE claimed and is still down: when the menu closes and gives the keys back,
 * a finger still resting on one must not arrive as a fresh note.
 * `sticky` is that set, carried between calls and pruned as keys come up.
 * `edgeMusic` (`{ edges, isDelivered }`, from the edge gate) holds an edge key
 * back until the note events have made it music: through its grace window, and
 * not at all when it turned out to be half of the menu gesture.
 */
// eslint-disable-next-line react-refresh/only-export-components -- pure rule is exported for its own tests
export function visibleNotes(activeNotes, claimed, sticky, edgeMusic = null) {
  const live = activeNotes instanceof Map ? activeNotes : EMPTY;
  for (const note of [...sticky]) if (!live.has(note)) sticky.delete(note);
  const waiting = edgeMusic ? edgeMusic.edges.filter((note) => live.has(note) && !edgeMusic.isDelivered(note)) : [];
  if (!claimed?.size && !sticky.size && !waiting.length) return live;
  const visible = new Map();
  for (const [note, value] of live) {
    if (claimed?.has(note)) { sticky.add(note); continue; }
    if (sticky.has(note) || waiting.includes(note)) continue;
    visible.set(note, value);
  }
  return visible;
}

/**
 * The kiosk MIDI contract (PianoMidiContext) over the office screen's own note
 * stream, so the tablet's Learn runs here unchanged.
 *
 * Notes come in over the WebSocket (`useMidiSubscription`): the held-note map,
 * the note-event tap and the pedal tap (`subscribeRaw`) are passed through; the
 * claimed keys (`musicClaim`: the two edge keys while both are held, or every key
 * while the menu is open) are taken out of the held notes, and the same rule is
 * applied to the note events (`createEdgeGate`, one shared subscription fanned
 * out to Learn's listeners; an edge key waits `EDGE_GRACE_MS` for the other). The office piano has no note
 * OUTPUT, so every send is a no-op and `outputConnected` is false — which is
 * what hides Listen.
 */
export default function OfficeMidiProvider({ activeNotes, subscribe, subscribeRaw, claimed = null, edges = null, children }) {
  const stickyRef = useRef(new Set());
  const claimedRef = useRef(claimed);
  claimedRef.current = claimed;
  const edgeKey = edgePair(edges)?.join(',') ?? '';
  const activeRef = useRef(activeNotes);
  activeRef.current = activeNotes;
  const [, setGateTick] = useState(0);
  const listenersRef = useRef(new Set());
  // One gate per note source: every event is decided once and fanned out to Learn's listeners.
  const gate = useMemo(() => (typeof subscribe === 'function' ? createEdgeGate({
    edges: edgeKey ? edgeKey.split(',').map(Number) : null,
    sticky: stickyRef.current,
    menuOpen: () => claimedRef.current === ALL_KEYS,
    held: activeRef.current,
    emit: (event) => { for (const listener of [...listenersRef.current]) listener(event); },
    onChange: () => setGateTick((tick) => tick + 1),
  }) : null), [subscribe, edgeKey]);
  useEffect(() => {
    if (!gate) return undefined;
    const unsubscribe = subscribe(gate.handle);
    return () => { unsubscribe?.(); gate.dispose(); };
  }, [subscribe, gate]);
  useEffect(() => { gate?.settle(activeNotes); }, [gate, activeNotes]);
  const edgeMusic = useMemo(() => (gate && edgeKey
    ? { edges: edgeKey.split(',').map(Number), isDelivered: gate.isDelivered } : null), [gate, edgeKey]);
  // Recomputed every render (the gate's verdicts change on its own timers), kept by identity while unchanged.
  const visibleNow = visibleNotes(activeNotes, claimed, stickyRef.current, edgeMusic);
  const visibleKey = [...visibleNow.keys()].join(',');
  const lastVisibleRef = useRef({ key: null, map: null, source: null });
  if (lastVisibleRef.current.key !== visibleKey || lastVisibleRef.current.source !== activeNotes) {
    lastVisibleRef.current = { key: visibleKey, map: visibleNow, source: activeNotes };
  }
  const notesVisible = lastVisibleRef.current.map;
  const snapshot = useMemo(() => ({
    activeNotes: notesVisible, noteHistory: [], sustainPedal: false, isPlaying: notesVisible.size > 0,
  }), [notesVisible]);
  // The provider re-renders with each new snapshot, which is how consumers of
  // `usePianoMidiNotes` see it; there is no separate store to subscribe to.
  const notes = useMemo(() => ({ getSnapshot: () => snapshot, subscribe: NO_UNSUBSCRIBE }), [snapshot]);
  const filteredSubscribe = useCallback((fn) => {
    if (!gate) return () => {};
    listenersRef.current.add(fn);
    return () => { listenersRef.current.delete(fn); };
  }, [gate]);
  // A pedal arms a take too: while the menu is open it is not music either.
  const filteredRaw = useCallback((fn) => {
    if (typeof subscribeRaw !== 'function') return () => {};
    return subscribeRaw((event) => { if (claimedRef.current !== ALL_KEYS) fn(event); });
  }, [subscribeRaw]);
  const value = useMemo(() => ({
    connected: true,
    status: 'connected',
    notes,
    subscribe: filteredSubscribe,
    subscribeRaw: filteredRaw,
    outputConnected: false,
    midiHealth: { in: 'bridge', out: 'down', healthy: false },
    sendNoteAt: NO_OP, sendNoteOffAt: NO_OP, sendPanic: NO_OP, releaseNote: NO_OP,
    sendNote: NO_OP, sendVoice: NO_OP, sendControlChange: NO_OP, sendLocalControl: NO_OP, sendSysex: NO_OP,
  }), [notes, filteredSubscribe, filteredRaw]);
  return <PianoMidiContext.Provider value={value}>{children}</PianoMidiContext.Provider>;
}
