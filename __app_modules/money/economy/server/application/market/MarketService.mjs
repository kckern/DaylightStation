/**
 * MarketService: quotes, purchases, entitlements and metered grants
 * (spec §6, §7). Consumers (the arcade, the piano kiosk) never see currency:
 * they open a grant, report observed play, and close it.
 *
 * Ports:
 *   ledger     MarketLedger
 *   facts      { gather(person, request) → facts }        (policy facts: gates, calendar, usage…)
 *   calendar   { at(nowMs) → { weekday, minutes, dayType }, weekCloseMs(nowMs), studyDayEndMs(nowMs) }
 *   quotes     IMarketQuotes (application/ports): snapshot() → { [sourceId]: { value, at, open } }
 *   events     { publish(topic, payload) }
 *   logger
 */
import { walletId, escrowId, houseId, movementLines, eligibleBalance, splitByShares } from '../../domain/market/journal.mjs';
import { quoteOffer, quoteAll, entitlementExpiry } from '../../domain/market/offers.mjs';
import { evaluatePolicies, refusalMessage } from '../../domain/market/policyEngine.mjs';
import {
  planDraw, applyDraw, remainingUnits, expiredEntitlements, minutesToSettle, advancePlay, remainingMs,
  dueWarning, billingPlan, coopFactor, onExhausted,
} from '../../domain/market/entitlements.mjs';
import { MarketError } from './MarketLedger.mjs';

const ENT = 'entitlements';
const GRANTS = 'grants';

export class MarketService {
  #ledger; #facts; #calendar; #quotes; #events; #logger; #newId;

  constructor({ ledger, facts, calendar, quotes = null, events = null, logger = null, newId = null }) {
    this.#ledger = ledger; this.#facts = facts; this.#calendar = calendar; this.#quotes = quotes;
    this.#events = events; this.#logger = logger;
    this.#newId = newId || ((p) => `${p}_${Math.random().toString(36).slice(2, 10)}`);
  }

