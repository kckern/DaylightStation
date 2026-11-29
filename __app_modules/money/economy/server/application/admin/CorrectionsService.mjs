/**
 * Admin corrections: batches of adjustments a grown-up previews before they
 * post, applies once, and can undo.
 *
 *   plan({ kind, actor, ... })   → a stored batch with status 'planned'
 *     adjust    { person, currency, delta, tranche?, reason }
 *     reverse   { txnId, reason }           (a plain transaction only)
 *     backfill  { weeks, people?, reason }  (owed − paid when positive)
 *     reprice   { weeks, people?, reason }  (both ways; clawbacks take silver,
 *                                            then gold at the close rate,
 *                                            never below zero, and list the
 *                                            rest as written off)
 *   apply({ id, actor, confirm })  posts the batch, all or nothing
 *   undo({ id, actor })            posts the exact negation of what apply posted
 *   list() / get(id)
 *   weekRows({ weeks, people? })  paid vs owed per person per week (no batch)
 *
 * A batch remembers how long the journal was when it was planned; apply
 * refuses (STALE_PREVIEW) once anything else has posted, so what the grown-up
 * saw is what posts. Totals over `admin.confirm_over` per person per currency
 * need `confirm: true`.
 *
 * backfill and reprice need `ledgerStore()` to be 'journal' (PRECONDITION
 * otherwise): `paid` is read from the journal, which before the switch holds
 * only what the migration moved. Weeks are YYYY-MM-DD study days (BAD_REQUEST).
 *
 * Deps: ledger (MarketLedger), ledgerStore() (the store chosen at boot), earnings { weekPaid, weekOwed }, people { list },
 * closeRate() (gold per silver), newId, logger.
 */
import { planAdjust, planReprice } from '../../domain/market/corrections.mjs';
import { walletId, houseId, movementLines, allocateDebit, reversalOf, parseAccountId, TRANCHES } from '../../domain/market/journal.mjs';
import { currencyTable } from '../../domain/market/config.mjs';
import { MARKET_DEFAULTS } from '../../domain/market/defaults.mjs';
import { toUnits, fromUnits, snap } from '../../domain/market/amounts.mjs';

const STATE = 'batches';
const KINDS = ['adjust', 'reverse', 'backfill', 'reprice'];
const STATEFUL_LINKS = ['entitlement', 'certificate', 'deposit', 'position', 'pool', 'approval'];
const STATEFUL_TYPES = ['transfer-hold', 'cash-out-hold', 'deposit-open', 'trade', 'contribution'];

/** A real calendar date written YYYY-MM-DD. */
const isDay = (v) => {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
};
const fail = (code, message, details) => Object.assign(new Error(message), { code, ...(details ? { details } : {}) });

export class CorrectionsService {
  #ledger; #earnings; #people; #closeRate; #newId; #logger; #ledgerStore;

  constructor({ ledger, earnings = null, people = null, closeRate = null, newId = null, logger = null, ledgerStore = () => 'per-user' }) {
    if (!ledger) throw new Error('CorrectionsService needs a ledger');
    this.#ledger = ledger;
    this.#ledgerStore = ledgerStore;
    this.#earnings = earnings;
    this.#people = people;
    this.#closeRate = closeRate;
    this.#newId = newId || (() => `batch_${Math.random().toString(36).slice(2, 12)}`);
    this.#logger = logger || { info() {}, warn() {} };
  }

  get #store() { return this.#ledger.store; }
  #cfg() { return this.#ledger.config().config; }
  #precision(cur) { return this.#cfg().currencies?.[cur]?.precision ?? 0; }

