/**
 * JournalEconomyDatastore: the per-user ledger interface EconomyService,
 * PayoutService, WeekCloseService and BankService already use, backed by the
 * household journal (spec §16 migration). One source of truth: a legacy
 * append becomes a balanced journal transaction against a house account, and
 * a read returns the user's wallet movements in the legacy entry shape.
 *
 * Mapping (legacy kind → journal type, counterparty):
 *   earn → payout, house:mint          prize   → prize,  house:mint
 *   deposit → adjust, house:deposits   spend   → purchase, house:sales
 *   withdraw → cash-out-redeem, house:cash-out
 *   adjust → adjust, house:adjust      convert → conversion, house:mint
 *   pass (delta 0) → a marker in state/legacy-markers (the journal holds no zero lines)
 * The legacy entry rides along in meta.legacy so it reads back unchanged.
 */
import { walletId } from '../../domain/market/journal.mjs';
import { legacyToJournalSpec, journalToLegacyEntries } from '../../domain/market/legacyMapping.mjs';

export { legacyToJournalSpec, journalToLegacyEntries };

const MARKERS = 'legacy-markers';

export class JournalEconomyDatastore {
  #legacy; #ledger; #hasUser;

  /** @param {{ legacy: YamlEconomyDatastore, ledger: MarketLedger, hasUser: (id) => boolean }} deps */
  constructor({ legacy, ledger, hasUser = () => true }) {
    this.#legacy = legacy; this.#ledger = ledger; this.#hasUser = hasUser;
  }

  /** @returns {Promise<object|null>} the appended txn, or null for an unknown user (as the legacy store) */
  async appendTransaction(userId, txn) {
    if (!this.#hasUser(userId)) return null;
    if (txn.kind === 'pass' || txn.delta === 0) {
      // seq = how many journal txns existed when it was appended: reads keep append order.
      await this.#ledger.store.withLock(() => this.#ledger.store.updateState(MARKERS, (s) => ({ ...s, [txn.id]: { userId, txn, seq: this.#ledger.transactions().length } })));
      return txn;
    }
    const cfg = this.#ledger.config().config;
    const wallet = walletId(userId, txn.currency || 'silver');
    await this.#ledger.post(legacyToJournalSpec(userId, txn, { trancheBalances: this.#ledger.tranches(wallet), spendOrder: cfg.tranches.spend_order }), { bypassMode: true });
    return txn;
  }

  withUserLock(_userId, fn) { return this.#ledger.store.withLock(fn); }

  readAllTransactions(userId, { fromDay = null } = {}) {
    if (!this.#hasUser(userId)) return [];
    // Keep append order: each journal entry is keyed by its txn index, each
    // marker just before the txn that came after it.
    const keyed = [];
    this.#ledger.transactions().forEach((t, i) => { for (const e of journalToLegacyEntries(userId, [t])) keyed.push([i, e]); });
    for (const m of Object.values(this.#ledger.store.readState(MARKERS))) if (m.userId === userId) keyed.push([(m.seq ?? Infinity) - 0.5, m.txn]);
    return keyed.sort((a, b) => a[0] - b[0]).map(([, e]) => e)
      .filter((e) => !fromDay || String(e.at).slice(0, 10) >= fromDay);
  }

  readLedgerDay(userId, day) {
    return this.readAllTransactions(userId).filter((e) => String(e.at).slice(0, 10) === String(day).slice(0, 10));
  }

  readWallet(userId) { return this.#legacy.readWallet(userId); }
  writeWallet(userId, wallet) { return this.#legacy.writeWallet(userId, wallet); }
}
