/**
 * Entitlements and metered grants (spec §6.3, §6.4, §7). Pure.
 *
 * An entitlement is what a purchase grants: { id, owner, product, offer,
 * purchaseTxn, units: { minutes|uses }, remaining, state, expiresAt, price: { currency, amount } }.
 * Its coins sit in escrow and settle to house:sales as it is used, so every
 * minute settled carries an exact share of the price.
 *
 * A grant is an open use of entitlements on a device: { id, product, device,
 * consumer, participants: [{ person, entitlements: [ids], playedMs, settledMinutes }],
 * openedAt, lastObservedAt, state, warned: [remainingMs…] }.
 */

export const ENTITLEMENT_STATES = Object.freeze(['active', 'in-use', 'consumed', 'expired', 'refunded', 'voided']);
const LIVE = new Set(['active', 'in-use']);

export const isLive = (e, nowMs) => LIVE.has(e.state) && !(e.expiresAt && Date.parse(e.expiresAt) <= nowMs) && e.remaining > 0;

/** Live entitlements for owner+product, oldest expiry first (draw order). */
export function drawOrder(entitlements, { owner, product, nowMs }) {
  return entitlements
    .filter((e) => e.owner === owner && e.product === product && isLive(e, nowMs))
    .sort((a, b) => (Date.parse(a.expiresAt || '9999-12-31') - Date.parse(b.expiresAt || '9999-12-31')) || String(a.id).localeCompare(String(b.id)));
}

export const remainingUnits = (entitlements, q) => drawOrder(entitlements, q).reduce((s, e) => s + e.remaining, 0);

/**
 * Draw `units` from entitlements in draw order. Returns
 * { draws: [{ entitlementId, units, amount, currency }], short } where
 * amount is the price share to settle from that entitlement's escrow.
 * The last unit of an entitlement settles whatever is left in its escrow,
 * so rounding never strands coins.
 */
export function planDraw(entitlements, { owner, product, nowMs, units, precisionOf = () => 0 }) {
  let left = units;
  const draws = [];
  for (const e of drawOrder(entitlements, { owner, product, nowMs })) {
    if (left <= 0) break;
    const take = Math.min(e.remaining, left);
    draws.push({ entitlementId: e.id, units: take, ...shareOf(e, take, precisionOf(e.price.currency)) });
    left -= take;
  }
  return { draws, short: Math.max(0, left) };
}

/** Price share of `units` of an entitlement; the final units take the remainder of escrow. */
export function shareOf(e, units, precision = 0) {
  const k = 10 ** precision;
  const escrowLeft = e.escrowLeft ?? e.price.amount;
  if (units >= e.remaining) return { amount: escrowLeft, currency: e.price.currency };
  const per = e.price.amount / e.units;
  const amount = Math.floor(per * units * k + 1e-9) / k;
  return { amount: Math.min(amount, escrowLeft), currency: e.price.currency };
}

/** Apply a draw to an entitlement (returns a new object). */
export function applyDraw(e, { units, amount }) {
  const remaining = e.remaining - units;
  const escrowLeft = Math.round(((e.escrowLeft ?? e.price.amount) - amount) * 1e6) / 1e6;
  return { ...e, remaining, escrowLeft, state: remaining <= 0 ? 'consumed' : 'in-use' };
}

/** Entitlements past expiry that still hold escrow: what to expire or refund. */
export function expiredEntitlements(entitlements, nowMs) {
  return entitlements.filter((e) => LIVE.has(e.state) && e.expiresAt && Date.parse(e.expiresAt) <= nowMs);
}

/* ---------- grants ---------- */

/**
 * Minutes to settle for a participant given observed playing time. Settlement
 * runs in whole steps; the final close settles the part-step too (rounded up
 * to a whole minute, so a child is never billed for less than they played
 * and never for a minute they did not start).
 */
export function minutesToSettle({ playedMs, settledMinutes, stepMs = 60000, final = false }) {
  const stepMinutes = Math.max(1, Math.round(stepMs / 60000));
  const playedMinutesExact = playedMs / 60000;
  const due = final ? Math.ceil(playedMinutesExact - 1e-9) : Math.floor(playedMinutesExact / stepMinutes + 1e-9) * stepMinutes;
  return Math.max(0, due - settledMinutes);
}

