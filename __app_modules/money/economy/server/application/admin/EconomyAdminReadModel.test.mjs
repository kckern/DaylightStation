// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { makeMarket } from '../../testing/marketTestkit.mjs';
import { EconomyAdminReadModel } from './EconomyAdminReadModel.mjs';
import { houseId, walletId } from '../../domain/market/journal.mjs';

// Household time = UTC here: weekday and minutes since midnight.
const utcCalendar = { at: (ms) => { const d = new Date(ms); return { weekday: d.getUTCDay(), minutes: d.getUTCHours() * 60 + d.getUTCMinutes(), dayType: [0, 6].includes(d.getUTCDay()) ? 'weekend' : 'school-day' }; } };

function setup({ overrides = {}, ports = {} } = {}) {
  const m = makeMarket(overrides);
  const facts = { gather: async (person) => ({ calendar: utcCalendar.at(m.clock.now), gates: {}, usageFor: () => 0, switches: {}, person: { id: person }, balances: {} }) };
  const bank = { parentOverview: async () => ({ mode: 'live', kids: [] }), forPerson: async (p, o) => ({ person: p, opts: o }) };
  const jobs = { integrity: () => [] };
  const read = new EconomyAdminReadModel({ ledger: m.ledger, market: m.market, bank, jobs, facts, calendar: utcCalendar, ...ports });
  return { ...m, read };
}

const post = (t, { person, type = 'payout', amount = 5, at, ref }) => {
  t.clock.now = Date.parse(at);
  return t.ledger.post({ type, ref, authorizedBy: { kind: 'system', job: 'test' }, lines: [{ account: houseId('mint', 'silver'), delta: -amount }, { account: walletId(person, 'silver'), delta: amount, tranche: 'earned' }] });
};

describe('EconomyAdminReadModel: overview and kid', () => {
  it('adds integrity and the ledger store to the parent overview', async () => {
    const t = setup({ ports: { ledgerStore: () => 'journal' } });
    expect(await t.read.overview()).toEqual({ mode: 'live', kids: [], integrity: [], integrityCheckedAt: null, ledgerStore: 'journal', pendingRestart: false });
    expect(await t.read.kid('kid-one')).toEqual({ person: 'kid-one', opts: { historyLimit: 200 }, ledgerStore: 'journal' });
  });
});

describe('EconomyAdminReadModel: journal search', () => {
  async function seeded() {
    const t = setup();
    await post(t, { person: 'kid-one', at: '2026-11-20T10:00:00Z', ref: 'school:a' });
    await post(t, { person: 'kid-two', at: '2026-11-21T10:00:00Z', ref: 'school:b' });
    await post(t, { person: 'kid-one', type: 'prize', at: '2026-11-22T10:00:00Z', ref: 'contest:c' });
    await post(t, { person: 'kid-one', at: '2026-11-23T10:00:00Z', ref: 'school:d' });
    return t;
  }

  it('is newest first and filters by person, type, ref and time', async () => {
    const t = await seeded();
    expect(t.read.searchJournal({}).items.map((x) => x.ref)).toEqual(['school:d', 'contest:c', 'school:b', 'school:a']);
    expect(t.read.searchJournal({ person: 'kid-one' }).items.map((x) => x.ref)).toEqual(['school:d', 'contest:c', 'school:a']);
    expect(t.read.searchJournal({ type: 'prize' }).items.map((x) => x.ref)).toEqual(['contest:c']);
    expect(t.read.searchJournal({ ref: 'school' }).total).toBe(3);
    expect(t.read.searchJournal({ from: '2026-11-21T00:00:00Z', to: '2026-11-22T23:59:59Z' }).items.map((x) => x.ref)).toEqual(['contest:c', 'school:b']);
  });

  it('pages with a cursor', async () => {
    const t = await seeded();
    const p1 = t.read.searchJournal({ limit: 3 });
    expect(p1).toMatchObject({ total: 4, nextCursor: 3 });
    expect(p1.items).toHaveLength(3);
    const p2 = t.read.searchJournal({ limit: 3, cursor: p1.nextCursor });
    expect(p2.items.map((x) => x.ref)).toEqual(['school:a']);
    expect(p2.nextCursor).toBeNull();
  });

  it('finds one transaction or refuses UNKNOWN_TXN', async () => {
    const t = await seeded();
    const first = t.read.searchJournal({}).items[0];
    expect(t.read.transaction(first.id).ref).toBe('school:d');
    expect(() => t.read.transaction('nope')).toThrow(expect.objectContaining({ code: 'UNKNOWN_TXN' }));
  });
});

