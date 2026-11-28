import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createClickScheduler, epochToContextMap } from './clickScheduler.js';
import { scheduleBlipAt } from './click.js';

function fakeCtx() { return { currentTime: 0, state: 'running', resume: vi.fn() }; }

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('createClickScheduler', () => {
  it('forwards gain to scheduled beats and keeps omitted gain at the legacy default', () => {
    const ac = fakeCtx();
    const beats = [];
    const s = createClickScheduler({ getCtx: () => ac, scheduleBlip: (_a, t, options) => beats.push({ t, ...options }) });
    s.setGain(0.36);
    s.start(120);
    expect(beats).toEqual([{ t: 0.08, accent: false, gain: 0.36 }]);
    s.setGain(undefined);
    ac.currentTime = 0.4; vi.advanceTimersByTime(100);
    expect(beats[1]).toEqual({ t: 0.58, accent: false, gain: 0.18 });
    s.stop();
  });

  it('changes later anchored clicks without restarting or resetting beat and accent phase', () => {
    const ac = fakeCtx();
    const beats = [];
    const s = createClickScheduler({ getCtx: () => ac, now: () => 1_000_000,
      scheduleBlip: (_a, t, options) => beats.push({ t: +t.toFixed(2), ...options }) });
    const start = vi.spyOn(s, 'start');
    s.setGain(0.08);
    s.start(120, { anchorEpochMs: 1_000_100, beatsPerBar: 3, firstBeatIndex: 2 });
    s.setGain(0.6);
    expect(start).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(1);
    ac.currentTime = 0.4; vi.advanceTimersByTime(100);
    ac.currentTime = 0.9; vi.advanceTimersByTime(100);
    expect(beats).toEqual([
      { t: 0.1, accent: false, gain: 0.08 },
      { t: 0.6, accent: true, gain: 0.6 },
      { t: 1.1, accent: false, gain: 0.6 },
    ]);
    s.stop();
  });

  it('applies gain to the audio envelope with a proportional accent and unchanged legacy defaults', () => {
    const values = [];
    const oscillator = { frequency: {}, connect: (node) => node, start() {}, stop() {} };
    const ac = { createOscillator: () => oscillator, createGain: () => ({
      gain: { setValueAtTime: (value, time) => values.push({ value, time }), exponentialRampToValueAtTime() {} }, connect() {},
    }) };
    scheduleBlipAt(ac, 1, { gain: 0.36 });
    scheduleBlipAt(ac, 2, { gain: 0.36, accent: true });
    scheduleBlipAt(ac, 3);
    scheduleBlipAt(ac, 4, { accent: true });
    expect(values).toEqual([
      { value: 0.36, time: 1 }, { value: 0.5, time: 2 },
      { value: 0.18, time: 3 }, { value: 0.25, time: 4 },
    ]);
  });

  it('schedules every beat inside the lookahead window on the AUDIO clock', () => {
    const ac = fakeCtx();
    const blips = [];
    const s = createClickScheduler({ getCtx: () => ac, scheduleBlip: (_ac, t) => blips.push(t), lookaheadS: 0.3, tickMs: 100 });
    s.start(120); // period 0.5s; first beat ~ +0.08
    expect(blips.map((t) => +t.toFixed(2))).toEqual([0.08]);
    ac.currentTime = 0.4; vi.advanceTimersByTime(100);
    expect(blips.map((t) => +t.toFixed(2))).toEqual([0.08, 0.58]);
    s.stop();
  });

  it('never schedules the same beat twice even when ticks overlap windows', () => {
    const ac = fakeCtx();
    const blips = [];
    const s = createClickScheduler({ getCtx: () => ac, scheduleBlip: (_a, t) => blips.push(t), lookaheadS: 0.3, tickMs: 100 });
    s.start(120);
    vi.advanceTimersByTime(100); // audio clock hasn't moved — window unchanged
    expect(blips.length).toBe(1);
    s.stop();
  });

  it('uses the supplied phase and accents beat one of each measure', () => {
    const ac = fakeCtx();
    const beats = [];
    const s = createClickScheduler({
      getCtx: () => ac,
      scheduleBlip: (_a, t, options) => beats.push({ t, ...options }),
      lookaheadS: 2,
      tickMs: 100,
    });
    s.start(120, { firstBeatDelayS: 0.25, beatsPerBar: 3, firstBeatIndex: 2 });
    expect(beats.map(({ t, accent }) => ({ t, accent }))).toEqual([
      { t: 0.25, accent: false },
      { t: 0.75, accent: true },
      { t: 1.25, accent: false },
      { t: 1.75, accent: false },
    ]);
    s.stop();
  });

  it('setBpm changes spacing from the NEXT beat (keeps phase, no restart)', () => {
    const ac = fakeCtx();
    const blips = [];
    const s = createClickScheduler({ getCtx: () => ac, scheduleBlip: (_a, t) => blips.push(t), lookaheadS: 1.2, tickMs: 100 });
    s.start(60); // period 1s → beats 0.08, 1.08 within 1.2
    expect(blips.map((t) => +t.toFixed(2))).toEqual([0.08, 1.08]);
    s.setBpm(120); // period 0.5 from the next unscheduled beat
    ac.currentTime = 1.0; vi.advanceTimersByTime(100); // horizon 2.2 → 1.58, 2.08
    expect(blips.map((t) => +t.toFixed(2))).toEqual([0.08, 1.08, 1.58, 2.08]);
    s.stop();
  });

  it('guards non-positive bpm — start(<=0) schedules nothing and never loops', () => {
    // Without the `bpm > 0` guard, a negative bpm makes periodS < 0, so
    // `nextBeat += periodS` decreases forever and the while loop hangs the tab.
    // With the guard, start() returns early: no blips, no timer.
    for (const bad of [-120, 0]) {
      const ac = fakeCtx();
      const blips = [];
      const s = createClickScheduler({ getCtx: () => ac, scheduleBlip: (_a, t) => blips.push(t) });
      s.start(bad);
      expect(blips.length).toBe(0);
      ac.currentTime = 10; vi.advanceTimersByTime(1000); // no timer should be firing
      expect(blips.length).toBe(0);
      s.stop();
    }
  });

  it('stop halts future scheduling', () => {
    const ac = fakeCtx();
    const blips = [];
    const s = createClickScheduler({ getCtx: () => ac, scheduleBlip: (_a, t) => blips.push(t) });
    s.start(120);
    s.stop();
    ac.currentTime = 5; vi.advanceTimersByTime(1000);
    expect(blips.length).toBe(1);
  });

  it('stop also silences clicks already queued ahead (a retry never hears the old take\'s beat)', () => {
    const ac = fakeCtx();
    const queued = [];
    const s = createClickScheduler({
      getCtx: () => ac,
      lookaheadS: 1.2,
      scheduleBlip: (_a, t) => { const h = { t, cancelled: false, cancel() { h.cancelled = true; } }; queued.push(h); return h; },
    });
    s.start(120); // beats at 0.08, 0.58, 1.08 inside the 1.2 s lookahead
    expect(queued.length).toBe(3);
    ac.currentTime = 0.3; // the first click has sounded, two are still queued
    s.stop();
    expect(queued.map((h) => h.cancelled)).toEqual([false, true, true]);
  });

  describe('anchored grid (start(bpm, { anchorEpochMs, leadMs }))', () => {
    // Epoch 1_000_000 ms ↔ audio clock 10 s. performance.timeOrigin 999_000, so
    // performanceTime 1000 ms is epoch 1_000_000.
    const EPOCH = 1_000_000;

    it('lands beat n at anchor + n·period − lead on the audio clock (output timestamp)', () => {
      const ac = { ...fakeCtx(), currentTime: 10.05, getOutputTimestamp: () => ({ contextTime: 10, performanceTime: 1000 }) };
      const beats = [];
      const s = createClickScheduler({
        getCtx: () => ac, scheduleBlip: (_a, t) => beats.push(t), lookaheadS: 2, tickMs: 100,
        now: () => EPOCH + 60, timeOrigin: () => EPOCH - 1000,
      });
      const info = s.start(120, { anchorEpochMs: EPOCH + 500, leadMs: 200 });
      // beat 0 = epoch +300 → ctx 10.3; then 10.8, 11.3, 11.8 (< horizon 12.05)
      expect(beats.map((t) => +t.toFixed(3))).toEqual([10.3, 10.8, 11.3, 11.8]);
      expect(info).toMatchObject({ anchored: true, mapping: 'output-timestamp', skipped: 0, leadMs: 200 });
      s.stop();
    });

    it('falls back to currentTime paired with Date.now() when there is no output timestamp', () => {
      const ac = { ...fakeCtx(), currentTime: 5 };
      const beats = [];
      const s = createClickScheduler({ getCtx: () => ac, scheduleBlip: (_a, t) => beats.push(t), lookaheadS: 1, now: () => EPOCH });
      const info = s.start(60, { anchorEpochMs: EPOCH + 400, leadMs: 150 });
      expect(beats.map((t) => +t.toFixed(3))).toEqual([5.25]);
      expect(info.mapping).toBe('current-time');
      s.stop();
    });

    it('skips beats already in the past but keeps phase and the measure accent', () => {
      const ac = { ...fakeCtx(), currentTime: 20 };
      const beats = [];
      const s = createClickScheduler({
        getCtx: () => ac, scheduleBlip: (_a, t, o) => beats.push({ t: +t.toFixed(3), accent: o.accent }), lookaheadS: 1.3, now: () => EPOCH,
      });
      // Anchor 1.3 s ago at 120 bpm: beats 0,1,2 (−1.3, −0.8, −0.3 s) are past.
      const info = s.start(120, { anchorEpochMs: EPOCH - 1300, leadMs: 0, beatsPerBar: 4 });
      expect(info.skipped).toBe(3);
      expect(beats).toEqual([
        { t: 20.2, accent: false }, // n=3
        { t: 20.7, accent: true },  // n=4 → beat one of bar 2
        { t: 21.2, accent: false }, // n=5
      ]);
      s.stop();
    });

    it('notBeforeEpochMs: no beat before that instant, phase still from the anchor (Polish count-in)', () => {
      const ac = { ...fakeCtx(), currentTime: 5 };
      const beats = [];
      const s = createClickScheduler({ getCtx: () => ac, scheduleBlip: (_a, t) => beats.push(+t.toFixed(3)), lookaheadS: 3, now: () => EPOCH });
      // Anchor now, 120 bpm; the count-in owns the first 2 s, so the click starts at +2 s (beat 4).
      const info = s.start(120, { anchorEpochMs: EPOCH, leadMs: 0, notBeforeEpochMs: EPOCH + 2000 });
      expect(info.skipped).toBe(4);
      expect(beats).toEqual([7, 7.5]);
      s.stop();
    });

    it('setBpm still retunes an anchored grid from the next beat', () => {
      const ac = { ...fakeCtx(), currentTime: 0 };
      const beats = [];
      const s = createClickScheduler({ getCtx: () => ac, scheduleBlip: (_a, t) => beats.push(+t.toFixed(3)), lookaheadS: 1.2, now: () => EPOCH });
      s.start(60, { anchorEpochMs: EPOCH + 100 });
      expect(beats).toEqual([0.1, 1.1]);
      s.setBpm(120);
      ac.currentTime = 1.0; vi.advanceTimersByTime(100);
      expect(beats).toEqual([0.1, 1.1, 1.6, 2.1]);
      s.stop();
    });

    it('without an anchor, behaves exactly as before (first beat +80 ms)', () => {
      const ac = { ...fakeCtx(), currentTime: 3, getOutputTimestamp: () => ({ contextTime: 2.9, performanceTime: 1000 }) };
      const beats = [];
      const s = createClickScheduler({ getCtx: () => ac, scheduleBlip: (_a, t) => beats.push(+t.toFixed(3)), lookaheadS: 0.3 });
      expect(s.start(120)).toEqual({ anchored: false });
      expect(beats).toEqual([3.08]);
      s.stop();
    });
  });

  describe('epochToContextMap', () => {
    it('uses a sane output timestamp', () => {
      const ac = { currentTime: 10.05, getOutputTimestamp: () => ({ contextTime: 10, performanceTime: 1000 }) };
      const m = epochToContextMap(ac, { now: () => 1_000_060, timeOrigin: () => 999_000 });
      expect(m.mapping).toBe('output-timestamp');
      expect(m.toContext(1_000_500)).toBeCloseTo(10.5, 6);
    });

    it('rejects a zeroed timestamp and folds the reported latency into the paired fallback', () => {
      const ac = { currentTime: 4, outputLatency: 0.05, baseLatency: 0.01, getOutputTimestamp: () => ({ contextTime: 0, performanceTime: 0 }) };
      const m = epochToContextMap(ac, { now: () => 1_000_000, timeOrigin: () => 999_000 });
      expect(m.mapping).toBe('current-time+latency');
      // audible at epoch+1000 → render at ctx 4 + 1 − 0.06
      expect(m.toContext(1_001_000)).toBeCloseTo(4.94, 6);
    });

    it('rejects a timestamp more than a second away from the render clock', () => {
      const ac = { currentTime: 50, getOutputTimestamp: () => ({ contextTime: 10, performanceTime: 1000 }) };
      const m = epochToContextMap(ac, { now: () => 1_000_000, timeOrigin: () => 999_000 });
      expect(m.mapping).toBe('current-time');
      expect(m.toContext(1_000_000)).toBe(50);
    });
  });
});
