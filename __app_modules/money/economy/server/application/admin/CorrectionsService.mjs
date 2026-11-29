/**
 * Admin corrections: batches of adjustments a grown-up previews before they
 * post, applies once, and can undo.
 *
 *   plan({ kind, actor, ... })   → a stored batch with status 'planned'
 *     adjust    { person, currency, delta, tranche?, reason }
 *     reverse   { txnId, reason }           (a plain transaction only)
 *     backfill  { weeks, people?, reason }  what the payout would pay now,
 *                                            per earning-line ref
 *     reprice   { weeks, people?, reason }  the same payout lines, plus a
 *                                            clawback of every week paid over
 *                                            what is owed (silver, then gold
 *                                            at the close rate, never below
 *                                            zero, the rest written off)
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
 * Backfill and reprice pay through the payout itself (`earnings.settleWeek`,
 * PayoutService.settle): the plan is that settle's dry run, one line per
 * earning-line ref and currency it would mint; apply runs the same settle
 * under the batch (each minted entry carries `authorized_by.batch` and the
 * week), after checking its dry run still matches the plan (STALE_PREVIEW
 * otherwise). So a backfill and the hourly settle never both pay one ref, and
 * a second backfill of the same week plans nothing. Undo reverses exactly the
 * transactions apply posted; the earning lines stay counted as paid by the
 * payout (a journal reversal is not a `reverse:<ref>` un-pay on the earning
 * side), so the hourly settle does not pay an undone backfill again, and
 * neither does a new backfill: to pay it after all, post an adjustment.
 *
 * `paid` in weekRows is the journal's payouts for the week (weekPaid: by the
 * batch's week for a batch payout, net of reversals) less what applied, not
 * undone reprice batches clawed back for that week (taken or written off), so
 * a second reprice of a week plans nothing.
 *
 * Deps: ledger (MarketLedger), ledgerStore() (the store chosen at boot),
 * earnings { weekPaid, weekOwed, settleWeek({ person, week, dryRun, correction }) →
 * { mode, lines: [{ ref, currency, amount, kind, ruleId, txnId? }] } }, people { list },
 * closeRate() (gold per silver), newId, logger.
 */
