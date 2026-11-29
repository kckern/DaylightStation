// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';
import { makeMarket } from '../../testing/marketTestkit.mjs';
import { CorrectionsService } from './CorrectionsService.mjs';
import { walletId, houseId } from '../../domain/market/journal.mjs';

function setup({ paid = {}, owed = {}, people = ['kid-one', 'kid-two'], overrides = {} } = {}) {
  const m = makeMarket(overrides);
  const earnings = {
    weekPaid: async (p, w) => ({ silver: paid[`${p}:${w}`] ?? 0 }),
    weekOwed: async (p, w) => ({ silver: owed[`${p}:${w}`] ?? 0 }),
  };
  let n = 0;
  const logger = { info: vi.fn(), warn: vi.fn() };
  const svc = new CorrectionsService({ ledger: m.ledger, earnings, people: { list: async () => people }, closeRate: () => 0.1, newId: () => `b${++n}`, logger });
  const bal = (p, c) => m.ledger.balance(walletId(p, c));
  return { ...m, svc, logger, bal };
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

describe('CorrectionsService: backfill and reprice', () => {
  it('backfills what is owed over what was paid', async () => {
    const t = setup({ paid: { 'kid-one:2026-W46': 10, 'kid-one:2026-W47': 5 }, owed: { 'kid-one:2026-W46': 14, 'kid-one:2026-W47': 3, 'kid-two:2026-W47': 2 } });
    const b = await t.svc.plan({ kind: 'backfill', actor: 'grown-up', weeks: ['2026-W46', '2026-W47'], reason: 'rule fix' });
    expect(b.people).toEqual([
      { person: 'kid-one', lines: [expect.objectContaining({ currency: 'silver', delta: 4 })], writtenOff: 0 },
      { person: 'kid-two', lines: [expect.objectContaining({ currency: 'silver', delta: 2 })], writtenOff: 0 },
    ]);
    await t.svc.apply({ id: b.id, actor: 'grown-up' });
    expect(t.bal('kid-one', 'silver')).toBe(4);
    expect(t.bal('kid-two', 'silver')).toBe(2);
  });

  it('reprice takes silver then gold, never below zero, and lists the write-off', async () => {
    const t = setup({ paid: { 'kid-one:w': 40, 'kid-two:w': 1 }, owed: { 'kid-one:w': 10, 'kid-two:w': 6 } });
    await t.fund('kid-one', 'silver', 10);
    await t.fund('kid-one', 'gold', 1.5);
    const b = await t.svc.plan({ kind: 'reprice', actor: 'grown-up', weeks: ['w'], reason: 'reprice' });
    const one = b.people.find((p) => p.person === 'kid-one');
    expect(one.writtenOff).toBe(5);
    expect(one.lines.map((l) => [l.currency, l.delta])).toEqual([['silver', -10], ['gold', -1.5]]);
    await t.svc.apply({ id: b.id, actor: 'grown-up' });
    expect(t.bal('kid-one', 'silver')).toBe(0);
    expect(t.bal('kid-one', 'gold')).toBe(0);
    expect(t.bal('kid-two', 'silver')).toBe(5);
    expect(t.ledger.integrity()).toEqual([]);
  });

  it('limits to the named people', async () => {
    const t = setup({ owed: { 'kid-one:w': 3, 'kid-two:w': 3 } });
    const b = await t.svc.plan({ kind: 'backfill', actor: 'grown-up', weeks: ['w'], people: ['kid-two'] });
    expect(b.people.map((p) => p.person)).toEqual(['kid-two']);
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
    expect(b).toMatchObject({ kind: 'reverse', txnId: id, people: [] });
    await t.svc.apply({ id: b.id, actor: 'grown-up' });
    expect(t.bal('kid-one', 'silver')).toBe(0);
    await expect(t.svc.plan({ kind: 'reverse', actor: 'grown-up', txnId: id, reason: 'again' })).rejects.toMatchObject({ code: 'ALREADY_REVERSED' });
    await t.svc.undo({ id: b.id, actor: 'grown-up' });
    expect(t.bal('kid-one', 'silver')).toBe(9);
  });
});
