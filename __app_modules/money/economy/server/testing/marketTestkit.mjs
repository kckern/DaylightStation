// Shared fixture for market application tests: a temp store, a fake clock,
// a resolved config and stub ports. Not production code.
import { ensureDir } from '#system/utils/FileIO.mjs';
import os from 'node:os';
import path from 'node:path';
import { YamlMarketStore } from '../adapters/persistence/YamlMarketStore.mjs';
import { resolveMarketConfig } from '../domain/market/config.mjs';
import { MarketLedger } from '../application/market/MarketLedger.mjs';
import { MarketService } from '../application/market/MarketService.mjs';
import { MoneyService } from '../application/market/MoneyService.mjs';
import { SavingsService } from '../application/market/SavingsService.mjs';
import { houseId, walletId } from '../domain/market/journal.mjs';

export const BASE_CONFIG = {
  mode: 'live',
  currencies: {
    silver: { precision: 0, spendable_on: ['metered', 'unit', 'voucher', 'collective'], mint_by: ['payout'] },
    gold: { precision: 6, spendable_on: ['metered', 'unit', 'voucher', 'collective', 'deposit', 'asset', 'cash-out'], cash_out: { tranches: ['earned', 'returns'] } },
  },
  price_sources: { gt: { kind: 'fixed', value: 1, unit: 'silver/min' }, gtg: { kind: 'fixed', value: 0.1 } },
  products: { 'game-time': { kind: 'metered', consumers: ['arcade'], entitlement: { expires: 'none', refund_unused: false } } },
  offers: {
    block: { product: 'game-time', package: { minutes: 10 }, price: { silver: { source: 'gt' }, gold: { source: 'gtg' } }, policies: ['caps'] },
  },
  policies: [{ id: 'caps', applies_to: { product: 'game-time' }, limits: [{ per: 'week', minutes: 30 }] }],
  metered: { settle_step_ms: 60000, blind_grace_ms: 90000, warnings: [{ remaining_ms: 180000, say: 'three' }, { remaining_ms: 60000, say: 'one' }] },
};

export function makeMarket(overrides = {}, { facts = {}, printOk = true } = {}) {
  const dir = path.join(os.tmpdir(), `mkt-app-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  ensureDir(dir);
  const store = new YamlMarketStore({ baseDir: dir });
  const clock = { now: Date.parse('2026-11-25T20:00:00Z') };
  const cfg = { ...BASE_CONFIG, ...overrides };
  let resolved = resolveMarketConfig(cfg);
  let n = 0;
  const ledger = new MarketLedger({ store, getConfig: () => resolved, clock: () => clock.now, newId: () => `txn_${++n}` });
  const usage = facts.usage || {};
  const factsPort = { gather: async (person) => ({ calendar: { weekday: 3, minutes: 13 * 60, dayType: 'school-day' }, gates: facts.gates || {}, usageFor: (l) => usage[`${person}:${l.per}`] ?? 0, switches: { ...(facts.switches || {}), ...store.readState('switches') }, person: { id: person } }) };
  const calendar = { at: () => ({ weekday: 3, minutes: 13 * 60, dayType: 'school-day' }), weekCloseMs: () => clock.now + 3 * 86400000, studyDayEndMs: () => clock.now + 8 * 3600000 };
  const events = { published: [], publish(t, p) { this.published.push([t, p]); } };
  let e = 0;
  const quotes = { values: {}, snapshot() { return this.values; } };
  const market = new MarketService({ ledger, facts: factsPort, calendar, quotes, events, newId: (p) => `${p}_${++e}` });
  const printed = [];
  const printer = { ok: printOk, async print(lines, opts) { if (!this.ok) return { ok: false, error: 'jammed' }; printed.push({ lines, opts }); return { ok: true }; } };
  const people = { displayName: async (id) => `Name-${id}` };
  const money = new MoneyService({ ledger, market, facts: factsPort, printer, people, events, newId: (p) => `${p}_${++e}` });
  const savings = new SavingsService({ ledger, market, facts: factsPort, events, newId: (p) => `${p}_${++e}` });
  const fund = (person, currency, amount, tranche = 'earned') => ledger.post({ type: 'payout', ref: `fund:${person}:${currency}:${amount}:${++n}`, authorizedBy: { kind: 'system', job: 'test' }, lines: [{ account: houseId('mint', currency), delta: -amount }, { account: walletId(person, currency), delta: amount, tranche }] });
  return { dir, store, clock, ledger, market, money, savings, quotes, printer, printed, events, fund, setConfig: (c) => { resolved = resolveMarketConfig({ ...cfg, ...c }); ledger.invalidate(); } };
}
