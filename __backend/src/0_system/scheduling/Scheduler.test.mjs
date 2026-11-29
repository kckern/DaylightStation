// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// The orchestrator is the scheduler's only collaborator (it owns all job I/O);
// it is faked here, as are the clock and the one filesystem probe the
// scheduler makes (/.dockerenv, "am I in the production container").
const fsState = vi.hoisted(() => ({ inDocker: false }));
vi.mock('fs', async (importOriginal) => {
  const real = await importOriginal();
  const existsSync = (p) => (p === '/.dockerenv' ? fsState.inDocker : real.existsSync(p));
  return { ...real, existsSync, default: { ...real, existsSync } };
});

const { Scheduler } = await import('./Scheduler.mjs');

function fakeOrchestrator({ jobs = [{ id: 'a' }, { id: 'b' }], runDueJobs } = {}) {
  return {
    loadJobsWithState: vi.fn(async () => jobs),
    initializeStates: vi.fn(async () => {}),
    runDueJobs: vi.fn(runDueJobs || (async () => [])),
  };
}

const quietLogger = () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() });

describe('Scheduler', () => {
  let savedCron;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-03-07T06:00:00Z'));
    savedCron = process.env.ENABLE_CRON;
    process.env.ENABLE_CRON = 'true';
    fsState.inDocker = false;
  });

  afterEach(() => {
    vi.useRealTimers();
    if (savedCron === undefined) delete process.env.ENABLE_CRON;
    else process.env.ENABLE_CRON = savedCron;
  });

  it('initializes job state once, then runs due jobs on every interval with the current time', async () => {
    const orch = fakeOrchestrator();
    const s = new Scheduler({ schedulerOrchestrator: orch, intervalMs: 5000, logger: quietLogger() });
    s.start();
    await vi.advanceTimersByTimeAsync(0);

    expect(orch.initializeStates).toHaveBeenCalledTimes(1);
    const [jobs, initAt] = orch.initializeStates.mock.calls[0];
    expect(jobs).toEqual([{ id: 'a' }, { id: 'b' }]);
    expect(initAt.toISOString()).toBe('2026-03-07T06:00:00.000Z');
    expect(orch.runDueJobs).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(15_000);
    expect(orch.runDueJobs).toHaveBeenCalledTimes(3);
    expect(orch.runDueJobs.mock.calls.map(([now]) => now.toISOString())).toEqual([
      '2026-03-07T06:00:05.000Z', '2026-03-07T06:00:10.000Z', '2026-03-07T06:00:15.000Z',
    ]);
    expect(s.getStatus()).toEqual({ enabled: true, running: false, intervalMs: 5000, active: true });
    s.stop();
  });

  it('does not start a second tick while one is still running (no overlapping job runs)', async () => {
    let release;
    const orch = fakeOrchestrator({ runDueJobs: () => new Promise((r) => { release = r; }) });
    const s = new Scheduler({ schedulerOrchestrator: orch, intervalMs: 1000, logger: quietLogger() });
    s.start();
    await vi.advanceTimersByTimeAsync(1000);
    expect(orch.runDueJobs).toHaveBeenCalledTimes(1);
    expect(s.getStatus().running).toBe(true);

    await vi.advanceTimersByTimeAsync(5000); // five more intervals while the first is stuck
    expect(orch.runDueJobs).toHaveBeenCalledTimes(1);

    release([]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(orch.runDueJobs).toHaveBeenCalledTimes(2);
    s.stop();
  });

  it('a failing tick is logged and the loop keeps going', async () => {
    const logger = quietLogger();
    let calls = 0;
    const orch = fakeOrchestrator({ runDueJobs: async () => { calls += 1; if (calls === 1) throw new Error('job store down'); return []; } });
    const s = new Scheduler({ schedulerOrchestrator: orch, intervalMs: 1000, logger });
    s.start();
    await vi.advanceTimersByTimeAsync(3000);
    expect(orch.runDueJobs).toHaveBeenCalledTimes(3);
    expect(logger.error).toHaveBeenCalledWith('scheduler.tick_error', { error: 'job store down' });
    expect(s.getStatus().running).toBe(false);
    s.stop();
  });

  it('never starts the loop when job state cannot be initialized', async () => {
    const logger = quietLogger();
    const orch = fakeOrchestrator();
    orch.loadJobsWithState.mockRejectedValue(new Error('bad jobs.yml'));
    const s = new Scheduler({ schedulerOrchestrator: orch, intervalMs: 1000, logger });
    s.start();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(orch.runDueJobs).not.toHaveBeenCalled();
    expect(s.getStatus().active).toBe(false);
    expect(logger.error).toHaveBeenCalledWith('scheduler.init_failed', { error: 'bad jobs.yml' });
  });

  it('stop ends the loop; no job runs after it', async () => {
    const orch = fakeOrchestrator();
    const s = new Scheduler({ schedulerOrchestrator: orch, intervalMs: 1000, logger: quietLogger() });
    s.start();
    await vi.advanceTimersByTimeAsync(2000);
    const before = orch.runDueJobs.mock.calls.length;
    s.stop();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(orch.runDueJobs).toHaveBeenCalledTimes(before);
    expect(s.getStatus().active).toBe(false);
  });

  it('a second start on a running scheduler does not add a second loop', async () => {
    const orch = fakeOrchestrator();
    const s = new Scheduler({ schedulerOrchestrator: orch, intervalMs: 1000, logger: quietLogger() });
    s.start();
    await vi.advanceTimersByTimeAsync(0);
    s.start();
    await vi.advanceTimersByTimeAsync(3000);
    expect(orch.initializeStates).toHaveBeenCalledTimes(1);
    expect(orch.runDueJobs).toHaveBeenCalledTimes(3);
    s.stop();
  });

  it('is disabled outside Docker unless ENABLE_CRON=true', async () => {
    delete process.env.ENABLE_CRON;
    const orch = fakeOrchestrator();
    const s = new Scheduler({ schedulerOrchestrator: orch, intervalMs: 1000, logger: quietLogger() });
    s.start();
    await vi.advanceTimersByTimeAsync(3000);
    expect(s.getStatus().enabled).toBe(false);
    expect(orch.loadJobsWithState).not.toHaveBeenCalled();
    expect(orch.runDueJobs).not.toHaveBeenCalled();
  });

  it('runs inside the container without ENABLE_CRON', async () => {
    delete process.env.ENABLE_CRON;
    fsState.inDocker = true;
    const orch = fakeOrchestrator();
    const s = new Scheduler({ schedulerOrchestrator: orch, intervalMs: 1000, logger: quietLogger() });
    s.start();
    await vi.advanceTimersByTimeAsync(2000);
    expect(s.getStatus().enabled).toBe(true);
    expect(orch.runDueJobs).toHaveBeenCalledTimes(2);
    s.stop();
  });

  it('ENABLE_CRON must be exactly "true"', () => {
    process.env.ENABLE_CRON = '1';
    expect(Scheduler.shouldEnable()).toBe(false);
    process.env.ENABLE_CRON = 'true';
    expect(Scheduler.shouldEnable()).toBe(true);
  });
});
