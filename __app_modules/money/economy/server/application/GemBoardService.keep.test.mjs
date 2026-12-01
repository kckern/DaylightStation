// @vitest-environment node
// The Gem Board's kept answer: shared while nothing has changed, dropped by
// evidence, never kept when overtaken, and never served to a `fresh` read.
import { describe, it, expect, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { GemBoardService } from './GemBoardService.mjs';
import { EarningsPreviewService } from './EarningsPreviewService.mjs';
import { createEarningsRouter } from '../api/earnings.mjs';
import { validateRuleset } from '../domain/earnings/index.mjs';
import { GEM_BOARD_EVIDENCE_TOPICS, watchGemBoardEvidence } from '../composition/earnings.mjs';

const silent = { info() {}, warn() {}, error() {}, debug() {} };
const RULES = validateRuleset({
  revision: 1,
  rules: [{ id: 'moved', label: 'Moved', kind: 'ring-days', days: 2, reward: { gems: 1 }, gem: { category: 'exercise', label: 'Exercise' } }],
});

const deferred = () => { let resolve; let reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
const pricedWeek = (n) => ({
  windows: { school: { from: '2026-11-02', to: '2026-11-08' } }, contestClosed: false, rulesRevision: 1, today: '2026-11-04',
  learners: [{ learnerId: 'kid1', learnerName: 'Kid 1', lines: [], totals: { silver: n, gems: 0 }, work: {} }],
});

function build({ rules = RULES, keepMs = 60_000, roster } = {}) {
  let t = 1_000_000;
  const calls = [];
  const preview = {
    currentStudyDay: () => '2026-11-04',
    roster: vi.fn(async (args) => { calls.push(args); return roster ? roster(args, calls.length) : pricedWeek(calls.length); }),
  };
  const ruleset = { current: rules };
  const economy = {
    hasUser: () => true,
    getHistory: vi.fn(async () => []),
    peekBalance: vi.fn(async () => ({ silver: 0, gold: 0, gems: 2 })),
  };
  const svc = new GemBoardService({
    preview, rules: { get: async () => ruleset.current }, economy, config: { catalog: () => ({ mode: 'live' }) },
    logger: silent, now: () => t, keepMs,
  });
  return { svc, preview, economy, calls, ruleset, advance: (ms) => { t += ms; } };
}

describe('GemBoardService kept answer', () => {
  it('prices the week once for repeated shared reads, and hands each reader its own copy', async () => {
    const { svc, preview } = build();
    const a = await svc.board();
    const original = JSON.stringify(a);
    a.learners[0].learnerId = 'scribbled';
    const b = await svc.board();
    expect(preview.roster).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(b)).toBe(original);
    expect(svc.stats()).toMatchObject({ computed: 1, kept: 1 });
  });

  it('drops the kept board on invalidate()', async () => {
    const { svc, preview } = build();
    await svc.board();
    svc.invalidate('economy.coins-changed');
    await svc.board();
    expect(preview.roster).toHaveBeenCalledTimes(2);
  });

  it('recomputes once the backstop age has passed', async () => {
    const { svc, preview, advance } = build({ keepMs: 60_000 });
    await svc.board();
    advance(59_000);
    await svc.board();
    expect(preview.roster).toHaveBeenCalledTimes(1);
    advance(2_000);
    await svc.board();
    expect(preview.roster).toHaveBeenCalledTimes(2);
  });

  it('never serves a fresh read from the kept board: it reads the evidence now', async () => {
    const { svc, preview, calls } = build();
    await svc.board();
    await svc.board({ fresh: true });
    expect(preview.roster).toHaveBeenCalledTimes(2);
    expect(calls[1]).toMatchObject({ fresh: true });
    // ...and what it read becomes the kept board for shared readers.
    const after = await svc.board();
    expect(preview.roster).toHaveBeenCalledTimes(2);
    expect(after.learners).toHaveLength(1);
  });

  it('a new earn-rules revision is a different board', async () => {
    const { svc, preview, ruleset } = build();
    await svc.board();
    ruleset.current = { ...RULES, revision: 2 };
    await svc.board();
    expect(preview.roster).toHaveBeenCalledTimes(2);
  });

  it('shared readers arriving together join one computation', async () => {
    const gate = deferred();
    const { svc, preview } = build({ roster: async () => { await gate.promise; return pricedWeek(1); } });
    const reads = [svc.board(), svc.board(), svc.board()];
    await Promise.resolve();
    gate.resolve();
    await Promise.all(reads);
    expect(preview.roster).toHaveBeenCalledTimes(1);
    expect(svc.stats()).toMatchObject({ computed: 1, joined: 2 });
  });

  it('a fresh read never joins a computation someone else started, even a fresh one a moment old', async () => {
    const gates = [deferred(), deferred(), deferred()];
    const { svc, preview, calls } = build({ roster: async (_a, n) => { await gates[n - 1].promise; return pricedWeek(n); } });
    const first = svc.board({ fresh: true });
    await Promise.resolve();
    const second = svc.board({ fresh: true }); // same instant: still its own read
    await Promise.resolve();
    const shared = svc.board(); // a shared reader may join either
    await Promise.resolve();
    gates.forEach((g) => g.resolve());
    await Promise.all([first, second, shared]);
    expect(preview.roster).toHaveBeenCalledTimes(2);
    expect(calls.every((c) => c.fresh === true)).toBe(true);
  });

  it('a fresh read does not join a shared (non-fresh) computation', async () => {
    const gates = [deferred(), deferred()];
    const { svc, preview, calls } = build({ roster: async (_a, n) => { await gates[n - 1].promise; return pricedWeek(n); } });
    const shared = svc.board();
    await Promise.resolve();
    const fresh = svc.board({ fresh: true });
    await Promise.resolve();
    gates.forEach((g) => g.resolve());
    await Promise.all([shared, fresh]);
    expect(preview.roster).toHaveBeenCalledTimes(2);
    expect(calls[1]).toMatchObject({ fresh: true });
  });

  it('a computation overtaken by an invalidation answers its own readers but is not kept, and later readers do not join it', async () => {
    const gates = [deferred(), deferred(), deferred()];
    const { svc, preview } = build({ roster: async (_a, n) => { await gates[n - 1].promise; return pricedWeek(n); } });
    const before = svc.board();
    await Promise.resolve();
    svc.invalidate('school');
    const after = svc.board(); // must not join the overtaken one
    await Promise.resolve();
    gates[0].resolve(); gates[1].resolve();
    expect((await before).learners[0]).toBeTruthy();
    await after;
    expect(preview.roster).toHaveBeenCalledTimes(2);
    // The second (post-invalidation) answer was kept; the first was not.
    await svc.board();
    expect(preview.roster).toHaveBeenCalledTimes(2);
  });

  it('an older computation finishing late never replaces a newer kept board', async () => {
    const gates = [deferred(), deferred()];
    const { svc, preview, advance } = build({ roster: async (_a, n) => { await gates[n - 1].promise; return pricedWeek(n * 10); } });
    const old = svc.board();
    await Promise.resolve();
    advance(2_000);
    const fresh = svc.board({ fresh: true });
    await Promise.resolve();
    gates[1].resolve();
    await fresh;
    gates[0].resolve();
    await old;
    const kept = await svc.pricedWeek();
    expect(kept.learners[0].totals.silver).toBe(20);
    expect(preview.roster).toHaveBeenCalledTimes(2);
  });

  it('a failed computation is not kept', async () => {
    let fail = true;
    const { svc, preview } = build({ roster: async () => { if (fail) throw new Error('school down'); return pricedWeek(1); } });
    await expect(svc.board()).rejects.toThrow('school down');
    fail = false;
    await svc.board();
    expect(preview.roster).toHaveBeenCalledTimes(2);
  });

  it('a caller-held roster bypasses the kept board entirely', async () => {
    const { svc, preview } = build();
    await svc.board({ roster: pricedWeek(7) });
    await svc.board({ roster: pricedWeek(7) });
    expect(preview.roster).not.toHaveBeenCalled();
  });

  it('pricedWeek() and board() share one computation', async () => {
    const { svc, preview } = build();
    const [week, board] = await Promise.all([svc.pricedWeek(), svc.board()]);
    expect(preview.roster).toHaveBeenCalledTimes(1);
    expect(week.learners[0].learnerId).toBe('kid1');
    expect(board.learners).toHaveLength(1);
  });

  it('logs a stage breakdown at debug for each computation', async () => {
    const debug = [];
    const { preview, economy } = build();
    const svc = new GemBoardService({ preview, rules: { get: async () => RULES }, economy, config: { catalog: () => ({ mode: 'live' }) },
      logger: { ...silent, debug: (e, d) => debug.push([e, d]) } });
    await svc.board();
    await svc.board();
    const reads = debug.filter(([e]) => e === 'economy.gems.board.read');
    expect(reads.map(([, d]) => d.served)).toEqual(['computed', 'kept']);
    expect(reads[0][1].stages).toEqual(expect.objectContaining({ rulesMs: expect.any(Number), rosterMs: expect.any(Number), lifetimeMs: expect.any(Number), buildMs: expect.any(Number) }));
  });
});

describe('EarningsPreviewService.invalidateAchievements', () => {
  it('drops the minute-shared achievement copy, so the next shared read reads the evidence again', async () => {
    const week = vi.fn(async ({ learnerIds }) => ({ learners: Object.fromEntries(learnerIds.map((id) => [id, { days: {}, milestones: {} }])), contests: {}, unavailable: [] }));
    const preview = new EarningsPreviewService({
      rules: { get: async () => validateRuleset({ revision: 1, rules: [{ id: 'p', label: 'Practice', kind: 'activity-days', match: { activity: 'piano-practice' }, reward: { gems: 1 } }] }) },
      schoolEvidence: { async schoolWeek() { return {}; } },
      ringEvidence: { async standings({ learnerIds }) { return learnerIds.map((learnerId) => ({ learnerId, rings: 0, sessions: [] })); } },
      achievementEvidence: { week },
      learners: async () => [{ id: 'kid1', name: 'Kid 1' }],
      clock: () => new Date('2026-11-04T20:00:00.000Z'), timezone: 'America/Los_Angeles', logger: silent,
    });
    await preview.roster();
    await preview.roster();
    expect(week).toHaveBeenCalledTimes(1);
    preview.invalidateAchievements();
    await preview.roster();
    expect(week).toHaveBeenCalledTimes(2);
  });
});

describe('watchGemBoardEvidence', () => {
  it('drops the kept board and the shared achievement copy on every evidence topic, and stops cleanly', () => {
    const handlers = new Map();
    const bus = { subscribe: (topic, fn) => { handlers.set(topic, fn); return () => handlers.delete(topic); } };
    const gemBoard = { invalidate: vi.fn() };
    const preview = { invalidateAchievements: vi.fn() };
    const watch = watchGemBoardEvidence({ eventBus: bus, gemBoard, preview, logger: silent });
    expect(GEM_BOARD_EVIDENCE_TOPICS).toEqual(expect.arrayContaining([
      'economy.coins-changed', 'school', 'school.session.outcome-recorded', 'piano.lesson.completed', 'fitness.session.ended',
      'state-gates',
    ]));
    for (const topic of GEM_BOARD_EVIDENCE_TOPICS) handlers.get(topic)({ learnerId: 'kid1' });
    expect(gemBoard.invalidate).toHaveBeenCalledTimes(GEM_BOARD_EVIDENCE_TOPICS.length);
    expect(preview.invalidateAchievements).toHaveBeenCalledTimes(GEM_BOARD_EVIDENCE_TOPICS.length);
    expect(gemBoard.invalidate).toHaveBeenCalledWith('economy.coins-changed');
    watch.stop();
    expect(handlers.size).toBe(0);
  });

  it('a state-gates observation (a ring earned mid-workout) clears the kept board', async () => {
    const handlers = new Map();
    const bus = { subscribe: (topic, fn) => { handlers.set(topic, fn); return () => handlers.delete(topic); } };
    const { svc, preview } = build();
    watchGemBoardEvidence({ eventBus: bus, gemBoard: svc, preview: { invalidateAchievements() {} } });
    await svc.board();
    handlers.get('state-gates')({ schema: 'daylight.state-gates-event/v1', gateId: 'fitness.weekly-rings' });
    await svc.board();
    expect(preview.roster).toHaveBeenCalledTimes(2);
  });

  it('logs nothing to the console by default when a drop fails', () => {
    const handlers = new Map();
    const bus = { subscribe: (topic, fn) => { handlers.set(topic, fn); return () => {}; } };
    const spy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    watchGemBoardEvidence({ eventBus: bus, gemBoard: { invalidate() { throw new Error('boom'); } }, preview: null });
    handlers.get('school')({});
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it('is a no-op without a bus', () => {
    expect(() => watchGemBoardEvidence({ eventBus: null, gemBoard: { invalidate() {} }, preview: {} }).stop()).not.toThrow();
  });
});

describe('GET /earnings/preview', () => {
  it('serves the Gem Board\'s shared priced week when the board is wired', async () => {
    const earningsPreview = { preview: vi.fn(), roster: vi.fn(async () => pricedWeek(1)) };
    const gemBoard = { board: vi.fn(), pricedWeek: vi.fn(async () => pricedWeek(9)) };
    const app = express();
    app.use('/earnings', createEarningsRouter({ earningsPreview, earnRules: { describe: async () => ({}) }, gemBoard, logger: silent }));
    const res = await request(app).get('/earnings/preview?week=2026-11-04');
    expect(res.status).toBe(200);
    expect(res.body.learners[0].totals.silver).toBe(9);
    expect(gemBoard.pricedWeek).toHaveBeenCalledWith({ week: '2026-11-04' });
    expect(earningsPreview.roster).not.toHaveBeenCalled();
  });
});
