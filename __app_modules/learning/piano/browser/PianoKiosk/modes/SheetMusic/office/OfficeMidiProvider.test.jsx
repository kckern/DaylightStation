import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, act } from '@testing-library/react';
import { useContext, useEffect } from 'react';
import PianoMidiContext from '../../../PianoMidiContext.jsx';
import OfficeMidiProvider, { visibleNotes, musicClaim, createEdgeGate, EDGE_GRACE_MS } from './OfficeMidiProvider.jsx';
import useEdgeHold from './useEdgeHold.js';

const held = (...notes) => new Map(notes.map((note) => [note, { velocity: 80, timestamp: 1 }]));
const EDGES = [28, 103]; // the office board's lowest and highest keys (E1, G7)

describe('musicClaim (which keys are not music right now)', () => {
  it("the hold's own notes are not observed by the run", () => {
    const claim = musicClaim({ menuOpen: false, edges: EDGES, held: held(28, 60, 103) });
    expect([...visibleNotes(held(28, 60, 103), claim, new Set()).keys()]).toEqual([60]);
  });

  it('an edge key pressed alone is music: a score note on E1 or G7 is playable', () => {
    for (const edge of EDGES) {
      const live = held(edge, 40);
      const claim = musicClaim({ menuOpen: false, edges: EDGES, held: live });
      expect(claim.has(edge)).toBe(false);
      expect([...visibleNotes(live, claim, new Set()).keys()]).toEqual([edge, 40]);
    }
  });

  it('one edge still down after the hold lets go stays out of the music until it comes up', () => {
    const sticky = new Set();
    const both = held(28, 103);
    expect(visibleNotes(both, musicClaim({ menuOpen: false, edges: EDGES, held: both }), sticky).size).toBe(0);
    const lowOnly = held(28);
    expect(visibleNotes(lowOnly, musicClaim({ menuOpen: false, edges: EDGES, held: lowOnly }), sticky).size).toBe(0);
    visibleNotes(held(), musicClaim({ menuOpen: false, edges: EDGES, held: held() }), sticky);
    expect([...visibleNotes(lowOnly, musicClaim({ menuOpen: false, edges: EDGES, held: lowOnly }), sticky).keys()]).toEqual([28]);
  });

  it('with the menu shut, C2 to G2 are music: a take started on F2 starts the take', () => {
    const claim = musicClaim({ menuOpen: false, edges: EDGES });
    for (const note of [36, 38, 40, 41, 43]) expect(claim.has(note)).toBe(false);
    expect([...visibleNotes(held(41), claim, new Set()).keys()]).toEqual([41]);
  });

  it('with the menu open every key is navigation, and a key still down when it closes stays out of the music', () => {
    const sticky = new Set();
    expect(visibleNotes(held(41, 60), musicClaim({ menuOpen: true, edges: EDGES }), sticky).size).toBe(0);
    expect([...visibleNotes(held(41, 60, 64), musicClaim({ menuOpen: false, edges: EDGES }), sticky).keys()]).toEqual([64]);
  });
});

describe('visibleNotes (what Learn hears while the strip holds its keys)', () => {
  it('passes every note through when nothing is claimed', () => {
    const live = held(36, 60);
    expect(visibleNotes(live, null, new Set())).toBe(live);
  });

  it('hides claimed keys from the music', () => {
    expect([...visibleNotes(held(36, 60), new Set([36]), new Set()).keys()]).toEqual([60]);
  });

  it('keeps a key struck while claimed hidden until it comes up, even after the claim ends', () => {
    const sticky = new Set();
    visibleNotes(held(36), new Set([36]), sticky);
    // The take starts (claim released) with the finger still down: not a fresh note.
    expect([...visibleNotes(held(36, 60), null, sticky).keys()]).toEqual([60]);
    // Released and struck again: now it is music.
    visibleNotes(held(60), null, sticky);
    expect([...visibleNotes(held(36, 60), null, sticky).keys()]).toEqual([36, 60]);
  });
});

/**
 * Renders the provider with a hand-driven note stream, beside the real edge-hold hook.
 * Returns what a Learn consumer hears (events, and the held notes it last saw).
 */
