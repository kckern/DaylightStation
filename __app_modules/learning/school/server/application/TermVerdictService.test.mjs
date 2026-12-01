// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';
import { TermVerdictService } from "./TermVerdictService.mjs";
import { VERDICT_VERSION } from "../domain/termVerdict.mjs";

const silent = { info() {}, warn() {}, error() {}, debug() {} };
const TODAY = '2026-09-09';
const NOW = `${TODAY}T18:00:00.000Z`; // 11:00 PDT

class MemoryCache {
  docs = new Map(); writes = 0;
  async read(l, t) { const d = this.docs.get(`${l}/${t}`); return d ? structuredClone(d) : null; }
  async write(l, t, doc) { this.writes += 1; this.docs.set(`${l}/${t}`, structuredClone(doc)); }
}

const periods = { listPeriods: () => [{ periodId: '2026-fall', kind: 'semester', label: 'Fall 2026', startsAt: '2026-08-01T07:00:00.000Z', endsAt: '2026-12-19T08:00:00.000Z' }] };

/** A completion double that records which days were asked and answers by table. */
function completionDouble(table = {}) {
  const asked = [];
  return {
    asked,
    async execute({ learnerId, studyDay = null }) {
      const day = studyDay ?? TODAY;
      asked.push(day);
      const spec = table[day] ?? { state: 'complete', sections: [{ subject: 'math', state: 'served', reason: null }] };
      if (spec instanceof Error) throw spec;
      return { learnerId, studyDate: day, excused: [], faults: [], ...spec };
    },
  };
}

function build({ table, cache = new MemoryCache(), window = { from: '2026-09-01' }, at = NOW, freshMs = 60_000 } = {}) {
  const completion = completionDouble(table);
  const service = new TermVerdictService({
    getLearnerDayCompletion: completion, cache, academicPeriods: periods, window,
    timezone: 'America/Los_Angeles', clock: () => new Date(at), freshMs, logger: silent,
  });
  return { service, completion, cache };
}

const settle = () => new Promise((r) => setTimeout(r, 20));

describe('TermVerdictService day-off rows', () => {
  it('a row carries the household day off covering it, and null on a plain day', async () => {
    const completion = completionDouble({});
    const service = new TermVerdictService({
      getLearnerDayCompletion: completion, cache: new MemoryCache(), academicPeriods: periods,
      timezone: 'America/Los_Angeles', clock: () => new Date(NOW), logger: silent,
      householdSchedule: { except: [{ from: '2026-09-07', to: '2026-09-07', label: 'Labor Day', tier: 'stay-home' }] },
    });
    expect((await service.computeDay('kid', '2026-09-07')).dayOff).toEqual({ tier: 'stay-home', label: 'Labor Day' });
    expect((await service.computeDay('kid', '2026-09-08')).dayOff).toBeNull();
    const read = await service.read('kid');
    expect(read.days.find((d) => d.studyDay === TODAY).dayOff).toBeNull();
    expect(read.days.find((d) => d.studyDay === '2026-09-08')).toHaveProperty('dayOff', null);
  });
});

describe('TermVerdictService read stages', () => {
  it('computeDay runs inside stages.run({read:term-day, learnerId, key: studyDay})', async () => {
    const stages = { run: vi.fn((meta, fn) => fn()), stage: vi.fn((name, fn) => fn()) };
    const service = new TermVerdictService({
      getLearnerDayCompletion: completionDouble({}), cache: new MemoryCache(), academicPeriods: periods,
      timezone: 'America/Los_Angeles', clock: () => new Date(NOW), logger: silent, stages,
    });
    await service.computeDay('kid1', '2026-09-08');
    expect(stages.run).toHaveBeenCalledWith({ read: 'term-day', learnerId: 'kid1', key: '2026-09-08' }, expect.any(Function));
  });
});

