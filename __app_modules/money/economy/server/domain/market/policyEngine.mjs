/**
 * The market policy engine (spec §10). One pure evaluator answers every
 * "may this happen?" — purchase, start, transfer, contribution, deposit,
 * trade, cash-out, join.
 *
 *   evaluatePolicies(request, facts, config) → { outcome, reasons, trace }
 *
 * request = { action, checkPoint, person, product?, offer?, type?, amount?: { [cur]: n }, units?: { minutes? } }
 *   action:     purchase | start | transfer | contribution | deposit | trade | cash-out | cash-in | join
 *   checkPoint: purchase | start | continuous
 * facts = {
 *   calendar: { weekday, minutes, dayType },     // household time
 *   gates:    { [gateName]: boolean },            // state-gate results, gathered by the caller
 *   person:   { id, age, groups: [] },
 *   balances: { [cur]: n },                       // the person's wallet totals
 *   switches: { spending_paused, travel, illness },
 *   market:   { open, fresh },
 *   reserve:  { usd },
 *   usageFor: (limit, request) => number,         // amount already used in the limit's window
 * }
 * Outcomes, strictest wins: refuse > parent-approval > quote-only > allow.
 */
import { ruleMatches } from './prices.mjs';

const RANK = { allow: 0, 'quote-only': 1, 'parent-approval': 2, refuse: 3 };
const list = (v) => (v == null ? [] : Array.isArray(v) ? v : [v]);

/** Does the policy apply to this request? */
export function appliesTo(policy, request) {
  const a = policy.applies_to || {};
  if (a.action && !list(a.action).includes(request.action)) return false;
  if (a.product && !list(a.product).includes(request.product)) return false;
  if (a.offer && !list(a.offer).includes(request.offer)) return false;
  if (a.type && !list(a.type).includes(request.type ?? request.action)) return false;
  if (a.person && !list(a.person).includes(request.person)) return false;
  return true;
}

/** Evaluate one condition. Returns { ok, why }. */
export function checkCondition(cond, request, facts) {
  if (cond == null) return { ok: true };
  if (Array.isArray(cond.any)) {
    const parts = cond.any.map((c) => checkCondition(c, request, facts));
    return parts.some((p) => p.ok) ? { ok: true } : { ok: false, why: parts.map((p) => p.why).join(' or ') };
  }
  const cal = facts.calendar || {};
  // time/day facets share the schedule-rule matcher
  if (cond.days || cond.day_type || cond.time_after != null || cond.time_before != null) {
    if (!ruleMatches(cond, cal)) return { ok: false, why: 'not-now' };
  }
  if (cond.gate) {
    const v = facts.gates?.[cond.gate];
    const want = cond.is ?? true;
    if (v !== want) return { ok: false, why: `gate:${cond.gate}` };
  }
  if (cond.learner || cond.person) {
    const p = cond.learner || cond.person;
    if (p.age_min != null && !(facts.person?.age >= p.age_min)) return { ok: false, why: 'age' };
    if (p.age_max != null && !(facts.person?.age <= p.age_max)) return { ok: false, why: 'age' };
    if (p.ids && !list(p.ids).includes(request.person)) return { ok: false, why: 'person' };
    if (p.groups && !list(p.groups).some((g) => (facts.person?.groups || []).includes(g))) return { ok: false, why: 'group' };
  }
  if (cond.min_remaining) {
    for (const [cur, min] of Object.entries(cond.min_remaining)) {
      const after = (facts.balances?.[cur] ?? 0) - (request.amount?.[cur] ?? 0);
      if (after < min) return { ok: false, why: `min-remaining:${cur}` };
    }
  }
  if (cond.amount_over) {
    const over = Object.entries(cond.amount_over).some(([cur, n]) => (request.amount?.[cur] ?? 0) > n);
    if (!over) return { ok: false, why: 'amount-not-over' };
  }
  if (cond.switch) {
    const v = !!facts.switches?.[cond.switch];
    if (v !== (cond.is ?? true)) return { ok: false, why: `switch:${cond.switch}` };
  }
  if (cond.market_open != null && !!facts.market?.open !== cond.market_open) return { ok: false, why: 'market' };
  if (cond.reserve_min_usd != null && !((facts.reserve?.usd ?? 0) >= cond.reserve_min_usd)) return { ok: false, why: 'reserve' };
  if (cond.device && !list(cond.device).includes(request.device)) return { ok: false, why: 'device' };
  return { ok: true };
}

/** The amount a limit would add for this request (minutes, a count, or a coin amount). */
export function requestQuantity(limit, request) {
  if (limit.minutes != null) return request.units?.minutes ?? 0;
  if (limit.count != null) return 1;
  if (limit.usd != null) return request.usd ?? 0;
  if (limit.percent_of_balance != null) return 0;
  const cur = Object.keys(limit).find((k) => !['per', 'product', 'offer', 'action', 'direction'].includes(k));
  return request.amount?.[cur] ?? 0;
}
export const limitCeiling = (limit) => {
  if (limit.minutes != null) return limit.minutes;
  if (limit.count != null) return limit.count;
  if (limit.usd != null) return limit.usd;
  const cur = Object.keys(limit).find((k) => !['per', 'product', 'offer', 'action', 'direction'].includes(k));
  return limit[cur];
};

