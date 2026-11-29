/**
 * MoneyService: transfers, pools, cash-in and cash-out certificates, and
 * printed vouchers (spec §9). Every action here is called by IntentService
 * after the required fingerprints, or by a parent surface.
 *
 * Ports: ledger, facts, printer { print(lines, { printer }) → { ok, error } }, people, events, logger.
 */
import { walletId, escrowId, houseId, poolId, movementLines, eligibleBalance, splitByShares } from '../../domain/market/journal.mjs';
import { evaluatePolicies, refusalMessage } from '../../domain/market/policyEngine.mjs';
import { poolShares, refundByShare, spendApproved } from '../../domain/market/savings.mjs';
import { redeemable, certificateLines, parseInstrumentToken } from '../../domain/market/instruments.mjs';
import { evaluateSource } from '../../domain/market/prices.mjs';
import { roundOn } from '../../domain/market/amounts.mjs';
import { durationMs } from '../../domain/market/offers.mjs';
import { MarketError } from './MarketLedger.mjs';

const POOLS = 'pools';
const INSTRUMENTS = 'instruments';
const APPROVALS = 'approvals';

export class MoneyService {
  #ledger; #facts; #printer; #people; #events; #logger; #newId; #market;

  constructor({ ledger, market, facts, printer = null, people = null, events = null, logger = null, newId = null }) {
    this.#ledger = ledger; this.#market = market; this.#facts = facts; this.#printer = printer; this.#people = people;
    this.#events = events; this.#logger = logger;
    this.#newId = newId || ((p) => `${p}_${Math.random().toString(36).slice(2, 10)}`);
  }

  #cfg() { return this.#ledger.config().config; }
  #now() { return this.#ledger.now(); }
  #store() { return this.#ledger.store; }
  #prec(c) { return this.#cfg().currencies[c]?.precision ?? 0; }

  async #policy(request) {
    const facts = await this.#facts.gather(request.person, request);
    return evaluatePolicies(request, facts, this.#cfg());
  }