/**
 * Advance a participant's observed play. Only `playing` observations add time,
 * and a gap longer than blindGraceMs adds at most blindGraceMs (a blind spot
 * stops the meter; reconcile later from observedPlayingMs when reported).
 */
export function advancePlay(p, { observedPlayingMs = null, deltaMs = 0, status = 'playing', blindGraceMs = 90000 }) {
  if (observedPlayingMs != null) return { ...p, playedMs: Math.max(p.playedMs || 0, observedPlayingMs) };
  if (status !== 'playing') return p;
  return { ...p, playedMs: (p.playedMs || 0) + Math.min(Math.max(0, deltaMs), blindGraceMs) };
}

/** Remaining ms for a participant: their unconsumed entitlement minutes minus unsettled play. */
export function remainingMs({ availableMinutes, playedMs, settledMinutes }) {
  const unsettledMs = playedMs - settledMinutes * 60000;
  return Math.max(0, availableMinutes * 60000 - unsettledMs);
}

/**
 * Which warning to announce now. `rungs` = [{ remaining_ms, say }], `warned`
 * = rung thresholds already announced. After a blind spot that crossed
 * several rungs only the most urgent still-true rung is announced; the
 * crossed ones are marked warned too.
 */
export function dueWarning({ rungs, warned = [], remaining }) {
  const crossed = (rungs || []).filter((r) => remaining <= r.remaining_ms && !warned.includes(r.remaining_ms));
  if (crossed.length === 0) return { warning: null, warned };
  const mostUrgent = crossed.reduce((a, b) => (b.remaining_ms < a.remaining_ms ? b : a));
  return { warning: mostUrgent, warned: [...warned, ...crossed.map((r) => r.remaining_ms)] };
}

/**
 * Multiplayer billing: who is charged for each participant's minutes.
 * Returns [{ payer, forPerson, minutes }].
 *   each-pays-own | host-pays-all | split
 * `covers` = { [guest]: host } — a host who agreed to cover a guest.
 */
export function billingPlan({ participants, host, billing = 'each-pays-own', minutesByPerson, covers = {} }) {
  const out = [];
  const people = participants.map((p) => p.person ?? p);
  if (billing === 'host-pays-all') {
    for (const who of people) if (minutesByPerson[who]) out.push({ payer: host, forPerson: who, minutes: minutesByPerson[who] });
    return out;
  }
  if (billing === 'split') {
    const total = people.reduce((s, w) => s + (minutesByPerson[w] || 0), 0);
    const n = people.length || 1;
    const base = Math.floor(total / n);
    let extra = total - base * n;
    for (const who of people) {
      const m = base + (extra > 0 ? 1 : 0);
      if (extra > 0) extra--;
      if (m) out.push({ payer: who, forPerson: '*', minutes: m });
    }
    return out;
  }
  for (const who of people) {
    const m = minutesByPerson[who];
    if (m) out.push({ payer: covers[who] || who, forPerson: who, minutes: m });
  }
  return out;
}

/** The co-op factor for a session with `n` participants. */
export const coopFactor = (coop, n) => (coop && n >= (coop.min_players ?? 2) ? coop.factor ?? 1 : 1);

/**
 * What happens when a participant runs dry, by policy:
 *   offer-cover | stop-all | drop-billing
 * Returns { action: 'continue'|'stop'|'ask-cover', exhausted: [persons] }.
 */
export function onExhausted({ policy = 'offer-cover', exhausted, covered = [], askedAtWarning = false, atZero = false }) {
  const uncovered = exhausted.filter((p) => !covered.includes(p));
  if (uncovered.length === 0) return { action: 'continue', exhausted: [] };
  if (policy === 'drop-billing') return { action: 'continue', exhausted: uncovered, unbilled: uncovered };
  if (policy === 'stop-all') return { action: atZero ? 'stop' : 'continue', exhausted: uncovered };
  if (!atZero) return { action: askedAtWarning ? 'continue' : 'ask-cover', exhausted: uncovered };
  return { action: 'stop', exhausted: uncovered };
}
