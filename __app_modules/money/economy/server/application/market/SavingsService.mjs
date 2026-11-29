/**
 * SavingsService: term deposits and investment positions (spec §8).
 * Interest and gains are paid from house:interest (funded by the reserve);
 * losses return to it, so every child's return is real and the house's books
 * stay whole.
 */
import { walletId, depositId, positionId, houseId, movementLines, eligibleBalance, allocateDebit } from '../../domain/market/journal.mjs';
import { evaluateSource } from '../../domain/market/prices.mjs';
import { evaluatePolicies, refusalMessage } from '../../domain/market/policyEngine.mjs';
import { periodInterest, maxPromisedInterest, earlyBreak, unitsFor, positionValue, sellPlan, periodsBetween } from '../../domain/market/savings.mjs';
import { durationMs } from '../../domain/market/offers.mjs';
import { snap } from '../../domain/market/amounts.mjs';
import { MarketError } from './MarketLedger.mjs';

const ACCOUNTS = 'accounts';

export class SavingsService {
  #ledger; #market; #facts; #events; #logger; #newId;

  constructor({ ledger, market, facts, events = null, logger = null, newId = null }) {
    this.#ledger = ledger; this.#market = market; this.#facts = facts; this.#events = events; this.#logger = logger;
    this.#newId = newId || ((p) => `${p}_${Math.random().toString(36).slice(2, 10)}`);
  }

  #cfg() { return this.#ledger.config().config; }
  #now() { return this.#ledger.now(); }
  #store() { return this.#ledger.store; }
  #prec(c) { return this.#cfg().currencies[c]?.precision ?? 0; }