  /** Sum of transfers sent (or received) by a person in a currency since `sinceMs`. */
  #transferred(person, currency, sinceMs, direction) {
    let sum = 0;
    for (const t of this.#ledger.transactions()) {
      if (!['transfer', 'transfer-hold'].includes(t.type) || Date.parse(t.at) < sinceMs) continue;
      if ((direction === 'sent' ? t.links?.from : t.links?.to) !== person) continue;
      for (const l of t.lines) if (l.delta > 0 && l.account.endsWith(`:${currency}`)) sum += l.delta;
    }
    return sum;
  }

  /** Which transfer limits this transfer would break (names), from config. */
  #transferLimitsBroken({ from, to, currency, amount }) {
    const lim = this.#cfg().transfers.limits || {};
    const now = this.#now();
    const day = now - 86400000; const week = now - 7 * 86400000;
    const broken = [];
    if (lim.per_transfer?.[currency] != null && amount > lim.per_transfer[currency]) broken.push('per_transfer');
    if (lim.per_day_sent?.[currency] != null && this.#transferred(from, currency, day, 'sent') + amount > lim.per_day_sent[currency]) broken.push('per_day_sent');
    if (lim.per_week_sent?.[currency] != null && this.#transferred(from, currency, week, 'sent') + amount > lim.per_week_sent[currency]) broken.push('per_week_sent');
    if (lim.per_week_received?.[currency] != null && this.#transferred(to, currency, week, 'received') + amount > lim.per_week_received[currency]) broken.push('per_week_received');
    return broken;
  }

  /* -------------------------------------------------------------- transfers */

  /**
   * Check a transfer before asking for fingerprints. → { outcome, message }
   */
  async previewTransfer({ from, to, currency, amount }) {
    const t = this.#cfg().transfers;
    if (!t.enabled) return { outcome: 'refuse', message: 'Gifts are turned off.' };
    if (!(t.currencies || []).includes(currency)) return { outcome: 'refuse', message: `${currency} can't be given.` };
    if (from === to) return { outcome: 'refuse', message: "You can't give coins to yourself." };
    const broken = this.#transferLimitsBroken({ from, to, currency, amount });
    if (broken.length) return { outcome: 'refuse', message: broken.includes('per_transfer') ? 'That is more than one gift can be.' : 'That is more than can be given this week.', limits: broken };
    const have = eligibleBalance(this.#ledger.tranches(walletId(from, currency)), { precision: this.#prec(currency) });
    if (have < amount) return { outcome: 'refuse', message: 'Not enough coins.' };
    const pol = await this.#policy({ action: 'transfer', type: 'transfer', checkPoint: 'purchase', person: from, to, amount: { [currency]: amount } });
    let outcome = pol.outcome;
    if (t.parent_approval_over?.[currency] != null && amount > t.parent_approval_over[currency] && outcome === 'allow') outcome = 'parent-approval';
    return { outcome, message: outcome === 'allow' ? null : (refusalMessage(pol) || 'A grown-up needs to say yes to this.') };
  }

  /** Execute a confirmed transfer (both fingerprints). Holds in escrow when approval is needed. */
  async transfer({ from, to, currency, amount, note = null, intentId, authorizedBy, approvedBy = null }) {
    const cfg = this.#cfg();
    const pre = await this.previewTransfer({ from, to, currency, amount });
    if (pre.outcome === 'refuse') throw new MarketError('POLICY_REFUSED', pre.message);
    const hold = pre.outcome === 'parent-approval' && !approvedBy;
    const precision = this.#prec(currency);
    const wallet = walletId(from, currency);
    const landAs = cfg.transfers.lands_as_tranche || cfg.tranches.transfer_lands_as;
    let lines;
    const ref = `transfer:${from}:${to}:${intentId}`;
    const target = hold ? escrowId(`xfer:${intentId}`, currency) : walletId(to, currency);
    const posted = await this.#ledger.post({
      type: hold ? 'transfer-hold' : 'transfer', ref, authorizedBy, note,
      links: { from, to, intent: intentId, approvedBy },
      get lines() { return lines; },
    }, {
      check: (ledger) => {
        const tr = ledger.tranches(wallet);
        lines = movementLines({ from: wallet, to: target, amount, trancheBalances: tr, order: cfg.tranches.spend_order, precision, landAs });
      },
    });
    if (posted.dryRun) return { state: 'dry-run' };
    if (hold && !posted.duplicate) {
      const id = `xfer:${intentId}`;
      await this.#store().updateState(APPROVALS, (s) => ({ ...s, [id]: { id, kind: 'transfer', from, to, currency, amount, note, state: 'pending', createdAt: new Date(this.#now()).toISOString(), escrow: target } }));
      this.#events?.publish?.('economy.approval.requested', { id, kind: 'transfer', from, to, currency, amount });
      return { state: 'pending-approval', approval: id };
    }
    this.#logger?.info?.('economy.transfer', { from, to, currency, amount });
    return { state: 'done' };
  }

  approvals(state = 'pending') {
    return Object.values(this.#store().readState(APPROVALS)).filter((a) => !state || a.state === state);
  }

  /** A parent approves or declines a held item (transfer / cash-out). */
  async decideApproval(id, { approve, parent, note = null }) {
    let a = null;
    await this.#store().updateState(APPROVALS, (s) => {
      if (s[id]?.state === 'pending') { a = s[id]; s[id] = { ...a, state: 'deciding' }; }
      return s;
    });
    if (!a) throw new MarketError('NO_APPROVAL', 'nothing waiting with that id');
    const authorizedBy = { kind: 'parent', person: parent };
    if (a.kind === 'transfer') {
      const cfg = this.#cfg();
      const landAs = cfg.transfers.lands_as_tranche || cfg.tranches.transfer_lands_as;
      const back = approve ? walletId(a.to, a.currency) : walletId(a.from, a.currency);
      const line = { account: back, delta: a.amount, tranche: approve ? landAs : 'gift' };
      await this.#ledger.post({ type: 'transfer-release', ref: `release:${id}`, authorizedBy, note, lines: [{ account: a.escrow, delta: -a.amount }, line], links: { approval: id, approved: approve } });
    }
    // Record the decision first: a second press must find it decided.
    await this.#store().updateState(APPROVALS, (s) => { s[id] = { ...a, state: approve ? 'approved' : 'declined', decidedBy: parent, decidedAt: new Date(this.#now()).toISOString() }; return s; });
    if (a.kind === 'cash-out') {
      if (approve) return this.#printCertificate(a.certificate, { approvedBy: parent });
      await this.#voidCertificate(a.certificate, { authorizedBy, reason: 'declined' });
    }
    return { state: approve ? 'approved' : 'declined' };
  }

  /* -------------------------------------------------------------- pools */

  pools() { return this.#store().readState(POOLS); }
  poolsFor(person) { return Object.values(this.pools()).filter((p) => p.members.includes(person) || p.creator === person); }

  async createPool({ creator, name, goal = null, target = null, currency, deadline = null, spendRule = null }) {
    const pc = this.#cfg().pools;
    if (!pc.enabled) throw new MarketError('POOLS_OFF', 'Pools are turned off.');
    const active = this.poolsFor(creator).filter((p) => p.state === 'open').length;
    if (pc.max_active_per_person != null && active >= pc.max_active_per_person) throw new MarketError('CAP_REACHED', 'You already have as many pools as you can.');
    const rule = spendRule || pc.default_spend_rule || 'unanimous';
    if (pc.spend_rules && !pc.spend_rules.includes(rule)) throw new MarketError('BAD_RULE', `spend rule ${rule} is not allowed`);
    const maxDeadline = durationMs(pc.deadline_max, null);
    const dl = deadline || (maxDeadline ? new Date(this.#now() + maxDeadline).toISOString() : null);
    const id = this.#newId('pool');
    const pool = { id, name, goal, target, currency, creator, members: [creator], spendRule: rule, deadline: dl, state: 'open', approvals: [], createdAt: new Date(this.#now()).toISOString() };
    if (this.#ledger.dryRun) return { ...pool, dryRun: true };
    await this.#store().updateState(POOLS, (s) => ({ ...s, [id]: pool }));
    return pool;
  }

  async joinPool(poolIdArg, person) {
    return this.#store().updateState(POOLS, (s) => {
      const p = s[poolIdArg];
      if (!p || p.state !== 'open') throw new MarketError('NO_POOL', 'that pool is closed');
      if (!p.members.includes(person)) p.members.push(person);
      return s;
    });
  }

  poolContributions(id) {
    return this.#ledger.transactions().filter((t) => t.links?.pool === id && ['contribution', 'pool-refund'].includes(t.type))
      .map((t) => ({ person: t.links.person, amount: t.type === 'contribution' ? t.links.amount : -t.links.amount }));
  }

  async contribute({ poolId: id, person, amount, intentId, authorizedBy }) {
    const cfg = this.#cfg();
    const p = this.pools()[id];
    if (!p || p.state !== 'open') throw new MarketError('NO_POOL', 'that pool is closed');
    if (!p.members.includes(person)) throw new MarketError('NOT_A_MEMBER', 'join the pool first');
    const wallet = walletId(person, p.currency);
    const precision = this.#prec(p.currency);
    const maxShare = parseFloat(String(cfg.pools.max_share_of_balance ?? '100')) / 100;
    let lines;
    await this.#ledger.post({
      type: 'contribution', ref: `contribute:${id}:${person}:${intentId}`, authorizedBy,
      links: { pool: id, person, amount },
      get lines() { return lines; },
    }, {
      check: (ledger) => {
        if (this.pools()[id]?.state !== 'open') throw new MarketError('NO_POOL', 'that pool is closed');
        const tr = ledger.tranches(wallet);
        const have = eligibleBalance(tr, { precision });
        if (have < amount) throw new MarketError('UNAFFORDABLE', 'not enough coins', { shortfall: amount - have });
        if (amount > have * maxShare + 1e-9) throw new MarketError('CAP_REACHED', 'That is more of your coins than one pool can take.');
        lines = movementLines({ from: wallet, to: poolId(id, p.currency), amount, trancheBalances: tr, order: cfg.tranches.spend_order, precision });
      },
    });
    return { balance: this.#ledger.balance(poolId(id, p.currency)) };
  }

  async approvePoolSpend(id, person) {
    return this.#store().updateState(POOLS, (s) => { const p = s[id]; if (p && !p.approvals.includes(person)) p.approvals.push(person); return s; });
  }

  /** Spend a pool on an offer (a collective product); needs the pool's spend rule. */
  async spendPool(args) { return this.#store().withLock(() => this.#spendPool(args)); }

  async #spendPool({ poolId: id, offerId, quote, parentApproved = false, authorizedBy }) {
    const p = this.pools()[id];
    if (!p || p.state !== 'open') throw new MarketError('NO_POOL', 'that pool is closed');
    if (!spendApproved({ rule: p.spendRule, members: p.members, creator: p.creator, approvals: p.approvals, parentApproved })) {
      throw new MarketError('NEEDS_AGREEMENT', 'Not everyone has agreed yet.');
    }
    const acct = poolId(id, p.currency);
    if (this.#ledger.balance(acct) < quote.amount) throw new MarketError('UNAFFORDABLE', 'The pool does not have enough yet.');
    const entId = this.#newId('ent');
    await this.#ledger.post({
      type: 'pool-spend', ref: `pool-spend:${id}:${offerId}:${entId}`, authorizedBy, reading: quote.reading,
      links: { pool: id, entitlement: entId, offer: offerId, contributors: Object.keys(poolShares(this.poolContributions(id))) },
      lines: movementLines({ from: acct, to: escrowId(entId, p.currency), amount: quote.amount, trancheBalances: this.#ledger.tranches(acct), order: this.#cfg().tranches.spend_order, precision: this.#prec(p.currency) }),
    });
    const ent = { id: entId, owner: `pool:${id}`, members: p.members, product: quote.product, offer: offerId, kind: quote.kind, units: quote.units, remaining: quote.units, escrowLeft: quote.amount, price: { currency: p.currency, amount: quote.amount }, state: 'active', createdAt: new Date(this.#now()).toISOString(), expiresAt: null };
    await this.#store().updateState('entitlements', (s) => ({ ...s, [entId]: ent }));
    if (this.#ledger.balance(acct) <= 0) await this.#store().updateState(POOLS, (s) => { s[id].state = 'spent'; return s; });
    return { entitlement: ent };
  }

  /** Dissolve a pool (or a missed deadline): refund each member by share. */
  async dissolvePool(id, { authorizedBy, reason = 'dissolved' }) {
    return this.#store().withLock(async () => {
      const p = this.pools()[id];
      if (!p || p.state !== 'open') throw new MarketError('NO_POOL', 'that pool is closed');
      // Close first: a contribution that queues behind this is refused.
      await this.#store().updateState(POOLS, (s) => { s[id].state = reason; return s; });
      const acct = poolId(id, p.currency);
      const bal = this.#ledger.balance(acct);
      if (bal > 0) {
        const prec = this.#prec(p.currency);
        const split = refundByShare(poolShares(this.poolContributions(id)), bal, prec);
        const poolTr = { ...this.#ledger.tranches(acct) };
        const lines = [];
        for (const [person, amt] of Object.entries(split)) {
          if (amt <= 0) continue;
          // Each member's share comes back drawn from the pool's tranches in proportion.
          for (const [tranche, v] of Object.entries(splitByShares(amt, poolTr, prec))) {
            lines.push({ account: acct, delta: -v, tranche });
            lines.push({ account: walletId(person, p.currency), delta: v, tranche });
          }
        }
        if (lines.length) await this.#ledger.post({ type: 'pool-refund', ref: `pool-refund:${id}`, authorizedBy, lines, links: { pool: id, split, reason } });
      }
      return { state: reason };
    });
  }

  /** Pools past their deadline dissolve. */
  async sweepPools() {
    let n = 0;
    for (const p of Object.values(this.pools())) {
      if (p.state === 'open' && p.deadline && Date.parse(p.deadline) <= this.#now()) { await this.dissolvePool(p.id, { authorizedBy: { kind: 'system', job: 'pool-deadline' }, reason: 'expired' }); n++; }
    }
    return n;
  }

  /* -------------------------------------------------------------- cash-in */

  /** A parent records real money received; the child's scan confirms it. */
  async cashIn({ person, usd, parent, intentId, authorizedBy }) {
    const ci = this.#cfg().cash_in;
    if (!ci.enabled) throw new MarketError('CASH_IN_OFF', 'Buying coins is turned off.');
    const currency = ci.currency;
    const rate = evaluateSource(ci.rate.source, this.#market.priceContext()).value;
    const coins = roundOn(usd * rate, this.#prec(currency), 'down');
    if (!(coins > 0)) throw new MarketError('BAD_AMOUNT', 'That amount is too small.');
    await this.#ledger.post({
      type: 'cash-in', ref: `cash-in:${person}:${intentId}`, authorizedBy, note: `$${usd} from ${parent}`,
      reading: { source: ci.rate.source, value: rate, at: new Date(this.#now()).toISOString() },
      links: { usd, parent },
      lines: [{ account: houseId('cash-in', currency), delta: -coins }, { account: walletId(person, currency), delta: coins, tranche: ci.tranche || 'purchased' }],
    });
    return { coins, currency };
  }

  /* -------------------------------------------------------------- cash-out */

  instruments() { return this.#store().readState(INSTRUMENTS); }

  /** Quote a cash-out: coins → dollars at the current reading. */
  cashOutQuote({ person, coins }) {
    const co = this.#cfg().cash_out;
    if (!co.enabled) throw new MarketError('CASH_OUT_OFF', 'Cash-out is turned off.');
    const currency = co.currency;
    const reading = evaluateSource(co.rate.source, this.#market.priceContext());
    const usd = Math.floor(coins * reading.value * 100 + 1e-9) / 100;
    const eligible = eligibleBalance(this.#ledger.tranches(walletId(person, currency)), { eligible: co.tranches || [], precision: this.#prec(currency) });
    const minCoins = reading.value > 0 ? Math.ceil((co.min_usd ?? 0) / reading.value - 1e-9) : null;
    return { currency, coins, usd, reading, eligible, minCoins };
  }

  #cashOutUsedThisWeek(person) {
    const weekAgo = this.#now() - 7 * 86400000;
    return Object.values(this.instruments()).filter((i) => i.kind === 'certificate' && i.owner === person && !['voided'].includes(i.state) && Date.parse(i.createdAt) >= weekAgo)
      .reduce((s, i) => s + i.amount.usd, 0);
  }

  /** Execute a confirmed cash-out: hold → print → issued (spec §9.4). */
  async cashOut({ person, coins, intentId, authorizedBy }) {
    const cfg = this.#cfg();
    const co = cfg.cash_out;
    const q = this.cashOutQuote({ person, coins });
    if (q.usd < (co.min_usd ?? 0)) throw new MarketError('BAD_AMOUNT', `The smallest cash-out is $${co.min_usd}.`);
    if (q.eligible < coins) throw new MarketError('UNAFFORDABLE', 'Only earned coins can be cashed out.', { shortfall: coins - q.eligible });
    if (co.max_per_week_usd != null && this.#cashOutUsedThisWeek(person) + q.usd > co.max_per_week_usd + 1e-9) throw new MarketError('CAP_REACHED', `You can cash out up to $${co.max_per_week_usd} a week.`);
    const reserveUsd = this.reserveUsd();
    if (reserveUsd != null && reserveUsd < q.usd) throw new MarketError('RESERVE_SHORT', 'The bank is short on cash right now.');
    const pol = await this.#policy({ action: 'cash-out', type: 'cash-out', checkPoint: 'purchase', person, amount: { [q.currency]: coins }, usd: q.usd });
    if (pol.outcome === 'refuse') throw new MarketError('POLICY_REFUSED', refusalMessage(pol));
    const id = this.#newId('cert');
    const wallet = walletId(person, q.currency);
    const precision = this.#prec(q.currency);
    let lines;
    const held = await this.#ledger.post({
      type: 'cash-out-hold', ref: `cash-out:${person}:${intentId}`, authorizedBy, reading: q.reading,
      links: { certificate: id, usd: q.usd },
      get lines() { return lines; },
    }, {
      check: (ledger) => {
        lines = movementLines({ from: wallet, to: escrowId(`cert:${id}`, q.currency), amount: coins, trancheBalances: ledger.tranches(wallet), order: co.tranches || ['earned', 'returns'], eligible: co.tranches || [], precision });
      },
    });
    if (held.duplicate) {
      const existing = this.instruments()[held.txns[0].links?.certificate];
      return { state: existing?.state || 'issued', certificate: existing || null, duplicate: true };
    }
    if (held.dryRun) return { state: 'dry-run', certificate: null };
    const split = {};
    for (const l of held.txns[0].lines) if (l.account === wallet && l.tranche) split[l.tranche] = (split[l.tranche] || 0) - l.delta;
    const expiresMs = durationMs(co.certificate?.expires, null) ?? cfg.certificate.expires_ms;
    const inst = {
      id, kind: 'certificate', owner: person, state: 'pending-print',
      amount: { currency: q.currency, coins, usd: q.usd },
      createdAt: new Date(this.#now()).toISOString(), issuedAt: new Date(this.#now()).toISOString(),
      expiresAt: expiresMs ? new Date(this.#now() + expiresMs).toISOString() : null,
      escrow: escrowId(`cert:${id}`, q.currency),
      tranches: split,
    };
    await this.#store().updateState(INSTRUMENTS, (s) => ({ ...s, [id]: inst }));
    if (co.parent_preapproval_over_usd != null && q.usd > co.parent_preapproval_over_usd) {
      const aid = `cashout:${id}`;
      await this.#store().updateState(APPROVALS, (s) => ({ ...s, [aid]: { id: aid, kind: 'cash-out', person, certificate: id, usd: q.usd, state: 'pending', createdAt: inst.createdAt } }));
      this.#events?.publish?.('economy.approval.requested', { id: aid, kind: 'cash-out', person, usd: q.usd });
      return { state: 'pending-approval', certificate: inst, approval: aid };
    }
    return this.#printCertificate(id, {});
  }

  async #printCertificate(id, { approvedBy = null }) {
    const cfg = this.#cfg();
    const inst = this.instruments()[id];
    if (!inst || inst.state !== 'pending-print') throw new MarketError('NOT_PRINTABLE', 'That certificate cannot be printed now.');
    const personName = (await this.#people?.displayName?.(inst.owner)) || inst.owner;
    const coinName = cfg.currencies[inst.amount.currency]?.display?.name || inst.amount.currency;
    const lines = certificateLines(inst, { personName, coinName });
    let res;
    try { res = await this.#printer?.print?.(lines, { printer: cfg.cash_out.certificate?.printer, kind: 'certificate', id }); } catch (e) { res = { ok: false, error: e.message }; }
    if (!res?.ok) {
      this.#logger?.warn?.('economy.certificate.print-failed', { id, error: res?.error || 'no printer' });
      this.#events?.publish?.('economy.certificate.print-failed', { id, person: inst.owner });
      await this.#voidCertificate(id, { authorizedBy: { kind: 'system', job: 'print-failed' }, reason: 'print-failed' });
      throw new MarketError('PRINT_FAILED', 'The printer did not print it, so nothing was taken.', { error: res?.error });
    }
    await this.#store().updateState(INSTRUMENTS, (s) => { s[id] = { ...s[id], state: 'issued', approvedBy }; return s; });
    this.#logger?.info?.('economy.certificate.printed', { id, person: inst.owner, usd: inst.amount.usd });
    this.#events?.publish?.('economy.certificate.printed', { id, person: inst.owner, usd: inst.amount.usd });
    return { state: 'issued', certificate: this.instruments()[id] };
  }

  async #voidCertificate(id, { authorizedBy, reason }) {
    const inst = this.instruments()[id];
    const bal = this.#ledger.balance(inst.escrow);
    if (bal > 0) {
      const back = splitByShares(bal, inst.tranches || { earned: 1 }, this.#prec(inst.amount.currency));
      const lines = [{ account: inst.escrow, delta: -bal }, ...Object.entries(back).map(([tranche, v]) => ({ account: walletId(inst.owner, inst.amount.currency), delta: v, tranche }))];
      await this.#ledger.post({ type: 'cash-out-void', ref: `cash-out-void:${id}`, authorizedBy, links: { certificate: id, reason }, lines });
    }
    await this.#store().updateState(INSTRUMENTS, (s) => { s[id] = { ...s[id], state: 'voided', voidReason: reason }; return s; });
    this.#events?.publish?.('economy.certificate.voided', { id, reason });
  }

  /** A parent scans a certificate's QR to pay it out. */
  async redeem({ token, parent }) {
    const parsed = parseInstrumentToken(token);
    if (!parsed) throw new MarketError('UNKNOWN_INSTRUMENT', 'That is not one of ours.');
    let inst = null; let ok = null;
    await this.#store().updateState(INSTRUMENTS, (s) => {
      inst = s[parsed.id];
      ok = redeemable(inst, this.#now());
      if (ok.ok) s[parsed.id] = { ...inst, state: 'redeeming' };
      return s;
    });
    if (!ok.ok) throw new MarketError(ok.code, { ALREADY_REDEEMED: 'Already paid out.', VOIDED: 'This one was cancelled.', EXPIRED: 'This one has expired.', NOT_ISSUED: 'Not printed yet.', UNKNOWN_INSTRUMENT: 'Unknown.' }[ok.code]);
    const authorizedBy = { kind: 'parent', person: parent };
    try {
    if (inst.kind === 'certificate') {
      const bal = this.#ledger.balance(inst.escrow);
      if (bal > 0) await this.#ledger.post({ type: 'cash-out-redeem', ref: `cash-out-redeem:${inst.id}`, authorizedBy, links: { certificate: inst.id, usd: inst.amount.usd }, lines: [{ account: inst.escrow, delta: -bal }, { account: houseId('cash-out', inst.amount.currency), delta: bal }] });
      await this.#drawReserve(inst.amount.usd, `cert:${inst.id}`, authorizedBy);
    } else if (inst.entitlement) {
      const e = this.#market.entitlements().find((x) => x.id === inst.entitlement);
      const left = e ? this.#ledger.balance(escrowId(e.id, e.price.currency)) : 0;
      if (left > 0) await this.#ledger.post({ type: 'settle', ref: `voucher-redeem:${e.id}`, authorizedBy, lines: [{ account: escrowId(e.id, e.price.currency), delta: -left }, { account: houseId('sales', e.price.currency), delta: left }] });
      await this.#market.ledger.store.updateState('entitlements', (s) => { if (s[inst.entitlement]) s[inst.entitlement] = { ...s[inst.entitlement], state: 'consumed', escrowLeft: 0 }; return s; });
    }
    } catch (e) {
      // Put it back as it was: a failed payout must stay payable.
      await this.#store().updateState(INSTRUMENTS, (s) => { s[inst.id] = { ...s[inst.id], state: inst.state }; return s; });
      throw e;
    }
    await this.#store().updateState(INSTRUMENTS, (s) => { s[inst.id] = { ...s[inst.id], state: 'redeemed', redeemedBy: parent, redeemedAt: new Date(this.#now()).toISOString() }; return s; });
    this.#events?.publish?.('economy.certificate.redeemed', { id: inst.id, person: inst.owner, kind: inst.kind });
    return { state: 'redeemed', instrument: this.instruments()[inst.id] };
  }

  /** Reprint voids the old id and prints a new one for the same escrow value. */
  async reprint(id, { parent }) {
    const inst = this.instruments()[id];
    if (!inst || inst.state !== 'issued') throw new MarketError('NOT_REPRINTABLE', 'Only an issued certificate can be reprinted.');
    const newId = this.#newId(inst.kind === 'certificate' ? 'cert' : 'vch');
    const bal = this.#ledger.balance(inst.escrow);
    const newEscrow = inst.kind === 'certificate' ? escrowId(`cert:${newId}`, inst.amount.currency) : inst.escrow;
    if (inst.kind === 'certificate' && bal > 0) {
      await this.#ledger.post({ type: 'cash-out-hold', ref: `reprint:${id}:${newId}`, authorizedBy: { kind: 'parent', person: parent }, links: { certificate: newId, supersedes: id }, lines: [{ account: inst.escrow, delta: -bal }, { account: newEscrow, delta: bal }] });
    }
    await this.#store().updateState(INSTRUMENTS, (s) => {
      s[id] = { ...inst, state: 'voided', voidReason: 'reprinted', supersededBy: newId };
      s[newId] = { ...inst, id: newId, state: 'pending-print', supersedes: id, escrow: newEscrow, createdAt: new Date(this.#now()).toISOString() };
      return s;
    });
    return this.#printCertificate(newId, { approvedBy: parent });
  }

  /** Expired certificates refund (or forfeit) per config. */
  async sweepInstruments() {
    const cfg = this.#cfg();
    let n = 0;
    for (const inst of Object.values(this.instruments())) {
      if (inst.state === 'issued' && inst.expiresAt && Date.parse(inst.expiresAt) <= this.#now()) {
        const onExpire = cfg.cash_out.certificate?.on_expire || cfg.certificate.on_expire;
        if (inst.kind === 'certificate' && onExpire === 'refund') await this.#voidCertificate(inst.id, { authorizedBy: { kind: 'system', job: 'certificate-expiry' }, reason: 'expired' });
        await this.#store().updateState(INSTRUMENTS, (s) => { s[inst.id] = { ...s[inst.id], state: 'expired' }; return s; });
        n++;
      }
      if (inst.state === 'pending-print' && this.#now() - Date.parse(inst.createdAt) > 10 * 60000 && !this.approvals().some((a) => a.certificate === inst.id)) {
        await this.#voidCertificate(inst.id, { authorizedBy: { kind: 'system', job: 'recovery' }, reason: 'never-printed' }); n++;
      }
    }
    return n;
  }

  /* -------------------------------------------------------------- vouchers */

  /** Print a voucher for a voucher entitlement (after purchase). */
  async printVoucher({ entitlement }) {
    const cfg = this.#cfg();
    if (this.#ledger.dryRun) return { state: 'dry-run', voucher: null };
    const prod = cfg.products[entitlement.product] || {};
    const id = this.#newId('vch');
    const expiresMs = durationMs(prod.voucher?.expires?.after, null);
    const inst = { id, kind: 'voucher', owner: entitlement.owner, product: entitlement.product, title: prod.voucher?.title || prod.label || entitlement.product, entitlement: entitlement.id, state: 'pending-print', createdAt: new Date(this.#now()).toISOString(), issuedAt: new Date(this.#now()).toISOString(), expiresAt: expiresMs ? new Date(this.#now() + expiresMs).toISOString() : null, escrow: escrowId(entitlement.id, entitlement.price.currency) };
    await this.#store().updateState(INSTRUMENTS, (s) => ({ ...s, [id]: inst }));
    const personName = (await this.#people?.displayName?.(inst.owner)) || inst.owner;
    const res = await this.#printer?.print?.(certificateLines(inst, { personName }), { printer: prod.voucher?.printer || cfg.cash_out.certificate?.printer, kind: 'voucher', id }).catch((e) => ({ ok: false, error: e.message }));
    if (!res?.ok) {
      await this.#market.refundEntitlement(entitlement.id, { authorizedBy: { kind: 'system', job: 'print-failed' } });
      await this.#store().updateState(INSTRUMENTS, (s) => { s[id].state = 'voided'; s[id].voidReason = 'print-failed'; return s; });
      throw new MarketError('PRINT_FAILED', 'The printer did not print it, so nothing was taken.');
    }
    await this.#store().updateState(INSTRUMENTS, (s) => { s[id].state = 'issued'; return s; });
    return { state: 'issued', voucher: this.instruments()[id] };
  }

  /** Print a child's weekly statement on the thermal printer. */
  async printStatement({ person, statement, printer = null }) {
    const name = (await this.#people?.displayName?.(person)) || person;
    const lines = [{ style: 'title', text: 'MY WEEK' }, { text: name }, { text: `Since ${statement.since.slice(0, 10)}` },
      ...(statement.lines.length ? statement.lines.map((t) => ({ text: t })) : [{ text: 'Nothing moved this week.' }])];
    const res = await this.#printer?.print?.(lines, { printer: printer || this.#cfg().statements?.printer || null, kind: 'statement', id: `${person}-${statement.since.slice(0, 10)}` })
      .catch((e) => ({ ok: false, error: e.message }));
    if (!res?.ok) throw new MarketError('PRINT_FAILED', 'The printer did not print it.', { error: res?.error });
    return { printed: true };
  }

  /* -------------------------------------------------------------- reserve */

  /** The reserve in dollars (house:reserve in the cash-out currency ÷ coins per dollar), or null when unconfigured. */
  reserveUsd() {
    const r = this.#cfg().reserve;
    const cur = this.#cfg().cash_out.currency;
    if (!r.funding || !cur) return null;
    const perUsd = r.funding.coins_per_usd?.[cur];
    if (!perUsd) return null;
    return this.#ledger.balance(houseId('reserve', cur)) / perUsd;
  }

  async #drawReserve(usd, ref, authorizedBy) {
    const r = this.#cfg().reserve;
    const cur = this.#cfg().cash_out.currency;
    const perUsd = r.funding?.coins_per_usd?.[cur];
    if (!perUsd) return;
    const coins = roundOn(usd * perUsd, this.#prec(cur), 'up');
    await this.#ledger.post({ type: 'reserve-fund', ref: `reserve-draw:${ref}`, authorizedBy, links: { usd, draw: true }, lines: [{ account: houseId('reserve', cur), delta: -coins }, { account: houseId('reserve-spent', cur), delta: coins }] });
    const left = this.reserveUsd();
    if (left != null && left < (r.floors?.warn_below_usd ?? 0)) {
      this.#logger?.warn?.('economy.reserve.low', { usd: left });
      this.#events?.publish?.('economy.reserve.low', { usd: left });
    }
  }

  /** Scheduled reserve funding (spec §13). Idempotent per period ref. */
  async fundReserve({ periodRef }) {
    const r = this.#cfg().reserve;
    if (!r.funding) return null;
    const out = [];
    for (const [cur, perUsd] of Object.entries(r.funding.coins_per_usd || {})) {
      const coins = roundOn(r.funding.usd_per_month * perUsd, this.#prec(cur), 'down');
      if (!(coins > 0)) continue;
      const res = await this.#ledger.post({ type: 'reserve-fund', ref: `reserve-fund:${periodRef}:${cur}`, authorizedBy: { kind: 'system', job: 'reserve-funding' }, links: { usd: r.funding.usd_per_month }, lines: [{ account: houseId('funding', cur), delta: -coins }, { account: houseId('reserve', cur), delta: coins }] });
      out.push(res);
      // Interest and investment gains are paid from house:interest, which the reserve backs.
      const share = roundOn(coins * (r.interest_share ?? 0), this.#prec(cur), 'down');
      if (share > 0) {
        await this.#ledger.post({ type: 'reserve-fund', ref: `interest-fund:${periodRef}:${cur}`, authorizedBy: { kind: 'system', job: 'reserve-funding' }, links: { share: r.interest_share }, lines: [{ account: houseId('reserve', cur), delta: -share }, { account: houseId('interest', cur), delta: share }] });
      }
    }
    return out;
  }
}
