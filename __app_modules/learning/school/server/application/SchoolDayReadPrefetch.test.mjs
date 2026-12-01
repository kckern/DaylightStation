import { describe, expect, it, vi } from 'vitest';
import { SchoolDayReadIndex, dayReadKeys } from "./SchoolDayReadIndex.mjs";
import { SchoolDayReadPrefetch } from "./SchoolDayReadPrefetch.mjs";

const DAY = '2026-11-30';
const quiet = { debug() {}, info() {}, warn() {} };

function deferred() {
  let resolve;
  const promise = new Promise((res) => { resolve = res; });
  return { promise, resolve };
}

/** The board's two reads over an index, counting the computations each makes. */
function board(index) {
  const computed = { teacher: 0, preview: 0 };
  let evidence = 0;
  const gates = [];
  const slow = async () => { if (gates.length) await gates.shift().promise; };
  return {
    computed,
    gates,
    addEvidence() { evidence += 1; },
    teacherDay: (learnerId) => index.read(learnerId, dayReadKeys.teacherDay(DAY), async () => {
      computed.teacher += 1; const seen = evidence; await slow(); return { seen };
    }),
    preview: (learnerId) => index.read(learnerId, dayReadKeys.agendaPreview(DAY, { named: true, economy: false }), async () => {
      computed.preview += 1; return { seen: evidence };
    }),
  };
}

function wire(index, reads, { schedule } = {}) {
  let pending = [];
  const prefetch = new SchoolDayReadPrefetch({
    index, liveStudyDay: () => DAY, logger: quiet,
    schedule: schedule ?? ((run) => { pending.push(run); }),
    reads: [
      { name: 'teacher-day', keys: (day) => [dayReadKeys.teacherDay(day)], read: reads.teacherDay },
      { name: 'agenda-preview', keys: (day) => [dayReadKeys.agendaPreview(day, { named: true, economy: false })], read: reads.preview },
    ],
  });
  prefetch.start();
  const flush = async () => {
    while (pending.length) {
      const runs = pending; pending = [];
      runs.forEach((run) => run());
      // eslint-disable-next-line no-await-in-loop
      for (let i = 0; i < 20; i += 1) await Promise.resolve();
    }
    await new Promise((resolve) => setImmediate(resolve));
  };
  return { prefetch, flush };
}

describe('SchoolDayReadPrefetch', () => {
  it('recomputes a watched learner on new evidence, so the board reads a kept answer', async () => {
    const index = new SchoolDayReadIndex();
    const b = board(index);
    const { flush } = wire(index, b);
    await b.teacherDay('learner1'); await b.preview('learner1'); // the board is watching
    b.addEvidence();
    index.invalidate('learner1');
    await flush();
    expect(b.computed).toEqual({ teacher: 2, preview: 2 });
    // The board's re-read is a hit on the fresh answer.
    expect(await b.teacherDay('learner1')).toEqual({ seen: 1 });
    expect(await b.preview('learner1')).toEqual({ seen: 1 });
    expect(b.computed).toEqual({ teacher: 2, preview: 2 });
  });

  it('the board joins a prefetch still running', async () => {
    const index = new SchoolDayReadIndex();
    const b = board(index);
    const { flush } = wire(index, b, { schedule: (run) => run() });
    await b.teacherDay('learner1');
    const gate = deferred();
    b.gates.push(gate);
    index.invalidate('learner1');
    await flush();
    const read = b.teacherDay('learner1');
    gate.resolve();
    await read;
    expect(b.computed.teacher).toBe(2);
    expect(index.stats().joins).toBe(1);
  });

  it('stops once nobody reads: an answer only the prefetcher read is not refilled', async () => {
    const index = new SchoolDayReadIndex();
    const b = board(index);
    const { flush } = wire(index, b);
    await b.teacherDay('learner1');
    index.invalidate('learner1');
    await flush();
    expect(b.computed.teacher).toBe(2);
    index.invalidate('learner1'); // nobody read the prefetched answer
    await flush();
    expect(b.computed.teacher).toBe(2);
    expect(b.computed.preview).toBe(0); // never read, never prefetched
  });

  it("refills only the live day's board keys, and runs again for evidence that lands mid-round", async () => {
    const index = new SchoolDayReadIndex();
    const b = board(index);
    const { flush } = wire(index, b, { schedule: (run) => run() });
    const other = vi.fn(async () => ({}));
    await index.read('learner1', dayReadKeys.teacherDay('2026-11-29', { asOf: true }), other);
    await index.read('learner1', dayReadKeys.agendaPng(DAY), other);
    index.invalidate('learner1');
    await flush();
    expect(b.computed).toEqual({ teacher: 0, preview: 0 });

    await b.teacherDay('learner1');
    const gate = deferred();
    b.gates.push(gate);
    index.invalidate('learner1'); // round 1 starts and waits on the gate
    await Promise.resolve();
    b.addEvidence();
    index.invalidate('learner1'); // evidence mid-round: the running answer is dropped
    gate.resolve();
    await flush();
    expect(b.computed.teacher).toBe(3);
    expect(await b.teacherDay('learner1')).toEqual({ seen: 1 });
    expect(b.computed.teacher).toBe(3);
  });

  it('a failed read is logged and the others still run', async () => {
    const index = new SchoolDayReadIndex();
    const warn = vi.fn();
    const preview = vi.fn(async () => ({}));
    const prefetch = new SchoolDayReadPrefetch({
      index, liveStudyDay: () => DAY, logger: { ...quiet, warn }, schedule: (run) => run(),
      reads: [
        { name: 'teacher-day', keys: (day) => [dayReadKeys.teacherDay(day)], read: async () => { throw new Error('down'); } },
        { name: 'agenda-preview', keys: (day) => [dayReadKeys.agendaPreview(day, { named: true, economy: false })], read: preview },
      ],
    });
    prefetch.start();
    await index.read('learner1', dayReadKeys.teacherDay(DAY), async () => ({}));
    await index.read('learner1', dayReadKeys.agendaPreview(DAY, { named: true, economy: false }), async () => ({}));
    index.invalidate('learner1');
    await new Promise((resolve) => setImmediate(resolve));
    expect(preview).toHaveBeenCalledWith('learner1');
    expect(warn).toHaveBeenCalledWith('school.day-read.prefetch-failed', expect.objectContaining({ read: 'teacher-day' }));
    expect(prefetch.stats()).toMatchObject({ rounds: 1, reads: 1, failed: 1 });
  });
});