describe('TermVerdictService.read', () => {
  it('today and yesterday are recomputed on read; older days are queued for the background and read pending meanwhile', async () => {
    const { service, completion } = build();
    const out = await service.read('kid');
    expect(out.term).toMatchObject({ termId: '2026-fall', from: '2026-09-01', to: '2026-12-18' });
    expect(completion.asked).toEqual(['2026-09-08', TODAY]);
    expect(out.days).toHaveLength(9);
    expect(out.days.at(-1)).toMatchObject({ studyDay: TODAY, state: 'met' });
    expect(out.days[0]).toMatchObject({ studyDay: '2026-09-01', state: 'unknown', reason: 'pending' });
    expect(out.pending).toBe(7);
    // …and the queue fills them in.
    await settle();
    const again = await service.read('kid');
    expect(again.pending).toBe(0);
    expect(again.days[0].state).toBe('met');
  });

  it('a day five days back is served from the file while yesterday is rewritten', async () => {
    const cache = new MemoryCache();
    const { service, completion } = build({ cache });
    await service.read('kid'); await settle();
    completion.asked.length = 0;
    // Tamper with the cached D-5 to prove it is not recomputed, and age yesterday.
    const doc = cache.docs.get('kid/2026-fall');
    doc.days['2026-09-04'].state = 'partial';
    doc.days['2026-09-08'].computedAt = '2026-09-09T00:00:00.000Z';
    doc.days[TODAY].computedAt = '2026-09-09T00:00:00.000Z';
    const out = await service.read('kid');
    expect(completion.asked).toEqual(['2026-09-08', TODAY]);
    expect(out.days.find((d) => d.studyDay === '2026-09-04').state).toBe('partial');
  });

  it('detail:true keeps each day\'s per-subject sections and weekly rows; the default read drops them', async () => {
    const { service } = build({ table: { [TODAY]: { state: 'complete', sections: [
      { subject: 'language', state: 'served', reason: null },
      { subject: 'scripture', state: 'excused', reason: 'weekly_satisfied', weekly: [{ unitId: 'cfm', subject: 'scripture', state: 'satisfied' }] },
    ] } } });
    const plain = await service.read('kid');
    expect(plain.days.at(-1).sections).toBeUndefined();
    const detailed = await service.read('kid', { detail: true });
    expect(detailed.days.at(-1)).toMatchObject({
      studyDay: TODAY,
      sections: [{ subject: 'language', state: 'served', reason: null }, { subject: 'scripture', state: 'excused', reason: 'weekly_satisfied' }],
      weekly: [{ unitId: 'cfm', subject: 'scripture', state: 'satisfied' }],
    });
  });

  it('a fresh row (computed within freshMs) is trusted, so the board can poll', async () => {
    const cache = new MemoryCache();
    const { service, completion } = build({ cache });
    await service.read('kid'); await settle();
    completion.asked.length = 0;
    await service.read('kid');
    expect(completion.asked).toEqual([]);
  });

  it('a completion input voids a fresh row, so a payout settled seconds after a day turns green sees it', async () => {
    const cache = new MemoryCache();
    let at = NOW;
    const completion = completionDouble({ [TODAY]: { state: 'incomplete', sections: [{ subject: 'math', state: 'obligated', reason: null }] } });
    const service = new TermVerdictService({
      getLearnerDayCompletion: completion, cache, academicPeriods: periods, window: { from: '2026-09-01' },
      timezone: 'America/Los_Angeles', clock: () => new Date(at), freshMs: 60_000, logger: silent,
    });
    await service.read('kid'); await service.read('other'); await settle();
    expect((await service.read('kid')).days.at(-1).state).not.toBe('met');

    at = `${TODAY}T18:00:10.000Z`;
    // The last sheet is graded: the day is complete now, ten seconds after the row was computed.
    const done = completionDouble();
    completion.execute = done.execute.bind(done);
    service.invalidate('kid');
    expect((await service.read('kid')).days.at(-1)).toMatchObject({ studyDay: TODAY, state: 'met' });
    // Only the learner whose work changed is recomputed.
    expect(done.asked).toEqual(['2026-09-08', TODAY]);
    await service.read('other');
    expect(done.asked).toEqual(['2026-09-08', TODAY]);
  });

  it('concurrent reads share one projection per live day, before the merge has landed (2026-11-10: ~50 s standings)', async () => {
    const { service, completion } = build();
    const reads = await Promise.all([service.read('kid', { detail: true }), service.read('kid'), service.read('kid', { detail: true })]);
    expect(completion.asked).toEqual(['2026-09-08', TODAY]);
    expect(reads[0].days.at(-1)).toMatchObject({ studyDay: TODAY, state: 'met' });
    expect(reads[2]).toEqual(reads[0]);
    // A read straight after, with the merge still queued behind the backfill, is shared too.
    await service.read('kid');
    expect(completion.asked).toEqual(['2026-09-08', TODAY]);
  });

  it('a shared live row is not reused across a completion input, and a failed one is retried', async () => {
    let fail = true;
    const completion = completionDouble();
    const execute = completion.execute.bind(completion);
    completion.execute = async (args) => { if (fail && !args.studyDay) { completion.asked.push('boom'); throw new Error('boom'); } return execute(args); };
    const service = new TermVerdictService({
      getLearnerDayCompletion: completion, cache: new MemoryCache(), academicPeriods: periods, window: { from: '2026-09-01' },
      timezone: 'America/Los_Angeles', clock: () => new Date(NOW), freshMs: 60_000, logger: silent,
    });
    await expect(service.read('kid')).rejects.toThrow('boom');
    fail = false;
    completion.asked.length = 0;
    const live = () => completion.asked.filter((d) => d === '2026-09-08' || d === TODAY);
    await service.read('kid');
    // Yesterday's row from the failed read is still shared; today is computed again.
    expect(live()).toEqual([TODAY]);
    await settle(); // the older days' backfill
    service.invalidate('kid');
    completion.asked.length = 0;
    await service.read('kid');
    expect(live()).toEqual(['2026-09-08', TODAY]);
  });

  it('a cache from an older ladder version is discarded whole', async () => {
    const cache = new MemoryCache();
    cache.docs.set('kid/2026-fall', { version: 0, computedAt: NOW, days: { '2026-09-02': { state: 'met', computedAt: NOW } } });
    const { service } = build({ cache });
    const out = await service.read('kid');
    expect(out.days.find((d) => d.studyDay === '2026-09-02').state).toBe('unknown');
    await settle();
    expect(cache.docs.get('kid/2026-fall').version).toBe(VERDICT_VERSION);
  });

  it('a faulted day is retried once its retryAfter passes, not before', async () => {
    const cache = new MemoryCache();
    const fault = { state: 'indeterminate', faults: [{ subject: 'math', reason: 'program_unavailable' }], sections: [{ subject: 'math', state: 'faulted', reason: 'program_unavailable' }] };
    const { service, completion } = build({ cache, table: { '2026-09-03': fault } });
    await service.read('kid'); await settle();
    expect(cache.docs.get('kid/2026-fall').days['2026-09-03']).toMatchObject({ state: 'unknown', reason: 'program_unavailable' });
    completion.asked.length = 0;
    await service.read('kid'); await settle();
    expect(completion.asked).not.toContain('2026-09-03');
    // Seven hours later the retry is due.
    const later = build({ cache, at: '2026-09-10T01:30:00.000Z', table: {} });
    await later.service.read('kid'); await settle();
    expect(later.completion.asked).toContain('2026-09-03');
    expect(later.cache.docs.get('kid/2026-fall').days['2026-09-03'].state).toBe('met');
  });

  it("today's cell is the LIVE completion, not a replay", async () => {
    const { service, completion } = build();
    const seen = [];
    const original = completion.execute.bind(completion);
    completion.execute = async (args) => { seen.push(args); return original(args); };
    await service.read('kid');
    // A replay passes `studyDay`; the live call passes none.
    expect(seen.find((a) => a.studyDay === undefined)).toBeTruthy();
    expect(seen.filter((a) => a.studyDay === TODAY)).toEqual([]);
  });

  it('weeks cover the whole term, including the empty tail', async () => {
    const { service } = build();
    const out = await service.read('kid');
    expect(out.weeks[0]).toMatchObject({ weekId: '2026-08-31', from: '2026-08-31', to: '2026-09-06' });
    expect(out.weeks.at(-1).weekId).toBe('2026-12-14');
    expect(out.weeks).toHaveLength(16);
    expect(out.weeks[0].state).toBe('exempt');
  });
});

