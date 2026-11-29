/**
 * MarketLedger: the one place a journal transaction is posted (spec §3).
 * Idempotent on ref (a retried post returns the original), keeps the balance
 * cache, honours the market mode (dry-run computes and logs but never
 * writes; off and invalid config refuse writes), emits economy.txn.posted.
 */
import { buildTransaction, foldJournal, applyToBalances, balanceOf, integrityProblems, parseAccountId, reversalOf } from '../../domain/market/journal.mjs';
import { currencyTable } from '../../domain/market/config.mjs';

export class MarketError extends Error {
  constructor(code, message, details = {}) { super(message); this.name = 'MarketError'; this.code = code; this.details = details; }
}

export class MarketLedger {
  #store; #getConfig; #clock; #newId; #events; #logger;
  #cache = null; // { txns, byRef, balances }

  constructor({ store, getConfig, clock = () => Date.now(), newId, events = null, logger = null }) {
    this.#store = store; this.#getConfig = getConfig; this.#clock = clock;
    this.#newId = newId || (() => `txn_${Math.random().toString(36).slice(2, 12)}`);
    this.#events = events; this.#logger = logger;
  }

  get store() { return this.#store; }
  config() { return this.#getConfig(); }
  now() { return this.#clock(); }

  #load({ strict = false } = {}) {
    // This process is the journal's only writer, so a loaded cache stays true;
    // a strict load is only needed the first time (it surfaces a corrupt shard).
    if (this.#cache) return this.#cache;
    const { config } = this.config();
    const txns = this.#store.readJournal({ strict });
    const byRef = new Map(txns.map((t) => [t.ref, t]));
    const balances = foldJournal(txns, currencyTable(config));
    this.#cache = { txns, byRef, balances };
    return this.#cache;
  }

  invalidate() { this.#cache = null; }

  transactions() { return this.#load().txns; }
  findByRef(ref) { return this.#load().byRef.get(ref) || null; }
  balances() { return this.#load().balances; }
  balance(accountId) { return balanceOf(this.balances(), accountId); }
  tranches(accountId) { return this.balances()[accountId]?.tranches || {}; }

  /** Accounts and balances owned by a person. */
  accountsOf(person) {
    const out = {};
    for (const [id, b] of Object.entries(this.balances())) {
      try { const a = parseAccountId(id); if (a.owner === person) out[id] = b; } catch { /* skip */ }
    }
    return out;
  }

  /** Throws unless writes are allowed. */
  assertWritable() {
    const r = this.config();
    if (!r.valid) throw new MarketError('CONFIG_INVALID', 'the market config is invalid; the economy is read-only', { errors: r.errors });
    if (r.config.mode === 'off') throw new MarketError('MARKET_OFF', 'the market is off');
  }

  get dryRun() { return this.config().config.mode === 'dry-run'; }

  /**
   * Build + post transactions under the household lock. `specs` is one spec or
   * a list (posted together, all-or-nothing). `check(ledger)` runs inside the
   * lock before building (read-check-write). Returns posted txns; on an
   * existing ref returns the original (idempotent) with `duplicate: true`.
   */
  async post(specs, { check = null, bypassMode = false } = {}) {
    // bypassMode: the earning side's own mode governs its writes (the legacy
    // bridge); only an invalid market config still refuses.
    if (bypassMode) { const r = this.config(); if (!r.valid) throw new MarketError('CONFIG_INVALID', 'the market config is invalid; the economy is read-only', { errors: r.errors }); } else this.assertWritable();
    const list = Array.isArray(specs) ? specs : [specs];
    return this.#store.withLock(async () => {
      this.#load({ strict: true });
      const dup = list.map((s) => this.findByRef(s.ref)).filter(Boolean);
      if (dup.length === list.length) return { txns: dup, duplicate: true };
      if (dup.length) throw new MarketError('PARTIAL_DUPLICATE', 'some refs in this posting already exist', { refs: dup.map((d) => d.ref) });
      if (check) await check(this);
      const { config } = this.config();
      const cur = currencyTable(config);
      const at = new Date(this.now()).toISOString();
      const txns = list.map((s) => buildTransaction({ id: s.id || this.#newId(), at: s.at || at, ...s }, cur));
      if (this.dryRun && !bypassMode) {
        this.#logger?.info?.('economy.market.dry-run', { txns: txns.map((t) => ({ type: t.type, ref: t.ref, lines: t.lines })) });
        return { txns, dryRun: true };
      }
      await this.#store.appendTransactions(txns);
      const c = this.#cache;
      c.txns.push(...txns);
      for (const t of txns) c.byRef.set(t.ref, t);
      applyToBalances(c.balances, txns, cur);
      try { this.#store.writeBalances({ as_of: at, accounts: c.balances }); } catch (e) { this.#logger?.warn?.('economy.market.balances-cache-failed', { error: e.message }); }
      for (const t of txns) {
        this.#logger?.info?.('economy.txn.posted', { id: t.id, type: t.type, ref: t.ref, accounts: t.lines.map((l) => l.account) });
        this.#events?.publish?.('economy.txn.posted', { id: t.id, type: t.type, ref: t.ref, lines: t.lines, at: t.at });
        const owners = new Set(t.lines.map((l) => { try { return parseAccountId(l.account).owner; } catch { return null; } }).filter(Boolean));
        for (const userId of owners) this.#events?.coinsChanged?.({ userId, reason: t.type });
      }
      return { txns };
    });
  }

  /** Reverse a posted transaction by id. */
  async reverse(txnId, { authorizedBy, note }) {
    const t = this.transactions().find((x) => x.id === txnId);
    if (!t) throw new MarketError('UNKNOWN_TXN', `no transaction ${txnId}`);
    // A transaction that created state (an entitlement, a certificate, a held
    // gift, a deposit, a position, a pool) is undone through that state's own
    // refund / void / dissolve, never by negating its lines alone.
    const stateful = ['entitlement', 'certificate', 'deposit', 'position', 'pool', 'approval'].find((k) => t.links?.[k]);
    if (stateful || ['transfer-hold', 'cash-out-hold', 'deposit-open', 'trade', 'contribution'].includes(t.type)) {
      throw new MarketError('NOT_REVERSIBLE', `Undo this through its ${stateful || t.type} (refund, void or dissolve), not a reversal.`);
    }
    const r = reversalOf(t, { id: undefined, at: new Date(this.now()).toISOString(), authorizedBy, note }, currencyTable(this.config().config));
    // reversalOf returns a built txn (authorized_by); post takes a spec (authorizedBy).
    return this.post({ type: r.type, ref: r.ref, lines: r.lines, links: r.links, note: r.note, authorizedBy });
  }

  /** Integrity problems over the whole journal (spec §15). */
  integrity({ escrowExpected = null } = {}) {
    const { config } = this.config();
    const cur = currencyTable(config);
    const txns = this.#store.readJournal({ strict: false });
    // A parent adjust may take an account below zero, but only by what the
    // adjusts themselves took out.
    const adjustedBy = new Map();
    for (const t of txns) {
      if (t.type !== 'adjust') continue;
      for (const l of t.lines) if (l.delta < 0) adjustedBy.set(l.account, (adjustedBy.get(l.account) || 0) - l.delta);
    }
    const problems = integrityProblems(txns, cur, { allowNegative: (id) => adjustedBy.get(id) || 0 });
    if (escrowExpected) {
      const bal = foldJournal(txns, cur);
      const ids = new Set([...Object.keys(bal).filter((id) => id.startsWith('escrow:')), ...Object.keys(escrowExpected)]);
      for (const id of ids) {
        const have = bal[id]?.total ?? 0;
        const want = escrowExpected[id] ?? 0;
        if (Math.abs(have - want) > 1e-6) problems.push({ code: 'ESCROW_MISMATCH', account: id, balance: have, expected: want });
      }
    }
    return problems;
  }
}
