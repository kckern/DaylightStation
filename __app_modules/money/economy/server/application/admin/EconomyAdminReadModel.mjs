/**
 * What the economy Admin reads: the household overview, one child's bank,
 * the journal (searched and paged), one transaction, "why" (every offer's
 * price and policy outcome for one person at one instant) and the rollout
 * checklist. Read-only: nothing here posts or writes.
 *
 * Deps: ledger (MarketLedger), market (MarketService), bank (BankReadModel),
 * jobs (MarketJobs), facts (MarketFacts), calendar (MarketCalendar),
 * getMigration() → LegacyLedgerMigration|null, and four functions that read
 * current values: ledgerStore() → the store chosen at boot, 'journal'|'per-user'
 * (configuredLedgerStore() → what the config says now; `pendingRestart` when
 * they differ),
 * gamesConfig() → games.yml, emulatorSettings() → emulator settings.yml,
 * fitnessNav() → the Fitness nav items (and app-menu items), flat.
 */
import { quoteOffer } from '../../domain/market/offers.mjs';
import { evaluatePolicies, refusalMessage } from '../../domain/market/policyEngine.mjs';

const fail = (code, message) => Object.assign(new Error(message), { code });
const none = () => null;

/** The rollout steps, in order, each with one sentence from the rollout runbook. */
const HOW = {
  plan_clean: 'Run the migration plan (market.cli.mjs plan, or the plan here) and fix every child whose per-user ledger and journal totals differ.',
  migrated: 'Apply the migration; after switching the ledger to the journal apply it once more, until every child shows alreadyMigrated equal to transactions.',
  ledger_journal: 'Set ledger: journal in the household economy config.yml and restart the backend (the ledger store is chosen at boot, so this reads the running store).',
  market_live: 'Edit market.mode to live in the household economy config.yml, as the rollout runbook says (the Admin never changes the mode); a reload is enough.',
  paid_play: 'Set paidPlay: true in the emulator settings.yml so the browser arcade plays on game time.',
  bank_tile: 'Add the bank to the Fitness nav (household fitness config.yml), e.g. a module item with id: bank.',
  tv_enforcement: 'Set arcade_sessions.mode: enabled in games.yml (restart) so a living-room RetroArch launch needs game time and unpaid play stops; list the TV in the Bank tile\'s screens.',
};

const toMs = (v) => {
  if (v == null || v === '') return null;
  if (typeof v === 'number') return v;
  const n = Number(v);
  if (Number.isFinite(n) && /^\d+$/.test(String(v))) return n;
  const p = Date.parse(v);
  if (!Number.isFinite(p)) throw fail('BAD_REQUEST', `"${v}" is not a time (ISO or ms)`);
  return p;
};

export class EconomyAdminReadModel {
  #ledger; #market; #bank; #jobs; #facts; #calendar; #getMigration;
  #ledgerStore; #configuredLedgerStore; #gamesConfig; #emulatorSettings; #fitnessNav;

  constructor({ ledger, market, bank, jobs, facts, calendar, getMigration = none, ledgerStore = () => 'per-user', configuredLedgerStore = null, gamesConfig = none, emulatorSettings = none, fitnessNav = () => [] }) {
    if (!ledger || !market || !bank || !jobs || !facts || !calendar) {
      throw new Error('EconomyAdminReadModel needs ledger, market, bank, jobs, facts and calendar');
    }
    this.#ledger = ledger; this.#market = market; this.#bank = bank; this.#jobs = jobs;
    this.#facts = facts; this.#calendar = calendar; this.#getMigration = getMigration;
    this.#ledgerStore = ledgerStore; this.#configuredLedgerStore = configuredLedgerStore; this.#gamesConfig = gamesConfig;
    this.#emulatorSettings = emulatorSettings; this.#fitnessNav = fitnessNav;
  }

  /** Swap the late-bound readers (other modules are composed after the economy). */
  bind({ ledgerStore, configuredLedgerStore, gamesConfig, emulatorSettings, fitnessNav } = {}) {
    if (ledgerStore) this.#ledgerStore = ledgerStore;
    if (configuredLedgerStore) this.#configuredLedgerStore = configuredLedgerStore;
    if (gamesConfig) this.#gamesConfig = gamesConfig;
    if (emulatorSettings) this.#emulatorSettings = emulatorSettings;
    if (fitnessNav) this.#fitnessNav = fitnessNav;
  }

