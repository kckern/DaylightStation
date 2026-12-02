import { describe, it, expect } from 'vitest';
import { render, act } from '@testing-library/react';
import { useContext, useEffect } from 'react';
import PianoMidiContext from '../../../PianoMidiContext.jsx';
import OfficeMidiProvider, { visibleNotes, musicClaim } from './OfficeMidiProvider.jsx';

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

/** Renders the provider with a hand-driven note stream; returns what a Learn consumer hears. */
function mount({ menuOpen = false } = {}) {
  const listeners = new Set();
  const subscribe = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
  const heard = [];
  let live = held();
  function Consumer() {
    const midi = useContext(PianoMidiContext);
    useEffect(() => midi.subscribe((event) => heard.push(`${event.type}:${event.note}`)), [midi]);
    return null;
  }
  const tree = (open) => (
    <OfficeMidiProvider activeNotes={live} subscribe={subscribe} edges={EDGES}
      claimed={musicClaim({ menuOpen: open, edges: EDGES, held: live })}>
      <Consumer />
    </OfficeMidiProvider>
  );
  const view = render(tree(menuOpen));
  const send = (type, note, open = menuOpen) => act(() => {
    if (type === 'note_on') live = new Map([...live, [note, { velocity: 80, timestamp: 1 }]]);
    else { live = new Map(live); live.delete(note); }
    for (const fn of [...listeners]) fn({ type, note, velocity: type === 'note_on' ? 80 : 0 });
    view.rerender(tree(open));
  });
  return { heard, send };
}

describe('OfficeMidiProvider note events (what Learn grades)', () => {
  it('E1 pressed alone with the menu shut arrives as a note', () => {
    const { heard, send } = mount();
    send('note_on', 28);
    send('note_off', 28);
    expect(heard).toEqual(['note_on:28', 'note_off:28']);
  });

  it('E1 + G7 together: the second edge never arrives, and the first is released at once', () => {
    const { heard, send } = mount();
    send('note_on', 28);
    send('note_on', 103);
    send('note_on', 60);
    send('note_off', 103);
    send('note_off', 28);
    expect(heard).toEqual(['note_on:28', 'note_off:28', 'note_on:60']);
  });

  it('an edge struck while claimed and still held after the claim lifts does not arrive', () => {
    const { heard, send } = mount();
    send('note_on', 103);
    send('note_on', 28);
    send('note_off', 103); // the claim lifts, E1 still down
    send('note_off', 28);
    send('note_on', 28); // struck again: music
    expect(heard).toEqual(['note_on:103', 'note_off:103', 'note_on:28']);
  });

  it('with the menu open no key arrives', () => {
    const { heard, send } = mount({ menuOpen: true });
    send('note_on', 60);
    send('note_on', 28);
    expect(heard).toEqual([]);
  });
});
