// @vitest-environment node
// Regression tests for the 2026-11-29 money-path review (C1–C4, I1–I10).
import { describe, it, expect } from 'vitest';
import express from 'express';
import request from 'supertest';
import { makeMarket } from '../../testing/marketTestkit.mjs';
import { IntentService } from './IntentService.mjs';
import { BankReadModel } from './BankReadModel.mjs';
import { MarketJobs } from './MarketJobs.mjs';
import { createMarketRouter } from '../../api/market.mjs';
import { walletId, houseId, allocateDebit, eligibleBalance, integrityProblems } from '../../domain/market/journal.mjs';
import { legacyToJournalSpec } from '../../domain/market/legacyMapping.mjs';

const people = { isKnown: (id) => ['k1', 'k2', 'mom'].includes(id), parents: () => ['mom'], isParent: (id) => id === 'mom', list: () => ['k1', 'k2', 'mom'], profile: (id) => ({ id, name: id }) };
const fp = (person) => ({ kind: 'fingerprint', person });
const flush = () => new Promise((r) => setTimeout(r, 30));
const C = { silver: { precision: 0 }, gold: { precision: 6 } };

function setup(cfg = {}, opts = {}) {
  const m = makeMarket({ transfers: { enabled: true, currencies: ['silver'] }, cash_in: { enabled: true, currency: 'silver', rate: { source: 'gt' }, tranche: 'purchased' }, ...cfg }, opts);
  const intents = new IntentService({ ledger: m.ledger, market: m.market, money: m.money, savings: m.savings, people, events: m.events });
  const bank = new BankReadModel({ ledger: m.ledger, market: m.market, money: m.money, savings: m.savings, intents, people });
  const jobs = new MarketJobs({ ledger: m.ledger, market: m.market, money: m.money, savings: m.savings, intents });
  const parentCheck = async (id) => { const i = id && intents.get(id); return i?.state === 'done' && !i.anyone && people.isParent(i.owner) ? i.owner : null; };
  const a = express(); a.use(express.json());
  a.use('/m', createMarketRouter({ market: m.market, money: m.money, savings: m.savings, intents, bank, ledger: m.ledger, jobs, parentCheck }));
  return { ...m, intents, http: request(a) };
}

describe('C1 cash-in needs a parent', () => {
  it('a child cannot open a cash-in intent; one the parent route opened mints for the child', async () => {
    const t = setup();
    const r = await t.http.post('/m/intents').send({ owner: 'k1', action: 'cash-in', details: { usd: 500, parent: 'mom' } });
    expect(r.status).toBe(400);
    const forged = await t.intents.create({ owner: 'k1', action: 'cash-in', details: { usd: 500 } });
    expect((await t.intents.scan(forged.id, { person: 'k1' })).error.code).toBe('NOT_PARENT');
    expect(t.ledger.balance(walletId('k1', 'silver'))).toBe(0);
    const ok = await t.intents.create({ owner: 'k1', action: 'cash-in', details: { usd: 3 }, createdByParent: 'mom' });
    expect((await t.intents.scan(ok.id, { person: 'k1' })).result).toBe('done');
    expect(t.ledger.tranches(walletId('k1', 'silver'))).toEqual({ purchased: 3 });
  });
});

describe('C2 grants bill only confirmed people', () => {
  it('participants in the body are ignored', async () => {
    const t = setup();
    for (const k of ['k1', 'k2']) {
      await t.fund(k, 'silver', 20);
      const q = await t.market.quote(k, 'block', 'silver');
      await t.market.purchase({ person: k, quote: q, intentId: `p-${k}`, authorizedBy: fp(k) });
    }
    const id = (await t.http.post('/m/intents').send({ owner: 'k1', action: 'identify' })).body.id;
    await t.intents.scan(id, { person: 'k1' });
    const g = await t.http.post('/m/grants').send({ intentId: id, product: 'game-time', device: 'tv', consumer: 'arcade', participants: ['k2'] }).expect(200);
    expect(g.body.participants.map((p) => p.person)).toEqual(['k1']);
  });
});

describe('C3 a negative tranche never makes coins spendable', () => {
  it('spendable is capped by the total; the overdraft mapping draws positives first', () => {
    expect(eligibleBalance({ gift: 10, earned: -12 })).toBe(0);
    expect(() => allocateDebit({ gift: 10, earned: -12 }, 5, {})).toThrow(/not enough/);
    const spec = legacyToJournalSpec('k1', { id: 'x', at: 'now', kind: 'adjust', currency: 'silver', delta: -12 }, { trancheBalances: { gift: 10 } });
    expect(spec.lines.filter((l) => l.account.startsWith('acct:'))).toEqual([
      { account: walletId('k1', 'silver'), delta: -10, tranche: 'gift' },
      { account: walletId('k1', 'silver'), delta: -2, tranche: 'earned' },
    ]);
    const neg = integrityProblems([{ id: 't', ref: 'r', lines: [{ account: walletId('k1', 'silver'), delta: 5, tranche: 'gift' }, { account: walletId('k1', 'silver'), delta: -2, tranche: 'earned' }, { account: houseId('mint', 'silver'), delta: -3 }] }], C);
    expect(neg.map((p) => p.code)).toEqual(['NEGATIVE_TRANCHE']);
  });
});