  /** True when the config names a ledger store other than the one chosen at boot (it takes a restart). */
  #pendingRestart() {
    if (!this.#configuredLedgerStore) return false;
    try { return this.#configuredLedgerStore() !== this.#ledgerStore(); } catch { return false; }
  }

  async overview() {
    const last = this.#jobs.lastIntegrity ? this.#jobs.lastIntegrity() : { problems: this.#jobs.integrity(), checkedAt: null };
    return { ...(await this.#bank.parentOverview()), integrity: last.problems, integrityCheckedAt: last.checkedAt, ledgerStore: this.#ledgerStore(), pendingRestart: this.#pendingRestart() };
  }

  /** Run the integrity check now (the Overview's "Check now"). */
  checkIntegrity() {
    const problems = this.#jobs.integrity();
    const last = this.#jobs.lastIntegrity ? this.#jobs.lastIntegrity() : { checkedAt: null };
    return { problems, checkedAt: last.checkedAt };
  }

  /** The ledger store chosen at boot: until it is 'journal', journal figures are not the children's coins. */
  ledgerStore() { return this.#ledgerStore(); }

  async kid(person) {
    const k = await this.#bank.forPerson(person, { historyLimit: 200 });
    return k && typeof k === 'object' ? { ...k, ledgerStore: this.#ledgerStore() } : k;
  }

  /** Newest first. person = any line on that person's accounts; from/to = ISO bounds (inclusive). */
  searchJournal({ person = null, type = null, from = null, to = null, ref = null, limit = 50, cursor = 0 } = {}) {
    const fromMs = toMs(from); const toMsV = toMs(to);
    const prefix = person ? `acct:${person}:` : null;
    const all = this.#ledger.transactions();
    const hits = [];
    for (let i = all.length - 1; i >= 0; i--) {
      const t = all[i];
      if (type && t.type !== type) continue;
      if (prefix && !(t.lines || []).some((l) => String(l.account).startsWith(prefix))) continue;
      if (ref && !String(t.ref || '').includes(ref)) continue;
      const at = Date.parse(t.at);
      if (fromMs != null && !(at >= fromMs)) continue;
      if (toMsV != null && !(at <= toMsV)) continue;
      hits.push(t);
    }
    // Journal order is posting order; sort by time so a back-dated post sits where it belongs.
    hits.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
    const start = Math.max(0, Number(cursor) || 0);
    const size = Math.min(500, Math.max(1, Number(limit) || 50));
    const items = hits.slice(start, start + size);
    return { items, nextCursor: start + size < hits.length ? start + size : null, total: hits.length };
  }

  transaction(id) {
    const t = this.#ledger.transactions().find((x) => x.id === id);
    if (!t) throw fail('UNKNOWN_TXN', `no transaction ${id}`);
    return t;
  }

  /**
   * Every offer for one person at one instant: its prices per currency and the
   * policy outcome, with the trace. Usage and balances are as of now; only the
   * calendar (time of day, weekday, day type) is moved to `at`.
   */
  async why({ person, at = null }) {
    if (!person) throw fail('BAD_REQUEST', 'why needs a person');
    const atMs = toMs(at) ?? this.#ledger.now();
    const cfg = this.#ledger.config().config;
    const cal = this.#calendar.at(atMs);
    const out = [];
    for (const [offerId, offer] of Object.entries(cfg.offers || {})) {
      const units = offer.package?.minutes != null ? { minutes: offer.package.minutes } : { uses: offer.package?.uses ?? 1 };
      const request = { action: 'purchase', checkPoint: 'purchase', person, product: offer.product, offer: offerId, type: 'purchase', units };
      const facts = { ...(await this.#facts.gather(person, request)), calendar: cal };
      const ctx = { ...this.#market.priceContext(atMs, facts), calendar: cal };
      const prices = Object.keys(offer.price || {}).map((currency) => {
        try { return { currency, amount: quoteOffer({ offerId, currency, config: cfg, ctx, nowMs: atMs }).amount }; } catch (e) {
          return { currency, error: e?.message || String(e) };
        }
      });
      const pol = evaluatePolicies(request, facts, cfg);
      out.push({
        offer: offerId,
        label: offer.label || cfg.products?.[offer.product]?.label || offerId,
        prices,
        outcome: pol.outcome,
        message: pol.outcome === 'allow' ? null : refusalMessage(pol),
        trace: pol.trace,
      });
    }
    return { person, at: new Date(atMs).toISOString(), calendar: cal, offers: out };
  }

  rollout() {
    const migration = this.#getMigration();
    let planClean = false; let migrated = false; let migrationNote = null;
    if (!migration) migrationNote = 'The migration is not available on this server (no per-user ledger is bound). ';
    else {
      try {
        const { users } = migration.plan();
        planClean = users.every((u) => !u.differences?.length);
        migrated = users.every((u) => u.alreadyMigrated === u.transactions);
      } catch (e) { migrationNote = `The migration plan failed: ${e?.message || e}. `; }
    }
    const nav = (() => { try { return this.#fitnessNav() || []; } catch { return []; } })();
    const safe = (fn) => { try { return fn(); } catch { return null; } };
    const isBank = (i) => i && (i.id === 'bank' || i.module === 'bank' || i.module_id === 'bank' || i.target?.module_id === 'bank' || i.target?.id === 'bank');
    const steps = [
      { id: 'plan_clean', done: planClean, how: (migrationNote || '') + HOW.plan_clean },
      { id: 'migrated', done: migrated, how: (migrationNote || '') + HOW.migrated },
      { id: 'ledger_journal', done: safe(() => this.#ledgerStore()) === 'journal', how: HOW.ledger_journal },
      { id: 'market_live', done: this.#ledger.config().config.mode === 'live', how: HOW.market_live },
      { id: 'paid_play', done: safe(() => this.#emulatorSettings())?.paidPlay === true, how: HOW.paid_play },
      { id: 'bank_tile', done: nav.some(isBank), how: HOW.bank_tile },
      { id: 'tv_enforcement', done: safe(() => this.#gamesConfig())?.arcade_sessions?.mode === 'enabled', how: HOW.tv_enforcement },
    ];
    return { steps, pendingRestart: this.#pendingRestart() };
  }
}