describe('TermVerdictService.rebuild', () => {
  it('computes every day oldest-first and skips existing rows unless forced', async () => {
    const cache = new MemoryCache();
    const { service, completion } = build({ cache });
    const first = await service.rebuild('kid');
    expect(first.computed).toBe(9);
    expect(completion.asked).toEqual(['2026-09-01', '2026-09-02', '2026-09-03', '2026-09-04', '2026-09-05', '2026-09-06', '2026-09-07', '2026-09-08', TODAY]);
    completion.asked.length = 0;
    const second = await service.rebuild('kid');
    expect(second).toMatchObject({ computed: 0, skipped: 9 });
    const forced = await service.rebuild('kid', { force: true, from: '2026-09-07' });
    expect(forced.computed).toBe(3);
  });

  it('delete-then-rebuild reproduces the same rows', async () => {
    const cache = new MemoryCache();
    const { service } = build({ cache, table: { '2026-09-05': { state: 'no_work_today', sections: [{ subject: 'math', state: 'excused', reason: 'not_a_school_day' }] } } });
    await service.rebuild('kid');
    const before = structuredClone(cache.docs.get('kid/2026-fall').days);
    cache.docs.clear();
    await service.rebuild('kid');
    expect(cache.docs.get('kid/2026-fall').days).toEqual(before);
    expect(before['2026-09-05']).toMatchObject({ state: 'exempt', reason: 'not_a_school_day', weekday: 6 });
  });

  it('a day that throws is recorded as unknown with a retry, and the run continues', async () => {
    const cache = new MemoryCache();
    const { service } = build({ cache, table: { '2026-09-03': new Error('plex down') } });
    const out = await service.rebuild('kid');
    expect(out.computed).toBe(9);
    const rows = cache.docs.get('kid/2026-fall').days;
    expect(rows['2026-09-03']).toMatchObject({ state: 'unknown', reason: 'replay_failed', error: 'plex down' });
    expect(rows['2026-09-03'].retryAfter).toBeTruthy();
    expect(rows['2026-09-04'].state).toBe('met');
  });

  it('writes in batches of ten, so a crash keeps what it had', async () => {
    const cache = new MemoryCache();
    const { service } = build({ cache, at: '2026-09-25T18:00:00.000Z' });
    await service.rebuild('kid');
    expect(cache.writes).toBe(3); // 25 days → 10 + 10 + 5
  });
});

