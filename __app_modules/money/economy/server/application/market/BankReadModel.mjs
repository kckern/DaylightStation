/**
 * The bank read model (spec §12): one read per child for every surface —
 * balances, what can be bought now and why not, time left, open games,
 * pools, savings, investments, printed instruments, history in plain words.
 * Display rule: whole coins for a child (gold floors), exact figures in `exact`.
 */
import { walletId, parseAccountId } from '../../domain/market/journal.mjs';
import { displayWhole } from '../../domain/market/amounts.mjs';

const TYPE_WORDS = {
  payout: 'Earned', prize: 'Prize', conversion: 'Week close', 'gem-settlement': 'Gems turned in',
  purchase: 'Bought', refund: 'Refund', transfer: 'Gift', 'transfer-release': 'Gift', contribution: 'Put into a pool',
  'pool-refund': 'Pool refund', 'deposit-open': 'Saved', interest: 'Interest', 'deposit-mature': 'Savings came back',
  'deposit-break': 'Savings opened early', trade: 'Investment', 'cash-in': 'Bought coins', 'cash-out-hold': 'Cash certificate',
  'cash-out-void': 'Certificate cancelled', adjust: 'Correction', reversal: 'Undone', settle: 'Used',
};

// Old ledger actions a migrated entry still carries (`meta.legacy.action`).
const LEGACY_WORDS = { 'week-close': 'Silver turned into gold' };
const sentenceCase = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);
/** An id as words, for a rule the ruleset no longer labels: "worksheet-done" → "Worksheet done". */
const idWords = (id) => sentenceCase(String(id).replace(/[-_]+/g, ' ').trim());

/**
 * What a ledger entry was for, in words a child reads. A payout is named by
 * its earn rule's label (`ruleLabels`: rule id → label), else its id in
 * words; a child never sees `payout:` or a dashed id.
 */
export function whatFor(t, person, names = {}, offers = {}, ruleLabels = {}) {
  const action = t.meta?.legacy?.action;
  let what = TYPE_WORDS[t.type] || idWords(t.type);
  if (typeof action === 'string' && action) {
    if (action.startsWith('payout:')) {
      const rule = action.slice('payout:'.length);
      what = ruleLabels?.[rule] || idWords(rule);
    } else what = LEGACY_WORDS[action] || idWords(action);
  }
  if (t.type === 'transfer') what = t.links?.from === person ? `Gift to ${names[t.links.to] || t.links.to}` : `Gift from ${names[t.links?.from] || t.links?.from}`;
  if (t.type === 'purchase' && t.links?.offer) what = `Bought ${offers[t.links.offer]?.label || offers[t.links.offer]?.blurb || t.links.offer}`;
  if (t.note) what += ` · ${t.note}`;
  return what;
}

/** Whether the household has paused spending (every action but cash-in is refused). */
export const spendingPaused = (switches) => !!switches?.spending_paused;

export function historySentence(t, person, currencies, names = {}, offers = {}, ruleLabels = {}) {
  const prefix = `acct:${person}:wallet:`;
  const parts = [];
  const net = {};
  for (const l of t.lines) if (l.account.startsWith(prefix)) { const c = parseAccountId(l.account).currency; net[c] = (net[c] || 0) + l.delta; }
  for (const [c, d] of Object.entries(net)) {
    if (Math.abs(d) < 1e-9) continue;
    const name = currencies[c]?.display?.name?.toLowerCase() || c;
    const whole = displayWhole(Math.abs(d));
    parts.push(`${d > 0 ? '+' : '−'}${whole === 0 ? '<1' : whole} ${name}`);
  }
  if (!parts.length) return null;
  const what = whatFor(t, person, names, offers, ruleLabels);
  // `what` on its own so a screen can lay amount and reason out as columns.
  return { id: t.id, at: t.at, text: `${parts.join(', ')} · ${what}`, what, type: t.type, amounts: net };
}

/**
 * A child's week in plain words (spec §8.3): what came in and went out of
 * their wallets since `sinceMs`, by kind. Pure over the journal.
 */