  get ledger() { return this.#ledger; }
  #cfg() { return this.#ledger.config().config; }
  #now() { return this.#ledger.now(); }
  #store() { return this.#ledger.store; }

  priceContext(nowMs = this.#now(), facts = {}) {
    const cfg = this.#cfg();
    return { sources: cfg.price_sources, now: nowMs, calendar: this.#calendar.at(nowMs), facts: facts.priceFacts || {}, quotes: this.#quotes?.snapshot?.() || {} };
  }

  /** Spendable balance for a person in a currency (all tranches). */
  spendable(person, currency) {
    return eligibleBalance(this.#ledger.tranches(walletId(person, currency)), { precision: this.#cfg().currencies[currency]?.precision ?? 0 });
  }

  /* ------------------------------------------------------------ catalogue */

  /**
   * What this person can buy now, and why not (spec §10.1 "what can I buy").
   * → [{ offer, product, kind, label, units, quotes: [{currency, amount}], outcome, message, affordable: {cur: bool} }]
   */
  async catalogue(person) {
    const cfg = this.#cfg();
    const nowMs = this.#now();
    const out = [];
    for (const [offerId, offer] of Object.entries(cfg.offers || {})) {
      if (offer.hidden) continue;
      const request = this.#request(person, offerId, 'purchase');
      const facts = await this.#facts.gather(person, request);
      const { quotes, errors } = quoteAll({ offerId, config: cfg, ctx: this.priceContext(nowMs, facts), nowMs });
      const pol = evaluatePolicies(request, facts, cfg);
      out.push({
        offer: offerId,
        product: offer.product,
        kind: cfg.products[offer.product]?.kind,
        label: offer.label || cfg.products[offer.product]?.label || offerId,
        blurb: offer.blurb || null,
        units: request.units,
        quotes: quotes.map((q) => ({ currency: q.currency, amount: q.amount })),
        unavailable: errors,
        outcome: pol.outcome,
        message: pol.outcome === 'allow' ? null : refusalMessage(pol),
        affordable: Object.fromEntries(quotes.map((q) => [q.currency, this.spendable(person, q.currency) >= q.amount])),
      });
    }
    return out;
  }

  #request(person, offerId, checkPoint, extra = {}) {
    const cfg = this.#cfg();
    const offer = cfg.offers?.[offerId] || {};
    const units = offer.package?.minutes != null ? { minutes: offer.package.minutes } : { uses: offer.package?.uses ?? 1 };
    return { action: 'purchase', checkPoint, person, product: offer.product, offer: offerId, type: 'purchase', units, ...extra };
  }

  /** A quote the bank shows and an intent carries (spec §5 quotes). */
  async quote(person, offerId, currency, { factor = 1 } = {}) {
    const cfg = this.#cfg();
    const nowMs = this.#now();
    const request = this.#request(person, offerId, 'purchase');
    const facts = await this.#facts.gather(person, request);
    const q = quoteOffer({ offerId, currency, config: cfg, ctx: this.priceContext(nowMs, facts), factor, nowMs });
    const pol = evaluatePolicies({ ...request, amount: { [currency]: q.amount } }, facts, cfg);
    return { ...q, outcome: pol.outcome, message: pol.outcome === 'allow' ? null : refusalMessage(pol), trace: pol.trace };
  }

  /* ------------------------------------------------------------ purchase */

  /**
   * Execute a purchase for a confirmed intent. Re-checks policy and balance
   * inside the lock against the intent's quote (never a re-read price).
   * → { entitlement, txn }
   */
  async purchase({ person, quote, intentId, authorizedBy, approved = false }) {
    const cfg = this.#cfg();
    const nowMs = this.#now();
    if (quote.expiresAt && Date.parse(quote.expiresAt) <= nowMs) throw new MarketError('QUOTE_EXPIRED', 'that price has expired; check it again');
    const product = cfg.products[quote.product];
    if (!product) throw new MarketError('NOT_SOLD', `unknown product ${quote.product}`);
    const request = { ...this.#request(person, quote.offer, 'purchase'), amount: { [quote.currency]: quote.amount } };
    const facts = await this.#facts.gather(person, request);
    const pol = evaluatePolicies(request, facts, cfg);
    if (pol.outcome === 'refuse' || pol.outcome === 'quote-only') throw new MarketError('POLICY_REFUSED', refusalMessage(pol), { reasons: pol.reasons });
    if (pol.outcome === 'parent-approval' && !approved) throw new MarketError('NEEDS_APPROVAL', refusalMessage(pol), { reasons: pol.reasons });

    const entId = this.#newId('ent');
    const wallet = walletId(person, quote.currency);
    const precision = cfg.currencies[quote.currency].precision;
    const rule = product.entitlement?.expires ?? cfg.entitlement.expires;
    const expiresAt = entitlementExpiry(rule, { nowMs, weekCloseMs: this.#calendar.weekCloseMs?.(nowMs), studyDayEndMs: this.#calendar.studyDayEndMs?.(nowMs) });
    let lines;
    const { txns, duplicate } = await this.#ledger.post({
      type: 'purchase',
      ref: `purchase:${person}:${quote.offer}:${intentId}`,
      authorizedBy,
      reading: quote.reading,
      links: { entitlement: entId, offer: quote.offer, product: quote.product, intent: intentId },
      get lines() { return lines; },
    }, {
      check: (ledger) => {
        const tr = ledger.tranches(wallet);
        const have = eligibleBalance(tr, { precision });
        if (have < quote.amount) throw new MarketError('UNAFFORDABLE', 'not enough coins', { shortfall: Math.round((quote.amount - have) * 1e6) / 1e6, currency: quote.currency });
        lines = movementLines({ from: wallet, to: escrowId(entId, quote.currency), amount: quote.amount, trancheBalances: tr, order: cfg.tranches.spend_order, precision });
      },
    });
    const txn = txns[0];
    if (duplicate) {
      const existing = this.#store().readState(ENT)[txn.links?.entitlement];
      return { entitlement: existing, txn, duplicate: true };
    }
    const units = quote.units;
    const entitlement = {
      id: entId, owner: person, product: quote.product, offer: quote.offer, kind: product.kind,
      purchaseTxn: txn.id, units, remaining: units, escrowLeft: quote.amount,
      price: { currency: quote.currency, amount: quote.amount },
      state: 'active', createdAt: txn.at, expiresAt, refundUnused: product.entitlement?.refund_unused ?? cfg.entitlement.refund_unused,
      // Where the coins came from, so a refund returns them as the same kind.
      tranches: Object.fromEntries(txn.lines.filter((l) => l.account === wallet && l.tranche).map((l) => [l.tranche, -l.delta])),
    };
    if (!this.#ledger.dryRun) await this.#store().updateState(ENT, (s) => ({ ...s, [entId]: entitlement }));
    this.#logger?.info?.('economy.purchase', { person, offer: quote.offer, currency: quote.currency, amount: quote.amount, entitlement: entId });
    this.#events?.publish?.('economy.entitlement.created', { person, entitlement: entId, product: quote.product, units });
    return { entitlement, txn };
  }

  entitlements(person = null) {
    const all = Object.values(this.#store().readState(ENT));
    return person ? all.filter((e) => e.owner === person) : all;
  }

  /** Minutes (or uses) a person has left of a product right now. */
  available(person, product) {
    return remainingUnits(this.entitlements(person), { owner: person, product, nowMs: this.#now() });
  }

  /* ------------------------------------------------------------ settlement */

  /** Settle `units` of a person's product from entitlements to house:sales. */
  async #settle(person, product, units, ref, authorizedBy) {
    if (units <= 0) return { settled: 0, short: 0 };
    const cfg = this.#cfg();
    return this.#store().withLock(async () => {
      const nowMs = this.#now();
      if (this.#ledger.findByRef(ref)) return { settled: 0, short: 0, duplicate: true };
      const ents = this.entitlements(person);
      const { draws, short } = planDraw(ents, { owner: person, product, nowMs, units, precisionOf: (c) => cfg.currencies[c]?.precision ?? 0 });
      if (!draws.length) return { settled: 0, short };
      const lines = [];
      for (const d of draws) {
        if (d.amount > 0) {
          lines.push({ account: escrowId(d.entitlementId, d.currency), delta: -d.amount });
          lines.push({ account: houseId('sales', d.currency), delta: d.amount });
        }
      }
      if (lines.length) {
        const r = await this.#ledger.post({ type: 'settle', ref, authorizedBy, lines, links: { product, draws: draws.map((d) => ({ entitlement: d.entitlementId, units: d.units })) } });
        if (r.duplicate) return { settled: 0, short: 0, duplicate: true };
      }
      if (!this.#ledger.dryRun) {
        await this.#store().updateState(ENT, (st) => {
          for (const d of draws) if (st[d.entitlementId]) st[d.entitlementId] = applyDraw(st[d.entitlementId], d);
          return st;
        });
      }
      return { settled: draws.reduce((a, d) => a + d.units, 0), short };
    });
  }

  /* ------------------------------------------------------------ grants */

  grants() { return this.#store().readState(GRANTS); }
  grant(id) { return this.grants()[id] || null; }
  openGrants({ person = null, product = null } = {}) {
    return Object.values(this.grants()).filter((g) => g.state === 'open'
      && (!product || g.product === product)
      && (!person || g.participants.some((p) => p.person === person)));
  }

  /**
   * Open a grant (spec §6.4). participants: [person…] each already confirmed
   * (the host first). Checks start-time policy for every participant, one open
   * grant per person per product, and caps.
   * → { grant, ceilingMs }
   */
  async openGrant({ product, device, consumer, participants, ceiling = null, unlimited = false, openedBy = null, sessionRef = null, meter = 'observed' }) {
    const cfg = this.#cfg();
    const p = cfg.products[product];
    if (!p) throw new MarketError('NOT_SOLD', `unknown product ${product}`);
    if (p.consumers && consumer && !p.consumers.includes(consumer)) throw new MarketError('NOT_A_CONSUMER', `${consumer} may not draw ${product}`);
    const host = participants[0];
    const nowMs = this.#now();
    return this.#store().withLock(async () => {
      const onePer = p.entitlement?.one_open_grant_per_person ?? cfg.entitlement.one_open_grant_per_person;
      if (onePer) {
        for (const who of participants) {
          const open = this.openGrants({ person: who, product });
          if (open.length) throw new MarketError('GRANT_OPEN', `${who} already has ${product} running on ${open[0].device}`, { grant: open[0].id, person: who });
        }
      }
      if (!unlimited) {
        for (const who of participants) {
          const request = { action: 'start', checkPoint: 'start', person: who, product, type: 'start', device, units: { minutes: 0 } };
          const facts = await this.#facts.gather(who, request);
          const pol = evaluatePolicies(request, facts, cfg);
          if (pol.outcome === 'refuse' || pol.outcome === 'parent-approval') throw new MarketError(pol.outcome === 'refuse' ? 'POLICY_REFUSED' : 'NEEDS_APPROVAL', refusalMessage(pol), { person: who, reasons: pol.reasons });
          if (this.available(who, product) <= 0) throw new MarketError('NO_TIME', `${who} has no ${product} left`, { person: who });
        }
      }
      const id = this.#newId('grant');
      const grant = {
        id, product, device, consumer, host, unlimited: !!unlimited, openedBy, sessionRef, meter,
        participants: participants.map((person) => ({ person, playedMs: 0, settledMinutes: 0, joinedAt: new Date(nowMs).toISOString() })),
        covers: {}, warned: [], askedCover: false,
        openedAt: new Date(nowMs).toISOString(), lastObservedAt: new Date(nowMs).toISOString(), state: 'open',
      };
      await this.#store().updateState(GRANTS, (s) => ({ ...s, [id]: grant }));
      const status = this.grantStatus(grant);
      this.#logger?.info?.('economy.grant.opened', { id, product, device, consumer, participants, unlimited: !!unlimited });
      this.#events?.publish?.('economy.grant.opened', { ...status });
      return { grant, ...status };
    });
  }

  /** Add a confirmed participant to an open grant (multiplayer join). */
  async joinGrant(grantId, person) {
    const cfg = this.#cfg();
    return this.#store().withLock(async () => {
      const g = this.grant(grantId);
      if (!g || g.state !== 'open') throw new MarketError('NO_GRANT', 'that game is not running');
      if (g.participants.some((p) => p.person === person)) return { grant: g, ...this.grantStatus(g) };
      if (!g.unlimited) {
        const request = { action: 'join', checkPoint: 'start', person, product: g.product, type: 'join', device: g.device, units: { minutes: 0 } };
        const facts = await this.#facts.gather(person, request);
        const pol = evaluatePolicies(request, facts, cfg);
        if (pol.outcome === 'refuse') throw new MarketError('POLICY_REFUSED', refusalMessage(pol), { person });
        if (this.available(person, g.product) <= 0 && !g.covers[person]) throw new MarketError('NO_TIME', `${person} has no time left`, { person });
      }
      // The meter reports one cumulative figure for the whole sitting: a player
      // who joins now starts counting from the sitting's play so far.
      const sittingMs = Math.max(0, ...g.participants.map((p) => (p.playedMs || 0) + (p.offsetMs || 0)));
      g.participants.push({ person, playedMs: 0, settledMinutes: 0, offsetMs: sittingMs, joinedAt: new Date(this.#now()).toISOString() });
      await this.#store().updateState(GRANTS, (s) => ({ ...s, [g.id]: g }));
      this.#events?.publish?.('economy.grant.joined', { id: g.id, person });
      return { grant: g, ...this.grantStatus(g) };
    });
  }

  /** A host agrees to cover a guest's minutes (a transfer is recorded per settlement). */
  async coverGuest(grantId, { host, guest }) {
    return this.#store().updateState(GRANTS, (s) => {
      const g = s[grantId];
      if (!g || g.state !== 'open') throw new MarketError('NO_GRANT', 'that game is not running');
      if (!g.participants.some((p) => p.person === host)) throw new MarketError('NOT_A_MEMBER', 'Only a player in this game can pay for another.');
      if (!g.participants.some((p) => p.person === guest)) throw new MarketError('NOT_A_MEMBER', 'That player is not in this game.');
      g.covers[guest] = host;
      return s;
    });
  }

  /** Remaining ms per participant and the session's ceiling (min over billed people). */
  grantStatus(g) {
    const cfg = this.#cfg();
    if (g.unlimited) return { id: g.id, state: g.state, product: g.product, device: g.device, unlimited: true, remainingMs: null, participants: g.participants.map((p) => ({ person: p.person, remainingMs: null })) };
    const plan = this.#payersFor(g);
    const people = g.participants.map((p) => {
      const payer = plan[p.person] || p.person;
      const avail = this.available(payer, g.product);
      return { person: p.person, payer, remainingMs: remainingMs({ availableMinutes: avail, playedMs: p.playedMs, settledMinutes: p.settledMinutes }) };
    });
    const billed = people.filter((p) => !(g.unbilled || []).includes(p.person));
    const ms = billed.length ? Math.min(...billed.map((p) => p.remainingMs)) : null;
    return { id: g.id, state: g.state, product: g.product, device: g.device, meter: g.meter || 'observed', unlimited: false, remainingMs: ms, participants: people, warnings: cfg.metered.warnings };
  }

  #payersFor(g) {
    const cfg = this.#cfg();
    const billing = cfg.multiplayer.billing;
    const out = {};
    for (const p of g.participants) out[p.person] = billing === 'host-pays-all' ? g.host : (g.covers?.[p.person] || p.person);
    return out;
  }

