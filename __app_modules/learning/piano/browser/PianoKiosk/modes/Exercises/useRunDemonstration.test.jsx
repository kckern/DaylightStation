import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import useRunDemonstration, { DEMO_LEAD_MS } from './useRunDemonstration.js';

// The piano plays its own sound: a key that ends the coach's Listen must not send an all-notes-off over the
// note the child just struck (LISTEN FIRST, 2026-12-02). Stop, the end and unmount keep the panic.
const midi = vi.hoisted(() => ({ sendNoteAt: vi.fn(), sendNoteOffAt: vi.fn(), sendPanic: vi.fn() }));
vi.mock('../../PianoMidiContext.jsx', () => ({ usePianoMidi: () => midi }));

// Four two-note chords at 60 bpm, one a second: C4+E4, D4+F4, E4+G4, C4+C5.
const expectation = { tempoMap: [{ onsetQuarter: 0, bpm: 60 }],
  events: [[60, 64], [62, 65], [64, 67], [60, 72]].map((chord, index) => ({ onsetQuarter: index, durationQuarters: 1,
    notes: chord.map((note) => ({ midi: note, durationQuarters: 1 })) })) };

describe('useRunDemonstration: a key ends it without a panic', () => {
  beforeEach(() => { vi.useFakeTimers(); for (const fn of Object.values(midi)) fn.mockClear(); });
  afterEach(() => vi.useRealTimers());
  const mount = () => renderHook(({ active }) => useRunDemonstration({ expectation, active, playing: true }), { initialProps: { active: true } });

  it('releases only the demonstration\'s sounding notes, never a panic, never the child\'s key', () => {
    const view = mount();
    act(() => { vi.advanceTimersByTime(DEMO_LEAD_MS + 1300); }); // the first chord released; D4+F4 sounding
    const sentOn = midi.sendNoteAt.mock.calls.map(([note]) => note);
    const offs = midi.sendNoteOffAt.mock.calls.map(([note]) => note);
    const holding = sentOn.filter((note, index) => sentOn.slice(0, index + 1).filter((n) => n === note).length > offs.filter((n) => n === note).length);
    expect(holding.sort()).toEqual([62, 65]);
    midi.sendNoteOffAt.mockClear();
    // The child's key is F4 (65): the demonstration's F4 is not released over it; its D4 is.
    act(() => view.result.current.releaseForKey([65]));
    view.rerender({ active: false });
    const released = midi.sendNoteOffAt.mock.calls.map(([note]) => note);
    expect(released).toEqual([62]);
    act(() => { vi.advanceTimersByTime(2000); });
    expect(midi.sendPanic).not.toHaveBeenCalled();
    // Nothing more is scheduled once it was ended.
    const onsBefore = midi.sendNoteAt.mock.calls.length;
    act(() => { vi.advanceTimersByTime(3000); });
    expect(midi.sendNoteAt.mock.calls.length).toBe(onsBefore);
  });

  it('a note-off for a note still due is sent after its own note-on', () => {
    const view = mount();
    act(() => { vi.advanceTimersByTime(DEMO_LEAD_MS + 900); }); // the next note-on is handed over ahead of time
    const lastOn = midi.sendNoteAt.mock.calls.at(-1);
    const offsBefore = midi.sendNoteOffAt.mock.calls.length;
    act(() => view.result.current.releaseForKey([]));
    const offFor = midi.sendNoteOffAt.mock.calls.slice(offsBefore).find(([note]) => note === lastOn[0]);
    expect(offFor).toBeTruthy();
    expect(offFor[1]).toBeGreaterThan(lastOn[2]);
  });

  it('Stop (deactivation without a key) still sends the panic', () => {
    const view = mount();
    act(() => { vi.advanceTimersByTime(DEMO_LEAD_MS + 500); });
    view.rerender({ active: false });
    expect(midi.sendPanic).toHaveBeenCalled();
  });
});
