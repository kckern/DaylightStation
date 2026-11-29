// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';
import { makeMarket } from '../../testing/marketTestkit.mjs';
import { CorrectionsService } from './CorrectionsService.mjs';
import { walletId, houseId } from '../../domain/market/journal.mjs';
import { JournalEconomyDatastore } from '../../adapters/persistence/JournalEconomyDatastore.mjs';
import { EconomyService } from '../EconomyService.mjs';
import { PayoutService } from '../PayoutService.mjs';
import { payoutSettleWeek } from './settleWeek.mjs';
import { journalWeekPaid } from './weekPaid.mjs';

const quiet = { info() {}, warn() {}, error() {}, debug() {} };
const CURRENCIES = { silver: { precision: 0, mint_by: ['payout'] }, gold: { precision: 6 }, gems: { precision: 0 } };
// UTC household with a 4am boundary.
const studyDayFor = (ms) => new Date(ms - 4 * 3600000).toISOString().slice(0, 10);
const mondayOf = (day) => { const d = new Date(`${day}T00:00:00Z`); d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7)); return d.toISOString().slice(0, 10); };

/**
 * The real payout over the journal: PayoutService → EconomyService.mint →
 * JournalEconomyDatastore → the market ledger. `lines` is what the earnings
 * preview says each person earned per week: { 'kid-one:2026-11-23': [{ rule, silver, gems? }] }.
 */
function payoutStack(m, lines, { people = ['kid-one', 'kid-two'], mode = 'live' } = {}) {
  const users = new Set(people);
  const wallets = new Map();
  const datastore = new JournalEconomyDatastore({ legacy: { readWallet: (id) => wallets.get(id) ?? null, writeWallet: (id, w) => { wallets.set(id, w); } }, ledger: m.ledger, hasUser: (id) => users.has(id) });
  let n = 0;
  const economy = new EconomyService({ datastore, configProjection: { policy: () => ({}), hasUser: (id) => users.has(id) }, clock: () => new Date(m.clock.now), logger: quiet, newTransactionId: () => `legacy_${++n}` });
  const state = { mode };
  const preview = {
    async preview({ learnerId, week }) {
      const monday = mondayOf(week);
      return {
        learnerId,
        windows: { school: { from: monday, to: monday } },
        lines: (lines[`${learnerId}:${monday}`] || []).map((l) => ({ ruleId: l.rule, kind: l.kind || 'unit', status: l.status || 'earned', amount: { silver: l.silver || 0, gems: l.gems || 0 }, ref: `earn:${learnerId}:${l.rule}:${monday}:on-time`, timeliness: 'on-time' })),
      };
    },
    roster: async () => ({ learners: [] }),
    currentStudyDay: () => studyDayFor(m.clock.now),
  };
  const payout = new PayoutService({ preview, economy, config: { catalog: () => ({ mode: state.mode }) }, logger: quiet });
  return { payout, economy, state, settleWeek: payoutSettleWeek(payout), weekPaid: journalWeekPaid({ ledger: m.ledger, studyDayFor }), history: (id) => datastore.readAllTransactions(id) };
}

function payoutSetup({ lines = {}, owed = null, people = ['kid-one', 'kid-two'], mode = 'live' } = {}) {
  const m = makeMarket({ currencies: CURRENCIES });
  const stack = payoutStack(m, lines, { people, mode });
  // What the preview says is owed: the earned lines' silver, unless overridden.
  const owedOf = (p, w) => {
    if (owed) { const v = owed[`${p}:${mondayOf(w)}`]; return v === null ? null : { silver: v ?? 0 }; }
    return { silver: (lines[`${p}:${mondayOf(w)}`] || []).filter((l) => !l.status || l.status === 'earned').reduce((a, l) => a + (l.silver || 0), 0) };
  };
  let n = 0;
  const logger = { info: vi.fn(), warn: vi.fn() };
  const svc = new CorrectionsService({ ledger: m.ledger, earnings: { weekPaid: stack.weekPaid, weekOwed: async (p, w) => owedOf(p, w), settleWeek: stack.settleWeek }, people: { list: async () => people }, closeRate: () => 0.1, newId: () => `b${++n}`, logger, ledgerStore: () => ledger.store });
  const ledger = { store: 'journal' };
  const bal = (p, c) => m.ledger.balance(walletId(p, c));
  const failNextBatchSave = () => {
    const orig = m.store.updateState.bind(m.store);
    m.store.updateState = (name, fn) => {
      if (name === 'batches') { m.store.updateState = orig; return Promise.reject(new Error('disk gone')); }
      return orig(name, fn);
    };
  };
  let k = 0;
  const spend = (person, cur, amount) => m.ledger.post({ type: 'adjust', ref: `spent:${++k}`, authorizedBy: { kind: 'system', job: 'test' }, lines: [{ account: walletId(person, cur), delta: -amount, tranche: 'earned' }, { account: houseId('adjust', cur), delta: amount }] });
  return { ...m, ...stack, svc, logger, bal, failNextBatchSave, lines, spend, setStore: (v) => { ledger.store = v; } };
}

function setup({ paid = {}, owed = {}, people = ['kid-one', 'kid-two'], overrides = {}, ledgerStore = 'journal' } = {}) {
  const m = makeMarket(overrides);
  const earnings = {
    weekPaid: async (p, w) => ({ silver: paid[`${p}:${w}`] ?? 0 }),
    weekOwed: async (p, w) => ({ silver: owed[`${p}:${w}`] ?? 0 }),
  };
  let n = 0;
  const logger = { info: vi.fn(), warn: vi.fn() };
  const svc = new CorrectionsService({ ledger: m.ledger, earnings, people: { list: async () => people }, closeRate: () => 0.1, newId: () => `b${++n}`, logger, ledgerStore: () => ledgerStore });
  const bal = (p, c) => m.ledger.balance(walletId(p, c));
  // The next save of the batches collection fails (a crash after the posting).
  const failNextBatchSave = () => {
    const orig = m.store.updateState.bind(m.store);
    m.store.updateState = (name, fn) => {
      if (name === 'batches') { m.store.updateState = orig; return Promise.reject(new Error('disk gone')); }
      return orig(name, fn);
    };
  };
  const sys = { kind: 'system', job: 'test' };
  const spend = (person, cur, amount, tranche, ref) => m.ledger.post({ type: 'adjust', ref, authorizedBy: sys, lines: [{ account: walletId(person, cur), delta: -amount, tranche }, { account: houseId('adjust', cur), delta: amount }] });
  return { ...m, svc, logger, bal, failNextBatchSave, spend, sys };
}

