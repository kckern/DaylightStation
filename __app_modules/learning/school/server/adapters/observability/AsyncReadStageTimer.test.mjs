// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';
import { createAsyncReadStageTimer } from './AsyncReadStageTimer.mjs';

function build(infoAtMs) {
  let t = 0;
  const logger = { info: vi.fn(), debug: vi.fn() };
  const timer = createAsyncReadStageTimer({ logger, now: () => t, infoAtMs });
  return { timer, logger, advance: (ms) => { t += ms; } };
}
const meta = { read: 'teacher-day', learnerId: 'kid1', key: 'k' };

describe('AsyncReadStageTimer', () => {
  it('stage outside a scope only runs fn', async () => {
    const { timer, logger } = build();
    expect(await timer.stage('a', async () => 7)).toBe(7);
    expect(timer.stage('a', () => 8)).toBe(8);
    expect(logger.info).not.toHaveBeenCalled();
    expect(logger.debug).not.toHaveBeenCalled();
  });

  it('one cold compute logs one line with each stage summed', async () => {
    const { timer, logger, advance } = build();
    await timer.run(meta, async () => {
      await timer.stage('a', async () => { advance(30); });
      await timer.stage('a', async () => { advance(20); });
      timer.stage('b', () => { advance(60); });
    });
    expect(logger.info).toHaveBeenCalledTimes(1);
    expect(logger.info).toHaveBeenCalledWith('school.day-read.cold-stages', {
      read: 'teacher-day', learnerId: 'kid1', key: 'k', totalMs: 110, failed: false,
      stages: { a: { ms: 50, n: 2 }, b: { ms: 60, n: 1 } },
      uptimeS: expect.any(Number), cpuMs: expect.any(Number),
    });
  });

  // 2026-12-01: most slow board reads came in the first minutes after a
  // deploy, and every launcher's stage time read the same in a projection
  // because each one waited on the same blocked event loop. The line says how
  // long the process had been up, and how much CPU it used during the scope.
  it('the line carries the process uptime and the CPU used during the scope', async () => {
    let t = 0;
    let cpu = { user: 1_000_000, system: 500_000 };
    const logger = { info: vi.fn(), debug: vi.fn() };
    const timer = createAsyncReadStageTimer({
      logger, now: () => t, infoAtMs: 0,
      uptime: () => 42.6,
      cpuUsage: (prev) => (prev ? { user: cpu.user - prev.user, system: cpu.system - prev.system } : { ...cpu }),
    });
    await timer.run(meta, async () => {
      t += 300;
      cpu = { user: 1_120_000, system: 530_000 };
    });
    expect(logger.info.mock.calls[0][1]).toMatchObject({ totalMs: 300, uptimeS: 43, cpuMs: 150 });
  });

  it('an uptime or CPU reading that throws only drops those fields', async () => {
    const logger = { info: vi.fn(), debug: vi.fn() };
    const timer = createAsyncReadStageTimer({
      logger, now: () => 0, infoAtMs: 0,
      uptime: () => { throw new Error('no clock'); },
      cpuUsage: () => { throw new Error('no cpu'); },
    });
    expect(await timer.run(meta, async () => 5)).toBe(5);
    const line = logger.info.mock.calls[0][1];
    expect(line.uptimeS).toBeNull();
    expect(line.cpuMs).toBeNull();
  });

  it('a nested run joins the outer scope', async () => {
    const { timer, logger, advance } = build();
    await timer.run(meta, async () => {
      await timer.run({ read: 'inner', learnerId: 'kid2' }, async () => {
        await timer.stage('x', async () => { advance(150); });
      });
    });
    expect(logger.info).toHaveBeenCalledTimes(1);
    expect(logger.info.mock.calls[0][1]).toMatchObject({ read: 'teacher-day', stages: { x: { ms: 150, n: 1 } } });
  });

  it('a fast compute logs at debug', async () => {
    const { timer, logger, advance } = build();
    await timer.run(meta, async () => { advance(40); });
    expect(logger.info).not.toHaveBeenCalled();
    expect(logger.debug).toHaveBeenCalledWith('school.day-read.cold-stages', expect.objectContaining({ totalMs: 40 }));
  });

  it('a throwing compute logs failed:true and rethrows', async () => {
    const { timer, logger, advance } = build();
    await expect(timer.run(meta, async () => {
      await timer.stage('a', async () => { advance(10); throw new Error('boom'); });
    })).rejects.toThrow('boom');
    expect(logger.debug).toHaveBeenCalledWith('school.day-read.cold-stages', expect.objectContaining({
      failed: true, stages: { a: { ms: 10, n: 1 } },
    }));
  });

  it('concurrent scopes do not mix', async () => {
    const { timer, logger } = build(0);
    const gate = new Promise((r) => setTimeout(r, 5));
    await Promise.all([
      timer.run({ read: 'r1', learnerId: 'kid1' }, async () => { await gate; await timer.stage('one', async () => {}); }),
      timer.run({ read: 'r2', learnerId: 'kid2' }, async () => { await timer.stage('two', async () => { await gate; }); }),
    ]);
    const lines = logger.info.mock.calls.map((c) => c[1]);
    expect(lines).toHaveLength(2);
    expect(Object.keys(lines.find((l) => l.read === 'r1').stages)).toEqual(['one']);
    expect(Object.keys(lines.find((l) => l.read === 'r2').stages)).toEqual(['two']);
  });

  it("a throwing logger does not change the read's result or error", async () => {
    const throwing = { info: () => { throw new Error('logger down'); }, debug: () => { throw new Error('logger down'); } };
    const timer = createAsyncReadStageTimer({ logger: throwing, now: () => 0 });
    expect(await timer.run(meta, async () => timer.stage('a', async () => 42))).toBe(42);
    await expect(timer.run(meta, async () => { throw new Error('the read failed'); }))
      .rejects.toThrow('the read failed');
  });

  it('a run started after its outer scope finished opens its own scope', async () => {
    const { timer, logger, advance } = build();
    let later;
    await timer.run(meta, async () => {
      // Work the scope started but did not wait for: it keeps the scope's
      // async context after the scope has logged.
      later = new Promise((resolve) => { setTimeout(resolve, 0); }).then(() => timer.run(
        { read: 'term-day', learnerId: 'kid2', key: 'k2' },
        async () => { await timer.stage('late', async () => { advance(200); }); },
      ));
      advance(150);
    });
    await later;
    expect(logger.info).toHaveBeenCalledTimes(2);
    expect(logger.info.mock.calls[0][1]).toMatchObject({ read: 'teacher-day', totalMs: 150, stages: {} });
    expect(logger.info.mock.calls[1][1]).toMatchObject({
      read: 'term-day', learnerId: 'kid2', totalMs: 200, stages: { late: { ms: 200, n: 1 } },
    });
  });

  it('a stage after its scope finished is not added to it', async () => {
    const { timer, logger, advance } = build();
    let later;
    await timer.run(meta, async () => {
      later = new Promise((resolve) => { setTimeout(resolve, 0); })
        .then(() => timer.stage('late', async () => { advance(500); return 'ran'; }));
      advance(150);
    });
    expect(await later).toBe('ran');
    expect(logger.info).toHaveBeenCalledTimes(1);
    expect(logger.info.mock.calls[0][1].stages).toEqual({});
  });

  it('scopeMemo: one map per scope, shared by nested runs; null outside a scope and after it settles', async () => {
    const { timer } = build();
    expect(timer.scopeMemo()).toBeNull();
    let later;
    const [a, b, nested] = await timer.run(meta, async () => {
      const first = timer.scopeMemo();
      await Promise.resolve();
      later = new Promise((resolve) => { setTimeout(resolve, 0); }).then(() => timer.scopeMemo());
      return [first, timer.scopeMemo(), await timer.run(meta, () => timer.scopeMemo())];
    });
    expect(a).toBeInstanceOf(Map);
    expect(b).toBe(a);
    expect(nested).toBe(a);
    expect(await later).toBeNull();
    const other = await timer.run(meta, () => timer.scopeMemo());
    expect(other).not.toBe(a);
  });
});
