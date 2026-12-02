import { describe, it, expect, vi } from 'vitest';
import { OccasionsService } from './OccasionsService.mjs';

const LIVING = 'fleet:living-tv';
const OFFICE = 'fleet:office-tv';
const NOW = Date.parse('2026-12-01T20:00:00Z');

function row(day, time, contentId, extra = {}) {
  return { startedAt: `${day}T${time}Z`, localTime: `${day} ${time}`, deviceId: LIVING, contentId, kind: 'video', ...extra };
}

const SUNDAYS = ['2026-11-01', '2026-11-08', '2026-11-15', '2026-11-22', '2026-11-29'];
const WEEKDAYS = ['2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05', '2026-11-06', '2026-11-09'];
const ROWS = [
  ...SUNDAYS.flatMap((day) => [row(day, '16:30:00', 'plex:10'), row(day, '16:40:00', 'plex:11')]),
  ...WEEKDAYS.map((day) => row(day, '08:20:00', 'plex:20', { deviceId: OFFICE })),
  // Played only on a laptop browser, on five days.
  ...WEEKDAYS.slice(0, 5).map((day) => row(day, '20:00:00', 'plex:30', { deviceId: 'browser:laptop' })),
  // Played on two days in the last week (a list just come into season).
  row('2026-11-27', '18:00:00', 'plex:40'), row('2026-11-29', '18:00:00', 'plex:40'),
];
const LISTS = [
  { id: 'agenda:evening', kind: 'agenda', title: 'Family Evening', weekly: true, entries: [{ input: 'plex:10' }] },
  { id: 'program:mornings', kind: 'program', title: 'Mornings', entries: [{ input: 'plex:20' }] },
  { id: 'program:unused', kind: 'program', title: 'Unused', entries: [{ input: 'plex:99' }] },
];

function memoryStore(initial = null) {
  let doc = initial;
  return { load: vi.fn(async () => doc), save: vi.fn(async (_hid, next) => { doc = next; }), get doc() { return doc; } };
}

function gateway(answer) {
  return {
    isConfigured: () => true,
    evaluate: vi.fn(async (state) => {
      const a = typeof answer === 'function' ? answer(state) : answer;
      return { model: 'jev-test', answers: { kind: { type: 'choice', ...a } } };
    }),
  };
}

function service({ store = memoryStore(), decisions = gateway({ choice: 'living', confidence: 0.9 }), lists = LISTS } = {}) {
  const logger = { info: vi.fn(), warn: vi.fn(), debug: vi.fn() };
  return {
    store, decisions, logger,
    svc: new OccasionsService({
      lists: { lists: async () => lists },
      playLedger: { plays: vi.fn(async () => ROWS) },
      store, decisions, logger,
      nowLocal: () => '2026-12-01 12:00:00',
      clock: () => NOW,
    }),
  };
}