describe('CorrectionsService: adjust', () => {
  it('plans without posting, then applies into the balance', async () => {
    const t = setup();
    const b = await t.svc.plan({ kind: 'adjust', actor: 'grown-up', person: 'kid-one', currency: 'silver', delta: 7, reason: 'missed chore' });
    expect(b).toMatchObject({ id: 'b1', kind: 'adjust', status: 'planned', journalCount: 0, people: [{ person: 'kid-one', writtenOff: 0 }] });
    expect(t.bal('kid-one', 'silver')).toBe(0);
    const done = await t.svc.apply({ id: 'b1', actor: 'grown-up' });
    expect(done.status).toBe('applied');
    expect(done.postedRefs).toEqual(['batch:b1:kid-one:silver']);
    expect(t.bal('kid-one', 'silver')).toBe(7);
    expect(t.ledger.balance(houseId('adjust', 'silver'))).toBe(-7);
    const txn = t.ledger.findByRef('batch:b1:kid-one:silver');
    expect(txn).toMatchObject({ type: 'adjust', note: 'missed chore', authorized_by: { kind: 'admin', person: 'grown-up', batch: 'b1' } });
    expect(t.logger.info).toHaveBeenCalledWith('economy.admin.corrections.applied', expect.objectContaining({ id: 'b1' }));
    expect(t.svc.get('b1').status).toBe('applied');
  });

  it('refuses a second apply', async () => {
    const t = setup();
    await t.svc.plan({ kind: 'adjust', actor: 'grown-up', person: 'kid-one', currency: 'silver', delta: 7, reason: 'r' });
    await t.svc.apply({ id: 'b1', actor: 'grown-up' });
    await expect(t.svc.apply({ id: 'b1', actor: 'grown-up' })).rejects.toMatchObject({ code: 'BATCH_APPLIED' });
  });

  it('refuses a preview the journal has moved past', async () => {
    const t = setup();
    await t.svc.plan({ kind: 'adjust', actor: 'grown-up', person: 'kid-one', currency: 'silver', delta: 7, reason: 'r' });
    await t.fund('kid-two', 'silver', 3);
    await expect(t.svc.apply({ id: 'b1', actor: 'grown-up' })).rejects.toMatchObject({ code: 'STALE_PREVIEW' });
    expect(t.bal('kid-one', 'silver')).toBe(0);
  });

  it('needs a confirm over the threshold', async () => {
    const t = setup();
    await t.svc.plan({ kind: 'adjust', actor: 'grown-up', person: 'kid-one', currency: 'gold', delta: 60, reason: 'r' });
    await expect(t.svc.apply({ id: 'b1', actor: 'grown-up' })).rejects.toMatchObject({ code: 'NEEDS_CONFIRM' });
    await t.svc.apply({ id: 'b1', actor: 'grown-up', confirm: true });
    expect(t.bal('kid-one', 'gold')).toBe(60);
  });

  it('a configured threshold replaces the default', async () => {
    const t = setup({ overrides: { admin: { confirm_over: { silver: 5 } } } });
    await t.svc.plan({ kind: 'adjust', actor: 'grown-up', person: 'kid-one', currency: 'silver', delta: 6, reason: 'r' });
    await expect(t.svc.apply({ id: 'b1', actor: 'grown-up' })).rejects.toMatchObject({ code: 'NEEDS_CONFIRM' });
  });

  it('a negative adjust draws its tranche first and never takes a tranche below zero', async () => {
    const t = setup();
    await t.fund('kid-one', 'silver', 4, 'gift');
    await t.fund('kid-one', 'silver', 10, 'earned');
    await t.svc.plan({ kind: 'adjust', actor: 'grown-up', person: 'kid-one', currency: 'silver', delta: -6, tranche: 'gift', reason: 'r' });
    await t.svc.apply({ id: 'b1', actor: 'grown-up' });
    expect(t.ledger.tranches(walletId('kid-one', 'silver'))).toEqual({ earned: 8 });
  });

  it('refuses a negative adjust larger than the wallet', async () => {
    const t = setup();
    await t.fund('kid-one', 'silver', 3);
    await expect(t.svc.plan({ kind: 'adjust', actor: 'grown-up', person: 'kid-one', currency: 'silver', delta: -5, reason: 'r' })).rejects.toMatchObject({ code: 'INSUFFICIENT' });
  });

  it('undo restores the balances and cannot run twice', async () => {
    const t = setup();
    await t.fund('kid-one', 'silver', 10);
    await t.svc.plan({ kind: 'adjust', actor: 'grown-up', person: 'kid-one', currency: 'silver', delta: -4, reason: 'r' });
    await t.svc.apply({ id: 'b1', actor: 'grown-up' });
    expect(t.bal('kid-one', 'silver')).toBe(6);
    const u = await t.svc.undo({ id: 'b1', actor: 'grown-up' });
    expect(u.status).toBe('undone');
    expect(t.bal('kid-one', 'silver')).toBe(10);
    expect(t.ledger.balance(houseId('adjust', 'silver'))).toBe(0);
    await expect(t.svc.undo({ id: 'b1', actor: 'grown-up' })).rejects.toMatchObject({ code: 'NOT_APPLIED' });
  });

  it('refuses an undo that would take a wallet below zero', async () => {
    const t = setup();
    await t.svc.plan({ kind: 'adjust', actor: 'grown-up', person: 'kid-one', currency: 'silver', delta: 5, reason: 'r' });
    await t.svc.apply({ id: 'b1', actor: 'grown-up' });
    await t.ledger.post({ type: 'adjust', ref: 'spent', authorizedBy: { kind: 'system' }, lines: [{ account: walletId('kid-one', 'silver'), delta: -4, tranche: 'earned' }, { account: houseId('adjust', 'silver'), delta: 4 }] });
    await expect(t.svc.undo({ id: 'b1', actor: 'grown-up' })).rejects.toMatchObject({ code: 'INSUFFICIENT' });
    expect(t.bal('kid-one', 'silver')).toBe(1);
  });

  it('lists newest first', async () => {
    const t = setup();
    await t.svc.plan({ kind: 'adjust', actor: 'grown-up', person: 'kid-one', currency: 'silver', delta: 1, reason: 'a' });
    t.clock.now += 1000;
    await t.svc.plan({ kind: 'adjust', actor: 'grown-up', person: 'kid-two', currency: 'silver', delta: 1, reason: 'b' });
    expect(t.svc.list().map((b) => b.id)).toEqual(['b2', 'b1']);
    expect(t.svc.get('nope')).toBeNull();
  });

  it('refuses an unknown kind', async () => {
    const t = setup();
    await expect(t.svc.plan({ kind: 'magic', actor: 'grown-up' })).rejects.toMatchObject({ code: 'BAD_KIND' });
  });
});

