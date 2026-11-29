// Composition for the household market (ops:docs/superpowers/specs/2026-11-28-household-economy-market-design.md).
// Builds the journal store, ledger, services, jobs and router. Ports that live
// in other modules (state gates, printers, users, the identity relay, the
// school calendar) are bound late with `bind()`, because those modules are
// composed after the economy.
import path from 'node:path';
import { YamlMarketStore } from '../adapters/persistence/YamlMarketStore.mjs';
import { resolveMarketConfig } from '../domain/market/config.mjs';
import { MarketLedger } from '../application/market/MarketLedger.mjs';
import { MarketService } from '../application/market/MarketService.mjs';
import { MoneyService } from '../application/market/MoneyService.mjs';
import { SavingsService } from '../application/market/SavingsService.mjs';
import { IntentService } from '../application/market/IntentService.mjs';
import { BankReadModel } from '../application/market/BankReadModel.mjs';
import { MarketJobs } from '../application/market/MarketJobs.mjs';
import { LegacyLedgerMigration } from '../application/market/LegacyLedgerMigration.mjs';
import { MarketCalendar } from '../adapters/market/MarketCalendar.mjs';
import { MarketFacts } from '../adapters/market/MarketFacts.mjs';
import { MarketQuoteFeed } from '../adapters/market/MarketQuoteFeed.mjs';
import { MarketPrinter } from '../adapters/market/MarketPrinter.mjs';
import { MarketPeople } from '../adapters/market/MarketPeople.mjs';
import { createMarketRouter } from '../api/market.mjs';
import { NodeApplicationScheduler } from '#adapters/scheduling/NodeApplicationScheduler.mjs';
import { MarketArcadeGrants } from '../adapters/market/MarketArcadeGrants.mjs';

/** Market config lives under `market:` in the household economy config. */
export function marketConfigReader({ configService, logger }) {
  let lastRaw; let lastResolved; let reported = new Set();
  return () => {
    const raw = configService.getHouseholdAppConfig?.(null, 'economy')?.market ?? {};
    if (raw === lastRaw && lastResolved) return lastResolved;
    lastRaw = raw;
    lastResolved = resolveMarketConfig(raw);
    if (!lastResolved.valid) logger.error?.('economy.config.invalid', { errors: lastResolved.errors });
    const fresh = lastResolved.defaultsUsed.filter((k) => !reported.has(k));
    if (fresh.length) { logger.info?.('economy.config.default-used', { keys: fresh }); reported = new Set([...reported, ...fresh]); }
    return lastResolved;
  };
}