function mount({ menuOpen = false } = {}) {
  const listeners = new Set();
  const subscribe = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
  const heard = [];
  const seen = { held: [] };
  const holds = { count: 0 };
  let live = held();
  function Consumer() {
    const midi = useContext(PianoMidiContext);
    useEffect(() => midi.subscribe((event) => heard.push(`${event.type}:${event.note}`)), [midi]);
    seen.held = [...midi.notes.getSnapshot().activeNotes.keys()];
    return null;
  }
  function Host({ open, notes }) {
    useEdgeHold({ activeNotes: notes, low: EDGES[0], high: EDGES[1], onHold: () => { holds.count += 1; } });
    return (
      <OfficeMidiProvider activeNotes={notes} subscribe={subscribe} edges={EDGES}
        claimed={musicClaim({ menuOpen: open, edges: EDGES, held: notes })}>
        <Consumer />
      </OfficeMidiProvider>
    );
  }
  const view = render(<Host open={menuOpen} notes={live} />);
  const send = (type, note) => act(() => {
    if (type === 'note_on') live = new Map([...live, [note, { velocity: 80, timestamp: 1 }]]);
    else { live = new Map(live); live.delete(note); }
    for (const fn of [...listeners]) fn({ type, note, velocity: type === 'note_on' ? 80 : 0, time: Date.now() });
    view.rerender(<Host open={menuOpen} notes={live} />);
  });
  const wait = (ms) => act(() => { vi.advanceTimersByTime(ms); });
  return { heard, seen, holds, send, wait };
}

describe('OfficeMidiProvider note events (what Learn grades)', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it(`E1 pressed alone reaches the music after the ${EDGE_GRACE_MS} ms grace, as an event and a held note`, () => {
    const { heard, seen, send, wait } = mount();
    send('note_on', 28);
    expect(heard).toEqual([]);
    expect(seen.held).toEqual([]);
    wait(EDGE_GRACE_MS);
    expect(heard).toEqual(['note_on:28']);
    expect(seen.held).toEqual([28]);
    send('note_off', 28);
    expect(heard).toEqual(['note_on:28', 'note_off:28']);
  });

  it('a key that is not an edge does not wait', () => {
    const { heard, seen, send } = mount();
    send('note_on', 40);
    expect(heard).toEqual(['note_on:40']);
    expect(seen.held).toEqual([40]);
  });

  it('E1 then G7 30 ms later: nothing reaches the music, and the menu hold still fires', () => {
    const { heard, seen, holds, send, wait } = mount();
    send('note_on', 28);
    wait(30);
    send('note_on', 103);
    wait(2000);
    expect(holds.count).toBe(1);
    expect(heard).toEqual([]);
    expect(seen.held).toEqual([]);
    send('note_off', 103);
    send('note_off', 28);
    expect(heard).toEqual([]);
  });

  it('E1 then G7 120 ms apart: still the gesture, nothing reaches the music', () => {
    const { heard, seen, send, wait } = mount();
    send('note_on', 28);
    wait(120);
    send('note_on', 103);
    wait(2000);
    expect(heard).toEqual([]);
    expect(seen.held).toEqual([]);
  });

  it('E1 then G7 200 ms later: E1 was music, G7 claims both and E1 is let go', () => {
    const { heard, seen, send, wait } = mount();
    send('note_on', 28);
    wait(200);
    send('note_on', 103);
    expect(heard).toEqual(['note_on:28', 'note_off:28']);
    expect(seen.held).toEqual([]);
    send('note_off', 28);
    send('note_off', 103);
    expect(heard).toEqual(['note_on:28', 'note_off:28']);
  });

  it('an edge struck while claimed and still held after the claim lifts does not arrive', () => {
    const { heard, seen, send, wait } = mount();
    send('note_on', 103);
    send('note_on', 28);
    send('note_off', 103); // the claim lifts, E1 still down
    wait(EDGE_GRACE_MS);
    expect(heard).toEqual([]);
    expect(seen.held).toEqual([]);
    send('note_off', 28);
    send('note_on', 28); // struck again: music
    wait(EDGE_GRACE_MS);
    expect(heard).toEqual(['note_on:28']);
  });

  it('with the menu open no key arrives, and a release of a key that never arrived is not passed on', () => {
    const { heard, send, wait } = mount({ menuOpen: true });
    send('note_on', 60);
    send('note_on', 28);
    wait(EDGE_GRACE_MS);
    send('note_off', 60);
    send('note_off', 28);
    expect(heard).toEqual([]);
  });
});