describe('CorrectionsService: backfill and reprice pay through the payout', () => {
  const W1 = '2026-11-09'; const W2 = '2026-11-16'; const W3 = '2026-11-23';
  const backfill = (t, extra = {}) => t.svc.plan({ kind: 'backfill', actor: 'grown-up', weeks: [W1, W2], reason: 'rule fix', ...extra });

  it('plans the per-ref lines the settle would mint, and applies them under the batch', async () => {
    const t = payoutSetup({ lines: { [`kid-one:${W1}`]: [{ rule: 'chores', silver: 4, gems: 1 }], [`kid-two:${W2}`]: [{ rule: 'reading', silver: 2 }] } });
    const b = await backfill(t);
    expect(b.people).toEqual([
      { person: 'kid-one', writtenOff: 0, lines: [
        expect.objectContaining({ currency: 'silver', delta: 4, week: W1, ref: `earn:kid-one:chores:${W1}:on-time`, payout: true }),
        expect.objectContaining({ currency: 'gems', delta: 1, week: W1, ref: `earn:kid-one:chores:${W1}:on-time:gems`, payout: true }),
      ] },
      { person: 'kid-two', writtenOff: 0, lines: [expect.objectContaining({ currency: 'silver', delta: 2, week: W2, payout: true })] },
    ]);
    expect(t.bal('kid-one', 'silver')).toBe(0);
    const done = await t.svc.apply({ id: b.id, actor: 'grown-up' });
    expect(done.status).toBe('applied');
    expect(done.postedTxnIds).toHaveLength(3);
    expect(t.bal('kid-one', 'silver')).toBe(4);
    expect(t.bal('kid-one', 'gems')).toBe(1);
    expect(t.bal('kid-two', 'silver')).toBe(2);
    for (const id of done.postedTxnIds) {
      expect(t.ledger.transactions().find((x) => x.id === id)).toMatchObject({ type: 'payout', authorized_by: { kind: 'admin', person: 'grown-up', batch: b.id } });
    }
    // The earning side reads them as the payout of those refs.
    expect(t.history('kid-one').map((e) => [e.kind, e.ref, e.delta])).toEqual([
      ['earn', `earn:kid-one:chores:${W1}:on-time`, 4], ['earn', `earn:kid-one:chores:${W1}:on-time:gems`, 1],
    ]);
    expect(t.ledger.integrity()).toEqual([]);
  });

  it('backfill then settle pays once', async () => {
    const t = payoutSetup({ lines: { [`kid-one:${W1}`]: [{ rule: 'chores', silver: 4 }] } });
    const b = await backfill(t, { people: ['kid-one'] });
    await t.svc.apply({ id: b.id, actor: 'grown-up' });
    const again = await t.payout.settle({ learnerId: 'kid-one', week: W1 });
    expect(again.minted).toEqual([]);
    expect(t.bal('kid-one', 'silver')).toBe(4);
  });

  it('settle then backfill: the backfill plans nothing', async () => {
    const t = payoutSetup({ lines: { [`kid-one:${W1}`]: [{ rule: 'chores', silver: 4 }] } });
    await t.payout.settle({ learnerId: 'kid-one', week: W1 });
    const b = await backfill(t);
    expect(b.people).toEqual([]);
  });

  it('a second backfill plans nothing, and the what-if shows the week paid in the week it filled', async () => {
    const t = payoutSetup({ lines: { [`kid-one:${W1}`]: [{ rule: 'chores', silver: 4 }] } });
    await t.svc.apply({ id: (await backfill(t)).id, actor: 'grown-up' });
    expect((await backfill(t)).people).toEqual([]);
    // Applied on 2026-11-25, two weeks later: still counted in W1.
    expect(await t.svc.weekRows({ weeks: [W1], people: ['kid-one'] })).toEqual([{ person: 'kid-one', week: W1, paid: { silver: 4, gems: 0 }, owed: { silver: 4, gems: 0 } }]);
  });

  it('a line that grew pays only the difference', async () => {
    const t = payoutSetup({ lines: { [`kid-one:${W1}`]: [{ rule: 'chores', silver: 4 }] } });
    await t.payout.settle({ learnerId: 'kid-one', week: W1 });
    t.lines[`kid-one:${W1}`] = [{ rule: 'chores', silver: 7 }];
    const b = await backfill(t);
    expect(b.people[0].lines.map((l) => l.delta)).toEqual([3]);
    await t.svc.apply({ id: b.id, actor: 'grown-up' });
    expect(t.bal('kid-one', 'silver')).toBe(7);
  });

  it('refuses STALE_PREVIEW when what is owed changed after the plan, with nothing posted', async () => {
    const t = payoutSetup({ lines: { [`kid-one:${W1}`]: [{ rule: 'chores', silver: 4 }] } });
    const b = await backfill(t);
    t.lines[`kid-one:${W1}`] = [{ rule: 'chores', silver: 9 }];
    await expect(t.svc.apply({ id: b.id, actor: 'grown-up' })).rejects.toMatchObject({ code: 'STALE_PREVIEW' });
    expect(t.bal('kid-one', 'silver')).toBe(0);
  });

  it('refuses STALE_PREVIEW when the hourly settle paid it first', async () => {
    const t = payoutSetup({ lines: { [`kid-one:${W1}`]: [{ rule: 'chores', silver: 4 }] } });
    const b = await backfill(t);
    await t.payout.settle({ learnerId: 'kid-one', week: W1 });
    await expect(t.svc.apply({ id: b.id, actor: 'grown-up' })).rejects.toMatchObject({ code: 'STALE_PREVIEW' });
    expect(t.bal('kid-one', 'silver')).toBe(4);
  });

  it('undo takes the coins back; the lines stay paid, so neither settle nor a new backfill pays them again', async () => {
    const t = payoutSetup({ lines: { [`kid-one:${W1}`]: [{ rule: 'chores', silver: 4 }] } });
    const b = await backfill(t);
    await t.svc.apply({ id: b.id, actor: 'grown-up' });
    const u = await t.svc.undo({ id: b.id, actor: 'grown-up' });
    expect(u.status).toBe('undone');
    expect(t.bal('kid-one', 'silver')).toBe(0);
    expect((await t.payout.settle({ learnerId: 'kid-one', week: W1 })).minted).toEqual([]);
    expect(t.bal('kid-one', 'silver')).toBe(0);
    expect((await backfill(t)).people).toEqual([]);
    // The what-if shows the gap the undo left (an adjustment pays it, if wanted).
    expect((await t.svc.weekRows({ weeks: [W1], people: ['kid-one'] }))[0].paid.silver).toBe(0);
    expect(t.ledger.integrity()).toEqual([]);
  });

  it('a crash after the settle posted: the retried apply finishes the bookkeeping and pays once', async () => {
    const t = payoutSetup({ lines: { [`kid-one:${W1}`]: [{ rule: 'chores', silver: 4 }], [`kid-two:${W1}`]: [{ rule: 'chores', silver: 3 }] } });
    const b = await backfill(t);
    t.failNextBatchSave();
    await expect(t.svc.apply({ id: b.id, actor: 'grown-up' })).rejects.toThrow('disk gone');
    expect(t.svc.get(b.id).status).toBe('planned');
    const done = await t.svc.apply({ id: b.id, actor: 'grown-up' });
    expect(done).toMatchObject({ status: 'applied' });
    expect(done.postedTxnIds).toHaveLength(2);
    expect(t.bal('kid-one', 'silver')).toBe(4);
    expect(t.bal('kid-two', 'silver')).toBe(3);
    expect(t.logger.warn).toHaveBeenCalledWith('economy.admin.corrections.recovered', expect.objectContaining({ status: 'applied' }));
  });

  it('a crash part-way through the settles: the retried apply pays the rest', async () => {
    const t = payoutSetup({ lines: { [`kid-one:${W1}`]: [{ rule: 'chores', silver: 4 }], [`kid-two:${W1}`]: [{ rule: 'chores', silver: 3 }] } });
    const b = await backfill(t);
    const settle = t.payout.settle.bind(t.payout);
    let calls = 0;
    t.payout.settle = async (args) => {
      if (!args.dryRun && ++calls === 2) throw new Error('crash');
      return settle(args);
    };
    await expect(t.svc.apply({ id: b.id, actor: 'grown-up' })).rejects.toThrow('crash');
    expect(t.bal('kid-one', 'silver')).toBe(4);
    expect(t.bal('kid-two', 'silver')).toBe(0);
    const done = await t.svc.apply({ id: b.id, actor: 'grown-up' });
    expect(done.status).toBe('applied');
    expect(t.bal('kid-two', 'silver')).toBe(3);
    expect(done.postedTxnIds).toHaveLength(2);
  });

  it('a catalog dry run (or a market dry run) applies nothing', async () => {
    const t = payoutSetup({ lines: { [`kid-one:${W1}`]: [{ rule: 'chores', silver: 4 }] }, mode: 'dry-run' });
    const b = await backfill(t);
    expect(b.people).toHaveLength(1);
    expect(await t.svc.apply({ id: b.id, actor: 'grown-up' })).toMatchObject({ dryRun: true, status: 'planned' });
    t.state.mode = 'live';
    t.setConfig({ currencies: CURRENCIES, mode: 'dry-run' });
    expect(await t.svc.apply({ id: b.id, actor: 'grown-up' })).toMatchObject({ dryRun: true, status: 'planned' });
    expect(t.bal('kid-one', 'silver')).toBe(0);
  });

  it('refuses PRECONDITION while payouts are off', async () => {
    const t = payoutSetup({ lines: { [`kid-one:${W1}`]: [{ rule: 'chores', silver: 4 }] }, mode: 'off' });
    await expect(backfill(t)).rejects.toMatchObject({ code: 'PRECONDITION' });
  });

  it('limits to the named people', async () => {
    const t = payoutSetup({ lines: { [`kid-one:${W3}`]: [{ rule: 'a', silver: 3 }], [`kid-two:${W3}`]: [{ rule: 'a', silver: 3 }] } });
    const b = await t.svc.plan({ kind: 'backfill', actor: 'grown-up', weeks: [W3], people: ['kid-two'] });
    expect(b.people.map((p) => p.person)).toEqual(['kid-two']);
  });

  it('reprice pays the shortfall through the payout and claws back silver then gold, never below zero, listing the write-off', async () => {
    // kid-one was paid 40 for W3 at the old rate (one settle), and the rule now says 10.
    const t = payoutSetup({ lines: { [`kid-one:${W3}`]: [{ rule: 'chores', silver: 40 }], [`kid-two:${W3}`]: [{ rule: 'chores', silver: 1 }] } });
    await t.payout.settle({ learnerId: 'kid-one', week: W3 });
    await t.payout.settle({ learnerId: 'kid-two', week: W3 });
    await t.spend('kid-one', 'silver', 30);
    await t.fund('kid-one', 'gold', 1.5);
    t.lines[`kid-one:${W3}`] = [{ rule: 'chores', silver: 10 }];
    t.lines[`kid-two:${W3}`] = [{ rule: 'chores', silver: 6 }];
    const b = await t.svc.plan({ kind: 'reprice', actor: 'grown-up', weeks: [W3], reason: 'reprice' });
    const one = b.people.find((p) => p.person === 'kid-one');
    expect(one.writtenOff).toBe(5);
    expect(one.clawback).toEqual({ [W3]: 30 });
    expect(one.lines.map((l) => [l.currency, l.delta])).toEqual([['silver', -10], ['gold', -1.5]]);
    const two = b.people.find((p) => p.person === 'kid-two');
    expect(two.lines).toEqual([expect.objectContaining({ currency: 'silver', delta: 5, payout: true, ref: `earn:kid-two:chores:${W3}:on-time` })]);
    await t.svc.apply({ id: b.id, actor: 'grown-up' });
    expect(t.bal('kid-one', 'silver')).toBe(0);
    expect(t.bal('kid-one', 'gold')).toBe(0);
    expect(t.bal('kid-two', 'silver')).toBe(6);
    expect(t.ledger.integrity()).toEqual([]);
    // The hourly settle pays nothing more, and a second reprice plans nothing.
    expect((await t.payout.settle({ learnerId: 'kid-two', week: W3 })).minted).toEqual([]);
    expect((await t.svc.plan({ kind: 'reprice', actor: 'grown-up', weeks: [W3] })).people).toEqual([]);
    expect(await t.svc.weekRows({ weeks: [W3] })).toEqual([
      { person: 'kid-one', week: W3, paid: { silver: 10, gems: 0 }, owed: { silver: 10, gems: 0 } },
      { person: 'kid-two', week: W3, paid: { silver: 6, gems: 0 }, owed: { silver: 6, gems: 0 } },
    ]);
  });

  it('undoing a reprice puts its clawback back in the week (it can be repriced again)', async () => {
    const t = payoutSetup({ lines: { [`kid-one:${W3}`]: [{ rule: 'chores', silver: 9 }] } });
    await t.payout.settle({ learnerId: 'kid-one', week: W3 });
    t.lines[`kid-one:${W3}`] = [{ rule: 'chores', silver: 4 }];
    const b = await t.svc.plan({ kind: 'reprice', actor: 'grown-up', weeks: [W3], people: ['kid-one'] });
    await t.svc.apply({ id: b.id, actor: 'grown-up' });
    expect(t.bal('kid-one', 'silver')).toBe(4);
    await t.svc.undo({ id: b.id, actor: 'grown-up' });
    expect(t.bal('kid-one', 'silver')).toBe(9);
    const again = await t.svc.plan({ kind: 'reprice', actor: 'grown-up', weeks: [W3], people: ['kid-one'] });
    expect(again.people[0].clawback).toEqual({ [W3]: 5 });
  });

  it('a payout posted in a later week counts in the week its ref names: reprice of [B] or [A, B] claws back nothing', async () => {
    // Week A's ring-contest prize posts in week B, beside week B's own payout.
    const t = payoutSetup({ lines: { [`kid-one:${W2}`]: [{ rule: 'contest', silver: 10, kind: 'ring-contest' }], [`kid-one:${W3}`]: [{ rule: 'chores', silver: 5 }] } });
    await t.payout.settle({ learnerId: 'kid-one', week: W3 });
    await t.payout.settle({ learnerId: 'kid-one', week: W2 }); // posted 2026-11-25, in week B
    expect(t.bal('kid-one', 'silver')).toBe(15);
    expect((await t.svc.plan({ kind: 'reprice', actor: 'grown-up', weeks: [W3], people: ['kid-one'] })).people).toEqual([]);
    expect((await t.svc.plan({ kind: 'reprice', actor: 'grown-up', weeks: [W2, W3], people: ['kid-one'] })).people).toEqual([]);
  });

  it('any day of a week names that week: one row per week, and a reprice by another day plans nothing', async () => {
    const t = payoutSetup({ lines: { [`kid-one:${W2}`]: [{ rule: 'chores', silver: 9 }] } });
    await t.payout.settle({ learnerId: 'kid-one', week: W2 });
    t.lines[`kid-one:${W2}`] = [{ rule: 'chores', silver: 4 }];
    expect(await t.svc.weekRows({ weeks: ['2026-11-16', '2026-11-18'], people: ['kid-one'] })).toHaveLength(1);
    const first = await t.svc.plan({ kind: 'reprice', actor: 'grown-up', weeks: ['2026-11-18', '2026-11-20'], people: ['kid-one'] });
    expect(first.weeks).toEqual([W2]);
    expect(first.people[0].clawback).toEqual({ [W2]: 5 });
    await t.svc.apply({ id: first.id, actor: 'grown-up' });
    expect((await t.svc.plan({ kind: 'reprice', actor: 'grown-up', weeks: ['2026-11-16'], people: ['kid-one'] })).people).toEqual([]);
  });

  it('reprice never claws back a week it cannot see: held lines, or a person the preview does not know', async () => {
    const t = payoutSetup({
      lines: { [`kid-one:${W3}`]: [{ rule: 'chores', silver: 9 }, { rule: 'math', status: 'pending' }], [`kid-two:${W3}`]: [{ rule: 'chores', silver: 6 }] },
    });
    await t.payout.settle({ learnerId: 'kid-one', week: W3 });
    await t.payout.settle({ learnerId: 'kid-two', week: W3 });
    t.lines[`kid-one:${W3}`] = [{ rule: 'chores', silver: 4 }, { rule: 'math', status: 'pending' }];
    const b = await t.svc.plan({ kind: 'reprice', actor: 'grown-up', weeks: [W3] });
    expect(b.people).toEqual([]);
    expect(b.notCompared).toEqual([{ person: 'kid-one', week: W3, reason: 'held', held: 1 }]);
    const t2 = payoutSetup({ lines: { [`kid-one:${W3}`]: [{ rule: 'chores', silver: 9 }] }, owed: { [`kid-one:${W3}`]: null } });
    await t2.payout.settle({ learnerId: 'kid-one', week: W3 });
    const b2 = await t2.svc.plan({ kind: 'reprice', actor: 'grown-up', weeks: [W3], people: ['kid-one'] });
    expect(b2.people).toEqual([]);
    expect(b2.notCompared).toEqual([{ person: 'kid-one', week: W3, reason: 'no-owed', held: 0 }]);
    expect((await t2.svc.weekRows({ weeks: [W3], people: ['kid-one'] }))[0].owed).toBeNull();
  });

  it('a crash part-way, then a catalog dry run: the retry posts nothing, not even the clawback', async () => {
    const t = payoutSetup({ lines: { [`kid-one:${W3}`]: [{ rule: 'chores', silver: 9 }], [`kid-two:${W3}`]: [{ rule: 'chores', silver: 3 }] } });
    await t.payout.settle({ learnerId: 'kid-one', week: W3 });
    t.lines[`kid-one:${W3}`] = [{ rule: 'chores', silver: 4 }];
    const b = await t.svc.plan({ kind: 'reprice', actor: 'grown-up', weeks: [W3] });
    expect(b.people.map((p) => p.person).sort()).toEqual(['kid-one', 'kid-two']);
    // Pay kid-two, then die before the clawback.
    const post = t.ledger.post.bind(t.ledger);
    t.ledger.post = async (specs, opts) => {
      if (!opts?.bypassMode) throw new Error('crash');
      return post(specs, opts);
    };
    await expect(t.svc.apply({ id: b.id, actor: 'grown-up' })).rejects.toThrow('crash');
    t.ledger.post = post;
    expect(t.bal('kid-two', 'silver')).toBe(3);
    t.state.mode = 'dry-run';
    expect(await t.svc.apply({ id: b.id, actor: 'grown-up' })).toMatchObject({ dryRun: true, status: 'planned' });
    expect(t.bal('kid-one', 'silver')).toBe(9);
    t.state.mode = 'live';
    expect((await t.svc.apply({ id: b.id, actor: 'grown-up' })).status).toBe('applied');
    expect(t.bal('kid-one', 'silver')).toBe(4);
  });

  it('a crash-resumed apply after a rollback to the per-user ledgers is refused before anything settles', async () => {
    const t = payoutSetup({ lines: { [`kid-one:${W1}`]: [{ rule: 'chores', silver: 4 }], [`kid-two:${W1}`]: [{ rule: 'chores', silver: 3 }] } });
    const b = await backfill(t);
    const settle = t.payout.settle.bind(t.payout);
    let calls = 0;
    t.payout.settle = async (args) => {
      if (!args.dryRun && ++calls === 2) throw new Error('crash');
      return settle(args);
    };
    await expect(t.svc.apply({ id: b.id, actor: 'grown-up' })).rejects.toThrow('crash');
    t.payout.settle = settle;
    const before = t.ledger.transactions().length;
    t.setStore('per-user');
    await expect(t.svc.apply({ id: b.id, actor: 'grown-up' })).rejects.toMatchObject({ code: 'PRECONDITION' });
    expect(t.ledger.transactions()).toHaveLength(before);
    expect(t.bal('kid-two', 'silver')).toBe(0);
    expect(t.svc.get(b.id).status).toBe('planned');
  });

  it('a stored clawback keyed by any day of the week nets that week', async () => {
    const t = payoutSetup({ lines: { [`kid-one:${W2}`]: [{ rule: 'chores', silver: 9 }] } });
    await t.payout.settle({ learnerId: 'kid-one', week: W2 });
    await t.store.updateState('batches', (cur) => ({ ...cur, old: {
      id: 'old', kind: 'reprice', status: 'applied', createdAt: '2026-11-20T00:00:00.000Z',
      people: [{ person: 'kid-one', lines: [], writtenOff: 5, clawback: { '2026-11-18': 5 } }],
    } }));
    expect((await t.svc.weekRows({ weeks: [W2], people: ['kid-one'] }))[0].paid.silver).toBe(4);
    t.lines[`kid-one:${W2}`] = [{ rule: 'chores', silver: 4 }];
    expect((await t.svc.plan({ kind: 'reprice', actor: 'grown-up', weeks: [W2], people: ['kid-one'] })).people).toEqual([]);
  });

  it('backfill sums on the silver grid (nothing owed, nothing planned)', async () => {
    const t = payoutSetup({ lines: {} });
    const b = await t.svc.plan({ kind: 'backfill', actor: 'grown-up', weeks: [W3], people: ['kid-one'] });
    expect(b.people).toEqual([]);
  });
});