export function weeklyStatement(txns, person, currencies, sinceMs, untilMs = Infinity) {
  const prefix = `acct:${person}:wallet:`;
  const rows = { earned: {}, spent: {}, given: {}, received: {}, saved: {}, interest: {}, gains: {}, cashed: {}, other: {} };
  const add = (k, c, v) => { rows[k][c] = Math.round(((rows[k][c] || 0) + v) * 1e6) / 1e6; };
  for (const t of txns) {
    const at = Date.parse(t.at);
    if (at < sinceMs || at >= untilMs) continue;
    const net = {};
    for (const l of t.lines) if (l.account.startsWith(prefix)) { const c = l.account.slice(prefix.length); net[c] = (net[c] || 0) + l.delta; }
    for (const [c, d] of Object.entries(net)) {
      if (Math.abs(d) < 1e-9) continue;
      const kind = (() => {
        if (['payout', 'prize', 'gem-settlement'].includes(t.type)) return 'earned';
        if (t.type === 'purchase' || t.type === 'pool-spend') return 'spent';
        if (t.type === 'transfer' || t.type === 'transfer-hold' || t.type === 'transfer-release') return d < 0 ? 'given' : 'received';
        if (t.type === 'deposit-open' || t.type === 'contribution') return 'saved';
        if (t.type === 'interest') return 'interest';
        if (t.type === 'trade' && t.links?.side === 'sell') return 'gains';
        if (t.type === 'cash-out-hold') return 'cashed';
        return 'other';
      })();
      if (kind === 'gains') add('gains', c, t.links?.gain ?? 0);
      else add(kind, c, Math.abs(d));
    }
  }
  const words = { earned: 'Earned', spent: 'Spent', given: 'Gave away', received: 'Got as gifts', saved: 'Put away', interest: 'Interest', gains: 'Investments', cashed: 'Cashed out' };
  const fmt = (m) => Object.entries(m).filter(([, v]) => Math.abs(v) >= 1e-9).map(([c, v]) => {
    const whole = v < 0 ? Math.ceil(v - 1e-9) : Math.floor(v + 1e-9);
    const name = currencies[c]?.display?.name?.toLowerCase() || c;
    return `${whole === 0 ? (v < 0 ? '−<1' : '<1') : (whole < 0 ? `−${-whole}` : whole)} ${name}`;
  }).join(', ');
  const lines = Object.entries(words).map(([k, w]) => (fmt(rows[k]) ? `${w}: ${fmt(rows[k])}` : null)).filter(Boolean);
  return { since: new Date(sinceMs).toISOString(), rows, lines };
}

export class BankReadModel {
  #ledger; #market; #money; #savings; #intents; #people;

  #calendar; #ruleLabels;

  /**
   * @param {object} deps
   * @param {(() => Promise<object>|object)|null} [deps.ruleLabels] earn rule id → label, for history wording.
   *   Optional: without it a payout reads as its rule id in words.
   */
  constructor({ ledger, market, money, savings, intents, people, calendar = null, ruleLabels = null }) {
    this.#ledger = ledger; this.#market = market; this.#money = money; this.#savings = savings; this.#intents = intents; this.#people = people; this.#calendar = calendar;
    this.#ruleLabels = ruleLabels;
  }

