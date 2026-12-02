import { useCallback, useEffect, useMemo, useRef } from 'react';
import PianoMidiContext from '../../../PianoMidiContext.jsx';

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
 * The note-event side of the claim, deciding each event once for every listener.
 *
 * It keeps its own record of which edge keys are down, from the events
 * themselves, so the second edge of a hold is caught on its own note-on (the
 * held-note map, and the claim built from it, arrive a render later). When the
 * second edge lands, both go into `sticky` (out of the music until released),
 * and a first edge that already reached the music as a note is let go there
 * with a note-off, so nothing is left sounding in a take.
 * Returns the events to deliver for one incoming event.
 */
// eslint-disable-next-line react-refresh/only-export-components -- pure rule is exported for its own tests
export function createEdgeGate({ edges, sticky, menuOpen = () => false }) {
  const pair = edgePair(edges);
  const down = new Set();
  const delivered = new Set();
  return function gate(event) {
    const note = event?.note;
    const isEdge = !!pair && pair.includes(note);
    const on = event?.type === 'note_on' && !!event.velocity;
    const off = event?.type === 'note_off' || (event?.type === 'note_on' && !event.velocity);
    if (isEdge && on) down.add(note);
    if (isEdge && off) down.delete(note);
    if (menuOpen()) return [];
    if (isEdge && on && down.has(pair[0]) && down.has(pair[1])) {
      const out = [];
      for (const edge of pair) {
        sticky.add(edge);
        if (delivered.delete(edge)) out.push({ type: 'note_off', note: edge, velocity: 0, synthetic: 'edge-hold' });
      }
      return out;
    }
    if (sticky.has(note)) return [];
    if (isEdge && on) delivered.add(note);
    if (isEdge && off) delivered.delete(note);
    return [event];
  };
}

/**
 * Which held notes Learn may see, given the keys claimed away from the music.
 *
 * A claimed key never reaches the music, and neither does a key that was struck
 * WHILE claimed and is still down: when the menu closes and gives the keys back,
 * a finger still resting on one must not arrive as a fresh note.
 * `sticky` is that set, carried between calls and pruned as keys come up.
 */
// eslint-disable-next-line react-refresh/only-export-components -- pure rule is exported for its own tests
export function visibleNotes(activeNotes, claimed, sticky) {
  const live = activeNotes instanceof Map ? activeNotes : EMPTY;
  for (const note of [...sticky]) if (!live.has(note)) sticky.delete(note);
  if (!claimed?.size && !sticky.size) return live;
  const visible = new Map();
  for (const [note, value] of live) {
    if (claimed?.has(note)) { sticky.add(note); continue; }
    if (sticky.has(note)) continue;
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
 * out to Learn's listeners). The office piano has no note
 * OUTPUT, so every send is a no-op and `outputConnected` is false — which is
 * what hides Listen.
 */
export default function OfficeMidiProvider({ activeNotes, subscribe, subscribeRaw, claimed = null, edges = null, children }) {
  const stickyRef = useRef(new Set());
  const claimedRef = useRef(claimed);
  claimedRef.current = claimed;
  const edgeKey = edgePair(edges)?.join(',') ?? '';
  const notesVisible = useMemo(() => visibleNotes(activeNotes, claimed, stickyRef.current), [activeNotes, claimed]);
  const snapshot = useMemo(() => ({
    activeNotes: notesVisible, noteHistory: [], sustainPedal: false, isPlaying: notesVisible.size > 0,
  }), [notesVisible]);
  // The provider re-renders with each new snapshot, which is how consumers of
  // `usePianoMidiNotes` see it; there is no separate store to subscribe to.
  const notes = useMemo(() => ({ getSnapshot: () => snapshot, subscribe: NO_UNSUBSCRIBE }), [snapshot]);
  // One subscription upstream while anyone listens, so each event is decided once. The gate
  // outlives it: Learn re-subscribes whenever this context value changes, which is every render.
  const gate = useMemo(() => createEdgeGate({
    edges: edgeKey ? edgeKey.split(',').map(Number) : null,
    sticky: stickyRef.current,
    menuOpen: () => claimedRef.current === ALL_KEYS,
  }), [edgeKey]);
  const listenersRef = useRef(new Set());
  const upstreamRef = useRef(null);
  useEffect(() => () => { upstreamRef.current?.(); upstreamRef.current = null; }, [subscribe, gate]);
  const filteredSubscribe = useCallback((fn) => {
    if (typeof subscribe !== 'function') return () => {};
    const listeners = listenersRef.current;
    listeners.add(fn);
    if (!upstreamRef.current) {
      upstreamRef.current = subscribe((event) => {
        for (const out of gate(event)) for (const listener of [...listeners]) listener(out);
      });
    }
    return () => {
      listeners.delete(fn);
      if (!listeners.size && upstreamRef.current) { upstreamRef.current(); upstreamRef.current = null; }
    };
  }, [subscribe, gate]);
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