  list() {
    return Object.values(this.#store.readState(STATE)).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)) || String(b.id).localeCompare(String(a.id)));
  }

  get(id) { return this.#store.readState(STATE)[id] || null; }

  /**
   * What each person was paid and is owed (silver) for each week, from the
   * earnings ports: the Admin's earn-rules what-if, and what backfill and
   * reprice plan from. `people` defaults to everyone the people port lists.
   */
  async weekRows({ weeks, people = null }) {
    return this.#rows(weeks, people);
  }

  async #save(batch) {
    await this.#store.updateState(STATE, (cur) => ({ ...cur, [batch.id]: batch }));
    return batch;
  }

  /* ---------- plan ---------- */

  async plan({ kind, actor, reason = null, ...args }) {
    if (!KINDS.includes(kind)) throw fail('BAD_KIND', `unknown correction kind "${kind}"`);
    if (!actor) throw fail('NO_ACTOR', 'a correction needs the grown-up who made it');
    const base = {
      id: this.#newId(), kind, actor, reason,
      createdAt: new Date(this.#ledger.now()).toISOString(),
      journalCount: this.#ledger.transactions().length,
      status: 'planned',
    };
    if ((kind === 'backfill' || kind === 'reprice') && this.#ledgerStore() !== 'journal') {
      throw fail('PRECONDITION', "backfill and reprice need the ledger on the journal; until then 'paid' would read too low");
    }
    let extra;
    if (kind === 'adjust') extra = this.#planAdjust({ ...args, reason });
    else if (kind === 'reverse') extra = this.#planReverse(args);
    else if (kind === 'backfill') extra = await this.#planBackfill({ ...args, reason });
    else extra = await this.#planReprice({ ...args, reason });
    const batch = await this.#save({ ...base, ...extra });
    this.#logger.info('economy.admin.corrections.planned', { id: batch.id, kind, actor, people: batch.people.length, txnId: batch.txnId });
    return batch;
  }

  #planAdjust({ person, currency, delta, tranche, reason }) {
    if (!person) throw fail('NO_PERSON', 'an adjustment needs a person');
    if (!this.#cfg().currencies?.[currency]) throw fail('UNKNOWN_CURRENCY', `unknown currency ${currency}`);
    const prec = this.#precision(currency);
    if (typeof delta !== 'number' || !Number.isFinite(delta) || snap(delta, prec) === 0) {
      throw fail('BAD_AMOUNT', `an adjustment needs a non-zero amount on the ${currency} grid`);
    }
    if (tranche != null && !TRANCHES.includes(tranche)) throw fail('BAD_TRANCHE', `unknown tranche ${tranche}`);
    delta = snap(delta, prec);
    const { lines } = planAdjust({ person, currency, delta, tranche: tranche || 'earned', reason });
    if (delta < 0) {
      const have = this.#ledger.balance(walletId(person, currency));
      if (toUnits(-delta, this.#precision(currency)) > toUnits(Math.max(0, have), this.#precision(currency))) {
        throw fail('INSUFFICIENT', `${person} has ${have} ${currency}; an adjustment cannot take a wallet below zero`, { balance: have });
      }
    }
    return { people: [{ person, lines, writtenOff: 0 }] };
  }

  #planReverse({ txnId }) {
    const t = this.#ledger.transactions().find((x) => x.id === txnId);
    if (!t) throw fail('UNKNOWN_TXN', `no transaction ${txnId}`);
    const stateful = STATEFUL_LINKS.find((k) => t.links?.[k]);
    if (stateful || STATEFUL_TYPES.includes(t.type)) {
      throw fail('NOT_REVERSIBLE', `Undo this through its ${stateful || t.type} (refund, void or dissolve), not a reversal.`);
    }
    if (t.authorized_by?.batch) throw fail('BATCH_TXN', `transaction ${txnId} was posted by correction batch ${t.authorized_by.batch}; undo the batch instead`, { batch: t.authorized_by.batch });
    if (this.#ledger.findByRef(`reverse:${t.ref}`)) throw fail('ALREADY_REVERSED', `transaction ${txnId} has already been reversed`);
    // The preview: what the reversal does to each person's wallets.
    const byPerson = new Map();
    for (const l of t.lines) {
      const a = parseAccountId(l.account);
      if (a.kind !== 'wallet') continue;
      if (!byPerson.has(a.owner)) byPerson.set(a.owner, { person: a.owner, lines: [], writtenOff: 0 });
      byPerson.get(a.owner).lines.push({ person: a.owner, currency: a.currency, delta: -l.delta, tranche: l.tranche || 'earned', reason: null });
    }
    return { txnId, people: [...byPerson.values()] };
  }

  async #targets(people) {
    if (Array.isArray(people) && people.length) return people;
    if (!this.#people) throw fail('NO_PEOPLE', 'no people to correct');
    return (await this.#people.list()) || [];
  }

  async #rows(weeks, people) {
    if (!Array.isArray(weeks) || !weeks.length) throw fail('NO_WEEKS', 'name the weeks to correct');
    const bad = weeks.find((w) => !isDay(w));
    if (bad !== undefined) throw fail('BAD_REQUEST', `week "${bad}" is not a YYYY-MM-DD date`);
    if (!this.#earnings) throw fail('NO_EARNINGS', 'corrections over weeks need the earnings port');
    const rows = [];
    for (const person of await this.#targets(people)) {
      for (const week of weeks) {
        const [paid, owed] = await Promise.all([this.#earnings.weekPaid(person, week), this.#earnings.weekOwed(person, week)]);
        rows.push({ person, week, paid: { silver: paid?.silver || 0 }, owed: { silver: owed?.silver || 0 } });
      }
    }
    return rows;
  }

  async #planBackfill({ weeks, people, reason }) {
    const rows = await this.#rows(weeks, people);
    const out = new Map();
    const prec = this.#precision('silver');
    for (const r of rows) {
      const d = fromUnits(toUnits(r.owed.silver, prec) - toUnits(r.paid.silver, prec), prec);
      if (!(d > 0)) continue;
      const entry = out.get(r.person) || { person: r.person, lines: [], writtenOff: 0 };
      entry.lines.push({ person: r.person, currency: 'silver', delta: d, tranche: 'earned', reason: reason || `backfill ${r.week}`, week: r.week });
      out.set(r.person, entry);
    }
    return { weeks, people: [...out.values()] };
  }

  async #planReprice({ weeks, people, reason }) {
    const rows = await this.#rows(weeks, people);
    const balances = {};
    for (const p of new Set(rows.map((r) => r.person))) {
      balances[p] = { silver: this.#ledger.balance(walletId(p, 'silver')), gold: this.#ledger.balance(walletId(p, 'gold')) };
    }
    const closeRate = Number(this.#closeRate?.());
    const r = planReprice({ rows, balances, closeRate, reason: reason || 'reprice', goldPrecision: this.#precision('gold'), silverPrecision: this.#precision('silver') });
    return { weeks, people: r.people };
  }

  /* ---------- apply ---------- */

  #totals(batch) {
    // { person: { currency: absolute total } }
    const out = {};
    const add = (person, cur, d) => { (out[person] ||= {}); out[person][cur] = (out[person][cur] || 0) + d; };
    for (const p of batch.people || []) for (const l of p.lines) add(p.person, l.currency, l.delta);
    return out;
  }

  #overThreshold(batch) {
    const cfgLimits = this.#cfg().admin?.confirm_over || {};
    const dflt = MARKET_DEFAULTS.admin.confirm_over;
    const over = [];
    for (const [person, byCur] of Object.entries(this.#totals(batch))) {
      for (const [cur, total] of Object.entries(byCur)) {
        // null switches a currency's threshold off; only a missing key falls back.
        const limit = cfgLimits[cur] === undefined ? dflt[cur] : cfgLimits[cur];
        if (Number.isFinite(limit) && Math.abs(total) > limit) over.push({ person, currency: cur, total, limit });
      }
    }
    return over;
  }

  #fresh(batch) {
    if (this.#ledger.transactions().length !== batch.journalCount) {
      throw fail('STALE_PREVIEW', 'the journal has changed since this preview; plan it again');
    }
  }

  /** Posting specs: one adjust per person per currency. */
  #specs(batch, actor) {
    const cfg = this.#cfg();
    const order = cfg.tranches?.spend_order || [];
    const authorizedBy = { kind: 'admin', person: actor, batch: batch.id };
    const specs = [];
    for (const p of batch.people) {
      const byCur = new Map();
      for (const l of p.lines) { if (!byCur.has(l.currency)) byCur.set(l.currency, []); byCur.get(l.currency).push(l); }
      for (const [cur, lines] of byCur) {
        const prec = this.#precision(cur);
        const wallet = walletId(p.person, cur);
        const house = houseId('adjust', cur);
        const tr = { ...this.#ledger.tranches(wallet) };
        const out = [];
        for (const l of lines) {
          if (l.delta > 0) {
            out.push({ account: wallet, delta: l.delta, tranche: l.tranche || 'earned' }, { account: house, delta: -l.delta });
            tr[l.tranche || 'earned'] = fromUnits(toUnits(tr[l.tranche || 'earned'] || 0, prec) + toUnits(l.delta, prec), prec);
            continue;
          }
          const first = l.tranche || 'earned';
          const draw = [first, ...order.filter((t) => t !== first)];
          out.push(...movementLines({ from: wallet, to: house, amount: -l.delta, trancheBalances: tr, order: draw, precision: prec }));
          for (const part of allocateDebit(tr, -l.delta, { order: draw, precision: prec })) {
            tr[part.tranche] = fromUnits(toUnits(tr[part.tranche], prec) - toUnits(part.amount, prec), prec);
          }
        }
        if (out.length) specs.push({ type: 'adjust', ref: `batch:${batch.id}:${p.person}:${cur}`, authorizedBy, note: batch.reason || null, lines: out });
      }
    }
    return specs;
  }

  async apply({ id, actor, confirm = false }) {
    return this.#store.withLock(async () => {
      const batch = this.get(id);
      if (!batch) throw fail('UNKNOWN_BATCH', `no correction batch ${id}`);
      if (batch.status !== 'planned') throw fail('BATCH_APPLIED', `batch ${id} is ${batch.status}, not planned`);
      // A crash between the posting and the batch save leaves the batch
      // 'planned' with its transactions in the journal: finish the bookkeeping.
      const already = this.#ledger.transactions().filter((t) => t.authorized_by?.batch === id && !t.authorized_by?.undo);
      if (already.length) {
        const done = await this.#save({
          ...batch, status: 'applied', appliedBy: already[0].authorized_by.person ?? actor,
          appliedAt: already[0].at,
          postedRefs: already.map((t) => t.ref), postedTxnIds: already.map((t) => t.id),
        });
        this.#logger.warn('economy.admin.corrections.recovered', { id, kind: batch.kind, actor, status: 'applied', refs: done.postedRefs });
        return done;
      }
      this.#fresh(batch);
      const over = this.#overThreshold(batch);
      if (over.length && !confirm) throw fail('NEEDS_CONFIRM', 'this batch moves more than the confirm threshold; confirm to apply', { over });

      let res;
      if (batch.kind === 'reverse') {
        const t = this.#ledger.transactions().find((x) => x.id === batch.txnId);
        this.#assertCovered([t]);
        res = await this.#ledger.reverse(batch.txnId, { authorizedBy: { kind: 'admin', person: actor, batch: id }, note: batch.reason || null });
      } else {
        const specs = this.#specs(batch, actor);
        res = specs.length ? await this.#ledger.post(specs) : { txns: [] };
      }
      if (res.dryRun) {
        this.#logger.info('economy.admin.corrections.dry-run', { id, kind: batch.kind, actor });
        return { ...batch, dryRun: true, txns: res.txns };
      }
      const done = await this.#save({
        ...batch, status: 'applied', appliedBy: actor,
        appliedAt: new Date(this.#ledger.now()).toISOString(),
        postedRefs: res.txns.map((t) => t.ref), postedTxnIds: res.txns.map((t) => t.id),
      });
      this.#logger.info('economy.admin.corrections.applied', { id, kind: batch.kind, actor, refs: done.postedRefs, confirmed: over.length > 0 });
      return done;
    });
  }

  /**
   * Refuse a negation of `txns` that would take a person's wallet, or a
   * tranche those lines touch, below zero (the money has been spent since).
   * Only the tranches being negated are checked.
   */
  #assertCovered(txns) {
    const cur = currencyTable(this.#cfg());
    const after = new Map();
    for (const t of txns) {
      for (const l of t.lines) {
        const a = parseAccountId(l.account);
        if (a.kind !== 'wallet') continue;
        const p = cur[a.currency]?.precision ?? 0;
        const e = after.get(l.account) || { p, total: toUnits(this.#ledger.balance(l.account), p), tranches: {} };
        const tr = l.tranche || 'earned';
        const have = e.tranches[tr] ?? toUnits(this.#ledger.tranches(l.account)[tr] || 0, p);
        e.total -= toUnits(l.delta, p);
        e.tranches[tr] = have - toUnits(l.delta, p);
        if (l.delta > 0 && e.tranches[tr] < 0) e.short = tr;
        after.set(l.account, e);
      }
    }
    for (const [account, e] of after) {
      const short = e.short && e.tranches[e.short] < 0 ? e.short : null;
      if (e.total < 0 || short) {
        throw fail('INSUFFICIENT', `${account} no longer holds what this would take back; post an adjustment instead`, { account, balance: fromUnits(e.total, e.p), tranche: short });
      }
    }
  }

  /* ---------- undo ---------- */

  async undo({ id, actor }) {
    return this.#store.withLock(async () => {
      const batch = this.get(id);
      if (!batch) throw fail('UNKNOWN_BATCH', `no correction batch ${id}`);
      if (batch.status !== 'applied') throw fail('NOT_APPLIED', `batch ${id} is ${batch.status}; only an applied batch can be undone`);
      const all = this.#ledger.transactions();
      const posted = (batch.postedTxnIds || []).map((tid) => all.find((t) => t.id === tid));
      if (posted.some((t) => !t)) throw fail('UNKNOWN_TXN', `a transaction batch ${id} posted is missing from the journal`);
      // A crash after the undo posted but before the save: finish the bookkeeping.
      const reversals = posted.map((t) => this.#ledger.findByRef(`reverse:${t.ref}`));
      if (posted.length && reversals.every(Boolean)) {
        const done = await this.#save({
          ...batch, status: 'undone', undoneBy: reversals[0].authorized_by?.person ?? actor,
          undoneAt: reversals[0].at, undoRefs: reversals.map((t) => t.ref),
        });
        this.#logger.warn('economy.admin.corrections.recovered', { id, kind: batch.kind, actor, status: 'undone', refs: done.undoRefs });
        return done;
      }
      this.#assertCovered(posted);
      // One posting for all the negations, so an undo is all or nothing. Each
      // is exactly what ledger.reverse would post (reversalOf, ref reverse:<ref>).
      const authorizedBy = { kind: 'admin', person: actor, batch: id, undo: true };
      const at = new Date(this.#ledger.now()).toISOString();
      const cur = currencyTable(this.#cfg());
      const specs = posted.map((t) => {
        const r = reversalOf(t, { id: undefined, at, authorizedBy, note: `undo ${id}${batch.reason ? `: ${batch.reason}` : ''}` }, cur);
        return { type: r.type, ref: r.ref, authorizedBy, note: r.note, links: r.links, lines: r.lines };
      });
      const res = specs.length ? await this.#ledger.post(specs) : { txns: [] };
      if (res.dryRun) {
        this.#logger.info('economy.admin.corrections.dry-run', { id, kind: batch.kind, actor, undo: true });
        return { ...batch, dryRun: true, txns: res.txns };
      }
      const done = await this.#save({
        ...batch, status: 'undone', undoneBy: actor,
        undoneAt: at, undoRefs: res.txns.map((t) => t.ref),
      });
      this.#logger.info('economy.admin.corrections.undone', { id, kind: batch.kind, actor, refs: done.undoRefs });
      return done;
    });
  }
}