export function createMarketRuntime({ configService, logger = console, eventBus = null, economyEvents = null, timezone = null, boundaryHour = 4, clock = () => Date.now() }) {
  const log = logger.child ? logger.child({ module: 'economy-market' }) : logger;
  const getConfig = marketConfigReader({ configService, logger: log });
  const baseDir = configService.getHouseholdPath('apps/economy/market');
  const store = new YamlMarketStore({ baseDir });
  const events = {
    publish: (topic, payload) => { try { eventBus?.publish?.(topic, payload); eventBus?.broadcast?.('economy-market', { topic, ...payload }); } catch (e) { log.warn?.('economy.market.publish-failed', { topic, error: e.message }); } },
    coinsChanged: (p) => economyEvents?.coinsChanged?.(p),
  };
  const ledger = new MarketLedger({ store, getConfig, clock, events, logger: log });

  // Late-bound ports.
  const ports = { stateGates: null, householdId: null, printerRegistry: null, userService: null, parents: () => [], listUsers: () => [], dayTypeFor: null };
  const calendar = new MarketCalendar({ timezone, boundaryHour, getConfig, dayTypeFor: (d) => ports.dayTypeFor?.(d) ?? null });
  const people = new MarketPeople({ userService: { getProfile: (id) => ports.userService?.getProfile?.(id) }, parents: () => getConfig().config.parents || ports.parents(), listUsers: () => ports.listUsers() });
  const gates = {
    isGranted: async ({ capabilityId, subjectId }) => {
      if (!ports.stateGates) throw new Error('state gates are not bound');
      const now = clock();
      const r = await ports.stateGates.getCurrentEntitlements(ports.householdId, { capabilityId, subjectKind: 'learner', subjectId });
      return r.items?.some((i) => i.decision === 'granted' && i.period.startsAt <= now && (i.period.endsAt == null || i.period.endsAt > now) && (i.validUntil == null || i.validUntil > now)) === true;
    },
  };
  const facts = new MarketFacts({ ledger, calendar, gates, people, logger: log, switches: () => store.readState('switches') });
  const quotes = new MarketQuoteFeed({ getConfig, logger: log, clock });
  const market = new MarketService({ ledger, facts, calendar, quotes, events, logger: log });
  facts.bindMarket(market);
  const printer = { print: (lines, opts) => (ports.printerRegistry ? new MarketPrinter({ printerRegistry: ports.printerRegistry, logger: log }).print(lines, opts) : Promise.resolve({ ok: false, error: 'no printer registry' })) };
  const money = new MoneyService({ ledger, market, facts, printer, people, events, logger: log });
  const savings = new SavingsService({ ledger, market, facts, events, logger: log });
  const intents = new IntentService({ ledger, market, money, savings, people, events, logger: log });
  const bank = new BankReadModel({ ledger, market, money, savings, intents, people, calendar });
  const jobs = new MarketJobs({ ledger, market, money, savings, intents, scheduler: new NodeApplicationScheduler(), calendar, bank, isParent: (p) => people.isParent(p), logger: log, events });
  let migration = null;
  let unsubscribeIdentity = null;
  let relay = null;

  /**
   * A parent is proven by a confirmed identify intent opened for that parent
   * by name (never an identify-anyone one), within 10 minutes. There is no
   * device-less fallback: a parent scan elsewhere proves nothing here.
   */
  const parentCheck = async (parentIntentId) => {
    if (!parentIntentId) return null;
    const i = intents.get(parentIntentId);
    const by = i?.confirmations?.at(-1)?.by;
    if (i && i.state === 'done' && i.action === 'identify' && !i.anyone && i.owner === by && people.isParent(by) && clock() - Date.parse(i.createdAt) < 10 * 60000) return by;
    return null;
  };

  const arcadeGrants = new MarketArcadeGrants({ market, intents, getConfig, isAdmin: async (u) => people.isParent(u), logger: log });

  const router = createMarketRouter({ market, money, savings, intents, bank, ledger, jobs, getMigration: () => migration, parentCheck, logger: log });

  return {
    store, ledger, market, money, savings, intents, bank, jobs, quotes, getConfig, router, arcadeGrants,
    /** A grown-up's barcode scan of a printed certificate or voucher (only from listed scanners). */
    async redeemScan({ token, device }) {
      const scanners = getConfig().config.redemption?.scanners || [];
      if (!scanners.includes(device)) {
        const e = new Error('This scanner cannot pay out certificates.'); e.code = 'NOT_PARENT'; throw e;
      }
      return money.redeem({ token, parent: `scanner:${device}` });
    },
    bind({ stateGates, householdId, printerRegistry, userService, parents, listUsers, dayTypeFor, identityRelay, legacyDatastore } = {}) {
      if (stateGates) ports.stateGates = stateGates;
      if (householdId) ports.householdId = householdId;
      if (printerRegistry) ports.printerRegistry = printerRegistry;
      if (userService) ports.userService = userService;
      if (parents) ports.parents = parents;
      if (listUsers) ports.listUsers = listUsers;
      if (dayTypeFor) ports.dayTypeFor = dayTypeFor;
      if (legacyDatastore && !migration) migration = new LegacyLedgerMigration({ legacyDatastore, ledger, listUsers: () => ports.listUsers(), logger: log });
      if (identityRelay?.onMatched && !unsubscribeIdentity) {
        relay = identityRelay;
        unsubscribeIdentity = identityRelay.onMatched((m) => intents.onMatched(m));
        log.info?.('economy.market.identity-bound', {});
      }
    },
    start() {
      jobs.start();
      quotes.start(getConfig().config.jobs?.feed_poll_every_ms ?? 300000);
      log.info?.('economy.market.started', { mode: getConfig().config.mode, valid: getConfig().valid, baseDir: path.basename(baseDir) });
    },
    stop() { jobs.stop(); quotes.stop(); unsubscribeIdentity?.(); },
  };
}
