// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { PastDayStatusMemo } from './PastDayStatusMemo.mjs';

const TODAY = '2026-12-03';
const PAST = '2026-12-01';

function counting({ answer = () => ({ doneToday: true, progressLabel: null, score: null }) } = {}) {
  const calls = [];
  const launcher = {
    id: 'piano', entryAction: null, surface: null, replayable: true, saturdayCatchUp: true,
    async status(args) { calls.push(args); return answer(args, calls.length); },
    async launch() {},
  };
  return { launcher, calls };
}

function memoWith(opts = {}) {
  return new PastDayStatusMemo({ liveStudyDay: () => TODAY, ...opts });
}

const ask = (memo, launcher, args, id = 'piano') => memo.view(new Map([[id, launcher]])).get(id).status(args);

describe('PastDayStatusMemo', () => {
  it('a past day is asked once; a second projection reuses it', async () => {
    const { launcher, calls } = counting();
    const memo = memoWith();
    const first = await ask(memo, launcher, { userId: 'kid1', day: PAST });
    const second = await ask(memo, launcher, { userId: 'kid1', day: PAST });
    expect(calls).toHaveLength(1);
    expect(second).toEqual(first);
    // Callers receive their own copies.
    expect(second).not.toBe(first);
    second.doneToday = 'mutated';
    expect((await ask(memo, launcher, { userId: 'kid1', day: PAST })).doneToday).toBe(true);
    expect(memo.stats().hits).toBe(2);
    expect(memo.stats().misses).toBe(1);
  });

  it('concurrent identical calls share one promise', async () => {
    const { launcher, calls } = counting();
    const memo = memoWith();
    const [a, b] = await Promise.all([
      ask(memo, launcher, { userId: 'kid1', day: PAST }),
      ask(memo, launcher, { userId: 'kid1', day: PAST }),
    ]);
    expect(calls).toHaveLength(1);
    expect(a).toEqual(b);
    expect(memo.stats().joins).toBe(1);
  });

  it('today, a future day and a day-less call are never memoized', async () => {
    const { launcher, calls } = counting();
    const memo = memoWith();
    for (const args of [{ userId: 'kid1', day: TODAY }, { userId: 'kid1', day: '2026-12-05' }, { userId: 'kid1' }]) {
      calls.length = 0;
      await ask(memo, launcher, args);
      await ask(memo, launcher, args);
      expect(calls).toHaveLength(2);
    }
  });

  it('programInstance and learner are part of the key', async () => {
    const { launcher, calls } = counting();
    const memo = memoWith();
    await ask(memo, launcher, { userId: 'kid1', day: PAST, programInstance: 'a' });
    await ask(memo, launcher, { userId: 'kid1', day: PAST, programInstance: 'b' });
    await ask(memo, launcher, { userId: 'kid2', day: PAST, programInstance: 'a' });
    await ask(memo, launcher, { userId: 'kid1', day: PAST, programInstance: 'a' });
    expect(calls).toHaveLength(3);
  });

  it('an invalidation during a replay keeps nothing', async () => {
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const { launcher, calls } = counting({
      answer: async (_args, n) => { if (n === 1) await gate; return { doneToday: n === 1 }; },
    });
    const memo = memoWith();
    const pending = ask(memo, launcher, { userId: 'kid1', day: PAST });
    memo.invalidate('kid1');
    release();
    expect(await pending).toEqual({ doneToday: true }); // the waiter still gets its answer
    expect(await ask(memo, launcher, { userId: 'kid1', day: PAST })).toEqual({ doneToday: false });
    expect(calls).toHaveLength(2);
  });

  it('a call made after an invalidation does not join the stale replay', async () => {
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const { launcher, calls } = counting({
      answer: async (_args, n) => { if (n === 1) await gate; return { doneToday: n === 1 }; },
    });
    const memo = memoWith();
    const stale = ask(memo, launcher, { userId: 'kid1', day: PAST });
    memo.invalidate('kid1');
    const fresh = await ask(memo, launcher, { userId: 'kid1', day: PAST });
    release();
    await stale;
    expect(fresh).toEqual({ doneToday: false });
    expect(await ask(memo, launcher, { userId: 'kid1', day: PAST })).toEqual({ doneToday: false });
    expect(calls).toHaveLength(2);
  });

  it('invalidate drops only that learner; invalidateAll drops everyone', async () => {
    const { launcher, calls } = counting();
    const memo = memoWith();
    await ask(memo, launcher, { userId: 'kid1', day: PAST });
    await ask(memo, launcher, { userId: 'kid2', day: PAST });
    memo.invalidate('kid1');
    await ask(memo, launcher, { userId: 'kid1', day: PAST });
    await ask(memo, launcher, { userId: 'kid2', day: PAST });
    expect(calls.map((c) => c.userId)).toEqual(['kid1', 'kid2', 'kid1']);
    memo.invalidateAll();
    await ask(memo, launcher, { userId: 'kid1', day: PAST });
    await ask(memo, launcher, { userId: 'kid2', day: PAST });
    expect(calls.map((c) => c.userId)).toEqual(['kid1', 'kid2', 'kid1', 'kid1', 'kid2']);
  });

  it('a throw or {error:true} is never kept', async () => {
    const thrower = counting({ answer: (_a, n) => { if (n === 1) throw new Error('boom'); return { doneToday: true }; } });
    const memo = memoWith();
    await expect(ask(memo, thrower.launcher, { userId: 'kid1', day: PAST })).rejects.toThrow('boom');
    await ask(memo, thrower.launcher, { userId: 'kid1', day: PAST });
    await ask(memo, thrower.launcher, { userId: 'kid1', day: PAST });
    expect(thrower.calls).toHaveLength(2);

    const errors = counting({ answer: (_a, n) => (n === 1 ? { error: true } : { doneToday: false }) });
    expect(await ask(memo, errors.launcher, { userId: 'kid1', day: PAST }, 'other')).toEqual({ error: true });
    expect(await ask(memo, errors.launcher, { userId: 'kid1', day: PAST }, 'other')).toEqual({ doneToday: false });
    await ask(memo, errors.launcher, { userId: 'kid1', day: PAST }, 'other');
    expect(errors.calls).toHaveLength(2);
  });

  it('entries expire after maxAgeMs', async () => {
    let now = 1_000;
    const { launcher, calls } = counting();
    const memo = memoWith({ now: () => now, maxAgeMs: 100 });
    await ask(memo, launcher, { userId: 'kid1', day: PAST });
    now += 99;
    await ask(memo, launcher, { userId: 'kid1', day: PAST });
    expect(calls).toHaveLength(1);
    now += 2;
    await ask(memo, launcher, { userId: 'kid1', day: PAST });
    expect(calls).toHaveLength(2);
  });

  it('the oldest are dropped past maxEntries', async () => {
    const { launcher, calls } = counting();
    const memo = memoWith({ maxEntries: 2 });
    await ask(memo, launcher, { userId: 'kid1', day: '2026-11-01' });
    await ask(memo, launcher, { userId: 'kid1', day: '2026-11-02' });
    await ask(memo, launcher, { userId: 'kid1', day: '2026-11-01' }); // touched: now most recent
    await ask(memo, launcher, { userId: 'kid1', day: '2026-11-03' }); // drops 11-02
    expect(calls).toHaveLength(3);
    await ask(memo, launcher, { userId: 'kid1', day: '2026-11-01' });
    expect(calls).toHaveLength(3);
    await ask(memo, launcher, { userId: 'kid1', day: '2026-11-02' });
    expect(calls).toHaveLength(4);
  });

  it('the view keeps replayable/saturdayCatchUp and sees launchers added later', async () => {
    class GetterLauncher {
      #id = 'story';
      get id() { return this.#id; }
      get replayable() { return true; }
      get saturdayCatchUp() { return true; }
      get entryAction() { return 'reading-session'; }
      async status() { return { doneToday: this.#id === 'story' }; }
    }
    const launchers = new Map();
    const memo = memoWith();
    expect(memo.view(launchers).size).toBe(0);
    launchers.set('story', new GetterLauncher());
    const wrapped = memo.view(launchers).get('story');
    expect(wrapped.id).toBe('story');
    expect(wrapped.replayable).toBe(true);
    expect(wrapped.saturdayCatchUp).toBe(true);
    expect(wrapped.entryAction).toBe('reading-session');
    expect(await wrapped.status({ userId: 'kid1', day: PAST })).toEqual({ doneToday: true });
    // Task 2's stage wrapper sits on top through prototype delegation.
    const staged = Object.create(wrapped, { status: { value: (args) => wrapped.status(args) } });
    expect(staged.replayable).toBe(true);
    expect(staged.id).toBe('story');
  });

  it('a replay pending past maxPendingMs is not joined; a fresh call is made', async () => {
    let now = 1_000;
    const { launcher, calls } = counting({
      answer: (_a, n) => (n === 1 ? new Promise(() => {}) : { doneToday: true }),
    });
    const memo = memoWith({ now: () => now, maxPendingMs: 100 });
    const hung = ask(memo, launcher, { userId: 'kid1', day: PAST });
    hung.catch(() => {});
    now += 50;
    const joined = ask(memo, launcher, { userId: 'kid1', day: PAST });
    joined.catch(() => {});
    await Promise.resolve();
    expect(calls).toHaveLength(1); // still within the bound: joined
    now += 51;
    expect(await ask(memo, launcher, { userId: 'kid1', day: PAST })).toEqual({ doneToday: true });
    expect(calls).toHaveLength(2);
    // The fresh answer is the one kept.
    expect(await ask(memo, launcher, { userId: 'kid1', day: PAST })).toEqual({ doneToday: true });
    expect(calls).toHaveLength(2);
  });

  it('a swallowed launcher failure is not kept', async () => {
    const { launcher, calls } = counting({
      answer: (_a, n) => (n === 1
        ? { doneToday: false, progressLabel: null, score: null, servedWork: [], readFailed: true }
        : { doneToday: true }),
    });
    const memo = memoWith();
    expect(await ask(memo, launcher, { userId: 'kid1', day: PAST })).toMatchObject({ readFailed: true });
    expect(await ask(memo, launcher, { userId: 'kid1', day: PAST })).toEqual({ doneToday: true });
    expect(calls).toHaveLength(2);
    expect(await ask(memo, launcher, { userId: 'kid1', day: PAST })).toEqual({ doneToday: true });
    expect(calls).toHaveLength(2);
  });

  it('a stale replay resolving after its replacement is not kept and does not overwrite it', async () => {
    let now = 1_000;
    let releaseStale;
    const { launcher, calls } = counting({
      answer: (_a, n) => (n === 1
        ? new Promise((resolve) => { releaseStale = () => resolve({ doneToday: false, stale: true }); })
        : { doneToday: true }),
    });
    const memo = memoWith({ now: () => now, maxPendingMs: 100 });
    const stale = ask(memo, launcher, { userId: 'kid1', day: PAST });
    await Promise.resolve();
    now += 101;
    expect(await ask(memo, launcher, { userId: 'kid1', day: PAST })).toEqual({ doneToday: true });
    releaseStale();
    // Its own waiter still gets its answer...
    expect(await stale).toEqual({ doneToday: false, stale: true });
    // ...but the replacement is what stays kept.
    expect(await ask(memo, launcher, { userId: 'kid1', day: PAST })).toEqual({ doneToday: true });
    expect(calls).toHaveLength(2);
  });
});