describe('createEdgeGate window and gesture log', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('the grace window is 150 ms', () => { expect(EDGE_GRACE_MS).toBe(150); });

  it('a lone E1 reaches the music after the window with its original press time', () => {
    const out = [];
    const gate = createEdgeGate({ edges: EDGES, sticky: new Set(), emit: (e) => out.push(e) });
    const pressedAt = Date.now();
    gate.handle({ type: 'note_on', note: 28, velocity: 80, time: pressedAt });
    vi.advanceTimersByTime(EDGE_GRACE_MS - 1);
    expect(out).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(out).toHaveLength(1);
    expect(out[0].time).toBe(pressedAt);
  });

  it('a completed gesture logs office-sheet-music.edge-gesture once with the absolute offset', () => {
    const calls = [];
    const gate = createEdgeGate({ edges: EDGES, sticky: new Set(), log: (event, data) => calls.push([event, data]) });
    gate.handle({ type: 'note_on', note: 103, velocity: 80 });
    vi.advanceTimersByTime(120);
    gate.handle({ type: 'note_on', note: 28, velocity: 80 });
    expect(calls).toEqual([['office-sheet-music.edge-gesture', { offsetMs: 120 }]]);
  });

  it('G7 then E1 200 ms apart (partner already delivered) logs exactly one gesture with offsetMs 200', () => {
    const calls = [];
    const gate = createEdgeGate({ edges: EDGES, sticky: new Set(), emit: () => {}, log: (e, d) => calls.push([e, d]) });
    gate.handle({ type: 'note_on', note: 103, velocity: 80 });
    vi.advanceTimersByTime(200);
    gate.handle({ type: 'note_on', note: 28, velocity: 80 });
    expect(calls).toEqual([['office-sheet-music.edge-gesture', { offsetMs: 200 }]]);
  });

  it('re-pressing one edge while the other is still held after a claimed gesture logs no second gesture', () => {
    const calls = [];
    const sticky = new Set();
    const gate = createEdgeGate({ edges: EDGES, sticky, log: (e, d) => calls.push([e, d]) });
    gate.handle({ type: 'note_on', note: 103, velocity: 80 });
    vi.advanceTimersByTime(40);
    gate.handle({ type: 'note_on', note: 28, velocity: 80 });
    gate.handle({ type: 'note_off', note: 28, velocity: 0 });
    // The provider's held-note map lifts a released key's claim (the gate itself never does),
    // so the re-press reaches the pair check with G7 still claimed.
    sticky.delete(28);
    vi.advanceTimersByTime(5000);
    gate.handle({ type: 'note_on', note: 28, velocity: 80 });
    expect(calls).toEqual([['office-sheet-music.edge-gesture', { offsetMs: 40 }]]);
  });

  it('a genuine new gesture after both edges are released and unclaimed logs a second line', () => {
    const calls = [];
    const sticky = new Set();
    const gate = createEdgeGate({ edges: EDGES, sticky, log: (e, d) => calls.push([e, d]) });
    gate.handle({ type: 'note_on', note: 103, velocity: 80 });
    vi.advanceTimersByTime(40);
    gate.handle({ type: 'note_on', note: 28, velocity: 80 });
    gate.handle({ type: 'note_off', note: 28, velocity: 0 });
    gate.handle({ type: 'note_off', note: 103, velocity: 0 });
    sticky.delete(28); sticky.delete(103);
    vi.advanceTimersByTime(5000);
    gate.handle({ type: 'note_on', note: 28, velocity: 80 });
    vi.advanceTimersByTime(90);
    gate.handle({ type: 'note_on', note: 103, velocity: 80 });
    expect(calls).toEqual([
      ['office-sheet-music.edge-gesture', { offsetMs: 40 }],
      ['office-sheet-music.edge-gesture', { offsetMs: 90 }],
    ]);
  });

  it('a lone edge key logs no gesture', () => {
    const calls = [];
    const gate = createEdgeGate({ edges: EDGES, sticky: new Set(), log: (e, d) => calls.push([e, d]) });
    gate.handle({ type: 'note_on', note: 28, velocity: 80 });
    vi.advanceTimersByTime(EDGE_GRACE_MS + 10);
    expect(calls).toEqual([]);
  });
});

describe('createEdgeGate housekeeping', () => {
  it('seeds held edges at creation, so a second edge then is the gesture', () => {
    const out = [];
    const gate = createEdgeGate({ edges: EDGES, sticky: new Set(), held: held(28), emit: (e) => out.push(e) });
    gate.handle({ type: 'note_on', note: 103, velocity: 80 });
    expect(out).toEqual([]);
  });

  it('settle forgets edges the held map no longer has, so a lost note-off cannot wedge the gate', () => {
    vi.useFakeTimers();
    const out = [];
    const sticky = new Set();
    const gate = createEdgeGate({ edges: EDGES, sticky, emit: (e) => out.push(e.note) });
    gate.handle({ type: 'note_on', note: 28, velocity: 80 });
    vi.advanceTimersByTime(1000); // E1 is music; its note-off is lost
    gate.settle(held());
    gate.handle({ type: 'note_on', note: 103, velocity: 80 });
    vi.advanceTimersByTime(EDGE_GRACE_MS);
    expect(out).toEqual([28, 103]);
    vi.useRealTimers();
  });
});