describe('TermVerdictService.dayRow', () => {
  const cachedDoc = (days) => ({ version: VERDICT_VERSION, computedAt: NOW, days });

  it('reads a day before yesterday from the cache, without a replay', async () => {
    const cache = new MemoryCache();
    await cache.write('kid', '2026-fall', cachedDoc({ '2026-09-03': { state: 'none', reason: null, served: 0, asked: 2, computedAt: NOW } }));
    const { service, completion } = build({ cache });
    expect(await service.dayRow('kid', '2026-09-03')).toMatchObject({ state: 'none', served: 0, asked: 2 });
    expect(completion.asked).toEqual([]);
  });

  it('replays a missing older day once and keeps it in the cache', async () => {
    const { service, completion, cache } = build();
    expect(await service.dayRow('kid', '2026-09-03')).toMatchObject({ state: 'met' });
    await settle();
    expect(await service.dayRow('kid', '2026-09-03')).toMatchObject({ state: 'met' });
    expect(completion.asked).toEqual(['2026-09-03']);
    expect((await cache.read('kid', '2026-fall')).days['2026-09-03']).toMatchObject({ state: 'met' });
  });

  it('recomputes yesterday and today even when cached', async () => {
    const cache = new MemoryCache();
    await cache.write('kid', '2026-fall', cachedDoc({ '2026-09-08': { state: 'none', served: 0, asked: 1, computedAt: NOW } }));
    const { service, completion } = build({ cache });
    expect(await service.dayRow('kid', '2026-09-08')).toMatchObject({ state: 'met' });
    expect(completion.asked).toEqual(['2026-09-08']);
  });

  it('replays a cached unknown whose retry is due', async () => {
    const cache = new MemoryCache();
    await cache.write('kid', '2026-fall', cachedDoc({ '2026-09-03': { state: 'unknown', reason: 'replay_failed', served: 0, asked: 0, retryAfter: '2026-09-05T00:00:00.000Z' } }));
    const { service, completion } = build({ cache });
    expect(await service.dayRow('kid', '2026-09-03')).toMatchObject({ state: 'met' });
    expect(completion.asked).toEqual(['2026-09-03']);
  });
});

