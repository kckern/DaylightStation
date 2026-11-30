// @vitest-environment node
/**
 * End to end over the REAL market composition (createMarketRuntime): real
 * journal store on a temp household dir, the real HTTP router, the identity
 * relay contract (onMatched) driven like the garage reader, the arcade's real
 * EnforceArcadeGameBudget over MarketArcadeGrants (RetroArch path), a
 * self-metered browser grant (garage path), the grown-up flows, a printed
 * certificate and its payout. Nothing here is mocked inside the market.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { ensureDir } from '#system/utils/FileIO.mjs';
import { createMarketRuntime } from './marketRuntime.mjs';
import { EnforceArcadeGameBudget } from '../../../../games/arcade/server/application/usecases/EnforceArcadeGameBudget.mjs';
import { walletId, houseId } from '../domain/market/journal.mjs';

const MARKET = {
  mode: 'live',
  currencies: {
    silver: { precision: 0, spendable_on: ['metered', 'unit', 'voucher'] },
    gold: { precision: 6, spendable_on: ['metered', 'cash-out'], cash_out: { tranches: ['earned', 'returns'] } },
    gems: { precision: 0 },
  },
  price_sources: { gt: { kind: 'fixed', value: 1 }, 'gold-usd': { kind: 'fixed', value: 0.1 }, 'usd-silver': { kind: 'fixed', value: 5 } },
  products: { 'game-time': { kind: 'metered', consumers: ['arcade'], entitlement: { expires: 'none' } } },
  offers: { 'block-10': { product: 'game-time', package: { minutes: 10 }, price: { silver: { source: 'gt' } } } },
  metered: { warnings: [{ remaining_ms: 180000, say: 'Three minutes left.' }, { remaining_ms: 60000, say: 'One minute left.' }] },
  arcade: { product: 'game-time', unpaid: 'stop' },
  transfers: { enabled: true, currencies: ['silver'], parent_approval_over: { silver: 5 } },
  cash_in: { enabled: true, currency: 'silver', rate: { source: 'usd-silver' }, tranche: 'purchased' },
  cash_out: { enabled: true, currency: 'gold', rate: { source: 'gold-usd' }, tranches: ['earned', 'returns'], min_usd: 1, max_per_week_usd: 10, certificate: { printer: 'downstairs' } },
  reserve: { funding: { usd_per_month: 20, coins_per_usd: { gold: 10 } } },
  parents: ['mom'],
  jobs: { sweep_every_ms: 3600000, integrity_every_ms: 3600000 },
};

let dir; let rt; let http; let relay; let printed; let now;
const PEOPLE = { k1: { name: 'Kid One' }, k2: { name: 'Kid Two' }, mom: { name: 'Mom' } };
const flush = () => new Promise((r) => setTimeout(r, 40));
const touch = async (userId) => { const r = relay.fn({ userId, at: now }); await flush(); return r; };

beforeEach(() => {
  vi.useRealTimers();
  dir = path.join(os.tmpdir(), `market-e2e-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  ensureDir(dir);
  now = Date.parse('2026-11-25T23:00:00Z');
  const configService = {
    getHouseholdAppConfig: (_h, app) => (app === 'economy' ? { market: MARKET } : null),
    getHouseholdPath: (rel) => path.join(dir, rel),
  };
  rt = createMarketRuntime({ configService, logger: { info() {}, warn() {}, error() {}, debug() {} }, timezone: 'UTC', clock: () => now });
  relay = { fn: null, onMatched(fn) { this.fn = fn; return () => { this.fn = null; }; } };
  printed = [];
  rt.bind({
    userService: { getProfile: (id) => (PEOPLE[id] ? { display_name: PEOPLE[id].name } : null) },
    listUsers: () => Object.keys(PEOPLE),
    printerRegistry: { resolve: () => ({ print: async (job) => { printed.push(job); return { dispatched: true, verification: 'verified' }; } }) },
    identityRelay: relay,
  });
  const app = express(); app.use(express.json()); app.use('/m', rt.router);
  http = request(app);
});
afterEach(() => rt.stop());

async function fund(person, currency, amount) {
  await rt.ledger.post({ type: 'payout', ref: `fund:${person}:${currency}:${amount}:${Math.random()}`, authorizedBy: { kind: 'system', job: 'e2e' },
    lines: [{ account: houseId('mint', currency), delta: -amount }, { account: walletId(person, currency), delta: amount, tranche: 'earned' }] });
}
async function parentProof() {
  const id = (await http.post('/m/intents').send({ owner: 'mom', action: 'identify' }).expect(200)).body.id;
  expect(await touch('mom')).toBe(true);
  return id;
}

describe('market composition end to end', () => {
  it('says which currencies a child can give, so Give never offers one the server refuses', async () => {
    const { body } = await http.get('/m/people/k1/bank').expect(200);
    expect(body.features.transferCurrencies).toEqual(['silver']);
  });

  it('lists who has a bank: the children by name, never a parent', async () => {
    const { body } = await http.get('/m/people').expect(200);
    expect(body).toEqual([{ id: 'k1', name: 'Kid One' }, { id: 'k2', name: 'Kid Two' }]);
  });

  it('buy time at the bank by finger, then RetroArch: warnings at the configured rungs and the stop', async () => {
    await fund('k1', 'silver', 25);
    const bank = (await http.get('/m/people/k1/bank').expect(200)).body;
    expect(bank).toMatchObject({ balances: { silver: 25 }, catalogue: [{ offer: 'block-10', outcome: 'allow' }] });

    const buy = (await http.post('/m/intents').send({ owner: 'k1', action: 'purchase', offer: 'block-10', currency: 'silver' }).expect(200)).body;
    expect(await touch('k2')).toBe(false);           // wrong child: nobody waiting for them
    expect(await touch('k1')).toBe(true);            // the scan the intent waited for → legitimate
    expect((await http.get(`/m/intents/${buy.id}`)).body).toMatchObject({ state: 'done', result: { entitlement: { remaining: 10 } } });

    const rs = (await http.post('/m/intents').send({ owner: 'k1', action: 'remote-start', details: { product: 'game-time', device: 'livingroom-tv' } })).body;
    await touch('k1');
    expect((await http.get(`/m/intents/${rs.id}`)).body.state).toBe('done');

    const said = []; const stopped = [];
    const enforcer = new EnforceArcadeGameBudget({
      grants: rt.arcadeGrants,
      terminator: { endPlay: async (d) => { stopped.push(d); return { ok: true }; } },
      speaker: { say: async (_d, t) => said.push(t) },
      sessions: { save: async () => {} },
      logger: { info() {}, warn() {}, error() {}, debug() {} },
    });
    const session = (ms) => ({ id: 'ps1', deviceId: 'livingroom-tv', playedMs: ms, userId: null, isEnded: () => false, end() {} });
    for (const min of [0, 5, 7.5, 9.5, 10]) await enforcer.progress(session(min * 60000));
    expect(said).toEqual(['3 minutes of arcade time left. Please save your game.', '1 minute of arcade time left. Please save your game.', 'Arcade time is over.']);
    expect(stopped).toEqual(['livingroom-tv']);
    expect((await http.get('/m/people/k1/bank')).body.products['game-time'].available).toBe(0);
    expect(rt.ledger.balance(houseId('sales', 'silver'))).toBe(10);

    // Unpaid play on the enforced device stops straight away.
    const unpaid = await rt.arcadeGrants.forSession({ id: 'ps2', deviceId: 'livingroom-tv', playedMs: 0 });
    expect(unpaid).toMatchObject({ grantedMs: 0, grantRef: 'unpaid' });
    expect(rt.jobs.integrity()).toEqual([]);
  });

  it('the garage browser path: whoever touches gets a self-metered grant; the market says stop at zero', async () => {
    await fund('k2', 'silver', 10);
    const buy = (await http.post('/m/intents').send({ owner: 'k2', action: 'purchase', offer: 'block-10', currency: 'silver' })).body;
    await touch('k2');
    const who = (await http.post('/m/intents').send({ owner: '*', action: 'identify', details: { device: 'garage-tv' } }).expect(200)).body;
    await touch('k2');
    const g = (await http.post('/m/grants').send({ intentId: who.id, product: 'game-time', device: 'garage-tv', consumer: 'arcade', meter: 'self' }).expect(200)).body;
    expect(g).toMatchObject({ remainingMs: 600000, meter: 'self' });
    expect(await rt.arcadeGrants.forSession({ id: 'b1', deviceId: 'garage-tv', playedMs: 0 })).toMatchObject({ grantedMs: null });
    let r = (await http.post(`/m/grants/${g.id}/usage`).send({ observedPlayingMs: 7.5 * 60000 })).body;
    expect(r).toMatchObject({ action: 'warn', say: 'Three minutes left.' });
    r = (await http.post(`/m/grants/${g.id}/usage`).send({ observedPlayingMs: 10 * 60000 })).body;
    expect(r.action).toBe('stop');
    await http.post(`/m/grants/${g.id}/close`).send({ reason: 'expired', observedPlayingMs: 10 * 60000 }).expect(200);
    const noTime = await http.post('/m/intents').send({ owner: '*', action: 'identify', details: { device: 'garage-tv' } });
    await touch('k2');
    const refused = await http.post('/m/grants').send({ intentId: noTime.body.id, product: 'game-time', device: 'garage-tv', consumer: 'arcade', meter: 'self' });
    expect(refused.status).toBe(402);
    expect(refused.body.code).toBe('NO_TIME');
    expect(buy.id).toBeTruthy();
  });

  it('grown-up flows: approval of a big gift, cash in, a printed certificate paid out once, spending paused', async () => {
    await fund('k1', 'silver', 20);
    await fund('k1', 'gold', 30);
    // A child cannot reach the parent panel, nor use an "anyone" intent a parent claimed.
    await http.get('/m/parent/overview').expect(403);
    const any = (await http.post('/m/intents').send({ owner: '*', action: 'identify' })).body.id;
    await touch('mom');
    await http.get(`/m/parent/overview?parentIntentId=${any}`).expect(403);
    const p = await parentProof();

    const gift = (await http.post('/m/intents').send({ owner: 'k1', action: 'transfer', details: { to: 'k2', currency: 'silver', amount: 8 } }).expect(200)).body;
    await touch('k1'); await touch('k2');
    const held = (await http.get(`/m/intents/${gift.id}`)).body;
    expect(held.result.state).toBe('pending-approval');
    const ov = (await http.get(`/m/parent/overview?parentIntentId=${p}`).expect(200)).body;
    expect(ov.approvals).toHaveLength(1);
    await http.post(`/m/parent/approvals/${ov.approvals[0].id}`).send({ parentIntentId: p, approve: true }).expect(200);
    await http.post(`/m/parent/approvals/${ov.approvals[0].id}`).send({ parentIntentId: p, approve: true }).expect(404);
    expect(rt.ledger.tranches(walletId('k2', 'silver'))).toEqual({ gift: 8 });

    const ci = (await http.post('/m/parent/cash-in').send({ parentIntentId: p, person: 'k2', usd: 2 }).expect(200)).body;
    await touch('k2');
    expect((await http.get(`/m/intents/${ci.id}`)).body.state).toBe('done');
    expect(rt.ledger.tranches(walletId('k2', 'silver'))).toEqual({ gift: 8, purchased: 10 });

    // Reserve funded, then a 20-gold certificate ($2) prints and is paid out once.
    await rt.money.fundReserve({ periodRef: '2026-11' });
    const co = (await http.post('/m/intents').send({ owner: 'k1', action: 'cash-out', details: { coins: 20 } }).expect(200)).body;
    await touch('k1');
    const done = (await http.get(`/m/intents/${co.id}`)).body;
    expect(done.result.certificate).toMatchObject({ state: 'issued', usd: 2 });
    expect(printed).toHaveLength(1);
    expect(printed[0].items.find((i) => i.type === 'qrcode').content).toBe(`dsx:certificate:${done.result.certificate.id}`);
    await http.post('/m/parent/redeem').send({ parentIntentId: p, token: `dsx:certificate:${done.result.certificate.id}` }).expect(200);
    const again = await http.post('/m/parent/redeem').send({ parentIntentId: p, token: `dsx:certificate:${done.result.certificate.id}` });
    expect(again.body.code).toBe('ALREADY_REDEEMED');

    await http.post('/m/parent/switches').send({ parentIntentId: p, spending_paused: true }).expect(200);
    const paused = await http.post('/m/intents').send({ owner: 'k1', action: 'purchase', offer: 'block-10', currency: 'silver' });
    expect(paused.status).toBe(409);
    expect(rt.jobs.integrity()).toEqual([]);
  });

  it('the bank history names a payout by its earn rule label once the rules are bound', async () => {
    rt.bindAdmin({ earnRules: { describe: async () => ({ ruleset: { rules: [{ id: 'rings', label: 'Closed your rings' }] } }) } });
    await rt.ledger.post({ type: 'payout', ref: `legacy:${Math.random()}`, authorizedBy: { kind: 'system', job: 'e2e' }, meta: { legacy: { action: 'payout:rings' } },
      lines: [{ account: houseId('mint', 'silver'), delta: -2 }, { account: walletId('k1', 'silver'), delta: 2, tranche: 'earned' }] });
    const { history } = (await http.get('/m/people/k1/bank').expect(200)).body;
    expect(history[0]).toMatchObject({ what: 'Closed your rings', text: '+2 silver · Closed your rings' });
  });

  it('split billing shares a sitting equally', async () => {
    rt.stop();
    MARKET.multiplayer = { billing: 'split' };
    try {
      for (const k of ['k1', 'k2']) {
        await fund(k, 'silver', 10);
        const q = await rt.market.quote(k, 'block-10', 'silver');
        await rt.market.purchase({ person: k, quote: q, intentId: `sp-${k}`, authorizedBy: { kind: 'fingerprint', person: k } });
      }
      const { grant } = await rt.market.openGrant({ product: 'game-time', device: 'tv', consumer: 'arcade', participants: ['k1'] });
      await rt.market.joinGrant(grant.id, 'k2');
      await rt.market.reportUsage(grant.id, { observedPlayingMs: 3 * 60000 });
      // 3 minutes each played = 6 minutes in the sitting, shared 3 and 3.
      expect(rt.market.available('k1', 'game-time') + rt.market.available('k2', 'game-time')).toBe(14);
      expect(Math.abs(rt.market.available('k1', 'game-time') - rt.market.available('k2', 'game-time'))).toBeLessThanOrEqual(1);
    } finally { delete MARKET.multiplayer; }
  });
});
