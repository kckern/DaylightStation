import { describe, expect, it, vi } from 'vitest';
import { SchoolDayReadIndex, dayReadKeys } from "./SchoolDayReadIndex.mjs";

function deferred() {
  let resolve; let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

describe('SchoolDayReadIndex', () => {
  it('keeps an answer per learner and key, and hands every reader its own copy', async () => {
    const index = new SchoolDayReadIndex();
    const compute = vi.fn(async () => ({ sections: [{ state: 'served' }] }));
    const first = await index.read('learner1', 'day|2026-11-30', compute);
    const second = await index.read('learner1', 'day|2026-11-30', compute);
    expect(compute).toHaveBeenCalledTimes(1);
    expect(second).toEqual(first);
    first.sections[0].state = 'tampered';
    const third = await index.read('learner1', 'day|2026-11-30', compute);
    expect(third.sections[0].state).toBe('served');
    // Another key or another learner is its own answer.
    await index.read('learner1', 'day|2026-11-29', compute);
    await index.read('learner2', 'day|2026-11-30', compute);
    expect(compute).toHaveBeenCalledTimes(3);
    expect(index.stats()).toMatchObject({ hits: 2, misses: 3, size: 3 });
  });

  it('new evidence for a learner drops only that learner; a household change drops everyone', async () => {
    const index = new SchoolDayReadIndex();
    let n = 0;
    const compute = async () => ({ n: ++n });
    await index.read('learner1', 'k', compute);
    await index.read('learner2', 'k', compute);
    index.invalidate('learner1');
    expect(await index.read('learner1', 'k', compute)).toEqual({ n: 3 });
    expect(await index.read('learner2', 'k', compute)).toEqual({ n: 2 });
    index.invalidateAll();
    expect(await index.read('learner2', 'k', compute)).toEqual({ n: 4 });
  });

  it('a scoped invalidation drops only the answers whose key carries the scope', async () => {
    const index = new SchoolDayReadIndex();
    let n = 0;
    const compute = async () => ({ n: ++n });
    await index.read('learner1', 'preview|2026-11-30|economy|', compute); // 1
    await index.read('learner1', 'preview|2026-11-30|plain|', compute); // 2
    index.invalidate('learner1', { scope: 'economy' });
    expect(await index.read('learner1', 'preview|2026-11-30|plain|', compute)).toEqual({ n: 2 });
    expect(await index.read('learner1', 'preview|2026-11-30|economy|', compute)).toEqual({ n: 3 });
  });

  it('concurrent readers share one computation', async () => {
    const index = new SchoolDayReadIndex();
    const gate = deferred();
    const compute = vi.fn(() => gate.promise);
    const a = index.read('learner1', 'k', compute);
    const b = index.read('learner1', 'k', compute);
    gate.resolve({ ok: true });
    expect(await a).toEqual({ ok: true });
    expect(await b).toEqual({ ok: true });
    expect(compute).toHaveBeenCalledTimes(1);
  });

  it('an answer computed across an invalidation reaches its own readers but is never kept', async () => {
    const index = new SchoolDayReadIndex();
    const gate = deferred();
    const stale = index.read('learner1', 'k', () => gate.promise);
    // Evidence lands while the projection is still running.
    index.invalidate('learner1');
    // A read after the evidence does not join the old computation.
    const fresh = vi.fn(async () => ({ version: 'after' }));
    const after = index.read('learner1', 'k', fresh);
    gate.resolve({ version: 'before' });
    expect(await stale).toEqual({ version: 'before' });
    expect(await after).toEqual({ version: 'after' });
    expect(fresh).toHaveBeenCalledTimes(1);
    // And the old answer never lands in the index afterwards.
    expect(await index.read('learner1', 'k', async () => ({ version: 'third' }))).toEqual({ version: 'after' });
  });

  it('a failed computation is not kept', async () => {
    const index = new SchoolDayReadIndex();
    await expect(index.read('learner1', 'k', async () => { throw new Error('down'); })).rejects.toThrow('down');
    expect(await index.read('learner1', 'k', async () => ({ ok: true }))).toEqual({ ok: true });
  });

  it('heals by age what nothing announced', async () => {
    let now = 0;
    const index = new SchoolDayReadIndex({ maxAgeMs: 1000, now: () => now });
    let n = 0;
    const compute = async () => ({ n: ++n });
    await index.read('learner1', 'k', compute);
    now = 999;
    expect(await index.read('learner1', 'k', compute)).toEqual({ n: 1 });
    now = 1000;
    expect(await index.read('learner1', 'k', compute)).toEqual({ n: 2 });
  });

  it('evicts the least recently read answers beyond its size', async () => {
    const index = new SchoolDayReadIndex({ maxEntries: 2 });
    let n = 0;
    const compute = async () => ({ n: ++n });
    await index.read('a', 'k', compute); // 1
    await index.read('b', 'k', compute); // 2
    await index.read('a', 'k', compute); // hit, a is now most recent
    await index.read('c', 'k', compute); // 3, evicts b
    expect(index.stats().size).toBe(2);
    expect(await index.read('a', 'k', compute)).toEqual({ n: 1 });
    expect(await index.read('b', 'k', compute)).toEqual({ n: 4 });
  });

  it('reads without a learner are never kept', async () => {
    const index = new SchoolDayReadIndex();
    const compute = vi.fn(async () => ({}));
    await index.read(null, 'k', compute);
    await index.read(null, 'k', compute);
    expect(compute).toHaveBeenCalledTimes(2);
  });

  it('tells listeners what an invalidation dropped, and whether anyone had read it', async () => {
    const index = new SchoolDayReadIndex();
    const heard = [];
    const stop = index.onInvalidate((change) => heard.push(change));
    const compute = async () => ({ ok: true });
    await index.read('learner1', 'read-by-a-reader', compute);
    const forget = index.expectPrefetch('learner1', ['prefetched']);
    await index.read('learner1', 'prefetched', compute);
    forget();
    index.invalidate('learner1');
    expect(heard).toEqual([{ learnerId: 'learner1', dropped: [
      { key: 'read-by-a-reader', consumed: true }, { key: 'prefetched', consumed: false },
    ] }]);
    // A reader that hits a prefetched answer consumes it.
    index.expectPrefetch('learner1', ['prefetched'])();
    const forget2 = index.expectPrefetch('learner1', ['prefetched']);
    await index.read('learner1', 'prefetched', compute);
    forget2();
    await index.read('learner1', 'prefetched', compute);
    await index.read('learner2', 'k', compute);
    index.invalidateAll();
    expect(heard.slice(1)).toEqual([
      { learnerId: 'learner1', dropped: [{ key: 'prefetched', consumed: true }] },
      { learnerId: 'learner2', dropped: [{ key: 'k', consumed: true }] },
    ]);
    // Nothing dropped, nothing heard; a listener that throws is only logged.
    index.invalidate('learner1');
    expect(heard).toHaveLength(3);
    index.onInvalidate(() => { throw new Error('boom'); });
    await index.read('learner1', 'k', compute);
    expect(() => index.invalidate('learner1')).not.toThrow();
    expect(heard).toHaveLength(4);
    stop();
  });

  it('keeps the keys its readers build (dayReadKeys)', () => {
    expect(dayReadKeys.teacherDay('2026-11-30')).toBe('teacher-day|2026-11-30|live');
    expect(dayReadKeys.teacherDay('2026-11-30', { asOf: true })).toBe('teacher-day|2026-11-30|as-of');
    expect(dayReadKeys.agendaPreview('2026-11-30', { named: true, economy: false })).toBe('agenda-preview|2026-11-30|named|plain');
    expect(dayReadKeys.agendaPng('2026-11-30', { learnerName: 'A' })).toBe('agenda-png|2026-11-30|live|economy|A');
  });
});

