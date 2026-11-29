/**
 * Scheduled market work (spec §4.3, §14, §15): the sweep (grants, entitlement
 * expiry, intents, pools, instruments, deposits), monthly reserve funding,
 * and the hourly integrity check. Each job is idempotent; a missed run
 * catches up on the next tick.
 */
export class MarketJobs {
  #ledger; #market; #money; #savings; #intents; #logger; #events; #scheduler; #cancels = []; #running = false;

  /** scheduler: IApplicationScheduler ({ every(ms, task) → cancel, after(ms, task) → cancel }) */
  constructor({ ledger, market, money, savings, intents, scheduler = null, logger = null, events = null }) {
    this.#ledger = ledger; this.#market = market; this.#money = money; this.#savings = savings; this.#intents = intents; this.#scheduler = scheduler;
    this.#logger = logger; this.#events = events;
  }

  #cfg() { return this.#ledger.config(); }

  /** One sweep. Never throws; each step is logged on failure. */
  async sweep() {
    if (this.#running) return { skipped: true };
    this.#running = true;
    const out = {};
    const step = async (name, fn) => {
      try { out[name] = await fn(); } catch (e) { out[name] = { error: e.message }; this.#logger?.warn?.('economy.jobs.step-failed', { step: name, error: e.message, code: e.code || null }); }
    };
    try {
      const { valid, config } = this.#cfg();
      if (!valid || config.mode === 'off') return { skipped: 'off' };
      await step('grants', () => this.#market.reapOrphanGrants());
      await step('entitlements', () => this.#market.expireEntitlements());
      await step('intents', () => this.#intents.prune());
      await step('pools', () => this.#money.sweepPools());
      await step('instruments', () => this.#money.sweepInstruments());
      await step('deposits', () => this.#savings.accrueAndMature());
      await step('reserve', () => this.fundReserveIfDue());
    } finally { this.#running = false; }
    return out;
  }

  /** Fund the reserve once per month on the configured day (ref is the month). */
  async fundReserveIfDue() {
    const { config } = this.#cfg();
    if (!config.reserve?.funding) return null;
    const d = new Date(this.#ledger.now());
    if (d.getUTCDate() < (config.jobs.reserve_funding_day ?? 1)) return null;
    const ref = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
    return this.#money.fundReserve({ periodRef: ref });
  }

  integrity() {
    const problems = this.#ledger.integrity({ escrowExpected: this.#expectedEscrow() });
    if (problems.length) {
      this.#logger?.error?.('economy.integrity.mismatch', { count: problems.length, problems: problems.slice(0, 20) });
      this.#events?.publish?.('economy.integrity.mismatch', { count: problems.length });
    } else this.#logger?.info?.('economy.integrity.ok', {});
    return problems;
  }

  #expectedEscrow() {
    const out = { ...this.#market.expectedEscrow() };
    for (const i of Object.values(this.#money.instruments())) {
      if (i.kind === 'certificate' && ['pending-print', 'issued'].includes(i.state)) out[i.escrow] = (out[i.escrow] || 0) + i.amount.coins;
    }
    for (const a of this.#money.approvals('pending')) if (a.kind === 'transfer') out[a.escrow] = (out[a.escrow] || 0) + a.amount;
    // Pool-bought entitlements are already in market.expectedEscrow via entitlements state.
    return out;
  }

  start() {
    if (!this.#scheduler) throw new Error('MarketJobs.start requires a scheduler');
    const { config } = this.#cfg();
    const sweepMs = config.jobs?.sweep_every_ms ?? 60000;
    const integrityMs = config.jobs?.integrity_every_ms ?? 3600000;
    this.#cancels.push(
      this.#scheduler.every(sweepMs, () => this.sweep()),
      this.#scheduler.every(integrityMs, () => { try { this.integrity(); } catch (e) { this.#logger?.warn?.('economy.integrity.failed', { error: e.message }); } }),
      this.#scheduler.after(5000, () => this.sweep()),
    );
  }

  stop() { for (const c of this.#cancels) c?.(); this.#cancels = []; }
}
