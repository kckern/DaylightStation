// @vitest-environment node
// Runs the existing EconomyService suites with the per-user ledger replaced by
// the household journal (JournalEconomyDatastore), to prove the cutover keeps
// every legacy behaviour: payouts, conversions, passes, sessions, adjusts.
import { vi } from 'vitest';

process.env.ECONOMY_LEDGER_UNDER_TEST = 'journal';

vi.mock('../adapters/persistence/YamlEconomyDatastore.mjs', async () => {
  const actual = await vi.importActual('../adapters/persistence/YamlEconomyDatastore.mjs');
  const path = await import('node:path');
  const { YamlMarketStore } = await import('../adapters/persistence/YamlMarketStore.mjs');
  const { MarketLedger } = await import('./market/MarketLedger.mjs');
  const { JournalEconomyDatastore } = await import('../adapters/persistence/JournalEconomyDatastore.mjs');
  const { resolveMarketConfig } = await import('../domain/market/config.mjs');
  const cfg = resolveMarketConfig({ mode: 'off', currencies: { silver: { precision: 0 }, gold: { precision: 6 }, gems: { precision: 0 } } });
  const ledgers = new Map();
  class Wrapped extends JournalEconomyDatastore {
    constructor(opts) {
      const legacy = new actual.YamlEconomyDatastore(opts);
      const base = path.join(String(opts.configService.getUserDir('x')), '_market');
      if (!ledgers.has(base)) ledgers.set(base, new MarketLedger({ store: new YamlMarketStore({ baseDir: base }), getConfig: () => cfg }));
      super({ legacy, ledger: ledgers.get(base), hasUser: (id) => !!opts.configService.getUserProfile?.(id) });
    }
  }
  return { ...actual, YamlEconomyDatastore: Wrapped, default: Wrapped };
});

await import('./EconomyService.test.mjs');
await import('./EconomyService.passes.test.mjs');
await import('./EconomyService.coinsChanged.test.mjs');
await import('./PayoutService.test.mjs');
await import('./WeekCloseService.test.mjs');
await import('./BankService.test.mjs');