describe('CorrectionsService: reverse', () => {
  it('refuses a purchase (it created an entitlement)', async () => {
    const t = setup();
    await t.ledger.post({ type: 'purchase', ref: 'p1', authorizedBy: { kind: 'system' }, links: { entitlement: 'ent_1' }, lines: [{ account: walletId('kid-one', 'silver'), delta: -1 }, { account: houseId('sales', 'silver'), delta: 1 }] });
    const id = t.ledger.findByRef('p1').id;
    await expect(t.svc.plan({ kind: 'reverse', actor: 'grown-up', txnId: id, reason: 'r' })).rejects.toMatchObject({ code: 'NOT_REVERSIBLE' });
  });

  it('refuses an unknown transaction', async () => {
    const t = setup();
    await expect(t.svc.plan({ kind: 'reverse', actor: 'grown-up', txnId: 'nope', reason: 'r' })).rejects.toMatchObject({ code: 'UNKNOWN_TXN' });
  });

  it('reverses a plain payout, and undo puts it back', async () => {
    const t = setup();
    await t.fund('kid-one', 'silver', 9);
    const id = t.ledger.transactions()[0].id;
    const b = await t.svc.plan({ kind: 'reverse', actor: 'grown-up', txnId: id, reason: 'double paid' });
    expect(b).toMatchObject({ kind: 'reverse', txnId: id, people: [{ person: 'kid-one', lines: [{ currency: 'silver', delta: -9, tranche: 'earned' }], writtenOff: 0 }] });
    await t.svc.apply({ id: b.id, actor: 'grown-up' });
    expect(t.bal('kid-one', 'silver')).toBe(0);
    await expect(t.svc.plan({ kind: 'reverse', actor: 'grown-up', txnId: id, reason: 'again' })).rejects.toMatchObject({ code: 'ALREADY_REVERSED' });
    await t.svc.undo({ id: b.id, actor: 'grown-up' });
    expect(t.bal('kid-one', 'silver')).toBe(9);
  });
});