describe('OccasionsService.rebuild', () => {
  it('decides by hard rule without a call, and asks the gateway once for each of the rest', async () => {
    const { svc, store, decisions, logger } = service();
    const result = await svc.rebuild({ householdId: 'h1' });
    expect(result).toMatchObject({ rebuilt: true, calls: 2 });
    expect(decisions.evaluate).toHaveBeenCalledTimes(2);
    const things = decisions.evaluate.mock.calls.map(([state]) => state.thing);
    expect(things.some((t) => t.includes('Unused'))).toBe(false);
    const question = decisions.evaluate.mock.calls[0][1].kind;
    expect(question.type).toBe('choice');
    expect(Object.keys(question.options)).toEqual(['living', 'automatic', 'ambient', 'seasonal', 'dormant', 'one_off']);
    const unused = store.doc.occasions.find((o) => o.id === 'program:unused');
    expect(unused).toMatchObject({ verdict: 'dormant', decidedBy: 'rule', confidence: null });
    const evening = store.doc.occasions.find((o) => o.id === 'agenda:evening');
    expect(evening).toMatchObject({ verdict: 'living', mode: 'pick', usualScreen: LIVING, usualWeekdays: ['Sun'], usualHour: 16.5, target: 'agenda:evening' });
    expect(store.doc.model).toBe('jev-test');
    expect(logger.info).toHaveBeenCalledWith('media.occasions.rebuilt', expect.objectContaining({ candidates: 4, living: 2, dormant: 1, calls: 2 }));
  });

  it('a verdict under 0.6 confidence is uncertain and gets no tile', async () => {
    const { svc, store } = service({ decisions: gateway({ choice: 'living', confidence: 0.55 }) });
    await svc.rebuild({ householdId: 'h1' });
    expect(store.doc.occasions.filter((o) => o.decidedBy === 'gateway').every((o) => o.verdict === 'uncertain')).toBe(true);
    expect((await svc.list({ householdId: 'h1', now: '2026-11-29 16:30' })).occasions).toEqual([]);
  });

  it('an answer that is not one of the options is uncertain', async () => {
    const { svc, store } = service({ decisions: gateway({ choice: 'constructor', confidence: 0.95 }) });
    await svc.rebuild({ householdId: 'h1' });
    expect(store.doc.occasions.filter((o) => o.decidedBy === 'gateway').every((o) => o.verdict === 'uncertain')).toBe(true);
  });

  it('a programme played only on a laptop browser gets no Start target and is offered as Pick', async () => {
    const lists = [{ id: 'program:laptop', kind: 'program', title: 'Laptop', entries: [{ input: 'plex:30' }] }];
    const { svc, store } = service({ lists });
    await svc.rebuild({ householdId: 'h1' });
    const laptop = store.doc.occasions.find((o) => o.id === 'program:laptop');
    expect(laptop).toMatchObject({ usualScreen: null, mode: 'pick' });
  });

  it('a watchlist played mostly on a phone gets no Start: it falls to Pick', async () => {
    const lists = [{ id: 'watchlist:handset', kind: 'watchlist', title: 'Talks', entries: [{ input: 'plex:20' }] }];
    const store = memoryStore();
    const decisions = gateway({ choice: 'living', confidence: 0.9 });
    const svc = new OccasionsService({
      lists: { lists: async () => lists },
      playLedger: { plays: async () => ROWS },
      store, decisions, logger: { info: vi.fn(), warn: vi.fn(), debug: vi.fn() },
      screens: { typeOf: async (id) => (id === OFFICE ? 'phone' : null) },
      nowLocal: () => '2026-12-01 12:00:00', clock: () => NOW,
    });
    await svc.rebuild({ householdId: 'h1' });
    expect(store.doc.occasions.find((o) => o.id === 'watchlist:handset')).toMatchObject({ usualScreen: null, mode: 'pick' });
  });

  it('a list played on two days last week is judged by the gateway, not called dormant', async () => {
    const lists = [{ id: 'program:recent', kind: 'program', title: 'Recent', entries: [{ input: 'plex:40' }] }];
    const { svc, store, decisions } = service({ lists, decisions: gateway({ choice: 'seasonal', confidence: 0.8 }) });
    await svc.rebuild({ householdId: 'h1' });
    expect(decisions.evaluate).toHaveBeenCalledTimes(1);
    expect(store.doc.occasions.find((o) => o.id === 'program:recent')).toMatchObject({ verdict: 'seasonal', decidedBy: 'gateway' });
  });

  it('a failing gateway leaves the stored file untouched', async () => {
    const yesterday = { builtAt: '2026-11-30T03:00:00.000Z', model: 'jev-old', occasions: [{ id: 'agenda:evening', verdict: 'living', target: 'agenda:evening', mode: 'pick' }] };
    const store = memoryStore(yesterday);
    const decisions = { isConfigured: () => true, evaluate: vi.fn(async () => { throw new Error('gateway down'); }) };
    const { svc, logger } = service({ store, decisions });
    expect(await svc.rebuild({ householdId: 'h1' })).toMatchObject({ rebuilt: false, reason: 'gateway-failed' });
    expect(store.save).not.toHaveBeenCalled();
    expect(store.doc).toBe(yesterday);
    expect(logger.warn).toHaveBeenCalledWith('media.occasions.rebuild-failed', expect.objectContaining({ error: 'gateway down' }));
  });

  it('rebuildIfStale leaves a file younger than a day alone', async () => {
    const store = memoryStore({ builtAt: new Date(NOW - 3600000).toISOString(), occasions: [] });
    const { svc, decisions } = service({ store });
    expect(await svc.rebuildIfStale({ householdId: 'h1' })).toEqual({ rebuilt: false, reason: 'fresh' });
    expect(decisions.evaluate).not.toHaveBeenCalled();
  });
});

describe('OccasionsService.list', () => {
  it("puts Sunday's occasion first on a Sunday afternoon and not on a Tuesday morning", async () => {
    const { svc } = service();
    await svc.rebuild({ householdId: 'h1' });
    const sunday = await svc.list({ householdId: 'h1', deviceId: LIVING, now: '2026-11-29 16:15:00' });
    expect(sunday.occasions.map((o) => o.id)).toEqual(['agenda:evening', 'program:mornings']);
    const tuesday = await svc.list({ householdId: 'h1', deviceId: OFFICE, now: '2026-12-01 08:30:00' });
    expect(tuesday.occasions[0].id).toBe('program:mornings');
    expect(tuesday.occasions[0]).toMatchObject({ mode: 'start', usualScreen: OFFICE, name: 'Mornings', kind: 'program' });
  });

  it('never calls the gateway, and answers empty before the first rebuild', async () => {
    const { svc, decisions } = service();
    expect(await svc.list({ householdId: 'h1' })).toEqual({ builtAt: null, occasions: [] });
    expect(decisions.evaluate).not.toHaveBeenCalled();
  });
});
