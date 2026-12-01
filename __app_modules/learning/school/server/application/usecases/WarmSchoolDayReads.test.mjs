import { describe, expect, it, vi } from 'vitest';
import { WarmSchoolDayReads } from "./WarmSchoolDayReads.mjs";

describe('WarmSchoolDayReads', () => {
  it('reads each learner\'s answers one at a time, yielding between reads', async () => {
    const order = [];
    const yieldTurn = vi.fn(async () => { order.push('yield'); });
    const warm = new WarmSchoolDayReads({
      listLearners: async () => [{ id: 'kid1' }, { id: 'kid2' }],
      reads: [
        { name: 'teacher-day', read: async (id) => { order.push(`day:${id}`); } },
        { name: 'agenda-preview', read: async (id) => { order.push(`plan:${id}`); } },
      ],
      yieldTurn, logger: { info() {}, warn() {} },
    });
    expect(await warm.run()).toEqual({ learners: 2, reads: 4, failed: 0 });
    expect(order).toEqual(['yield', 'day:kid1', 'yield', 'plan:kid1', 'yield', 'day:kid2', 'yield', 'plan:kid2']);
  });

  it('a failed read is logged and the rest still run; a failed roster warms nothing', async () => {
    const warn = vi.fn();
    const read = vi.fn(async (id) => { if (id === 'kid1') throw new Error('disk'); });
    const warm = new WarmSchoolDayReads({
      listLearners: async () => [{ id: 'kid1' }, { id: 'kid2' }],
      reads: [{ name: 'teacher-day', read }], yieldTurn: async () => {}, logger: { info() {}, warn },
    });
    expect(await warm.run()).toEqual({ learners: 2, reads: 1, failed: 1 });
    expect(warn).toHaveBeenCalledWith('school.day-read.warm-failed', expect.objectContaining({ learnerId: 'kid1', error: 'disk' }));
    const none = new WarmSchoolDayReads({
      listLearners: async () => { throw new Error('roster'); }, reads: [{ name: 'x', read }], logger: { warn() {} },
    });
    expect(await none.run()).toEqual({ learners: 0, reads: 0, failed: 0 });
  });

  it('a second run while one is running joins it', async () => {
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const read = vi.fn(async () => { await gate; });
    const warm = new WarmSchoolDayReads({
      listLearners: async () => [{ id: 'kid1' }, { id: 'kid2' }],
      reads: [{ name: 'term', read }], yieldTurn: async () => {}, logger: { info() {}, warn() {} },
    });
    const first = warm.run();
    const second = warm.run();
    release();
    const [a, b] = await Promise.all([first, second]);
    expect(read).toHaveBeenCalledTimes(2);
    expect(b).toEqual(a);
    // Once settled, a later run starts afresh.
    await warm.run();
    expect(read).toHaveBeenCalledTimes(4);
  });
});
