/**
 * IntentService: every value-moving child action is an intent confirmed by
 * fingerprint (spec §11). The bank opens an intent; the garage reader's
 * recognized match (identity relay → onMatched) confirms it; the action then
 * runs exactly once, and its result (or error) is stored on the intent and
 * published as economy.intent.confirmed / economy.intent.failed.
 *
 * Actions: purchase, top-up, transfer, contribute, pool-spend-approve, deposit,
 * deposit-break, buy, sell, cash-out, cash-in, join, remote-start, voucher.
 */
import { openIntent, applyScan, nextParty, startCode } from '../../domain/market/intents.mjs';
import { MarketError } from './MarketLedger.mjs';

const INTENTS = 'intents';

export class IntentService {
  #ledger; #market; #money; #savings; #people; #events; #logger; #newId;

  constructor({ ledger, market, money, savings, people, events = null, logger = null, newId = null }) {
    this.#ledger = ledger; this.#market = market; this.#money = money; this.#savings = savings;
    this.#people = people; this.#events = events; this.#logger = logger;
    this.#newId = newId || (() => `intent_${Math.random().toString(36).slice(2, 10)}`);
  }

  #cfg() { return this.#ledger.config().config; }
  #now() { return this.#ledger.now(); }
  #store() { return this.#ledger.store; }