function effectiveLimits(policy, request) {
  const base = list(policy.limits);
  const ov = policy.per_person_override?.[request.person];
  if (!ov) return base;
  const ovs = list(ov);
  return base.map((l) => ovs.find((o) => o.per === l.per && Object.keys(o).every((k) => k in l || k === 'per')) || l)
    .concat(ovs.filter((o) => !base.some((l) => l.per === o.per)));
}

/**
 * Evaluate all policies. A policy whose `when` fails yields its `on_fail`
 * (default refuse). A policy with `on_match` yields that outcome when `when`
 * holds (e.g. parent-approval for big transfers). Limits refuse when the
 * request would exceed them.
 */
export function evaluatePolicies(request, facts, config) {
  const trace = [];
  const reasons = [];
  let outcome = 'allow';
  const bump = (o, policy, why) => {
    if (RANK[o] > RANK[outcome]) outcome = o;
    if (o !== 'allow') reasons.push({ policy: policy.id, outcome: o, why, message: policy.message || null });
  };
  const defaultsAt = config?.policy_check_at || ['purchase', 'start'];

  // Household-wide switch: spending paused is always continuous.
  if (facts.switches?.spending_paused && request.action !== 'cash-in') {
    reasons.push({ policy: '_spending_paused', outcome: 'refuse', why: 'spending-paused', message: 'Spending is paused right now.' });
    return { outcome: 'refuse', reasons, trace: [{ policy: '_spending_paused', result: 'refuse' }] };
  }

  for (const policy of config?.policies || []) {
    if (!appliesTo(policy, request)) continue;
    const at = list(policy.check_at).length ? list(policy.check_at) : defaultsAt;
    if (request.checkPoint && !at.includes(request.checkPoint)) { trace.push({ policy: policy.id, result: 'skipped', why: 'check-point' }); continue; }

    const conds = list(policy.when);
    const failed = conds.map((c) => checkCondition(c, request, facts)).find((r) => !r.ok);
    if (policy.on_match) {
      if (!failed) { bump(policy.on_match, policy, 'matched'); trace.push({ policy: policy.id, result: policy.on_match }); }
      else trace.push({ policy: policy.id, result: 'not-matched' });
    } else if (failed) {
      const o = policy.on_fail || 'refuse';
      bump(o, policy, failed.why); trace.push({ policy: policy.id, result: o, why: failed.why });
      continue;
    } else trace.push({ policy: policy.id, result: 'allow' });

    for (const limit of effectiveLimits(policy, request)) {
      if (limit.percent_of_balance != null) {
        const cur = limit.currency || Object.keys(request.amount || {})[0];
        const bal = facts.balances?.[cur] ?? 0;
        const used = facts.usageFor ? facts.usageFor(limit, request) : 0; // already invested
        const total = bal + used;
        if (total > 0 && used + (request.amount?.[cur] ?? 0) > (limit.percent_of_balance / 100) * total + 1e-9) {
          bump('refuse', policy, 'cap-reached'); trace.push({ policy: policy.id, result: 'refuse', why: 'cap-reached', limit });
        }
        continue;
      }
      const ceiling = limitCeiling(limit);
      if (ceiling == null) continue;
      const used = facts.usageFor ? facts.usageFor(limit, request) : 0;
      const add = requestQuantity(limit, request);
      if (used + add > ceiling + 1e-9) {
        bump('refuse', policy, 'cap-reached');
        reasons[reasons.length - 1].limit = { per: limit.per, unit: limit.minutes != null ? 'minutes' : limit.count != null ? 'times' : null, remaining: Math.max(0, ceiling - used) };
        trace.push({ policy: policy.id, result: 'refuse', why: 'cap-reached', limit, used, add, remaining: Math.max(0, ceiling - used) });
      }
    }
  }
  return { outcome, reasons, trace };
}

/** Plain words for a refusal, for a child's screen. */
export function refusalMessage(result) {
  const r = (result?.reasons || []).find((x) => x.outcome === 'refuse') || result?.reasons?.[0];
  if (!r) return null;
  if (r.message) return r.message;
  if (r.why === 'cap-reached') {
    const when = { day: 'today', 'study-day': 'today', week: 'this week', month: 'this month', year: 'this year' }[r.limit?.per] || 'for now';
    if (r.limit?.unit && r.limit.remaining > 0) return `Only ${r.limit.remaining} more ${r.limit.unit} ${when}.`;
    return `You've used all of this ${when === 'for now' ? 'for now' : when}.`;
  }
  if (r.why === 'not-now') return "That isn't open right now.";
  if (String(r.why).startsWith('gate:')) return 'Finish what comes first, then come back.';
  if (r.outcome === 'parent-approval') return 'A grown-up needs to say yes to this.';
  return "That can't be done right now.";
}
