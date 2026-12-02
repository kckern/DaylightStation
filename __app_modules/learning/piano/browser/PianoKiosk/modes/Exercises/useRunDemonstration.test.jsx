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
    // Held back while the child holds F4 (never under the key), released right after the child's key comes up.
    expect(midi.sendNoteOffAt.mock.calls.map(([note]) => note)).not.toContain(65);
    act(() => view.result.current.releaseKept([60]));
    expect(midi.sendNoteOffAt.mock.calls.map(([note]) => note)).not.toContain(65);
    const releasedAt = performance.now();
    act(() => view.result.current.releaseKept([65]));
    expect(midi.sendNoteOffAt.mock.calls.at(-1)).toEqual([65, expect.any(Number)]);
    expect(midi.sendNoteOffAt.mock.calls.at(-1)[1]).toBeGreaterThanOrEqual(releasedAt);
    act(() => view.result.current.releaseKept([65]));
    expect(midi.sendNoteOffAt.mock.calls.filter(([note]) => note === 65)).toHaveLength(1);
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

  it('the child\'s opening key while the opening chord is still due: that pitch is released when the key comes up, or on leaving', () => {
    const view = mount();
    act(() => { vi.advanceTimersByTime(100); }); // C4+E4 handed over (due at DEMO_LEAD_MS), not yet sounding
    expect(midi.sendNoteAt.mock.calls.map(([note]) => note).sort()).toEqual([60, 64]);
    act(() => view.result.current.releaseForKey([60]));
    view.rerender({ active: false });
    const offs = () => midi.sendNoteOffAt.mock.calls;
    expect(offs().map(([note]) => note)).toEqual([64]);
    // E4's off comes after its own note-on, never before it.
    expect(offs()[0][1]).toBeGreaterThan(midi.sendNoteAt.mock.calls.find(([note]) => note === 64)[2]);
    view.unmount();
    expect(offs().map(([note]) => note)).toEqual([64, 60]);
    expect(offs()[1][1]).toBeGreaterThan(midi.sendNoteAt.mock.calls.find(([note]) => note === 60)[2]);
    expect(midi.sendPanic).not.toHaveBeenCalled();
  });

  it('two overlapping demonstration notes on one pitch are both released', () => {
    const overlap = { tempoMap: [{ onsetQuarter: 0, bpm: 60 }],
      events: [{ onsetQuarter: 0, durationQuarters: 4, notes: [{ midi: 60, durationQuarters: 4 }] }, { onsetQuarter: 1, durationQuarters: 1, notes: [{ midi: 60, durationQuarters: 1 }] }] };
    const view = renderHook(() => useRunDemonstration({ expectation: overlap, active: true, playing: true }));
    act(() => { vi.advanceTimersByTime(DEMO_LEAD_MS + 1100); });
    const ons = midi.sendNoteAt.mock.calls.filter(([note]) => note === 60).length;
    const offsBefore = midi.sendNoteOffAt.mock.calls.filter(([note]) => note === 60).length;
    expect(ons - offsBefore).toBe(2);
    act(() => view.result.current.releaseForKey([]));
    expect(midi.sendNoteOffAt.mock.calls.filter(([note]) => note === 60).length - offsBefore).toBe(2);
  });

  it('Stop (deactivation without a key) still sends the panic', () => {
    const view = mount();
    act(() => { vi.advanceTimersByTime(DEMO_LEAD_MS + 500); });
    view.rerender({ active: false });
    expect(midi.sendPanic).toHaveBeenCalled();
  });
});
