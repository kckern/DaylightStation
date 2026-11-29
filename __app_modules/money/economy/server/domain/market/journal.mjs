/**
 * The household journal: every movement of value is one transaction whose
 * lines sum to zero within each currency (spec §3). Pure: validation, folding
 * and tranche allocation. No I/O.
 */
import { snap, toUnits, fromUnits, sumOn } from './amounts.mjs';

export const ACCOUNT_KINDS = Object.freeze(['wallet', 'pool', 'deposit', 'position', 'escrow', 'house']);
export const TRANCHES = Object.freeze(['earned', 'gift', 'purchased', 'returns', 'migrated']);

export const TXN_TYPES = Object.freeze([
  'payout', 'prize', 'conversion', 'gem-settlement',
  'deposit', 'purchase', 'settle', 'refund',
  'transfer', 'transfer-hold', 'transfer-release',
  'contribution', 'pool-refund', 'pool-spend',
  'deposit-open', 'interest', 'deposit-mature', 'deposit-break',
  'trade', 'cash-in', 'cash-out-hold', 'cash-out-redeem', 'cash-out-void',
  'reserve-fund', 'adjust', 'reversal', 'migration',
]);

export class JournalError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'JournalError';
    this.code = code;
    this.details = details;
  }
}

/* ---------- account ids ---------- */

/** acct:<owner>:<kind>:<currency>[:<name>] for person accounts; house:<name>:<currency>; escrow:<id>:<currency> */
export function walletId(person, currency) { return `acct:${person}:wallet:${currency}`; }
export function houseId(name, currency) { return `house:${name}:${currency}`; }
export function escrowId(id, currency) { return `escrow:${id}:${currency}`; }
export function poolId(id, currency) { return `pool:${id}:${currency}`; }
export function depositId(id, currency) { return `deposit:${id}:${currency}`; }
export function positionId(id, currency) { return `position:${id}:${currency}`; }

export function parseAccountId(id) {
  const parts = String(id || '').split(':');
  if (parts[0] === 'acct' && parts.length >= 4) return { kind: parts[2], owner: parts[1], currency: parts[3], id };
  if (['house', 'escrow', 'pool', 'deposit', 'position'].includes(parts[0]) && parts.length >= 3) {
    return { kind: parts[0], name: parts.slice(1, -1).join(':'), currency: parts[parts.length - 1], id };
  }
  throw new JournalError('BAD_ACCOUNT', `not an account id: ${id}`);
}

/** Accounts that may hold a negative balance without an adjust. */
export const mayGoNegative = (accountId) => parseAccountId(accountId).kind === 'house';

/** Whether an account carries per-tranche balances (person-owned value). */
export const carriesTranches = (accountId) => {
  const k = parseAccountId(accountId).kind;
  return k === 'wallet' || k === 'pool' || k === 'deposit' || k === 'position';
};

/* ---------- transactions ---------- */

/**
 * Build a validated transaction. `currencies` is the resolved currency table
 * ({ [code]: { precision } }). Throws JournalError on any violation.
 */
export function buildTransaction({ id, at, type, ref, lines, authorizedBy, reading = null, links = null, note = null, meta = null }, currencies) {
  if (!TXN_TYPES.includes(type)) throw new JournalError('BAD_TYPE', `unknown transaction type: ${type}`);
  if (!ref || typeof ref !== 'string') throw new JournalError('NO_REF', 'a transaction needs a ref');
  if (!Array.isArray(lines) || lines.length < 2) throw new JournalError('FEW_LINES', 'a transaction needs at least two lines');
  if (!authorizedBy?.kind) throw new JournalError('NO_AUTH', 'a transaction must say who authorized it');
  const byCurrency = new Map();
  const clean = lines.map((l, i) => {
    const acct = parseAccountId(l.account);
    const cur = currencies?.[acct.currency];
    if (!cur) throw new JournalError('UNKNOWN_CURRENCY', `line ${i}: unknown currency ${acct.currency}`);
    if (!Number.isFinite(l.delta)) throw new JournalError('BAD_DELTA', `line ${i}: delta must be a number`);
    const delta = snap(l.delta, cur.precision);
    if (delta === 0) throw new JournalError('ZERO_LINE', `line ${i}: delta rounds to zero`);
    if (l.tranche != null && !TRANCHES.includes(l.tranche)) throw new JournalError('BAD_TRANCHE', `line ${i}: unknown tranche ${l.tranche}`);
    if (l.tranche != null && !carriesTranches(l.account)) throw new JournalError('BAD_TRANCHE', `line ${i}: ${l.account} does not carry tranches`);
    const u = byCurrency.get(acct.currency) || 0;
    byCurrency.set(acct.currency, u + toUnits(delta, cur.precision));
    const out = { account: l.account, delta };
    if (l.tranche != null) out.tranche = l.tranche;
    return out;
  });
  for (const [c, u] of byCurrency) {
    if (u !== 0) throw new JournalError('UNBALANCED', `lines in ${c} sum to ${fromUnits(u, currencies[c].precision)}, not zero`, { currency: c });
  }
  const txn = { id, at, type, ref, authorized_by: authorizedBy, lines: clean };
  if (reading) txn.reading = reading;
  if (links) txn.links = links;
  if (note) txn.note = note;
  if (meta) txn.meta = meta;
  return txn;
}