describe('C4 two quick scans run an intent once', () => {
  it('concurrent scans of the same purchase buy once', async () => {
    const t = setup();
    await t.fund('k1', 'silver', 30);
    const quote = await t.market.quote('k1', 'block', 'silver');
    const i = await t.intents.create({ owner: 'k1', action: 'purchase', quote });
    const [a, b] = await Promise.all([t.intents.scan(i.id, { person: 'k1' }), t.intents.scan(i.id, { person: 'k1' })]);
    expect([a.result, b.result].sort()).toEqual(['closed', 'done']);
    expect(t.market.entitlements('k1')).toHaveLength(1);
    expect(t.ledger.balance(walletId('k1', 'silver'))).toBe(20);
  });
});

describe('I1/I3 settlement refs and the co-op discount', () => {
  it('a top-up after a short settle does not strand escrow; co-op bills 3 of 4 minutes', async () => {
    const t = setup({ multiplayer: { coop_rate: { factor: 0.75, min_players: 2 } } });
    for (const k of ['k1', 'k2']) {
      await t.fund(k, 'silver', 40);
      const q = await t.market.quote(k, 'block', 'silver');
      await t.market.purchase({ person: k, quote: q, intentId: `p-${k}`, authorizedBy: fp(k) });
    }
    const { grant } = await t.market.openGrant({ product: 'game-time', device: 'tv', consumer: 'arcade', participants: ['k1'] });
    await t.market.joinGrant(grant.id, 'k2');
    for (let min = 1; min <= 8; min++) await t.market.reportUsage(grant.id, { observedPlayingMs: min * 60000 });
    expect(t.market.available('k1', 'game-time')).toBe(4);
    expect(t.market.available('k2', 'game-time')).toBe(4);
    expect(t.ledger.integrity({ escrowExpected: t.market.expectedEscrow() })).toEqual([]);
  });
});

describe('I4/I5 refunds', () => {
  it('a refund racing expiry pays once, in the tranches the coins came from', async () => {
    const t = setup({ products: { 'game-time': { kind: 'metered', consumers: ['arcade'], entitlement: { expires: { after: '1d' }, refund_unused: true } } } });
    await t.fund('k1', 'silver', 6, 'gift');
    await t.fund('k1', 'silver', 4, 'earned');
    const q = await t.market.quote('k1', 'block', 'silver');
    const { entitlement } = await t.market.purchase({ person: 'k1', quote: q, intentId: 'r1', authorizedBy: fp('k1') });
    t.clock.now += 2 * 86400000;
    await Promise.allSettled([t.market.refundEntitlement(entitlement.id, { authorizedBy: { kind: 'parent', person: 'mom' } }), t.market.expireEntitlements()]);
    expect(t.ledger.balance(walletId('k1', 'silver'))).toBe(10);
    expect(t.ledger.tranches(walletId('k1', 'silver'))).toEqual({ gift: 6, earned: 4 });
  });
});

describe('I7/I10 approvals and reversals', () => {
  it('a reversal of a purchase is refused (undo it by refund)', async () => {
    const t = setup();
    await t.fund('k1', 'silver', 20);
    const q = await t.market.quote('k1', 'block', 'silver');
    const { txn } = await t.market.purchase({ person: 'k1', quote: q, intentId: 'v1', authorizedBy: fp('k1') });
    await expect(t.ledger.reverse(txn.id, { authorizedBy: { kind: 'parent', person: 'mom' } })).rejects.toMatchObject({ code: 'NOT_REVERSIBLE' });
  });

  it('a plain payout reverses into its exact negation', async () => {
    const t = setup();
    await t.fund('k1', 'silver', 20);
    const paid = t.ledger.transactions()[0];
    const { txns: [r] } = await t.ledger.reverse(paid.id, { authorizedBy: { kind: 'parent', person: 'mom' }, note: 'double paid' });
    expect(r).toMatchObject({ type: 'reversal', ref: `reverse:${paid.ref}`, links: { reverses: paid.id }, note: 'double paid', authorized_by: { kind: 'parent', person: 'mom' } });
    expect(t.ledger.balance(walletId('k1', 'silver'))).toBe(0);
  });
});

describe('I9 parent proof', () => {
  it('an identify-anyone intent claimed by a parent is not a parent proof', async () => {
    const t = setup();
    const any = (await t.http.post('/m/intents').send({ owner: '*', action: 'identify' })).body.id;
    t.intents.onMatched({ userId: 'mom' }); await flush();
    expect(t.intents.get(any).owner).toBe('mom');
    await t.http.get(`/m/parent/overview?parentIntentId=${any}`).expect(403);
  });
});