describe('CorrectionsService: reverse after an undo', () => {
  it('an undone reversal leaves the transaction reversible again, and the second reversal posts under its own ref', async () => {
    const t = setup();
    await t.fund('kid-one', 'silver', 9);
    const id = t.ledger.transactions()[0].id;
    const first = await t.svc.plan({ kind: 'reverse', actor: 'grown-up', txnId: id, reason: 'r' });
    await t.svc.apply({ id: first.id, actor: 'grown-up' });
    await t.svc.undo({ id: first.id, actor: 'grown-up' });
    expect(t.bal('kid-one', 'silver')).toBe(9);
    const second = await t.svc.plan({ kind: 'reverse', actor: 'grown-up', txnId: id, reason: 'after all' });
    const done = await t.svc.apply({ id: second.id, actor: 'grown-up' });
    expect(done.postedRefs).toEqual([`reverse:${t.ledger.transactions()[0].ref}:${second.id}`]);
    expect(t.bal('kid-one', 'silver')).toBe(0);
    await expect(t.svc.plan({ kind: 'reverse', actor: 'grown-up', txnId: id, reason: 'third' })).rejects.toMatchObject({ code: 'ALREADY_REVERSED' });
    await t.svc.undo({ id: second.id, actor: 'grown-up' });
    expect(t.bal('kid-one', 'silver')).toBe(9);
    expect(t.ledger.integrity()).toEqual([]);
  });

  it('apply refuses UNKNOWN_TXN when the planned transaction is gone', async () => {
    const t = setup();
    await t.fund('kid-one', 'silver', 9);
    const b = await t.svc.plan({ kind: 'reverse', actor: 'grown-up', txnId: t.ledger.transactions()[0].id, reason: 'r' });
    await t.store.updateState('batches', (cur) => ({ ...cur, [b.id]: { ...cur[b.id], txnId: 'txn_gone' } }));
    await expect(t.svc.apply({ id: b.id, actor: 'grown-up' })).rejects.toMatchObject({ code: 'UNKNOWN_TXN' });
  });
});