describe('TermVerdictService live household calendar', () => {
  it('reads a getter per call', async () => {
    let current = null;
    const service = new TermVerdictService({
      getLearnerDayCompletion: completionDouble({}), cache: new MemoryCache(), academicPeriods: periods,
      timezone: 'America/Los_Angeles', clock: () => new Date(NOW), logger: silent,
      householdSchedule: () => current,
    });
    expect((await service.computeDay('kid', '2026-09-07')).dayOff).toBeNull();
    current = { except: [{ from: '2026-09-07', to: '2026-09-07', label: 'Labor Day', tier: 'stay-home' }] };
    expect((await service.computeDay('kid', '2026-09-07')).dayOff).toEqual({ tier: 'stay-home', label: 'Labor Day' });
  });
});

describe('invalidate reaches the shared completion read', () => {
  it('forwards new evidence for a learner to getLearnerDayCompletion.invalidate', () => {
    const forwarded = [];
    const service = new TermVerdictService({
      getLearnerDayCompletion: { execute: async () => ({}), invalidate: (id) => forwarded.push(id) },
      cache: { read: async () => null, write: async () => {} },
      academicPeriods: { listPeriods: () => [] },
      logger: { warn() {}, debug() {} },
    });
    service.invalidate('learner1');
    service.invalidate('');
    expect(forwarded).toEqual(['learner1']);
  });
});

describe('TermVerdictService live days are computed together (2026-12-01: ~2 s board term reads)', () => {
  it('today and yesterday are projected concurrently, not one after the other', async () => {
    const started = [];
    let release;
    const gate = new Promise((r) => { release = r; });
    const completion = {
      async execute({ learnerId, studyDay = null }) {
        started.push(studyDay ?? TODAY);
        await gate;
        return { learnerId, studyDate: studyDay ?? TODAY, excused: [], faults: [], state: 'complete', sections: [] };
      },
    };
    const service = new TermVerdictService({
      getLearnerDayCompletion: completion, cache: new MemoryCache(), academicPeriods: periods,
      window: { from: '2026-09-01' }, timezone: 'America/Los_Angeles', clock: () => new Date(NOW), logger: silent,
    });
    const reading = service.read('kid');
    await settle();
    expect(started.sort()).toEqual(['2026-09-08', TODAY]);
    release();
    expect((await reading).days.at(-1).studyDay).toBe(TODAY);
  });
});

describe('TermVerdictService.invalidateAll', () => {
  it('voids every learner\'s fresh live rows (a calendar or plan edit announces no learner)', async () => {
    let at = NOW;
    const completion = completionDouble();
    const service = new TermVerdictService({
      getLearnerDayCompletion: completion, cache: new MemoryCache(), academicPeriods: periods,
      window: { from: '2026-09-01' }, timezone: 'America/Los_Angeles', clock: () => new Date(at), logger: silent,
    });
    await service.read('kid'); await service.read('other'); await settle();
    at = `${TODAY}T18:00:10.000Z`;
    completion.asked.length = 0;
    service.invalidateAll();
    await service.read('kid'); await service.read('other');
    expect(completion.asked.sort()).toEqual(['2026-09-08', '2026-09-08', TODAY, TODAY]);
  });
});
