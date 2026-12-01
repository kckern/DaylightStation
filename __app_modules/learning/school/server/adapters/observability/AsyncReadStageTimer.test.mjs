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
    });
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
});