describe('CorrectionsService: review fixes', () => {
  const adjust = (t, extra = {}) => t.svc.plan({ kind: 'adjust', actor: 'grown-up', person: 'kid-one', currency: 'silver', delta: 7, reason: 'r', ...extra });

  it('a crash after posting: the retried apply finishes the bookkeeping and posts once', async () => {
    const t = setup();
    await adjust(t);
    t.failNextBatchSave();
    await expect(t.svc.apply({ id: 'b1', actor: 'grown-up' })).rejects.toThrow('disk gone');
    expect(t.svc.get('b1').status).toBe('planned');
    const done = await t.svc.apply({ id: 'b1', actor: 'grown-up' });
    expect(done).toMatchObject({ status: 'applied', postedRefs: ['batch:b1:kid-one:silver'] });
    expect(t.ledger.transactions().filter((x) => x.authorized_by?.batch === 'b1')).toHaveLength(1);
    expect(t.bal('kid-one', 'silver')).toBe(7);
    expect(t.logger.warn).toHaveBeenCalledWith('economy.admin.corrections.recovered', expect.objectContaining({ status: 'applied' }));
  });

  it('a crash after the undo posted: the retried undo finishes without INSUFFICIENT', async () => {
    const t = setup();
    await adjust(t);
    await t.svc.apply({ id: 'b1', actor: 'grown-up' });
    t.failNextBatchSave();
    await expect(t.svc.undo({ id: 'b1', actor: 'grown-up' })).rejects.toThrow('disk gone');
    const done = await t.svc.undo({ id: 'b1', actor: 'grown-up' });
    expect(done).toMatchObject({ status: 'undone', undoRefs: ['reverse:batch:b1:kid-one:silver'] });
    expect(t.bal('kid-one', 'silver')).toBe(0);
    expect(t.ledger.transactions()).toHaveLength(2);
  });

  it('refuses an amount that rounds to zero on the grid, and an unknown tranche', async () => {
    const t = setup();
    await expect(adjust(t, { delta: 0.4 })).rejects.toMatchObject({ code: 'BAD_AMOUNT' });
    await expect(adjust(t, { tranche: 'bonus' })).rejects.toMatchObject({ code: 'BAD_TRANCHE' });
    const g = await t.svc.plan({ kind: 'adjust', actor: 'grown-up', person: 'kid-one', currency: 'gold', delta: 0.1234567, reason: 'r' });
    expect(g.people[0].lines[0].delta).toBe(0.123457);
  });

  it('undo checks only the tranches it negates', async () => {
    const t = setup();
    // An earlier parent adjust left gift overdrawn and earned up by the same.
    await t.ledger.post({ type: 'adjust', ref: 'swap', authorizedBy: t.sys, lines: [{ account: walletId('kid-one', 'silver'), delta: -2, tranche: 'gift' }, { account: walletId('kid-one', 'silver'), delta: 2, tranche: 'earned' }] });
    await t.svc.plan({ kind: 'adjust', actor: 'grown-up', person: 'kid-one', currency: 'silver', delta: 5, reason: 'r' });
    await t.svc.apply({ id: 'b1', actor: 'grown-up' });
    await t.svc.undo({ id: 'b1', actor: 'grown-up' });
    expect(t.ledger.tranches(walletId('kid-one', 'silver'))).toEqual({ gift: -2, earned: 2 });
  });

  it('undo refuses when the exact tranche was spent, even with other coins in the wallet', async () => {
    const t = setup();
    await adjust(t, { delta: 5 });
    await t.svc.apply({ id: 'b1', actor: 'grown-up' });
    await t.fund('kid-one', 'silver', 10, 'gift');
    await t.spend('kid-one', 'silver', 4, 'earned', 'spent-earned');
    expect(t.bal('kid-one', 'silver')).toBe(11);
    await expect(t.svc.undo({ id: 'b1', actor: 'grown-up' })).rejects.toMatchObject({ code: 'INSUFFICIENT', details: expect.objectContaining({ tranche: 'earned' }) });
  });

  it('refuses to reverse a transaction a batch posted', async () => {
    const t = setup();
    await adjust(t);
    await t.svc.apply({ id: 'b1', actor: 'grown-up' });
    const txn = t.ledger.findByRef('batch:b1:kid-one:silver');
    await expect(t.svc.plan({ kind: 'reverse', actor: 'grown-up', txnId: txn.id, reason: 'r' })).rejects.toMatchObject({ code: 'BATCH_TXN' });
  });

  it('a reverse batch over the threshold needs a confirm', async () => {
    const t = setup();
    await t.fund('kid-one', 'gold', 80);
    const b = await t.svc.plan({ kind: 'reverse', actor: 'grown-up', txnId: t.ledger.transactions()[0].id, reason: 'r' });
    await expect(t.svc.apply({ id: b.id, actor: 'grown-up' })).rejects.toMatchObject({ code: 'NEEDS_CONFIRM' });
  });

  it('a null threshold switches that currency off; a missing one falls back', async () => {
    const t = setup({ overrides: { admin: { confirm_over: { gold: null } } } });
    await t.svc.plan({ kind: 'adjust', actor: 'grown-up', person: 'kid-one', currency: 'gold', delta: 60, reason: 'r' });
    await t.svc.apply({ id: 'b1', actor: 'grown-up' });
    expect(t.bal('kid-one', 'gold')).toBe(60);
    await adjust(t, { delta: 600 });
    await expect(t.svc.apply({ id: 'b2', actor: 'grown-up' })).rejects.toMatchObject({ code: 'NEEDS_CONFIRM' });
  });

  it('dry-run apply and undo change nothing', async () => {
    const t = setup();
    await adjust(t);
    t.setConfig({ mode: 'dry-run' });
    const dry = await t.svc.apply({ id: 'b1', actor: 'grown-up' });
    expect(dry).toMatchObject({ dryRun: true, status: 'planned' });
    expect(t.svc.get('b1').status).toBe('planned');
    expect(t.bal('kid-one', 'silver')).toBe(0);
    t.setConfig({ mode: 'live' });
    await t.svc.apply({ id: 'b1', actor: 'grown-up' });
    t.setConfig({ mode: 'dry-run' });
    const dryUndo = await t.svc.undo({ id: 'b1', actor: 'grown-up' });
    expect(dryUndo).toMatchObject({ dryRun: true, status: 'applied' });
    expect(t.svc.get('b1').status).toBe('applied');
    expect(t.bal('kid-one', 'silver')).toBe(7);
  });
});

