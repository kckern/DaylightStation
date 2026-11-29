// @vitest-environment node
/**
 * The economy Admin API over the real market composition (createMarketRuntime):
 * a temp household with a real economy config.yml, the real settings writer,
 * corrections, read model and router. Only `req.user` is faked (the admin gate
 * that sets it lives in front of /api/v1/admin).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { stringify } from 'yaml';
import { ensureDir, writeFileAtomic, loadYaml } from '#system/utils/FileIO.mjs';
import { createMarketRuntime } from '../composition/marketRuntime.mjs';
import { walletId, houseId } from '../domain/market/journal.mjs';
import { legacyToJournalSpec } from '../domain/market/legacyMapping.mjs';

const MARKET = {
  mode: 'live',
  currencies: {
    silver: { precision: 0, spendable_on: ['metered', 'unit', 'voucher'] },
    gold: { precision: 6, spendable_on: ['metered', 'cash-out'] },
  },
  price_sources: { gt: { kind: 'fixed', value: 1 }, 'silver-to-gold': { kind: 'fixed', value: 0.1 } },
  products: { 'game-time': { kind: 'metered', consumers: ['arcade'], entitlement: { expires: 'none' } } },
  offers: { 'block-10': { product: 'game-time', package: { minutes: 10 }, price: { silver: { source: 'gt' } } } },
  policies: [{ id: 'after-school', applies_to: { product: 'game-time' }, when: [{ time_after: '15:00' }], message: 'After school.' }],
  transfers: { enabled: true, currencies: ['silver'], parent_approval_over: { silver: 5 } },
  parents: ['grown-up'],
};
const PEOPLE = { 'kid-one': { name: 'Kid One' }, 'kid-two': { name: 'Kid Two' }, 'grown-up': { name: 'Grown Up' } };
const quiet = { info() {}, warn() {}, error() {}, debug() {}, child() { return quiet; } };

let dir; let rt; let http; let anon; let now; let file; let configService; let bootStore;

beforeEach(() => {
  dir = path.join(os.tmpdir(), `econ-admin-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  ensureDir(path.join(dir, 'economy'));
  file = path.join(dir, 'economy', 'config.yml');
  writeFileAtomic(file, `# household economy\nledger: per-user\n${stringify({ market: MARKET })}`);
  now = Date.parse('2026-11-25T20:00:00Z'); // a Wednesday
  bootStore = 'per-user';
  let economy = loadYaml(file);
  configService = {
    getHouseholdAppConfig: (_h, app) => (app === 'economy' ? economy : null),
    reloadHouseholdAppConfig: (_h, app) => { if (app === 'economy') economy = loadYaml(file); return economy; },
    getHouseholdAppConfigPath: () => file,
    getHouseholdPath: (rel) => path.join(dir, rel),
  };
  rt = createMarketRuntime({ configService, logger: quiet, timezone: 'UTC', clock: () => now });
  rt.bind({ userService: { getProfile: (id) => (PEOPLE[id] ? { display_name: PEOPLE[id].name } : null) }, listUsers: () => Object.keys(PEOPLE) });
  rt.bindAdmin({
    weekOwed: async (person) => ({ silver: person === 'kid-one' ? 12 : 0 }),
    // The payout: nothing left to pay (the real one is covered in CorrectionsService.test).
    payout: { settle: async ({ dryRun }) => ({ mode: 'live', minted: [], skipped: 0, held: 0, ...(dryRun ? { wouldMint: [] } : {}) }) },
    earnRules: { describe: async () => ({ ruleset: { revision: 1 }, kinds: [] }), replace: async ({ actorId }) => ({ by: actorId }), history: async () => [] },
    ledgerStore: () => bootStore,
    gamesConfig: () => ({ arcade_sessions: { mode: 'enabled' } }),
    emulatorSettings: () => ({ paidPlay: false }),
    fitnessNav: () => [],
  });
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.user = { sub: 'grown-up', hid: 'default', roles: ['sysadmin'] }; next(); });
  app.use('/a', rt.adminRouter);
  http = request(app);
  const bare = express(); bare.use(express.json()); bare.use('/a', rt.adminRouter);
  anon = request(bare);
});
afterEach(() => rt.stop());

async function fund(person, amount) {
  await rt.ledger.post({ type: 'payout', ref: `fund:${person}:${amount}:${Math.random()}`, authorizedBy: { kind: 'system', job: 'test' },
    lines: [{ account: houseId('mint', 'silver'), delta: -amount }, { account: walletId(person, 'silver'), delta: amount, tranche: 'earned' }] });
}

const ROUTES = [
  ['post', '/a/integrity'],
  ['get', '/a/overview'], ['get', '/a/kids/kid-one'], ['get', '/a/ledger'], ['get', '/a/ledger/t1'],
  ['get', '/a/settings'], ['post', '/a/settings/draft'], ['delete', '/a/settings/draft'], ['post', '/a/settings/save'],
  ['get', '/a/settings/history'], ['post', '/a/settings/rollback/1'],
  ['get', '/a/earn-rules'], ['put', '/a/earn-rules'], ['get', '/a/earn-rules/history'], ['get', '/a/earn-rules/what-if'],
  ['post', '/a/corrections/plan'], ['post', '/a/corrections/b1/apply'], ['post', '/a/corrections/b1/undo'],
  ['get', '/a/corrections'], ['get', '/a/corrections/b1'],
  ['get', '/a/why?person=kid-one'], ['get', '/a/rollout'], ['get', '/a/rollout/migration'], ['post', '/a/rollout/migration/apply'],
  ['post', '/a/waiting/approvals/x'], ['post', '/a/waiting/redeem'], ['post', '/a/waiting/cash-in'],
  ['post', '/a/waiting/free-grant'], ['post', '/a/waiting/family-time'], ['post', '/a/waiting/switches'],
];

describe('economy Admin API', () => {
  it('reads the signed-in admin the way the token resolver writes it ({ sub }), and refuses roles alone', async () => {
    const asUser = (user, roles) => {
      const app = express();
      app.use(express.json());
      app.use((req, _res, next) => { if (user) req.user = user; req.roles = roles; next(); });
      app.use('/a', rt.adminRouter);
      return request(app);
    };
    // tokenResolver.mjs: req.user = { sub, hid, sid, roles }
    expect((await asUser({ sub: 'grown-up', hid: 'default', sid: 's1', roles: ['admin'] }, ['admin']).get('/a/overview')).status).toBe(200);
    // Network trust (a LAN caller) grants roles but no user: still not an admin session.
    const lan = await asUser(null, ['sysadmin']).get('/a/overview');
    expect([lan.status, lan.body.code]).toEqual([401, 'NO_ADMIN']);
    // A user object without `sub` is not a signed-in admin.
    expect((await asUser({ id: 'grown-up' }, ['admin']).get('/a/overview')).status).toBe(401);
  });

  it('refuses every route without a signed-in admin, and changes nothing', async () => {
    for (const [method, url] of ROUTES) {
      const r = await anon[method](url).send({});
      expect([url, r.status, r.body.code]).toEqual([url, 401, 'NO_ADMIN']);
    }
    expect(rt.ledger.transactions()).toHaveLength(0);
    expect((await http.get('/a/settings/history')).body).toEqual([]);
  });

  it('overview carries integrity and the ledger store', async () => {
    const r = await http.get('/a/overview').expect(200);
    expect(r.body).toMatchObject({ mode: 'live', integrity: [], ledgerStore: 'per-user', pendingRestart: false });
    // The config says journal, the running store is still per-user: a restart is pending.
    writeFileAtomic(file, `ledger: journal\n${stringify({ market: MARKET })}`);
    configService.reloadHouseholdAppConfig(null, 'economy');
    rt.bindAdmin({ configuredLedgerStore: () => configService.getHouseholdAppConfig(null, 'economy').ledger });
    expect((await http.get('/a/overview')).body).toMatchObject({ ledgerStore: 'per-user', pendingRestart: true });
    expect((await http.get('/a/rollout')).body.pendingRestart).toBe(true);
  });

  it('mode belongs to no settings area', async () => {
    const r = await http.post('/a/settings/draft').send({ area: 'plumbing', patch: { mode: 'off' } }).expect(400);
    expect(r.body.code).toBe('WRONG_AREA');
  });

  it('with the market off, a free grant is 409 MARKET_OFF', async () => {
    writeFileAtomic(file, `ledger: per-user\n${stringify({ market: { ...MARKET, mode: 'off' } })}`);
    configService.reloadHouseholdAppConfig(null, 'economy');
    const r = await http.post('/a/waiting/free-grant').send({ person: 'kid-one', product: 'game-time', units: 15 }).expect(409);
    expect(r.body.code).toBe('MARKET_OFF');
  });

  it('backfill and reprice wait for the journal ledger; bad weeks and instants are 400', async () => {
    const r = await http.post('/a/corrections/plan').send({ kind: 'backfill', weeks: ['2026-11-23'] }).expect(409);
    expect(r.body.code).toBe('PRECONDITION');
    bootStore = 'journal';
    await http.post('/a/corrections/plan').send({ kind: 'backfill', weeks: ['2026-11-23'] }).expect(200);
    await http.post('/a/corrections/plan').send({ kind: 'reprice', weeks: ['2026-02-30'] }).expect(400);
    await http.get('/a/earn-rules/what-if?week=2026-13-01').expect(400);
    await http.get('/a/earn-rules/what-if?week=soon').expect(400);
    await http.get('/a/why?person=kid-one&at=teatime').expect(400);
    await http.get('/a/ledger?from=yesterday').expect(400);
  });

  it('settings: draft → save → a new revision and a history copy; the config reloads', async () => {
    const before = (await http.get('/a/settings').expect(200)).body;
    expect(before).toMatchObject({ market: { mode: 'live' }, draft: null });
    const d = (await http.post('/a/settings/draft').send({ area: 'plumbing', patch: { quote_ttl_ms: 123000 } }).expect(200)).body;
    expect(d).toMatchObject({ valid: true, changed: ['quote_ttl_ms'] });
    expect(d.preview.prices[0]).toMatchObject({ offer: 'block-10', currency: 'silver', today: 10, saturday: 10 });
    await http.post('/a/settings/draft').send({ area: 'plumbing', patch: { offers: {} } }).expect(400);
    const saved = (await http.post('/a/settings/save').expect(200)).body;
    expect(saved).toMatchObject({ historyNumber: 1, changed: ['quote_ttl_ms'], reloaded: true });
    const after = (await http.get('/a/settings').expect(200)).body;
    expect(after.revision).toBe(saved.revision);
    expect(after.revision).not.toBe(before.revision);
    expect(after.market.quote_ttl_ms).toBe(123000);
    // an edit made against the revision before that save is refused, not replayed
    const stale = (await http.post('/a/settings/draft').send({ area: 'plumbing', patch: { quote_ttl_ms: 1000 }, baseRevision: before.revision }).expect(409)).body;
    expect(stale).toMatchObject({ code: 'STALE_DRAFT', baseRevision: before.revision, revision: after.revision });
    expect((await http.get('/a/settings').expect(200)).body.draft).toBeNull();
    expect(rt.getConfig().config.quote_ttl_ms).toBe(123000);
    const history = (await http.get('/a/settings/history').expect(200)).body;
    expect(history).toEqual([expect.objectContaining({ n: 1, actor: 'grown-up' })]);
    await http.post('/a/settings/save').expect(409);
    const rb = (await http.post('/a/settings/rollback/1').expect(200)).body;
    expect(rb).toMatchObject({ historyNumber: 2 });
    expect((await http.get('/a/settings')).body.market.quote_ttl_ms).toBeUndefined();
    await http.post('/a/settings/rollback/99').expect(404);
  });

  it('corrections: plan → apply → undo, as the admin', async () => {
    // Before the ledger switch every kind is refused.
    expect((await http.post('/a/corrections/plan').send({ kind: 'adjust', person: 'kid-one', currency: 'silver', delta: 4, reason: 'r' }).expect(409)).body.code).toBe('PRECONDITION');
    bootStore = 'journal';
    const plan = (await http.post('/a/corrections/plan').send({ kind: 'adjust', person: 'kid-one', currency: 'silver', delta: 4, reason: 'missed chore' }).expect(200)).body;
    expect(plan).toMatchObject({ status: 'planned', actor: 'grown-up' });
    const applied = (await http.post(`/a/corrections/${plan.id}/apply`).send({}).expect(200)).body;
    expect(applied.status).toBe('applied');
    expect(rt.ledger.balance(walletId('kid-one', 'silver'))).toBe(4);
    await http.post(`/a/corrections/${plan.id}/apply`).send({}).expect(409);
    const undone = (await http.post(`/a/corrections/${plan.id}/undo`).expect(200)).body;
    expect(undone).toMatchObject({ status: 'undone', undoneBy: 'grown-up' });
    expect(rt.ledger.balance(walletId('kid-one', 'silver'))).toBe(0);
    expect((await http.get('/a/corrections').expect(200)).body).toHaveLength(1);
    await http.get('/a/corrections/nope').expect(404);
    await http.post('/a/corrections/plan').send({ kind: 'nope' }).expect(400);
  });

  it('ledger search and one transaction', async () => {
    await fund('kid-one', 3); await fund('kid-two', 2);
    const r = (await http.get('/a/ledger?person=kid-one').expect(200)).body;
    expect(r).toMatchObject({ total: 1, nextCursor: null });
    expect((await http.get(`/a/ledger/${r.items[0].id}`).expect(200)).body.type).toBe('payout');
    await http.get('/a/ledger/nope').expect(404);
  });

  it('ledger search caps the page at 500 rows', async () => {
    const spy = vi.spyOn(rt.adminRead, 'searchJournal');
    await http.get('/a/ledger?limit=100000').expect(200);
    expect(spy.mock.calls.at(-1)[0].limit).toBe(500);
    await http.get('/a/ledger?limit=-3').expect(200);
    expect(spy.mock.calls.at(-1)[0].limit).toBe(1);
  });

  it('earn-rules what-if: paid from the journal week, owed from the bound preview', async () => {
    // A payout of this week's line, as the earning side writes it through the journal bridge.
    await rt.ledger.post(legacyToJournalSpec('kid-one', { id: 'legacy_1', at: '2026-11-25T20:00:00.000Z', kind: 'earn', currency: 'silver', delta: 5, ref: 'earn:kid-one:korean:2026-11-23:on-time', source: 'payout', action: 'payout:korean' }), { bypassMode: true });
    const r = (await http.get('/a/earn-rules/what-if?week=2026-11-25').expect(200)).body;
    expect(r.rows).toEqual([
      { person: 'kid-one', week: '2026-11-23', paid: { silver: 5, gems: 0 }, owed: { silver: 12 } },
      { person: 'kid-two', week: '2026-11-23', paid: { silver: 0, gems: 0 }, owed: { silver: 0 } },
    ].map((row) => ({ ...row, owed: { ...row.owed, gems: 0 } })));
    expect(r.ledgerStore).toBe('per-user');
    expect((await http.get('/a/kids/kid-one').expect(200)).body.ledgerStore).toBe('per-user');
    expect((await http.put('/a/earn-rules').send({ doc: { rules: [] } }).expect(200)).body).toEqual({ by: 'grown-up' });
  });

  it('why returns every offer with its outcome at the asked instant', async () => {
    const morning = (await http.get('/a/why?person=kid-one&at=2026-11-25T10:00:00Z').expect(200)).body;
    expect(morning.offers).toEqual([expect.objectContaining({ offer: 'block-10', outcome: 'refuse', message: 'After school.', prices: [{ currency: 'silver', amount: 10 }] })]);
    const later = (await http.get('/a/why?person=kid-one&at=2026-11-25T16:00:00Z').expect(200)).body;
    expect(later.offers[0].outcome).toBe('allow');
  });

  it('a waiting approval is decided with the admin recorded', async () => {
    await fund('kid-one', 20);
    const held = await rt.money.transfer({ from: 'kid-one', to: 'kid-two', currency: 'silver', amount: 8, intentId: 'i1', authorizedBy: { kind: 'intent', ref: 'i1' } });
    expect(held.state).toBe('pending-approval');
    const r = (await http.post(`/a/waiting/approvals/${held.approval}`).send({ approve: true, note: 'ok' }).expect(200)).body;
    expect(r).toEqual({ state: 'approved' });
    expect(rt.money.approvals(null)[0]).toMatchObject({ state: 'approved', decidedBy: 'admin:grown-up' });
    expect(rt.ledger.findByRef(`release:${held.approval}`).authorized_by).toMatchObject({ person: 'admin:grown-up' });
    expect(rt.ledger.balance(walletId('kid-two', 'silver'))).toBe(8);
    await http.post(`/a/waiting/approvals/${held.approval}`).send({ approve: true }).expect(404);
  });

  it('free grant, family time and switches record the admin', async () => {
    const g = (await http.post('/a/waiting/free-grant').send({ person: 'kid-one', product: 'game-time', units: 15, note: 'birthday' }).expect(200)).body;
    expect(g).toMatchObject({ free: true, grantedBy: { kind: 'admin', person: 'grown-up' } });
    await http.post('/a/waiting/free-grant').send({ person: 'kid-one', product: 'game-time', units: 0 }).expect(400);
    const ft = (await http.post('/a/waiting/family-time').send({ device: 'livingroom-tv' }).expect(200)).body;
    expect(ft).toBeTruthy();
    expect(rt.market.openGrants({}).find((x) => x.device === 'livingroom-tv')).toMatchObject({ openedBy: { kind: 'admin', person: 'grown-up' } });
    const sw = (await http.post('/a/waiting/switches').send({ spending_paused: true }).expect(200)).body;
    expect(sw).toMatchObject({ spending_paused: true, _by: 'admin:grown-up' });
    await http.post('/a/waiting/switches').send({}).expect(400);
    expect((await http.post('/a/waiting/cash-in').send({ person: 'kid-one', usd: 2 }).expect(409)).body.code).toBe('PRECONDITION');
    bootStore = 'journal';
    const ci = (await http.post('/a/waiting/cash-in').send({ person: 'kid-one', usd: 2 }).expect(200)).body;
    expect(ci).toMatchObject({ action: 'cash-in', createdByParent: 'admin:grown-up' });
  });

  it('rollout returns the seven steps; the migration routes say when unavailable', async () => {
    const r = (await http.get('/a/rollout').expect(200)).body;
    expect(r.steps.map((s) => s.id)).toEqual(['plan_clean', 'migrated', 'ledger_journal', 'market_live', 'paid_play', 'bank_tile', 'tv_enforcement']);
    expect(r.steps.map((s) => s.done)).toEqual([false, false, false, true, false, false, true]);
    await http.get('/a/rollout/migration').expect(503);
  });
});

describe('integrity on the overview', () => {
  it('the overview reads the last result; POST /integrity runs a fresh check', async () => {
    const a = await http.get('/a/overview').expect(200);
    expect(a.body.integrity).toEqual([]);
    expect(a.body.integrityCheckedAt).toBeTruthy();
    const b = await http.post('/a/integrity').expect(200);
    expect(b.body).toMatchObject({ problems: [] });
  });
});

describe('economy Admin that cannot be built', () => {
  it('logs the error, keeps the market, and answers 503 ADMIN_UNAVAILABLE', async () => {
    const d = path.join(os.tmpdir(), `econ-admin-broken-${process.pid}-${Date.now()}`);
    ensureDir(d);
    const errors = [];
    const log = { ...quiet, error: (event, data) => errors.push([event, data]), child() { return log; } };
    const broken = {
      getHouseholdAppConfig: (_h, app) => (app === 'economy' ? { market: MARKET } : null),
      getHouseholdAppConfigPath: () => { throw new Error('config path exploded'); },
      getHouseholdPath: (rel) => path.join(d, rel),
    };
    const runtime = createMarketRuntime({ configService: broken, logger: log, timezone: 'UTC', clock: () => Date.parse('2026-11-25T20:00:00Z') });
    expect(errors).toEqual([['economy.admin.unavailable', expect.objectContaining({ error: 'config path exploded' })]]);
    expect(() => runtime.bindAdmin({ weekOwed: async () => ({ silver: 0 }) })).not.toThrow();
    expect(runtime.ledger).toBeTruthy();
    const app = express();
    app.use((req, _res, next) => { req.user = { sub: 'grown-up', hid: 'default', roles: ['sysadmin'] }; next(); });
    app.use('/a', runtime.adminRouter);
    const r = await request(app).get('/a/overview').expect(503);
    expect(r.body.code).toBe('ADMIN_UNAVAILABLE');
    runtime.stop();
  });
});