/** The exact negation of `txn`, as a reversal. */
export function reversalOf(txn, { id, at, authorizedBy, note = null }, currencies) {
  return buildTransaction({
    id, at, type: 'reversal', ref: `reverse:${txn.ref}`, authorizedBy, note,
    links: { reverses: txn.id },
    lines: txn.lines.map((l) => ({ ...l, delta: -l.delta })),
  }, currencies);
}

/* ---------- folding ---------- */

/**
 * Fold transactions into balances: { [accountId]: { total, tranches: { [t]: n } } }.
 * Lines without a tranche on a tranche-carrying account fold into 'earned'.
 */
export function foldJournal(txns, currencies) {
  const units = new Map();
  for (const t of txns || []) {
    for (const l of t.lines || []) {
      const { currency } = parseAccountId(l.account);
      const p = currencies?.[currency]?.precision ?? 0;
      let a = units.get(l.account);
      if (!a) { a = { p, total: 0, tranches: {} }; units.set(l.account, a); }
      const u = toUnits(l.delta, p);
      a.total += u;
      if (carriesTranches(l.account)) {
        const tr = l.tranche || 'earned';
        a.tranches[tr] = (a.tranches[tr] || 0) + u;
      }
    }
  }
  const out = {};
  for (const [id, a] of units) {
    const tranches = {};
    for (const [k, v] of Object.entries(a.tranches)) if (v !== 0) tranches[k] = fromUnits(v, a.p);
    out[id] = { total: fromUnits(a.total, a.p), tranches };
  }
  return out;
}

/**
 * Fold `txns` onto existing balances (in place, returns them): the
 * incremental form of foldJournal, so posting one transaction is O(lines).
 */
export function applyToBalances(balances, txns, currencies) {
  for (const t of txns || []) {
    for (const l of t.lines || []) {
      const { currency } = parseAccountId(l.account);
      const p = currencies?.[currency]?.precision ?? 0;
      const b = balances[l.account] || (balances[l.account] = { total: 0, tranches: {} });
      b.total = fromUnits(toUnits(b.total, p) + toUnits(l.delta, p), p);
      if (carriesTranches(l.account)) {
        const tr = l.tranche || 'earned';
        const v = fromUnits(toUnits(b.tranches[tr] || 0, p) + toUnits(l.delta, p), p);
        if (v === 0) delete b.tranches[tr]; else b.tranches[tr] = v;
      }
    }
  }
  return balances;
}

export const balanceOf = (balances, accountId) => balances?.[accountId]?.total ?? 0;

/**
 * Split a debit of `amount` from an account's tranches by `order`. Returns
 * [{ tranche, amount }] (positive amounts) or throws INSUFFICIENT.
 * `eligible` limits which tranches may be drawn (e.g. cash-out).
 */
export function allocateDebit(trancheBalances, amount, { order, eligible = null, precision = 0 }) {
  const want = toUnits(amount, precision);
  if (want <= 0) return [];
  // A negative tranche (an overdraft) reduces what can be spent: never draw
  // more than the account's total holds.
  const totalUnits = Object.values(trancheBalances || {}).reduce((s, v) => s + toUnits(v || 0, precision), 0);
  if (want > totalUnits) {
    throw new JournalError('INSUFFICIENT', 'not enough in the account', { shortfall: fromUnits(want - Math.max(0, totalUnits), precision) });
  }
  let left = want;
  const out = [];
  const seq = [...(order || TRANCHES), ...TRANCHES.filter((t) => !(order || []).includes(t))];
  for (const t of seq) {
    if (eligible && !eligible.includes(t)) continue;
    const have = toUnits(trancheBalances?.[t] || 0, precision);
    if (have <= 0) continue;
    const take = Math.min(have, left);
    out.push({ tranche: t, amount: fromUnits(take, precision) });
    left -= take;
    if (left === 0) break;
  }
  if (left > 0) {
    throw new JournalError('INSUFFICIENT', 'not enough in the eligible tranches', {
      shortfall: fromUnits(left, precision),
    });
  }
  return out;
}