describe('CorrectionsService: weekRows', () => {
  it('lists paid and owed per person per week without planning', async () => {
    const t = setup({ paid: { 'kid-one:2026-11-23': 4 }, owed: { 'kid-one:2026-11-23': 9, 'kid-two:2026-11-23': 2 } });
    expect(await t.svc.weekRows({ weeks: ['2026-11-23'] })).toEqual([
      { person: 'kid-one', week: '2026-11-23', paid: { silver: 4 }, owed: { silver: 9 } },
      { person: 'kid-two', week: '2026-11-23', paid: { silver: 0 }, owed: { silver: 2 } },
    ]);
    expect(t.svc.list()).toEqual([]);
  });
});

describe('CorrectionsService: preconditions', () => {
  it('every kind needs the journal ledger, at plan and at apply', async () => {
    const t = setup({ ledgerStore: 'per-user', owed: { 'kid-one:2026-11-23': 9 } });
    await t.fund('kid-one', 'silver', 3);
    await expect(t.svc.plan({ kind: 'backfill', actor: 'grown-up', weeks: ['2026-11-23'] })).rejects.toMatchObject({ code: 'PRECONDITION' });
    await expect(t.svc.plan({ kind: 'reprice', actor: 'grown-up', weeks: ['2026-11-23'] })).rejects.toMatchObject({ code: 'PRECONDITION' });
    await expect(t.svc.plan({ kind: 'adjust', actor: 'grown-up', person: 'kid-one', currency: 'silver', delta: 1, reason: 'r' })).rejects.toMatchObject({ code: 'PRECONDITION' });
    await expect(t.svc.plan({ kind: 'reverse', actor: 'grown-up', txnId: t.ledger.transactions()[0].id, reason: 'r' })).rejects.toMatchObject({ code: 'PRECONDITION' });
    expect(t.svc.list()).toEqual([]);
  });

  it('a batch planned on the journal is refused at apply once the running store is not', async () => {
    let store = 'journal';
    const t = setup();
    const svc = new CorrectionsService({ ledger: t.ledger, people: { list: async () => ['kid-one'] }, closeRate: () => 0.1, newId: () => 'bx', ledgerStore: () => store });
    await svc.plan({ kind: 'adjust', actor: 'grown-up', person: 'kid-one', currency: 'silver', delta: 1, reason: 'r' });
    store = 'per-user';
    await expect(svc.apply({ id: 'bx', actor: 'grown-up' })).rejects.toMatchObject({ code: 'PRECONDITION' });
    expect(t.bal('kid-one', 'silver')).toBe(0);
  });

  it('weeks must be real YYYY-MM-DD dates', async () => {
    const t = setup();
    for (const w of ['2026-13-01', '2026-02-30', 'last week', 20261123]) {
      await expect(t.svc.plan({ kind: 'backfill', actor: 'grown-up', weeks: [w] })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
      await expect(t.svc.weekRows({ weeks: [w] })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    }
  });
});