describe('EconomyAdminReadModel: why', () => {
  it('a time-window policy flips between 10:00 and 16:00 on a weekday', async () => {
    const t = setup({ overrides: { policies: [{ id: 'after-school', applies_to: { product: 'game-time' }, when: [{ time_after: '15:00' }], message: 'After school.' }] } });
    const morning = await t.read.why({ person: 'kid-one', at: '2026-11-25T10:00:00Z' });
    const afternoon = await t.read.why({ person: 'kid-one', at: Date.parse('2026-11-25T16:00:00Z') });
    expect(morning.offers).toHaveLength(1);
    expect(morning.offers[0]).toMatchObject({ offer: 'block', outcome: 'refuse', message: 'After school.' });
    expect(morning.offers[0].prices).toEqual([{ currency: 'silver', amount: 10 }, { currency: 'gold', amount: 1 }]);
    expect(afternoon.offers[0]).toMatchObject({ outcome: 'allow', message: null });
    expect(afternoon.offers[0].trace).toEqual([{ policy: 'after-school', result: 'allow' }]);
  });

  it('an unparseable instant is BAD_REQUEST', async () => {
    await expect(setup().read.why({ person: 'kid-one', at: 'teatime' })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(() => setup().read.searchJournal({ from: 'yesterday' })).toThrow(expect.objectContaining({ code: 'BAD_REQUEST' }));
  });

  it('a price that cannot be quoted is an error row', async () => {
    const t = setup({ overrides: { offers: { block: { product: 'game-time', package: { minutes: 10 }, price: { silver: { source: 'missing' } } } } } });
    const r = await t.read.why({ person: 'kid-one', at: '2026-11-25T10:00:00Z' });
    expect(r.offers[0].prices[0]).toMatchObject({ currency: 'silver', error: expect.any(String) });
  });
});

describe('EconomyAdminReadModel: rollout', () => {
  const ids = (r) => r.steps.map((s) => [s.id, s.done]);

  it('reads every step from the injected readers', () => {
    const migration = { plan: () => ({ users: [{ userId: 'kid-one', differences: [], alreadyMigrated: 4, transactions: 4 }] }) };
    const t = setup({ ports: {
      getMigration: () => migration,
      ledgerStore: () => 'journal',
      emulatorSettings: () => ({ paidPlay: true }),
      fitnessNav: () => [{ type: 'module_direct', target: { module_id: 'bank' } }],
      gamesConfig: () => ({ arcade_sessions: { mode: 'enabled' } }),
    } });
    expect(ids(t.read.rollout())).toEqual([
      ['plan_clean', true], ['migrated', true], ['ledger_journal', true], ['market_live', true],
      ['paid_play', true], ['bank_tile', true], ['tv_enforcement', true],
    ]);
    expect(t.read.rollout().steps.every((s) => typeof s.how === 'string' && s.how.length > 10)).toBe(true);
  });

  it('nothing done: differences, half migrated, per-user, off, no readers', () => {
    const migration = { plan: () => ({ users: [{ userId: 'kid-one', differences: [{ currency: 'silver' }], alreadyMigrated: 1, transactions: 4 }] }) };
    const t = setup({ overrides: { mode: 'off' }, ports: { getMigration: () => migration } });
    expect(ids(t.read.rollout()).every(([, done]) => done === false)).toBe(true);
  });

  it('says so when the migration is unavailable', () => {
    const t = setup();
    const [plan, migrated] = t.read.rollout().steps;
    expect(plan).toMatchObject({ id: 'plan_clean', done: false, how: expect.stringContaining('not available') });
    expect(migrated).toMatchObject({ id: 'migrated', done: false, how: expect.stringContaining('not available') });
  });

  it('pendingRestart when the config names another store than the running one', async () => {
    const t = setup({ ports: { ledgerStore: () => 'per-user', configuredLedgerStore: () => 'journal' } });
    expect((await t.read.overview()).pendingRestart).toBe(true);
    expect(t.read.rollout()).toMatchObject({ pendingRestart: true });
    expect(t.read.rollout().steps.find((s) => s.id === 'ledger_journal').done).toBe(false);
  });

  it('market_live says the mode is edited in the config by the runbook', () => {
    expect(setup().read.rollout().steps.find((s) => s.id === 'market_live').how).toMatch(/market\.mode.*runbook/);
  });

  it('bind swaps late readers', () => {
    const t = setup();
    t.read.bind({ ledgerStore: () => 'journal' });
    expect(t.read.rollout().steps.find((s) => s.id === 'ledger_journal').done).toBe(true);
  });
});