/**
 * Spendable total across `eligible` tranches (all when null): the positive
 * eligible tranches, but never more than the account's total (a negative
 * tranche is an overdraft that must be covered first).
 */
export function eligibleBalance(trancheBalances, { eligible = null, precision = 0 } = {}) {
  const vals = Object.entries(trancheBalances || {})
    .filter(([t, v]) => (!eligible || eligible.includes(t)) && v > 0)
    .map(([, v]) => v);
  const positive = sumOn(vals, precision);
  const total = sumOn(Object.values(trancheBalances || {}), precision);
  return Math.max(0, Math.min(positive, total));
}

/**
 * Split `amount` across tranches in proportion to `shares` ({tranche: n}),
 * exactly on the grid (the largest share takes the rounding remainder).
 */
export function splitByShares(amount, shares, precision = 0) {
  const entries = Object.entries(shares || {}).filter(([, v]) => v > 0);
  const total = entries.reduce((s, [, v]) => s + v, 0);
  if (!entries.length || total <= 0) return { earned: amount };
  const want = toUnits(amount, precision);
  const out = {}; let given = 0;
  entries.sort((a, b) => b[1] - a[1]);
  for (const [t, v] of entries.slice(1)) {
    const u = Math.floor((want * v) / total);
    out[t] = fromUnits(u, precision); given += u;
  }
  out[entries[0][0]] = fromUnits(want - given, precision);
  for (const k of Object.keys(out)) if (out[k] === 0) delete out[k];
  return out;
}

/**
 * Lines that move `amount` out of `from` (by tranche) into `to`. When `to`
 * carries tranches, value keeps its tranche unless `landAs` overrides.
 */
export function movementLines({ from, to, amount, trancheBalances, order, eligible = null, precision = 0, landAs = null }) {
  if (!carriesTranches(from)) {
    const line = { account: to, delta: amount };
    if (carriesTranches(to)) line.tranche = landAs || 'earned';
    return [{ account: from, delta: -amount }, line];
  }
  const parts = allocateDebit(trancheBalances, amount, { order, eligible, precision });
  const lines = [];
  for (const p of parts) {
    lines.push({ account: from, delta: -p.amount, tranche: p.tranche });
    const tl = { account: to, delta: p.amount };
    if (carriesTranches(to)) tl.tranche = landAs || p.tranche;
    lines.push(tl);
  }
  return lines;
}

/**
 * Invariants over a set of transactions + balances (spec §15 integrity check).
 * Returns a list of problems (empty when healthy).
 */
export function integrityProblems(txns, currencies, { allowNegative = () => 0 } = {}) {
  const problems = [];
  const refs = new Set();
  for (const t of txns || []) {
    if (refs.has(t.ref)) problems.push({ code: 'DUPLICATE_REF', ref: t.ref });
    refs.add(t.ref);
    const sums = new Map();
    for (const l of t.lines || []) {
      const { currency } = parseAccountId(l.account);
      const p = currencies?.[currency]?.precision ?? 0;
      sums.set(currency, (sums.get(currency) || 0) + toUnits(l.delta, p));
    }
    for (const [c, u] of sums) if (u !== 0) problems.push({ code: 'UNBALANCED', txn: t.id, currency: c });
  }
  const balances = foldJournal(txns, currencies);
  for (const [id, b] of Object.entries(balances)) {
    if (mayGoNegative(id)) continue;
    // allowNegative(id) → how far below zero an adjust may have taken it (a positive number).
    const excused = Number(allowNegative(id)) || 0;
    if (b.total < -excused - 1e-9) problems.push({ code: 'NEGATIVE', account: id, balance: b.total });
    for (const [tr, v] of Object.entries(b.tranches || {})) {
      if (v < -1e-9 && b.total >= -1e-9) problems.push({ code: 'NEGATIVE_TRANCHE', account: id, tranche: tr, balance: v });
    }
  }
  return problems;
}