  accounts() { return this.#store().readState(ACCOUNTS); }
  accountsFor(person) { return Object.values(this.accounts()).filter((a) => a.owner === person); }

  /** Interest the house has promised but not yet paid, per currency. */
  promisedInterest(currency) {
    return Object.values(this.accounts()).filter((a) => a.kind === 'deposit' && a.state === 'open' && a.currency === currency)
      .reduce((s, a) => s + Math.max(0, (a.maxInterest ?? 0) - (a.interestPaid ?? 0)), 0);
  }

  /* -------------------------------------------------------------- deposits */

  depositTerms(offerId) {
    const d = this.#cfg().deposit_offers?.[offerId];
    if (!d) throw new MarketError('NOT_SOLD', `no deposit offer ${offerId}`);
    const termMs = durationMs(d.term, null);
    if (!termMs) throw new MarketError('NOT_SOLD', `deposit offer ${offerId} has no term`);
    const every = d.accrual?.every === 'day' ? 'day' : 'week';
    const termPeriods = Math.max(1, Math.round(termMs / (every === 'day' ? 86400000 : 604800000)));
    const reading = d.rate?.source ? evaluateSource(d.rate.source, this.#market.priceContext()) : { value: d.rate?.value ?? 0, source: null };
    return { offer: d, termMs, every, termPeriods, rate: reading.value, reading, ratePeriod: d.rate?.period || 'year', compound: d.accrual?.compound !== false };
  }

  previewDeposit({ person, offerId, amount }) {
    const t = this.depositTerms(offerId);
    const max = maxPromisedInterest({ amount, rate: t.rate, ratePeriod: t.ratePeriod, every: t.every, compound: t.compound, termPeriods: t.termPeriods, precision: this.#prec(t.offer.currency) });
    return { currency: t.offer.currency, amount, rate: t.rate, ratePeriod: t.ratePeriod, termMs: t.termMs, maturesAt: new Date(this.#now() + t.termMs).toISOString(), interestAtMaturity: max };
  }

  async openDeposit({ person, offerId, amount, intentId, authorizedBy }) {
    const t = this.depositTerms(offerId);
    const cur = t.offer.currency;
    if (t.offer.amount?.min != null && amount < t.offer.amount.min) throw new MarketError('BAD_AMOUNT', `The smallest deposit is ${t.offer.amount.min}.`);
    if (t.offer.amount?.max != null && amount > t.offer.amount.max) throw new MarketError('BAD_AMOUNT', `The largest deposit is ${t.offer.amount.max}.`);
    const facts = await this.#facts.gather(person, { action: 'deposit', person });
    const pol = evaluatePolicies({ action: 'deposit', type: 'deposit', checkPoint: 'purchase', person, offer: offerId, amount: { [cur]: amount } }, facts, this.#cfg());
    if (pol.outcome === 'refuse') throw new MarketError('POLICY_REFUSED', refusalMessage(pol));
    const max = maxPromisedInterest({ amount, rate: t.rate, ratePeriod: t.ratePeriod, every: t.every, compound: t.compound, termPeriods: t.termPeriods, precision: this.#prec(cur) });
    const backing = this.#ledger.balance(houseId('interest', cur)) - this.promisedInterest(cur);
    if (max > 0 && backing < max) throw new MarketError('RESERVE_SHORT', 'The bank cannot promise that interest right now.');
    const id = this.#newId('dep');
    const wallet = walletId(person, cur);
    let lines;
    const opened = await this.#ledger.post({
      type: 'deposit-open', ref: `deposit-open:${person}:${intentId}`, authorizedBy, reading: t.reading.source ? t.reading : null,
      links: { deposit: id, offer: offerId },
      get lines() { return lines; },
    }, {
      check: (ledger) => {
        const tr = ledger.tranches(wallet);
        const have = eligibleBalance(tr, { precision: this.#prec(cur) });
        if (have < amount) throw new MarketError('UNAFFORDABLE', 'not enough coins', { shortfall: amount - have });
        lines = movementLines({ from: wallet, to: depositId(id, cur), amount, trancheBalances: tr, order: this.#cfg().tranches.spend_order, precision: this.#prec(cur) });
      },
    });
    if (opened.duplicate) return this.accounts()[opened.txns[0].links?.deposit] || null;
    if (opened.dryRun) return { dryRun: true };
    const acct = {
      id, kind: 'deposit', owner: person, currency: cur, offer: offerId, principal: amount,
      rate: t.rate, ratePeriod: t.ratePeriod, every: t.every, compound: t.compound, termPeriods: t.termPeriods,
      maxInterest: max, interestPaid: 0, periodsPaid: 0,
      openedAt: new Date(this.#now()).toISOString(), maturesAt: new Date(this.#now() + t.termMs).toISOString(),
      atMaturity: t.offer.at_maturity || 'return-to-wallet', rollover: false, state: 'open',
      earlyWithdrawal: t.offer.early_withdrawal || { mode: 'forbidden' },
    };
    await this.#store().updateState(ACCOUNTS, (s) => ({ ...s, [id]: acct }));
    this.#events?.publish?.('economy.deposit.opened', { id, person, amount, currency: cur });
    return acct;
  }

  /** Accrue interest due and mature deposits (scheduled; idempotent per period). */
  async accrueAndMature() {
    const nowMs = this.#now();
    let paid = 0; let matured = 0;
    for (const a0 of Object.values(this.accounts())) {
      const a = { ...a0 };
      if (a.kind !== 'deposit' || a.state !== 'open') continue;
      const end = Math.min(nowMs, Date.parse(a.maturesAt));
      const due = Math.min(a.termPeriods, periodsBetween(Date.parse(a.openedAt), end, a.every));
      while (a.periodsPaid < due) {
        const acct = depositId(a.id, a.currency);
        const it = periodInterest({ principal: a.principal, balance: this.#ledger.balance(acct), rate: a.rate, ratePeriod: a.ratePeriod, every: a.every, compound: a.compound, termPeriods: a.termPeriods, precision: this.#prec(a.currency) });
        a.periodsPaid += 1;
        if (it > 0) {
          const target = a.compound ? acct : walletId(a.owner, a.currency);
          const r = await this.#ledger.post({ type: 'interest', ref: `interest:${a.id}:${a.periodsPaid}`, authorizedBy: { kind: 'system', job: 'interest' }, links: { deposit: a.id, period: a.periodsPaid }, lines: [{ account: houseId('interest', a.currency), delta: -it }, { account: target, delta: it, tranche: 'returns' }] });
          if (r.duplicate || r.dryRun) continue;
          a.interestPaid = snap((a.interestPaid || 0) + it, this.#prec(a.currency));
          paid++;
          this.#events?.publish?.('economy.deposit.interest', { id: a.id, person: a.owner, amount: it });
        }
      }
      if (nowMs >= Date.parse(a.maturesAt)) {
        await this.#closeDeposit(a, { reason: 'matured', authorizedBy: { kind: 'system', job: 'maturity' } });
        matured++;
        if (a.rollover) await this.#rollover(a);
      }
      // Write only what this job owns, onto the stored record (a concurrent
      // break or rollover choice must survive).
      await this.#store().updateState(ACCOUNTS, (s) => {
        const cur = s[a.id]; if (!cur) return s;
        s[a.id] = { ...cur, periodsPaid: Math.max(cur.periodsPaid || 0, a.periodsPaid), interestPaid: a.interestPaid, ...(a.state !== 'open' && cur.state === 'open' ? { state: a.state, closedAt: a.closedAt } : {}) };
        return s;
      });
    }
    return { paid, matured };
  }

  async #closeDeposit(a, { reason, authorizedBy, penalty = 0 }) {
    return this.#store().withLock(async () => {
      const acct = depositId(a.id, a.currency);
      const tr = { ...this.#ledger.tranches(acct) };
      const bal = this.#ledger.balance(acct);
      const lines = [];
      for (const [tranche, v] of Object.entries(tr)) if (v > 0) lines.push({ account: acct, delta: -v, tranche });
      // The penalty comes out of interest first, then the rest; every coin
      // goes home as the kind it came in as.
      let p = penalty;
      const back = { ...tr };
      for (const t of ['returns', ...Object.keys(back).filter((k) => k !== 'returns')]) {
        if (p <= 0 || !(back[t] > 0)) continue;
        const take = Math.min(back[t], p); back[t] = snap(back[t] - take, this.#prec(a.currency)); p = snap(p - take, this.#prec(a.currency));
      }
      for (const [tranche, v] of Object.entries(back)) if (v > 0) lines.push({ account: walletId(a.owner, a.currency), delta: v, tranche });
      if (penalty > 0) lines.push({ account: houseId('interest', a.currency), delta: penalty });
      const returned = snap(bal - penalty, this.#prec(a.currency));
      if (lines.length >= 2) await this.#ledger.post({ type: reason === 'matured' ? 'deposit-mature' : 'deposit-break', ref: `deposit-close:${a.id}`, authorizedBy, links: { deposit: a.id, penalty }, lines });
      a.state = reason; a.closedAt = new Date(this.#now()).toISOString();
      this.#events?.publish?.(reason === 'matured' ? 'economy.deposit.matured' : 'economy.deposit.broken', { id: a.id, person: a.owner, returned, penalty });
      return { returned, penalty };
    });
  }

  async #rollover(a) {
    try { await this.openDeposit({ person: a.owner, offerId: a.offer, amount: this.#ledger.balance(walletId(a.owner, a.currency)) >= a.principal ? a.principal : 0, intentId: `rollover:${a.id}`, authorizedBy: { kind: 'system', job: 'rollover', from: a.id } }); } catch (e) { this.#logger?.warn?.('economy.deposit.rollover-failed', { id: a.id, error: e.message }); }
  }

  async setRollover(id, person, rollover) {
    return this.#store().updateState(ACCOUNTS, (s) => { if (s[id]?.owner !== person) throw new MarketError('NOT_YOURS', 'not your deposit'); s[id].rollover = !!rollover; return s; });
  }

  async breakDeposit({ person, id, authorizedBy }) {
    const a = this.accounts()[id];
    if (!a || a.owner !== person || a.state !== 'open') throw new MarketError('NO_DEPOSIT', 'no open deposit like that');
    const r = earlyBreak({ principal: a.principal, interestPaid: a.interestPaid || 0, rule: a.earlyWithdrawal });
    if (!r) throw new MarketError('LOCKED', `This one is locked until ${a.maturesAt.slice(0, 10)}.`);
    const out = await this.#closeDeposit(a, { reason: 'broken', authorizedBy, penalty: snap(r.penalty, this.#prec(a.currency)) });
    await this.#store().updateState(ACCOUNTS, (s) => ({ ...s, [a.id]: { ...s[a.id], state: 'broken', closedAt: a.closedAt } }));
    return out;
  }

  /* -------------------------------------------------------------- positions */

  #asset(assetId) {
    const a = this.#cfg().assets?.[assetId];
    if (!a) throw new MarketError('NOT_SOLD', `no asset ${assetId}`);
    return a;
  }

  priceOf(assetId, { requireOpen = false } = {}) {
    const a = this.#asset(assetId);
    const ctx = { ...this.#market.priceContext(), requireOpen: requireOpen && a.hours === 'market' };
    return evaluateSource(a.source, ctx);
  }

  positionsFor(person) {
    return Object.values(this.accounts()).filter((x) => x.kind === 'position' && x.owner === person && x.units > 0).map((p) => {
      let price = null; let asOf = null; let stale = false;
      try { const r = this.priceOf(p.asset); price = r.value; asOf = r.inputs?.quoteAt || r.at; } catch { stale = true; }
      const v = price != null ? positionValue({ units: p.units, costBasis: p.costBasis, price, precision: this.#prec(p.currency) }) : null;
      return { ...p, price, asOf, stale, value: v?.value ?? null, gain: v?.gain ?? null, name: this.#cfg().assets[p.asset]?.name, blurb: this.#cfg().assets[p.asset]?.blurb };
    });
  }

  #investedTotal(person, currency) {
    return Object.values(this.accounts()).filter((x) => x.kind === 'position' && x.owner === person && x.currency === currency).reduce((s, p) => s + (p.costBasis || 0), 0);
  }

  async #checkInvesting(person, assetId, amount, currency) {
    const inv = this.#cfg().investing;
    if (!inv.enabled) throw new MarketError('INVESTING_OFF', 'Investing is turned off.');
    const wallet = this.#ledger.balance(walletId(person, currency));
    const invested = this.#investedTotal(person, currency);
    if (inv.max_percent_of_balance != null && invested + amount > (inv.max_percent_of_balance / 100) * (wallet + invested) + 1e-9) throw new MarketError('CAP_REACHED', `You can invest up to ${inv.max_percent_of_balance}% of your coins.`);
    const inAsset = Object.values(this.accounts()).filter((x) => x.kind === 'position' && x.owner === person && x.asset === assetId).reduce((s, p) => s + p.costBasis, 0);
    if (inv.max_per_asset != null && inAsset + amount > inv.max_per_asset + 1e-9) throw new MarketError('CAP_REACHED', `You can put up to ${inv.max_per_asset} into one thing.`);
    const facts = await this.#facts.gather(person, { action: 'trade', person });
    const pol = evaluatePolicies({ action: 'trade', type: 'trade', checkPoint: 'purchase', person, amount: { [currency]: amount } }, { ...facts, usageFor: () => invested }, this.#cfg());
    if (pol.outcome === 'refuse') throw new MarketError('POLICY_REFUSED', refusalMessage(pol));
  }

  async buy({ person, assetId, amount, intentId, authorizedBy }) {
    const a = this.#asset(assetId);
    const cur = a.currency;
    await this.#checkInvesting(person, assetId, amount, cur);
    const reading = this.priceOf(assetId, { requireOpen: this.#cfg().investing.require_fresh_quote });
    const units = unitsFor(amount, reading.value);
    const posKey = `${person}:${assetId}`;
    const existing = Object.values(this.accounts()).find((x) => x.kind === 'position' && x.key === posKey);
    const id = existing?.id || this.#newId('pos');
    const wallet = walletId(person, cur);
    let lines;
    const bought = await this.#ledger.post({
      type: 'trade', ref: `buy:${person}:${intentId}`, authorizedBy, reading,
      links: { position: id, asset: assetId, side: 'buy', units, price: reading.value },
      get lines() { return lines; },
    }, {
      check: (ledger) => {
        const tr = ledger.tranches(wallet);
        const have = eligibleBalance(tr, { precision: this.#prec(cur) });
        if (have < amount) throw new MarketError('UNAFFORDABLE', 'not enough coins', { shortfall: amount - have });
        lines = movementLines({ from: wallet, to: positionId(id, cur), amount, trancheBalances: tr, order: this.#cfg().tranches.spend_order, precision: this.#prec(cur) });
      },
    });
    if (bought.duplicate) return { position: this.accounts()[id] || null, units: bought.txns[0].links?.units, price: bought.txns[0].links?.price, duplicate: true };
    if (bought.dryRun) return { dryRun: true, units, price: reading.value };
    const pos = existing ? { ...existing, units: snap(existing.units + units, 6), costBasis: snap(existing.costBasis + amount, this.#prec(cur)), lastBuyAt: new Date(this.#now()).toISOString() }
      : { id, key: posKey, kind: 'position', owner: person, asset: assetId, currency: cur, units, costBasis: amount, openedAt: new Date(this.#now()).toISOString(), lastBuyAt: new Date(this.#now()).toISOString() };
    await this.#store().updateState(ACCOUNTS, (s) => ({ ...s, [id]: pos }));
    this.#events?.publish?.('economy.trade.filled', { person, asset: assetId, side: 'buy', units, price: reading.value, amount });
    return { position: pos, units, price: reading.value };
  }

  async sell({ person, positionId: id, units: sellUnits = null, intentId, authorizedBy }) {
    const inv = this.#cfg().investing;
    if (!inv.enabled) throw new MarketError('INVESTING_OFF', 'Investing is turned off.');
    const p = this.accounts()[id];
    if (!p || p.owner !== person || !(p.units > 0)) throw new MarketError('NO_POSITION', 'nothing to sell');
    const minHold = durationMs(inv.min_hold, null) ?? inv.min_hold_ms;
    if (minHold && this.#now() - Date.parse(p.lastBuyAt) < minHold) throw new MarketError('HOLD_PERIOD', `You can sell after ${new Date(Date.parse(p.lastBuyAt) + minHold).toISOString().slice(0, 10)}.`);
    const reading = this.priceOf(p.asset, { requireOpen: inv.require_fresh_quote });
    const u = sellUnits == null ? p.units : Math.min(sellUnits, p.units);
    const plan = sellPlan(p, u, reading.value, this.#prec(p.currency));
    const acct = positionId(p.id, p.currency);
    const tr = this.#ledger.tranches(acct);
    // Release the cost (by tranche, pro rata) and settle gain/loss against house:interest.
    const wallet = walletId(person, p.currency);
    const prec = this.#prec(p.currency);
    const lines = movementLines({ from: acct, to: wallet, amount: plan.costReleased, trancheBalances: tr, order: Object.keys(tr), precision: prec });
    if (plan.gain > 0) {
      const fund = inv.gains_funding === 'mint' ? houseId('mint', p.currency) : houseId('interest', p.currency);
      lines.push({ account: fund, delta: -plan.gain }, { account: wallet, delta: plan.gain, tranche: 'returns' });
    } else if (plan.gain < 0) {
      // The loss comes out of what was just released, tranche by tranche, so
      // no tranche goes negative.
      const released = {};
      for (const l of lines) if (l.account === wallet && l.delta > 0) released[l.tranche] = (released[l.tranche] || 0) + l.delta;
      for (const part of allocateDebit(released, -plan.gain, { order: ['returns', 'gift', 'purchased', 'migrated', 'earned'], precision: prec })) {
        lines.push({ account: wallet, delta: -part.amount, tranche: part.tranche });
      }
      lines.push({ account: houseId('interest', p.currency), delta: -plan.gain });
    }
    const sold = await this.#ledger.post({ type: 'trade', ref: `sell:${person}:${intentId}`, authorizedBy, reading, links: { position: p.id, asset: p.asset, side: 'sell', units: u, price: reading.value, gain: plan.gain }, lines: mergeLines(lines) });
    if (sold.duplicate || sold.dryRun) return { proceeds: plan.proceeds, gain: plan.gain, unitsLeft: p.units, duplicate: !!sold.duplicate };
    await this.#store().updateState(ACCOUNTS, (s) => ({ ...s, [p.id]: { ...p, units: plan.unitsLeft, costBasis: plan.costLeft } }));
    this.#events?.publish?.('economy.trade.filled', { person, asset: p.asset, side: 'sell', units: u, price: reading.value, proceeds: plan.proceeds, gain: plan.gain });
    return { proceeds: plan.proceeds, gain: plan.gain, unitsLeft: plan.unitsLeft };
  }
}

/** Merge lines on the same account+tranche (a loss offsets the released cost). */
function mergeLines(lines) {
  const m = new Map();
  for (const l of lines) {
    const k = `${l.account}|${l.tranche ?? ''}`;
    const cur = m.get(k);
    if (cur) cur.delta = Math.round((cur.delta + l.delta) * 1e6) / 1e6; else m.set(k, { ...l });
  }
  return [...m.values()].filter((l) => l.delta !== 0);
}
