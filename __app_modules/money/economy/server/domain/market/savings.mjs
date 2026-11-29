/**
 * Term deposits, positions and pools (spec §8, §9.2). Pure arithmetic.
 */
import { roundOn, snap } from './amounts.mjs';

/* ---------- deposits ---------- */

/** Periods of accrual between two instants for a weekly or daily schedule. */
export function periodsBetween(fromMs, toMs, every = 'week') {
  const len = every === 'day' ? 86400000 : 604800000;
  return Math.max(0, Math.floor((toMs - fromMs) / len + 1e-9));
}

/**
 * Interest due for one period on a deposit. `rate` is per `rate_period`
 * ('year' | 'week' | 'term'). Rounded down onto the grid (the house never
 * pays a fraction it does not owe).
 */
export function periodInterest({ principal, balance, rate, ratePeriod = 'year', every = 'week', compound = true, termPeriods = 1, precision = 6 }) {
  const base = compound ? balance : principal;
  let perPeriod;
  if (ratePeriod === 'year') perPeriod = rate * (every === 'day' ? 1 / 365 : 7 / 365);
  else if (ratePeriod === 'week') perPeriod = every === 'day' ? rate / 7 : rate;
  else perPeriod = rate / Math.max(1, termPeriods);
  return roundOn(base * perPeriod, precision, 'down');
}

/** Maximum interest a deposit could pay over its term (to check reserve backing). */
export function maxPromisedInterest({ amount, rate, ratePeriod, every, compound, termPeriods, precision = 6 }) {
  let bal = amount; let total = 0;
  for (let i = 0; i < termPeriods; i++) {
    const it = periodInterest({ principal: amount, balance: bal, rate, ratePeriod, every, compound, termPeriods, precision });
    total += it; if (compound) bal += it;
  }
  return snap(total, precision);
}

/** What breaking a deposit early returns: { principal, interestKept, penalty }. */
export function earlyBreak({ principal, interestPaid, rule }) {
  const mode = rule?.mode || 'forbidden';
  if (mode === 'forbidden') return null;
  if (rule.forfeit === 'interest') return { principal, interestKept: 0, penalty: interestPaid };
  const pct = rule.percent ?? 0;
  const penalty = Math.min(principal + interestPaid, (principal * pct) / 100);
  return { principal: principal - penalty, interestKept: interestPaid, penalty };
}

/* ---------- positions ---------- */

/** Units bought for `amount` coins at `price` per unit (kept to 6 places). */
export const unitsFor = (amount, price) => snap(amount / price, 6);

/** Value of a position at a price, and gain vs cost basis. */
export function positionValue({ units, costBasis, price, precision = 6 }) {
  const value = roundOn(units * price, precision, 'down');
  return { value, gain: snap(value - costBasis, precision) };
}

/** Selling `units` of a position: proceeds, cost released (pro rata), realised gain. */
export function sellPlan({ units, costBasis }, sellUnits, price, precision = 6) {
  if (sellUnits > units + 1e-9) throw new Error('cannot sell more than held');
  const proceeds = roundOn(sellUnits * price, precision, 'down');
  const costReleased = sellUnits >= units - 1e-9 ? costBasis : roundOn((costBasis * sellUnits) / units, precision, 'nearest');
  return { proceeds, costReleased, gain: snap(proceeds - costReleased, precision), unitsLeft: snap(units - sellUnits, 6), costLeft: snap(costBasis - costReleased, precision) };
}

/* ---------- pools ---------- */

/** Shares by member from contributions [{ person, amount }] (refunds negative). */
export function poolShares(contributions) {
  const m = {};
  for (const c of contributions) m[c.person] = (m[c.person] || 0) + c.amount;
  return Object.fromEntries(Object.entries(m).filter(([, v]) => v > 0));
}

/**
 * Split a pool balance back to members in proportion to shares. The last
 * member (by name) takes the rounding remainder, so the pool empties exactly.
 */
export function refundByShare(shares, balance, precision = 0) {
  const people = Object.keys(shares).sort();
  const total = people.reduce((s, p) => s + shares[p], 0);
  if (total <= 0 || balance <= 0) return {};
  const out = {}; let given = 0;
  people.forEach((p, i) => {
    const amt = i === people.length - 1 ? snap(balance - given, precision) : roundOn((balance * shares[p]) / total, precision, 'down');
    out[p] = amt; given = snap(given + amt, precision);
  });
  return out;
}

/** Whether a pool's spend rule is satisfied by approvals. */
export function spendApproved({ rule, members, creator, approvals = [], parentApproved = false }) {
  if (rule === 'creator-decides') return approvals.includes(creator);
  if (rule === 'unanimous') return members.every((m) => approvals.includes(m));
  if (rule === 'majority') return approvals.filter((a) => members.includes(a)).length * 2 > members.length;
  if (rule === 'parent-approves') return parentApproved;
  return false;
}
