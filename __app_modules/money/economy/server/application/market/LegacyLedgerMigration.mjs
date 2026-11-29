/**
 * One-time move of the per-user ledgers into the household journal (spec §16).
 *
 *   plan()  → { users: [{ userId, entries, legacy: {balances}, journal: {balances}, differences }] }
 *   apply() → posts every legacy entry as a journal transaction (ref legacy:<user>:<id>),
 *             idempotent: an entry already in the journal is skipped.
 *
 * Legacy balances are folded raw (no floor at 0) so a difference is real.
 */
import { legacyToJournalSpec } from '../../domain/market/legacyMapping.mjs';
import { buildTransaction, applyToBalances, walletId } from '../../domain/market/journal.mjs';
import { currencyTable } from '../../domain/market/config.mjs';
import { sumOn } from '../../domain/market/amounts.mjs';

export class LegacyLedgerMigration {
  #legacy; #ledger; #users; #logger;

  constructor({ legacyDatastore, ledger, listUsers, logger = null }) {
    this.#legacy = legacyDatastore; this.#ledger = ledger; this.#users = listUsers; this.#logger = logger;
  }

  #currencies() { return currencyTable(this.#ledger.config().config); }

  /** Build every user's journal transactions (in order) without writing. */
  #specs(userId) {
    const entries = this.#legacy.readAllTransactions(userId, { strict: true })
      .slice().sort((a, b) => String(a.at).localeCompare(String(b.at)));
    const cfg = this.#ledger.config().config;
    const cur = this.#currencies();
    const folded = {};
    const specs = []; const markers = [];
    for (const e of entries) {
      if (e.kind === 'pass' || !e.delta) { markers.push(e); continue; }
      const currency = e.currency || 'silver';
      if (!cur[currency]) { this.#logger?.warn?.('economy.migration.unknown-currency', { userId, id: e.id, currency }); continue; }
      const bal = folded[walletId(userId, currency)]?.tranches || {};
      const spec = legacyToJournalSpec(userId, e, { trancheBalances: { ...bal }, spendOrder: cfg.tranches.spend_order });
      specs.push(spec);
      applyToBalances(folded, [buildTransaction({ ...spec, id: spec.id || `m_${specs.length}` }, cur)], cur);
    }
    return { entries, specs, markers, folded };
  }

  plan() {
    const cur = this.#currencies();
    const users = [];
    for (const userId of this.#users()) {
      const { entries, specs, markers, folded } = this.#specs(userId);
      if (!entries.length) continue;
      const legacy = {};
      for (const c of Object.keys(cur)) legacy[c] = sumOn(entries.filter((e) => (e.currency || 'silver') === c).map((e) => e.delta || 0), cur[c].precision);
      const journal = {};
      for (const c of Object.keys(cur)) journal[c] = folded[walletId(userId, c)]?.total ?? 0;
      const already = specs.filter((s) => this.#ledger.findByRef(s.ref)).length;
      // A currency in the ledgers that the market does not configure would be
      // dropped by the move, and later payouts in it would fail: a difference.
      const unconfigured = [...new Set(entries.map((e) => e.currency || 'silver'))].filter((c) => !cur[c]);
      const differences = Object.keys(cur).filter((c) => Math.abs((legacy[c] || 0) - (journal[c] || 0)) > 1e-6).map((c) => ({ currency: c, legacy: legacy[c], journal: journal[c] }));
      for (const c of unconfigured) differences.push({ currency: c, legacy: sumOn(entries.filter((e) => (e.currency || 'silver') === c).map((e) => e.delta || 0), 6), journal: null, reason: 'currency not configured in market.currencies' });
      users.push({ userId, entries: entries.length, transactions: specs.length, markers: markers.length, alreadyMigrated: already, legacy, journal, differences });
    }
    return { users };
  }

  async apply() {
    const report = [];
    for (const userId of this.#users()) {
      const { entries } = this.#specs(userId);
      const cfg = this.#ledger.config().config;
      let posted = 0; let marked = 0;
      // Interleave in the original order so markers keep their place.
      for (const e of entries) {
        if (e.kind === 'pass' || !e.delta) {
          const markers = this.#ledger.store.readState('legacy-markers');
          if (!markers[e.id]) { await this.#ledger.store.updateState('legacy-markers', (st) => ({ ...st, [e.id]: { userId, txn: e, seq: this.#ledger.transactions().length } })); marked++; }
          continue;
        }
        const spec = legacyToJournalSpec(userId, e, { trancheBalances: this.#ledger.tranches(walletId(userId, e.currency || 'silver')), spendOrder: cfg.tranches.spend_order });
        if (this.#ledger.findByRef(spec.ref)) continue;
        if (!this.#currencies()[e.currency || 'silver']) continue;
        await this.#ledger.post(spec, { bypassMode: true });
        posted++;
      }
      report.push({ userId, posted, markers: marked });
      this.#logger?.info?.('economy.migration.applied', { userId, posted, markers: marked });
    }
    await this.#ledger.store.writeState('migration', { appliedAt: new Date(this.#ledger.now()).toISOString(), report });
    return report;
  }

  status() { return this.#ledger.store.readState('migration'); }
}
