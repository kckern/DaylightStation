// Market-only API for the Bank harness: the REAL market composition
// (createMarketRuntime) over a temp household dir, with the household's own
// `market:` config switched to live. Not the Daylight backend: no Home
// Assistant, no kiosks, no bus. POST /__touch {userId} plays the garage reader.
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import express from 'express';
import yaml from 'js-yaml';
import { createMarketRuntime } from '../../../__app_modules/money/economy/server/composition/marketRuntime.mjs';
import { walletId, houseId } from '../../../__app_modules/money/economy/server/domain/market/journal.mjs';

const PORT = Number(process.env.MARKET_PORT || 5302);
const base = process.env.DAYLIGHT_BASE_PATH;
const live = base ? yaml.load(fs.readFileSync(path.join(base, 'data/household/economy/config.yml'), 'utf8'))?.market : null;
if (!live) { console.error('harness: set DAYLIGHT_BASE_PATH (reads the household market config)'); process.exit(2); }
// Investing feeds would poll the internet: give them static quotes here.
const market = { ...live, mode: 'live', policies: (live.policies || []).filter((p) => !['game-time-hours', 'schoolwork-first'].includes(p.id)) };
for (const [id, s] of Object.entries(market.price_sources || {})) if (s.kind === 'feed') market.price_sources[id] = { ...s, provider: 'static', value: { sp500: 600, world: 120, 'lego-proxy': 25 }[id] ?? 100 };
for (const o of Object.values(market.offers || {})) o.policies = (o.policies || []).filter((p) => !['game-time-hours', 'schoolwork-first'].includes(p));

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bank-harness-'));
const PEOPLE = { 'kid-one': 'Robin', 'kid-two': 'Sam', 'grown-up': 'Parent' };
const printed = [];
// The Admin's settings editor writes a real config file: a temp copy, never the household's.
const configFile = path.join(dir, 'economy-config.yml');
fs.writeFileSync(configFile, `# harness copy of the household economy config\nledger: journal\n${yaml.dump({ market: { ...market, parents: ['grown-up'] } })}`);
let economyConfig = yaml.load(fs.readFileSync(configFile, 'utf8'));
const rt = createMarketRuntime({
  configService: {
    getHouseholdAppConfig: (_h, app) => (app === 'economy' ? economyConfig : null),
    reloadHouseholdAppConfig: (_h, app) => { if (app === 'economy') economyConfig = yaml.load(fs.readFileSync(configFile, 'utf8')); return economyConfig; },
    getHouseholdAppConfigPath: () => configFile,
    getHouseholdPath: (rel) => path.join(dir, rel),
  },
  logger: { info() {}, warn: (e, d) => console.warn('warn', e, JSON.stringify(d)), error: (e, d) => console.error('error', e, JSON.stringify(d)), debug() {} },
  timezone: 'America/Los_Angeles',
});
const relay = { fn: null, onMatched(fn) { this.fn = fn; return () => {}; } };
rt.bind({
  userService: { getProfile: (id) => (PEOPLE[id] ? { display_name: PEOPLE[id] } : null) },
  listUsers: () => Object.keys(PEOPLE),
  printerRegistry: { resolve: () => ({ print: async (job) => { printed.push(job); return { dispatched: true, verification: 'verified' }; } }) },
  identityRelay: relay,
});
rt.quotes.pollOnce();
rt.bindAdmin({
  earnRules: { describe: async () => ({ ruleset: { revision: 1, rules: [], makeup: {} }, kinds: [] }), replace: async ({ doc, actorId }) => ({ ...doc, by: actorId }), history: async () => [] },
  weekOwed: async (person) => ({ silver: person === 'kid-one' ? 60 : 30 }),
  ledgerStore: () => process.env.LEDGER_STORE || 'journal', // LEDGER_STORE=per-user shows the deployed state's banners
  gamesConfig: () => ({ arcade_sessions: { mode: 'observe-only' } }),
  emulatorSettings: () => ({ paidPlay: false }),
  fitnessNav: () => [],
});

const seed = async (person, currency, amount, tranche = 'earned') => rt.ledger.post({ type: 'payout', ref: `seed:${person}:${currency}`, authorizedBy: { kind: 'system', job: 'harness' },
  lines: [{ account: houseId('mint', currency), delta: -amount }, { account: walletId(person, currency), delta: amount, tranche }] });
await seed('kid-one', 'silver', 54); await seed('kid-one', 'gold', 262.2); await seed('kid-one', 'gems', 74);
await seed('kid-two', 'silver', 38); await seed('kid-two', 'gold', 147.1); await seed('kid-two', 'gems', 51);
await rt.money.fundReserve({ periodRef: 'harness' });

const app = express();
app.use(express.json());
app.post('/__touch', (req, res) => res.json({ expected: relay.fn ? relay.fn({ userId: req.body.userId, at: Date.now() }) : false }));
app.get('/__printed', (_req, res) => res.json(printed));
app.use('/api/v1/economy/market', rt.router);
// The Admin API as a signed-in admin (the real app puts it behind the admin permission gate).
app.use('/api/v1/admin/economy', (req, _res, next) => { req.user = { sub: 'grown-up', hid: 'default', roles: ['sysadmin'] }; next(); }, rt.adminRouter);
app.listen(PORT, '127.0.0.1', () => console.log(`market harness API on ${PORT}, data ${dir}`));