import { planAdjust, planReprice } from '../../domain/market/corrections.mjs';
import { walletId, houseId, movementLines, allocateDebit, reversalOf, parseAccountId, TRANCHES } from '../../domain/market/journal.mjs';
import { currencyTable } from '../../domain/market/config.mjs';
import { MARKET_DEFAULTS } from '../../domain/market/defaults.mjs';
import { toUnits, fromUnits, snap } from '../../domain/market/amounts.mjs';
import { weekWindowFor } from '../../../../../learning/school/server/study-calendar.mjs';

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
    return (await this.#rows(weeks, people)).rows;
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
    // Until the ledger switch the children's coins live in the per-user
    // ledgers: a correction posted to the journal would change figures no
    // child sees, and backfill/reprice would read 'paid' too low.
    if (this.#ledgerStore() !== 'journal') {
      throw fail('PRECONDITION', "corrections need the ledger on the journal; until the ledger switch the children's coins are in the per-user ledgers");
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
    // Reversed now (an undone reversal makes it reversible again).
    if (this.#isReversed(t)) throw fail('ALREADY_REVERSED', `transaction ${txnId} has already been reversed`);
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

  /**
   * Checked weeks, each as its school week's Monday, without repeats: any
   * day of a week names the same week everywhere (rows, batch lines,
   * clawback keys, the payout's correction stamp).
   */
  #checkWeeks(weeks) {
    if (!Array.isArray(weeks) || !weeks.length) throw fail('NO_WEEKS', 'name the weeks to correct');
    const bad = weeks.find((w) => !isDay(w));
    if (bad !== undefined) throw fail('BAD_REQUEST', `week "${bad}" is not a YYYY-MM-DD date`);
    if (!this.#earnings) throw fail('NO_EARNINGS', 'corrections over weeks need the earnings port');
    return [...new Set(weeks.map((w) => weekWindowFor(w).from))];
  }

  /**
   * Rows per person per (normalized) week. `owed` is null when the earnings
   * preview cannot say (a person off the school roster): such a row is shown
   * but never compared.
   */
  async #rows(weeks, people) {
    const list = this.#checkWeeks(weeks);
    const rows = [];
    const prec = this.#precision('silver');
    for (const person of await this.#targets(people)) {
      for (const week of list) {
        const [paidRaw, owedRaw] = await Promise.all([this.#earnings.weekPaid(person, week), this.#earnings.weekOwed(person, week)]);
        // Every currency either side names; silver always.
        const currencies = [...new Set(['silver', ...Object.keys(paidRaw || {}), ...Object.keys(owedRaw || {})])];
        const paid = {};
        for (const c of currencies) paid[c] = Number(paidRaw?.[c]) || 0;
        let owed = null;
        if (owedRaw != null) { owed = {}; for (const c of currencies) owed[c] = Number(owedRaw?.[c]) || 0; }
        const clawed = this.#clawedBack(person, week);
        if (clawed) paid.silver = fromUnits(toUnits(paid.silver, prec) - toUnits(clawed, prec), prec);
        rows.push({ person, week, paid, owed });
      }
    }
    return { weeks: list, rows };
  }

  /** What applied, not undone reprice batches clawed back of one person's week (silver, taken or written off). */
  #clawedBack(person, week) {
    let total = 0;
    for (const b of Object.values(this.#store.readState(STATE))) {
      if (b.kind !== 'reprice' || b.status !== 'applied') continue;
      for (const p of b.people || []) {
        if (p.person !== person) continue;
        for (const [w, amount] of Object.entries(p.clawback || {})) if (isDay(w) && weekWindowFor(w).from === week) total += Number(amount) || 0;
      }
    }
    return total;
  }

  /** The payout's dry run for one person's week: the lines it would mint now, and how many lines it holds (pending, indeterminate). */
  async #wouldPay(person, week) {
    if (typeof this.#earnings?.settleWeek !== 'function') throw fail('NO_EARNINGS', 'backfill and reprice need the payout (settleWeek) port');
    const r = await this.#earnings.settleWeek({ person, week, dryRun: true });
    if (r?.mode === 'off') throw fail('PRECONDITION', 'payouts are off (earn catalog mode off); nothing would pay');
    return { lines: (r?.lines || []).filter((l) => l.amount > 0), held: Number(r?.held) || 0 };
  }

  #payLine(person, week, l, reason) {
    return { person, currency: l.currency, delta: l.amount, tranche: 'earned', reason, week, ref: l.ref, payout: true, kind: l.kind ?? null, ruleId: l.ruleId ?? null };
  }

  async #planBackfill({ weeks, people, reason }) {
    const list = this.#checkWeeks(weeks);
    const out = [];
    for (const person of await this.#targets(people)) {
      const lines = [];
      for (const week of list) {
        for (const l of (await this.#wouldPay(person, week)).lines) lines.push(this.#payLine(person, week, l, reason || `backfill ${week}`));
      }
      if (lines.length) out.push({ person, lines, writtenOff: 0 });
    }
    return { weeks: list, people: out };
  }

  async #planReprice({ weeks, people, reason }) {
    const { weeks: list, rows } = await this.#rows(weeks, people);
    const why = reason || 'reprice';
    const paying = new Map(); // person → lines
    // A week the preview cannot fully see is never clawed back: its owed is
    // unknown (null) or some of its lines are still held (pending,
    // indeterminate), so paid over owed may be money not yet accounted for.
    const notCompared = [];
    const compared = [];
    for (const r of rows) {
      const would = await this.#wouldPay(r.person, r.week);
      const lines = would.lines.map((l) => this.#payLine(r.person, r.week, l, why));
      r.paying = { silver: lines.filter((l) => l.currency === 'silver').reduce((a, l) => a + l.delta, 0) };
      if (lines.length) paying.set(r.person, [...(paying.get(r.person) || []), ...lines]);
      if (r.owed == null) notCompared.push({ person: r.person, week: r.week, reason: 'no-owed', held: would.held });
      else if (would.held > 0) notCompared.push({ person: r.person, week: r.week, reason: 'held', held: would.held });
      else compared.push(r);
    }
    const balances = {};
    for (const p of new Set(rows.map((r) => r.person))) {
      // The paying side lands first, so a clawback may take the coins it pays.
      const extra = (paying.get(p) || []).filter((l) => l.currency === 'silver').reduce((a, l) => a + l.delta, 0);
      balances[p] = { silver: this.#ledger.balance(walletId(p, 'silver')) + extra, gold: this.#ledger.balance(walletId(p, 'gold')) };
    }
    const closeRate = Number(this.#closeRate?.());
    const claw = planReprice({ rows: compared, balances, closeRate, reason: why, goldPrecision: this.#precision('gold'), silverPrecision: this.#precision('silver') });
    const byPerson = new Map();
    for (const [person, lines] of paying) byPerson.set(person, { person, lines: [...lines], writtenOff: 0 });
    for (const c of claw.people) {
      const e = byPerson.get(c.person) || { person: c.person, lines: [], writtenOff: 0 };
      e.lines.push(...c.lines);
      e.writtenOff = c.writtenOff;
      e.clawback = c.clawback;
      byPerson.set(c.person, e);
    }
    return { weeks: list, people: [...byPerson.values()], notCompared };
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
      for (const l of p.lines) {
        if (l.payout) continue; // paid through the payout, not an adjust
        if (!byCur.has(l.currency)) byCur.set(l.currency, []);
        byCur.get(l.currency).push(l);
      }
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
    // The whole apply runs under the market store's lock, including a payout
    // batch's settles and their earnings-preview (evidence) reads: nothing
    // else posts between the check and the posting, at the cost of holding
    // the lock for those reads.
    return this.#store.withLock(async () => {
      const batch = this.get(id);
      if (!batch) throw fail('UNKNOWN_BATCH', `no correction batch ${id}`);
      if (batch.status !== 'planned') throw fail('BATCH_APPLIED', `batch ${id} is ${batch.status}, not planned`);
      const pays = this.#payGroups(batch);
      // A crash between the posting and the batch save leaves the batch
      // 'planned' with its transactions in the journal: finish the posting a
      // payout batch had left (each settle pays only a ref's shortfall, a
      // clawback ref posts once), then the bookkeeping.
      // Before anything posts, a crash-resume included: after a rollback to
      // the per-user ledgers nothing may settle or post into the journal.
      if (this.#ledgerStore() !== 'journal') throw fail('PRECONDITION', "corrections need the ledger on the journal; until the ledger switch the children's coins are in the per-user ledgers");
      const already = this.#posted(id);
      if (already.length) {
        if (pays.length) {
          const resumed = await this.#postPayBatch(batch, actor, pays, { resume: true });
          // A dry run now (catalog or market) posts nothing, not even the clawback alone.
          if (resumed.dryRun) {
            this.#logger.info('economy.admin.corrections.dry-run', { id, kind: batch.kind, actor, resume: true });
            return { ...batch, dryRun: true, txns: resumed.txns };
          }
        }
        const all = this.#posted(id);
        const done = await this.#save({
          ...batch, status: 'applied', appliedBy: all[0].authorized_by.person ?? actor,
          appliedAt: all[0].at,
          postedRefs: all.map((t) => t.ref), postedTxnIds: all.map((t) => t.id),
        });
        this.#logger.warn('economy.admin.corrections.recovered', { id, kind: batch.kind, actor, status: 'applied', refs: done.postedRefs });
        return done;
      }
      this.#fresh(batch);
      const over = this.#overThreshold(batch);
      if (over.length && !confirm) throw fail('NEEDS_CONFIRM', 'this batch moves more than the confirm threshold; confirm to apply', { over });

      let res;
      if (batch.kind === 'reverse') {
        res = await this.#postReverse(batch, actor);
      } else if (pays.length) {
        res = await this.#postPayBatch(batch, actor, pays);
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

  /** The journal transactions batch `id` posted (not its undo). */
  #posted(id) {
    return this.#ledger.transactions().filter((t) => t.authorized_by?.batch === id && !t.authorized_by?.undo);
  }

  /** A batch's payout lines grouped by person and week, in plan order. */
  #payGroups(batch) {
    const groups = new Map();
    for (const p of batch.people || []) {
      for (const l of p.lines) {
        if (!l.payout) continue;
        const key = `${p.person}|${l.week}`;
        if (!groups.has(key)) groups.set(key, { person: p.person, week: l.week, lines: [] });
        groups.get(key).lines.push(l);
      }
    }
    return [...groups.values()];
  }

  /**
   * Post a backfill or reprice: each (person, week) settles through the
   * payout under the batch, then the clawback adjusts post. Unless resuming
   * after a crash, the payout's dry run must still match the plan.
   */
  async #postPayBatch(batch, actor, pays, { resume = false } = {}) {
    // A market dry run previews the whole batch, payouts included.
    if (this.#ledger.dryRun) return { dryRun: true, txns: [] };
    const hasClawback = (batch.people || []).some((p) => p.lines.some((l) => !l.payout));
    if (hasClawback) this.#ledger.assertWritable();
    const key = (l) => `${l.ref}|${l.currency}|${l.amount ?? l.delta}`;
    for (const g of pays) {
      const now = await this.#earnings.settleWeek({ person: g.person, week: g.week, dryRun: true });
      if (now?.mode === 'dry-run') return { dryRun: true, txns: [] };
      if (resume) continue;
      const want = g.lines.map(key).sort().join(',');
      const have = (now?.lines || []).filter((l) => l.amount > 0).map(key).sort().join(',');
      if (want !== have) throw fail('STALE_PREVIEW', `what ${g.person} is owed for ${g.week} has changed since this preview; plan it again`);
    }
    for (const g of pays) {
      await this.#earnings.settleWeek({ person: g.person, week: g.week, correction: { batch: batch.id, week: g.week, actor } });
    }
    const specs = this.#specs(batch, actor);
    if (specs.length) await this.#ledger.post(specs);
    return { txns: this.#posted(batch.id) };
  }

  /** Whether `t` is reversed now: a reversal of it that is not itself reversed. */
  #isReversed(t, all = this.#ledger.transactions(), depth = 0) {
    if (depth > 50) return false;
    return all.some((r) => r.type === 'reversal' && r.links?.reverses === t.id && !this.#isReversed(r, all, depth + 1));
  }

  async #postReverse(batch, actor) {
    const t = this.#ledger.transactions().find((x) => x.id === batch.txnId);
    if (!t) throw fail('UNKNOWN_TXN', `no transaction ${batch.txnId}`);
    if (this.#isReversed(t)) throw fail('ALREADY_REVERSED', `transaction ${batch.txnId} has already been reversed`);
    this.#assertCovered([t]);
    const authorizedBy = { kind: 'admin', person: actor, batch: batch.id };
    // A reversal that was undone leaves `reverse:<ref>` in the journal; a
    // second reversal takes a ref of its own.
    if (!this.#ledger.findByRef(`reverse:${t.ref}`)) return this.#ledger.reverse(batch.txnId, { authorizedBy, note: batch.reason || null });
    const r = reversalOf(t, { id: undefined, at: new Date(this.#ledger.now()).toISOString(), authorizedBy, note: batch.reason || null }, currencyTable(this.#cfg()));
    return this.#ledger.post({ type: r.type, ref: `reverse:${t.ref}:${batch.id}`, lines: r.lines, links: r.links, note: r.note, authorizedBy });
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