  intents() { return this.#store().readState(INTENTS); }
  get(id) { return this.intents()[id] || null; }
  open() { return Object.values(this.intents()).filter((i) => i.state === 'open' && Date.parse(i.expiresAt) > this.#now()); }

  /**
   * Open an intent. The bank has already shown the price (a quote) and the
   * child has pressed "buy". parties defaults to [owner]; transfers add the
   * receiver; a cash-in is confirmed by the child after a parent recorded it.
   */
  async create({ owner, action, details = {}, quote = null, parties = null, createdByParent = null }) {
    const cfg = this.#cfg();
    // owner '*' (identify only): the next recognized finger claims it.
    if (owner === '*' && action !== 'identify') throw new MarketError('BAD_REQUEST', 'only identify may be for anyone');
    if (owner !== '*' && !this.#people.isKnown(owner)) throw new MarketError('UNKNOWN_PERSON', `unknown person ${owner}`);
    const id = this.#newId();
    let p = parties || [owner];
    if (action === 'transfer') p = [owner, details.to];
    if (action === 'join') p = [details.person || owner];
    const intent = openIntent({ id, owner, action, details, quote, parties: p, nowMs: this.#now(), ttlMs: cfg.identity.intent_ttl_ms });
    if (action === 'remote-start') intent.code = startCode(id);
    if (owner === '*') intent.anyone = true;            // never usable as a parent's proof
    if (createdByParent) intent.createdByParent = createdByParent;
    // One open intent per person: a new one replaces any still waiting.
    await this.#store().updateState(INTENTS, (s) => {
      for (const v of Object.values(s)) if (v.state === 'open' && v.owner === owner && (owner !== '*' || v.details?.device === details.device)) v.state = 'cancelled';
      s[id] = intent;
      return s;
    });
    this.#logger?.info?.('economy.intent.opened', { id, owner, action, parties: p });
    this.#events?.publish?.('economy.intent.opened', { id, owner, action, waitingFor: nextParty(intent) });
    return intent;
  }

  async cancel(id) {
    await this.#store().updateState(INTENTS, (s) => { if (s[id]?.state === 'open') s[id].state = 'cancelled'; return s; });
    return this.get(id);
  }

  /**
   * A recognized fingerprint. Returns true when an open intent was waiting
   * for this person (so the relay counts the scan as legitimate).
   */
  onMatched({ userId, at = null }) {
    const nowMs = at ?? this.#now();
    // A named wait beats an "anyone" wait; newest first within each.
    const byNewest = (a, b) => String(b.createdAt).localeCompare(String(a.createdAt));
    const named = this.open().filter((i) => nextParty(i) === userId).sort(byNewest);
    const anyone = this.#people.isKnown(userId) ? this.open().filter((i) => nextParty(i) === '*').sort(byNewest) : [];
    const waiting = [...named, ...anyone];
    const parentIds = this.#people.parents();
    const candidate = waiting[0] || (parentIds.includes(userId) ? this.open().find((i) => i.allowParent) : null);
    if (!candidate) return false;
    this.scan(candidate.id, { person: userId, nowMs }).catch((e) => this.#logger?.warn?.('economy.intent.scan-failed', { id: candidate.id, error: e.message }));
    return true;
  }

  /**
   * Apply a scan to a specific intent; runs the action when fully confirmed.
   * The read, the transition and the write happen in one locked update, and
   * only the call that moved the intent to `confirmed` runs the action, so two
   * quick scans can never run it twice.
   */
  async scan(id, { person, nowMs = this.#now() }) {
    let outcome = null;
    await this.#store().updateState(INTENTS, (s) => {
      const intent = s[id];
      if (!intent) { outcome = { missing: true }; return s; }
      const r = applyScan(intent, { person, nowMs, parentIds: this.#people.parents(), allowParent: !!intent.allowParent });
      s[id] = r.result === 'confirmed' ? { ...r.intent, state: 'running' } : r.intent;
      outcome = { ...r, intent: s[id] };
      return s;
    });
    if (outcome.missing) throw new MarketError('NO_INTENT', 'nothing waiting');
    const { result, expected, intent: next } = outcome;
    if (result === 'mismatch') {
      this.#events?.publish?.('economy.intent.mismatched', { id, expected, got: person });
      return { result, expected };
    }
    if (result === 'expired') { this.#events?.publish?.('economy.intent.expired', { id }); return { result }; }
    if (result === 'progress') { this.#events?.publish?.('economy.intent.progress', { id, waitingFor: nextParty(next) }); return { result, waitingFor: nextParty(next) }; }
    if (result !== 'confirmed') return { result };
    return this.#execute(next);
  }

  async #execute(intent) {
    const by = intent.confirmations?.at(-1)?.by;
    const authorizedBy = { kind: 'fingerprint', person: by, intent: intent.id, parties: intent.parties };
    const d = intent.details || {};
    let out;
    try {
      switch (intent.action) {
        case 'purchase': {
          out = await this.#market.purchase({ person: intent.owner, quote: intent.quote, intentId: intent.id, authorizedBy });
          if (out.entitlement?.kind === 'voucher' && this.#money && !out.duplicate) out.voucher = (await this.#money.printVoucher({ entitlement: out.entitlement })).voucher;
          break;
        }
        case 'top-up': out = await this.#market.extendGrant(d.grantId, { person: intent.owner, quote: intent.quote, intentId: intent.id, authorizedBy }); break;
        case 'join': out = await this.#market.joinGrant(d.grantId, d.person || intent.owner); break;
        case 'cover': out = await this.#market.coverGuest(d.grantId, { host: intent.owner, guest: d.guest }); break;
        case 'transfer': out = await this.#money.transfer({ from: intent.owner, to: d.to, currency: d.currency, amount: d.amount, note: d.note, intentId: intent.id, authorizedBy }); break;
        case 'pool-create': out = await this.#money.createPool({ creator: intent.owner, ...d }); break;
        case 'pool-join': out = await this.#money.joinPool(d.poolId, intent.owner); break;
        case 'contribute': out = await this.#money.contribute({ poolId: d.poolId, person: intent.owner, amount: d.amount, intentId: intent.id, authorizedBy }); break;
        case 'pool-approve': out = await this.#money.approvePoolSpend(d.poolId, intent.owner); break;
        case 'deposit': out = await this.#savings.openDeposit({ person: intent.owner, offerId: d.offerId, amount: d.amount, intentId: intent.id, authorizedBy }); break;
        case 'deposit-break': out = await this.#savings.breakDeposit({ person: intent.owner, id: d.depositId, authorizedBy }); break;
        case 'deposit-rollover': out = await this.#savings.setRollover(d.depositId, intent.owner, d.rollover); break;
        case 'buy': out = await this.#savings.buy({ person: intent.owner, assetId: d.assetId, amount: d.amount, intentId: intent.id, authorizedBy }); break;
        case 'sell': out = await this.#savings.sell({ person: intent.owner, positionId: d.positionId, units: d.units ?? null, intentId: intent.id, authorizedBy }); break;
        case 'cash-out': out = await this.#money.cashOut({ person: intent.owner, coins: d.coins, intentId: intent.id, authorizedBy }); break;
        case 'cash-in':
          // Real money in is recorded by a parent: only an intent the parent
          // route opened (createdByParent, set server-side) may mint coins.
          if (!intent.createdByParent) throw new MarketError('NOT_PARENT', 'A grown-up records cash.');
          out = await this.#money.cashIn({ person: intent.owner, usd: d.usd, parent: intent.createdByParent, intentId: intent.id, authorizedBy });
          break;
        case 'remote-start': out = { code: intent.code, product: d.product, device: d.device }; break;
        case 'identify': out = { person: intent.owner }; break;
        default: throw new MarketError('UNKNOWN_ACTION', `unknown action ${intent.action}`);
      }
    } catch (e) {
      const error = { code: e.code || 'ERROR', message: e.message, details: e.details || null };
      await this.#store().updateState(INTENTS, (s) => { s[intent.id] = { ...s[intent.id], state: 'failed', error }; return s; });
      this.#logger?.warn?.('economy.intent.failed', { id: intent.id, action: intent.action, owner: intent.owner, code: error.code, message: e.message });
      this.#events?.publish?.('economy.intent.failed', { id: intent.id, owner: intent.owner, action: intent.action, error });
      return { result: 'failed', error };
    }
    const summary = summarize(out);
    await this.#store().updateState(INTENTS, (s) => { s[intent.id] = { ...s[intent.id], state: 'done', result: summary }; return s; });
    this.#logger?.info?.('economy.intent.confirmed', { id: intent.id, action: intent.action, owner: intent.owner });
    this.#events?.publish?.('economy.intent.confirmed', { id: intent.id, owner: intent.owner, action: intent.action, result: summary });
    return { result: 'done', value: summary };
  }

  /** Redeem a remote-start code: the arcade on another device opens the grant. */
  async redeemStartCode({ code, device }) {
    const i = Object.values(this.intents()).find((x) => x.action === 'remote-start' && x.state === 'done' && x.code === code && !x.redeemed && Date.parse(x.expiresAt) + 10 * 60000 > this.#now());
    if (!i) throw new MarketError('BAD_CODE', 'That code does not work.');
    await this.#store().updateState(INTENTS, (s) => { s[i.id].redeemed = { device, at: new Date(this.#now()).toISOString() }; return s; });
    return { person: i.owner, product: i.details?.product };
  }

  /** Drop finished intents older than a day (housekeeping). */
  async prune() {
    const cutoff = this.#now() - 86400000;
    await this.#store().updateState(INTENTS, (s) => {
      for (const [k, v] of Object.entries(s)) if (v.state !== 'open' && Date.parse(v.createdAt) < cutoff) delete s[k];
      for (const v of Object.values(s)) if (v.state === 'open' && Date.parse(v.expiresAt) <= this.#now()) v.state = 'expired';
      return s;
    });
  }
}

/** A storable result (no huge objects). */
function summarize(out) {
  if (!out || typeof out !== 'object') return out ?? null;
  const pick = {};
  for (const k of ['state', 'approval', 'coins', 'currency', 'proceeds', 'gain', 'units', 'price', 'returned', 'penalty', 'code', 'person', 'product', 'device', 'remainingMs', 'balance']) if (out[k] !== undefined) pick[k] = out[k];
  if (out.entitlement) pick.entitlement = { id: out.entitlement.id, product: out.entitlement.product, remaining: out.entitlement.remaining, units: out.entitlement.units, expiresAt: out.entitlement.expiresAt };
  if (out.certificate) pick.certificate = { id: out.certificate.id, state: out.certificate.state, usd: out.certificate.amount?.usd };
  if (out.voucher) pick.voucher = { id: out.voucher.id, state: out.voucher.state };
  if (out.position) pick.position = { id: out.position.id, units: out.position.units };
  if (out.id) pick.id = out.id;
  return pick;
}
