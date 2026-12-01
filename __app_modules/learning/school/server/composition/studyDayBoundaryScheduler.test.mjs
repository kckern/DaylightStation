import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { scheduleAtStudyDayBoundary } from './studyDayBoundaryScheduler.mjs';

const TZ = 'America/Los_Angeles';
const H = 3_600_000;

describe('scheduleAtStudyDayBoundary', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });
  const at = (iso) => { vi.setSystemTime(new Date(iso)); };

  it('fires once at the next 04:00 local, then the next day', async () => {
    at('2026-12-01T11:59:50Z'); // 03:59:50 PST
    const run = vi.fn();
    scheduleAtStudyDayBoundary({ timezone: TZ, run });
    await vi.advanceTimersByTimeAsync(9_000);
    expect(run).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(run.mock.calls).toEqual([['2026-12-01']]);
    await vi.advanceTimersByTimeAsync(23 * H);
    expect(run).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(H + 1000);
    expect(run.mock.calls).toEqual([['2026-12-01'], ['2026-12-02']]);
  });

  it('a negative offset fires before the boundary with the day about to start', async () => {
    at('2026-12-01T11:00:00Z'); // 03:00 PST
    const run = vi.fn();
    scheduleAtStudyDayBoundary({ timezone: TZ, offsetMs: -10_000, run });
    await vi.advanceTimersByTimeAsync(H - 11_000);
    expect(run).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(run.mock.calls).toEqual([['2026-12-01']]);
    // does not re-select the same boundary
    await vi.advanceTimersByTimeAsync(20_000);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('crosses DST', async () => {
    at('2027-03-13T13:00:00Z'); // 05:00 PST Mar 13; Mar 14 04:00 PDT = 11:00Z, 22 h of real time (23 h by the wall)
    const run = vi.fn();
    scheduleAtStudyDayBoundary({ timezone: TZ, run });
    await vi.advanceTimersByTimeAsync(21 * H + 59 * 60_000);
    expect(run).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    expect(run.mock.calls).toEqual([['2027-03-14']]);
  });

  it('a failing run is logged and the schedule continues', async () => {
    at('2026-12-01T11:59:50Z');
    const run = vi.fn().mockRejectedValueOnce(new Error('boom')).mockResolvedValue();
    const logger = { warn: vi.fn() };
    scheduleAtStudyDayBoundary({ timezone: TZ, run, logger });
    await vi.advanceTimersByTimeAsync(11_000);
    expect(logger.warn).toHaveBeenCalledWith('school.rollover.run-failed', expect.objectContaining({ error: 'boom' }));
    await vi.advanceTimersByTimeAsync(24 * H);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('cancel stops it', async () => {
    at('2026-12-01T11:59:50Z');
    const run = vi.fn();
    const s = scheduleAtStudyDayBoundary({ timezone: TZ, run });
    s.cancel();
    await vi.advanceTimersByTimeAsync(48 * H);
    expect(run).not.toHaveBeenCalled();
  });

  it('a timer that fires early does not fire the same boundary twice', async () => {
    const t0 = Date.parse('2026-12-01T11:59:50Z');
    const boundary = Date.parse('2026-12-01T12:00:00Z');
    let now = t0;
    const timers = [];
    const run = vi.fn();
    scheduleAtStudyDayBoundary({
      timezone: TZ, run, clock: () => now,
      setTimer: (fn, delay) => { timers.push({ fn, delay }); return {}; },
      clearTimer() {},
      runTimeoutMs: 1,
    });
    // The run-timeout timer (delay 1) shares setTimer; count boundary timers only.
    const arms = () => timers.filter((t) => t.delay !== 1);
    expect(arms()[0].delay).toBe(boundary - t0);
    now = boundary - 1; // fires 1 ms early
    await arms()[0].fn();
    expect(run.mock.calls).toEqual([['2026-12-01']]);
    expect(arms()).toHaveLength(2);
    expect(arms()[1].delay).toBe(Date.parse('2026-12-02T12:00:00Z') - now);
  });

  it('a hung run times out, is logged, and the next boundary still fires', async () => {
    at('2026-12-01T11:59:50Z'); // 03:59:50 PST
    const run = vi.fn().mockImplementationOnce(() => new Promise(() => {})).mockResolvedValue();
    const logger = { warn: vi.fn() };
    scheduleAtStudyDayBoundary({ timezone: TZ, run, logger, runTimeoutMs: 60_000 });
    await vi.advanceTimersByTimeAsync(11_000);
    expect(run.mock.calls).toEqual([['2026-12-01']]);
    await vi.advanceTimersByTimeAsync(58_000); // 59 s after the fire
    expect(logger.warn).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(logger.warn).toHaveBeenCalledWith('school.rollover.run-timeout', expect.objectContaining({
      studyDay: '2026-12-01', timeoutMs: 60_000,
    }));
    await vi.advanceTimersByTimeAsync(24 * H);
    expect(run.mock.calls).toEqual([['2026-12-01'], ['2026-12-02']]);
  });

  it('the run timeout defaults to ten minutes', async () => {
    at('2026-12-01T11:59:50Z');
    const run = vi.fn().mockImplementationOnce(() => new Promise(() => {})).mockResolvedValue();
    const logger = { warn: vi.fn() };
    scheduleAtStudyDayBoundary({ timezone: TZ, run, logger });
    await vi.advanceTimersByTimeAsync(11_000 + 10 * 60_000 - 2_000); // 9:59 after the fire
    expect(logger.warn).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(logger.warn).toHaveBeenCalledWith('school.rollover.run-timeout', expect.objectContaining({ timeoutMs: 600_000 }));
    await vi.advanceTimersByTimeAsync(24 * H);
    expect(run).toHaveBeenCalledTimes(2);
  });
});
