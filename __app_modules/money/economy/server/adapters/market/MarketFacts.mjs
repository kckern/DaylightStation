/**
 * Gathers the facts the policy engine reads (spec §10.1), from the journal,
 * entitlements, the calendar, the state gates and household switches.
 *
 * gates: config `gates: { <name>: { entitlement: <capabilityId> } }`; a name
 * with no mapping is read as a capability id. Any error reads as closed.
 */
import { walletId } from '../../domain/market/journal.mjs';

export class MarketFacts {
  #ledger; #market; #calendar; #gates; #people; #logger; #switches;

  constructor({ ledger, calendar, gates = null, people = null, logger = null, switches = null }) {
    this.#ledger = ledger; this.#calendar = calendar; this.#gates = gates; this.#people = people; this.#logger = logger; this.#switches = switches;
  }

  /** Late-bound: the MarketService is built after the facts port. */
  bindMarket(market) { this.#market = market; }

  #cfg() { return this.#ledger.config().config; }

  async gather(person, request = {}) {
    const nowMs = this.#ledger.now();
    const cfg = this.#cfg();
    const names = new Set();
    for (const p of cfg.policies || []) for (const c of [].concat(p.when || [])) collectGates(c, names);
    const gates = {};
    for (const name of names) gates[name] = await this.#gate(name, person);
    const balances = {};
    for (const cur of Object.keys(cfg.currencies || {})) balances[cur] = this.#ledger.balance(walletId(person, cur));
    const profile = this.#people?.profile?.(person) || {};
    return {
      calendar: this.#calendar.at(nowMs),
      gates,
      person: { id: person, age: profile.age ?? null, groups: profile.groups || [] },
      balances,
      switches: { ...(this.#switches?.() || {}) },
      market: {},
      reserve: {},
      usageFor: (limit, req) => this.usage(person, limit, req || request),
      priceFacts: this.priceFacts(),
    };
  }

  async #gate(name, person) {
    const map = this.#cfg().gates?.[name];
    const capabilityId = map?.entitlement || name;
    try {
      const v = await this.#gates?.isGranted?.({ capabilityId, subjectId: person });
      return v === true;
    } catch (e) {
      this.#logger?.warn?.('economy.facts.gate-failed', { name, person, error: e.message });
      return false;
    }
  }

  /**
   * Usage inside a limit's window for a person (spec §10.1 limits):
   *  minutes — product minutes bought in the window (refunded excluded);
   *  count   — purchases of the offer (or product) in the window;
   *  usd     — cash-out dollars in the window;
   *  <cur>   — coins of that currency spent (purchase) or sent (transfer).
   */
  usage(person, limit, request) {
    const nowMs = this.#ledger.now();
    const since = this.#calendar.windowStart(limit.per || 'week', nowMs);
    const product = limit.product || request.product;
    const offer = limit.offer || null;
    if (limit.minutes != null || limit.count != null) {
      const ents = (this.#market?.entitlements(person) || []).filter((e) => Date.parse(e.createdAt) >= since && e.state !== 'refunded' && !e.free && (!product || e.product === product) && (!offer || e.offer === offer));
      if (limit.minutes != null) return ents.reduce((s, e) => s + (e.units || 0), 0);
      return ents.length;
    }
    let sum = 0;
    for (const t of this.#ledger.transactions()) {
      if (Date.parse(t.at) < since) continue;
      if (limit.usd != null) { if (t.type === 'cash-out-hold' && t.links?.usd && t.lines.some((l) => l.account.startsWith(`acct:${person}:`))) sum += t.links.usd; continue; }
      const cur = Object.keys(limit).find((k) => !['per', 'product', 'offer', 'action', 'direction'].includes(k));
      const types = request.action === 'transfer' ? ['transfer', 'transfer-hold'] : ['purchase'];
      if (!types.includes(t.type)) continue;
      for (const l of t.lines) if (l.account === walletId(person, cur) && l.delta < 0) sum += -l.delta;
    }
    return sum;
  }

  /** Values formula sources may read (e.g. earnings.median_weekly_silver). */
  priceFacts() {
    const txns = this.#ledger.transactions();
    const weekMs = 7 * 86400000;
    const now = this.#ledger.now();
    const weeks = [];
    for (let w = 1; w <= 4; w++) {
      const from = now - w * weekMs; const to = from + weekMs;
      const per = {};
      for (const t of txns) {
        if (!['payout', 'prize'].includes(t.type)) continue;
        const at = Date.parse(t.at); if (at < from || at >= to) continue;
        for (const l of t.lines) if (l.account.startsWith('acct:') && l.account.endsWith(':silver') && l.delta > 0) { const who = l.account.split(':')[1]; per[who] = (per[who] || 0) + l.delta; }
      }
      weeks.push(...Object.values(per));
    }
    weeks.sort((a, b) => a - b);
    const median = weeks.length ? weeks[Math.floor(weeks.length / 2)] : 0;
    return { earnings: { median_weekly_silver: median } };
  }
}

function collectGates(cond, out) {
  if (!cond) return;
  if (cond.gate) out.add(cond.gate);
  for (const c of cond.any || []) collectGates(c, out);
}