  async #labels() {
    if (!this.#ruleLabels) return {};
    try { return (await this.#ruleLabels()) || {}; } catch { return {}; }
  }

  /** Who has a bank here: the household's children by name, never a parent. */
  people() {
    return (this.#people.list?.() || [])
      .filter((id) => !this.#people.isParent?.(id))
      .map((id) => ({ id, name: this.#people.profile(id)?.name || id }));
  }

  async forPerson(person, { historyLimit = 40 } = {}) {
    const r = this.#ledger.config();
    const cfg = r.config;
    const balances = {}; const exact = {}; const tranches = {};
    for (const [c, cur] of Object.entries(cfg.currencies)) {
      const id = walletId(person, c);
      exact[c] = this.#ledger.balance(id);
      balances[c] = displayWhole(exact[c]);
      tranches[c] = this.#ledger.tranches(id);
      if (cur.cash_out) tranches[c]._cashable = Object.entries(tranches[c]).filter(([t]) => (cur.cash_out.tranches || []).includes(t)).reduce((s, [, v]) => s + v, 0);
    }
    const products = {};
    for (const [pid, p] of Object.entries(cfg.products)) if (p.kind === 'metered' || p.kind === 'unit') products[pid] = { kind: p.kind, label: p.label || pid, available: this.#market.available(person, pid) };
    const names = {};
    for (const id of this.#people.list?.() || []) names[id] = this.#people.profile(id)?.name || id;
    const ruleLabels = await this.#labels();
    const history = this.#ledger.transactions()
      .filter((t) => t.lines.some((l) => l.account.startsWith(`acct:${person}:wallet:`)))
      .slice(-historyLimit).reverse()
      .map((t) => historySentence(t, person, cfg.currencies, names, cfg.offers, ruleLabels)).filter(Boolean);
    return {
      person,
      name: names[person] || this.#people.profile(person)?.name || person,
      mode: cfg.mode,
      configValid: r.valid,
      // The household switch that refuses every spend (policyEngine `_spending_paused`):
      // the bank says it once on Home instead of letting a child fill in a form first.
      paused: spendingPaused(this.#ledger.store.readState('switches')),
      currencies: Object.fromEntries(Object.entries(cfg.currencies).map(([k, v]) => [k, { name: v.display?.name || k, icon: v.display?.icon || null }])),
      balances, exact, tranches,
      products,
      catalogue: r.valid && cfg.mode !== 'off' ? await this.#market.catalogue(person) : [],
      grants: this.#market.openGrants({ person }).map((g) => this.#market.grantStatus(g)),
      // Every game running in the house, for "join" and "pay for their time".
      openGames: this.#market.openGrants().filter((g) => !g.unlimited).map((g) => {
        const st = this.#market.grantStatus(g);
        return {
          id: g.id, device: g.device, host: g.host, hostName: names[g.host] || g.host,
          participants: st.participants.map((p) => ({ person: p.person, name: names[p.person] || p.person, remainingMs: p.remainingMs })),
          coverAsked: g.coverAsked || null,
        };
      }),
      pools: this.#money.poolsFor(person).filter((p) => p.state === 'open').map((p) => ({ ...p, balance: this.#ledger.balance(`pool:${p.id}:${p.currency}`) })),
      deposits: this.#savings.accountsFor(person).filter((a) => a.kind === 'deposit' && a.state === 'open').map((a) => ({ ...a, balance: this.#ledger.balance(`deposit:${a.id}:${a.currency}`) })),
      depositOffers: Object.entries(cfg.deposit_offers || {}).map(([id, d]) => ({ id, label: d.label || id, currency: d.currency, term: d.term, min: d.amount?.min ?? null, max: d.amount?.max ?? null })),
      positions: cfg.investing.enabled ? this.#savings.positionsFor(person) : [],
      assets: cfg.investing.enabled ? Object.entries(cfg.assets || {}).map(([id, a]) => {
        let price = null; let stale = false;
        try { price = this.#savings.priceOf(id).value; } catch { stale = true; }
        return { id, name: a.name || id, blurb: a.blurb || null, group: a.group || null, currency: a.currency, price, stale };
      }) : [],
      instruments: Object.values(this.#money.instruments()).filter((i) => i.owner === person && ['issued', 'pending-print'].includes(i.state)),
      features: { transfers: !!cfg.transfers.enabled, transferCurrencies: cfg.transfers.enabled ? (cfg.transfers.currencies || []) : [], pools: !!cfg.pools.enabled, cashOut: !!cfg.cash_out.enabled, cashIn: !!cfg.cash_in.enabled, investing: !!cfg.investing.enabled, savings: Object.keys(cfg.deposit_offers || {}).length > 0 },
      approvalsWaiting: this.#money.approvals('pending').filter((a) => a.from === person || a.person === person),
      openIntents: this.#intents.open().filter((i) => i.owner === person),
      history,
      statement: this.statement(person),
    };
  }

  /** A statement from a given start. */
  statementFor(person, sinceMs, untilMs = Infinity) {
    return weeklyStatement(this.#ledger.transactions(), person, this.#ledger.config().config.currencies, sinceMs, untilMs);
  }

  /** This week's statement (since the last week close). */
  statement(person) {
    const now = this.#ledger.now();
    const since = this.#calendar?.weekCloseMs ? this.#calendar.weekCloseMs(now) - 7 * 86400000 : now - 7 * 86400000;
    return weeklyStatement(this.#ledger.transactions(), person, this.#ledger.config().config.currencies, since);
  }

  /** Parent overview (spec §12 parent view). */
  async parentOverview() {
    const r = this.#ledger.config();
    const cfg = r.config;
    const people = (this.#people.list?.() || []).filter((p) => !this.#people.isParent(p));
    const kids = [];
    for (const p of people) {
      const exact = {};
      for (const c of Object.keys(cfg.currencies)) exact[c] = this.#ledger.balance(walletId(p, c));
      if (Object.values(exact).every((v) => v === 0) && !this.#market.entitlements(p).length) continue;
      kids.push({ person: p, name: this.#people.profile(p)?.name || p, exact });
    }
    const promised = {};
    for (const c of Object.keys(cfg.currencies)) promised[c] = this.#savings.promisedInterest(c);
    return {
      mode: cfg.mode, valid: r.valid, errors: r.errors, defaultsUsed: r.defaultsUsed,
      kids,
      // Every child in the household, with or without coins yet: who a grown-up
      // can record cash for or give time to.
      roster: people.map((p) => ({ person: p, name: this.#people.profile(p)?.name || p })),
      approvals: this.#money.approvals('pending'),
      reserveUsd: this.#money.reserveUsd(),
      openCertificates: Object.values(this.#money.instruments()).filter((i) => i.kind === 'certificate' && i.state === 'issued'),
      promisedInterest: promised,
      openGrants: this.#market.openGrants().map((g) => this.#market.grantStatus(g)),
      switches: this.#ledger.store.readState('switches'),
      recent: this.#ledger.transactions().slice(-50).reverse(),
    };
  }
}