  /**
   * Report observed play (spec §6.4). observed: { person?: ms } or a single
   * observedPlayingMs applied to every participant (the meter cannot tell
   * players apart). Settles whole steps, emits warnings, and returns the
   * action for the consumer: continue | warn | ask-cover | stop.
   */
  async reportUsage(grantId, { observedPlayingMs = null, deltaMs = 0, status = 'playing', at = null }) {
    const cfg = this.#cfg();
    const nowMs = at ?? this.#now();
    return this.#store().withLock(async () => {
      const g = this.grant(grantId);
      if (!g) throw new MarketError('NO_GRANT', `no grant ${grantId}`);
      if (g.state !== 'open') return { action: 'closed', ...this.grantStatus(g) };
      const gap = nowMs - Date.parse(g.lastObservedAt);
      g.participants = g.participants.map((p) => advancePlay(p, { observedPlayingMs: observedPlayingMs == null ? null : Math.max(0, observedPlayingMs - (p.offsetMs || 0)), deltaMs: deltaMs || gap, status, blindGraceMs: cfg.metered.blind_grace_ms }));
      g.lastObservedAt = new Date(nowMs).toISOString();
      if (!g.unlimited) await this.#settleGrant(g, { final: false });
      await this.#store().updateState(GRANTS, (s) => ({ ...s, [g.id]: g }));
      if (g.unlimited) return { action: 'continue', ...this.grantStatus(g) };
      return this.#decide(g, nowMs);
    });
  }

  async #settleGrant(g, { final }) {
    const cfg = this.#cfg();
    const payers = this.#payersFor(g);
    const factor = coopFactor(cfg.multiplayer.coop_rate, g.participants.length);
    const split = cfg.multiplayer.billing === 'split';
    // Billing runs on totals: a participant owes round(played minutes x co-op
    // factor) in all, and each settlement bills only what is still owed, so a
    // 0.75 factor really bills three minutes in four.
    const owed = [];
    for (const p of g.participants) {
      if ((g.unbilled || []).includes(p.person)) continue;
      const due = minutesToSettle({ playedMs: p.playedMs, settledMinutes: p.settledMinutes, stepMs: cfg.metered.settle_step_ms, final });
      if (due <= 0) continue;
      const billTotal = Math.round((p.settledMinutes + due) * factor);
      owed.push({ p, due, bill: Math.max(0, billTotal - (p.billedMinutes || 0)) });
    }
    if (split && owed.length) {
      // Split: the sitting's minutes are shared equally by everyone playing.
      const total = owed.reduce((a, o) => a + o.bill, 0);
      const people = g.participants.filter((p) => !(g.unbilled || []).includes(p.person));
      const base = Math.floor(total / people.length); let extra = total - base * people.length;
      g.splitSeq = (g.splitSeq || 0) + 1;
      for (const p of people) {
        const n = base + (extra > 0 ? 1 : 0); if (extra > 0) extra--;
        if (n > 0) await this.#settle(p.person, g.product, n, `settle:${g.id}:split:${g.splitSeq}:${p.person}`, { kind: 'system', job: 'grant', grant: g.id });
      }
      for (const o of owed) { o.p.settledMinutes += o.due; o.p.billedMinutes = (o.p.billedMinutes || 0) + o.bill; }
      return;
    }
    for (const o of owed) {
      const { p } = o;
      if (o.bill > 0) {
        p.settleSeq = (p.settleSeq || 0) + 1;
        const ref = `settle:${g.id}:${p.person}:${p.settleSeq}`;
        const { settled } = await this.#settle(payers[p.person], g.product, o.bill, ref, { kind: 'system', job: 'grant', grant: g.id });
        if (settled < o.bill) {
          // Short: credit only the minutes actually paid for.
          p.billedMinutes = (p.billedMinutes || 0) + settled;
          p.settledMinutes += Math.min(o.due, factor === 1 ? settled : Math.floor(settled / factor));
          continue;
        }
        p.billedMinutes = (p.billedMinutes || 0) + o.bill;
      }
      p.settledMinutes += o.due;
    }
  }

  async #decide(g, nowMs) {
    const cfg = this.#cfg();
    const st = this.grantStatus(g);
    const people = st.participants.filter((p) => !(g.unbilled || []).includes(p.person));
    const exhausted = people.filter((p) => p.remainingMs <= 0).map((p) => p.person);
    const { warning, warned } = dueWarning({ rungs: cfg.metered.warnings, warned: g.warned, remaining: st.remainingMs });
    let action = 'continue';
    let say = null;
    if (warning) { g.warned = warned; action = 'warn'; say = warning.say; }
    const low = people.filter((p) => p.remainingMs <= (cfg.metered.warnings[0]?.remaining_ms ?? 0)).map((p) => p.person);
    if (g.participants.length > 1 && low.length && !g.askedCover) {
      const r = onExhausted({ policy: cfg.multiplayer.on_exhausted, exhausted: low, covered: Object.keys(g.covers || {}), askedAtWarning: false });
      if (r.action === 'ask-cover') { g.askedCover = true; action = action === 'warn' ? 'warn' : 'ask-cover'; g.coverAsked = low; }
    }
    if (exhausted.length) {
      const r = onExhausted({ policy: cfg.multiplayer.on_exhausted, exhausted, covered: Object.keys(g.covers || {}), askedAtWarning: g.askedCover, atZero: true });
      if (r.unbilled) g.unbilled = [...new Set([...(g.unbilled || []), ...r.unbilled])];
      if (r.action === 'stop' || g.participants.length === 1) {
        g.stopRequestedAt = new Date(nowMs).toISOString();
        action = 'stop';
        this.#logger?.info?.('economy.grant.exhausted', { id: g.id, exhausted });
        this.#events?.publish?.('economy.grant.exhausted', { id: g.id, device: g.device, exhausted });
      }
    }
    await this.#store().updateState(GRANTS, (s) => ({ ...s, [g.id]: g }));
    const out = { action, say, ...this.grantStatus(g), coverAsked: g.coverAsked || null };
    if (action === 'warn') {
      this.#logger?.info?.('economy.grant.warned', { id: g.id, remainingMs: out.remainingMs, say });
      this.#events?.publish?.('economy.grant.warned', { id: g.id, device: g.device, say, remainingMs: out.remainingMs });
    } else this.#events?.publish?.('economy.grant.progress', { id: g.id, device: g.device, remainingMs: out.remainingMs });
    return out;
  }

  /** Top up an open grant by buying more for a participant (the game keeps running). */
  async extendGrant(grantId, { person, quote, intentId, authorizedBy }) {
    const g0 = this.grant(grantId);
    if (!g0 || g0.state !== 'open') throw new MarketError('NO_GRANT', 'that game is not running');
    const r = await this.purchase({ person, quote, intentId, authorizedBy });
    // Reset the warnings on the STORED grant: a usage report may have settled
    // minutes while the purchase ran, and an old copy must not undo them.
    await this.#store().updateState(GRANTS, (s) => {
      const g = s[grantId];
      if (g) { g.warned = []; g.askedCover = false; delete g.stopRequestedAt; }
      return s;
    });
    const status = this.grantStatus(this.grant(grantId));
    this.#events?.publish?.('economy.grant.extended', { id: grantId, device: g0.device, remainingMs: status.remainingMs });
    return { ...r, ...status };
  }

  /**
   * Close a grant (play stopped). Settles the final part-step. A stop that
   * failed (stopFailed) keeps the grant open: the game is still running.
   */
  async closeGrant(grantId, { reason = 'ended', observedPlayingMs = null, stopFailed = false } = {}) {
    const cfg = this.#cfg();
    return this.#store().withLock(async () => {
      const g = this.grant(grantId);
      if (!g) throw new MarketError('NO_GRANT', `no grant ${grantId}`);
      if (g.state !== 'open') return { grant: g, ...this.grantStatus(g) };
      if (observedPlayingMs != null) g.participants = g.participants.map((p) => advancePlay(p, { observedPlayingMs: Math.max(0, observedPlayingMs - (p.offsetMs || 0)) }));
      if (stopFailed && cfg.metered.stop_failure.keep_open) {
        g.stopFailedAt = new Date(this.#now()).toISOString();
        await this.#store().updateState(GRANTS, (s) => ({ ...s, [g.id]: g }));
        this.#logger?.warn?.('economy.grant.stop-failed', { id: g.id, device: g.device });
        return { grant: g, ...this.grantStatus(g), stillOpen: true };
      }
      if (!g.unlimited) await this.#settleGrant(g, { final: true });
      g.state = 'closed'; g.closedAt = new Date(this.#now()).toISOString(); g.closeReason = reason;
      await this.#store().updateState(GRANTS, (s) => ({ ...s, [g.id]: g }));
      this.#logger?.info?.('economy.grant.closed', { id: g.id, reason, played: g.participants.map((p) => ({ person: p.person, playedMs: p.playedMs, settledMinutes: p.settledMinutes })) });
      this.#events?.publish?.('economy.grant.closed', { id: g.id, device: g.device, reason });
      return { grant: g, ...this.grantStatus(g) };
    });
  }

  /* ------------------------------------------------------------ sweeps */

  /** Expire or refund entitlements past their expiry (spec §6.3). */
  async expireEntitlements() {
    const nowMs = this.#now();
    const due = expiredEntitlements(this.entitlements(), nowMs);
    for (const e of due) {
      await this.#release(e.id, { refund: !!e.refundUnused, authorizedBy: { kind: 'system', job: 'expiry' }, state: e.refundUnused ? 'refunded' : 'expired' });
      this.#events?.publish?.('economy.entitlement.expired', { entitlement: e.id, person: e.owner, refunded: !!e.refundUnused });
    }
    return due.length;
  }

  /**
   * Release what an entitlement still holds in escrow: to the owner (refund,
   * by the tranches it was paid from) or to sales (expiry). Locked, read
   * fresh, one ref per entitlement, so an expiry and a refund never both pay.
   */
  async #release(entId, { refund, authorizedBy, state }) {
    return this.#store().withLock(async () => {
      const e = this.#store().readState(ENT)[entId];
      if (!e || !['active', 'in-use'].includes(e.state)) return { released: 0 };
      const cur = e.price.currency;
      const left = cur ? this.#ledger.balance(escrowId(e.id, cur)) : 0;
      if (left > 0) {
        const prec = this.#cfg().currencies[cur]?.precision ?? 0;
        const lines = [{ account: escrowId(e.id, cur), delta: -left }];
        const toOwner = refund && !String(e.owner).startsWith('pool:');
        if (toOwner) for (const [tranche, v] of Object.entries(splitByShares(left, e.tranches || { earned: 1 }, prec))) lines.push({ account: walletId(e.owner, cur), delta: v, tranche });
        else lines.push({ account: houseId('sales', cur), delta: left });
        await this.#ledger.post({ type: toOwner ? 'refund' : 'settle', ref: `release:${e.id}`, authorizedBy, lines, links: { entitlement: e.id } });
      }
      await this.#store().updateState(ENT, (s) => { if (s[e.id]) s[e.id] = { ...s[e.id], state, escrowLeft: 0 }; return s; });
      return { released: left };
    });
  }

  /** Grants not observed for longer than blind grace × 4 are settled to observed play and closed. */
  async reapOrphanGrants() {
    const cfg = this.#cfg();
    const nowMs = this.#now();
    let n = 0;
    for (const g of this.openGrants()) {
      if (nowMs - Date.parse(g.lastObservedAt) > cfg.metered.blind_grace_ms * 4) {
        await this.closeGrant(g.id, { reason: 'orphaned' }); n++;
      }
    }
    return n;
  }

  /** Escrow each open entitlement should hold (for the integrity check). */
  expectedEscrow() {
    const out = {};
    for (const e of this.entitlements()) {
      if (e.escrowLeft > 0 && ['active', 'in-use'].includes(e.state)) out[escrowId(e.id, e.price.currency)] = e.escrowLeft;
    }
    return out;
  }

  /** Refund a whole unused entitlement (parent action or product rule). */
  async refundEntitlement(entId, { authorizedBy }) {
    const e = this.#store().readState(ENT)[entId];
    if (!e) throw new MarketError('UNKNOWN_ENTITLEMENT', `no entitlement ${entId}`);
    const r = await this.#release(entId, { refund: true, authorizedBy, state: 'refunded' });
    if (!(r.released > 0)) throw new MarketError('NOT_REFUNDABLE', 'nothing left to refund');
    return { refunded: r.released };
  }

  /** Free entitlement granted by a parent (no coins move; recorded as an override). */
  async grantFree({ person, product, units, authorizedBy, note }) {
    this.#ledger.assertWritable(); // time granted while the market is off would sit unused
    const id = this.#newId('ent');
    const e = { id, owner: person, product, offer: null, kind: this.#cfg().products[product]?.kind, units, remaining: units, escrowLeft: 0, price: { currency: null, amount: 0 }, state: 'active', createdAt: new Date(this.#now()).toISOString(), expiresAt: null, free: true, grantedBy: authorizedBy, note };
    await this.#store().updateState(ENT, (s) => ({ ...s, [id]: e }));
    await this.#store().updateState('overrides', (s) => ({ ...s, [id]: { kind: 'free-grant', person, product, units, by: authorizedBy, note, at: e.createdAt } }));
    this.#logger?.info?.('economy.override.free-grant', { person, product, units, by: authorizedBy });
    return e;
  }
}
