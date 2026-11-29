/**
 * Identity intents (spec §11). A value-moving action is opened as an intent
 * and confirmed by a fingerprint match from the required party (or parties,
 * in order). Pure state transitions; the service stores them.
 *
 * intent = { id, owner, action, details, quote?, parties: [person…], confirmed: [person…],
 *            state: open|confirmed|expired|cancelled, createdAt, expiresAt }
 */

export function openIntent({ id, owner, action, details = {}, quote = null, parties = null, nowMs, ttlMs = 60000 }) {
  return {
    id, owner, action, details, quote,
    parties: parties || [owner],
    confirmed: [],
    state: 'open',
    createdAt: new Date(nowMs).toISOString(),
    expiresAt: new Date(nowMs + ttlMs).toISOString(),
  };
}

/** The person whose finger is needed next, or null. */
export const nextParty = (intent) => intent.parties.find((p) => !intent.confirmed.includes(p)) ?? null;

/**
 * Apply a fingerprint match. Returns { intent, result } where result is
 * 'confirmed' (all parties done), 'progress' (more parties needed),
 * 'mismatch' (wrong person; intent stays open), 'expired', or 'closed'.
 * `parentIds` may confirm on a party's behalf when allowParent.
 */
export function applyScan(intent, { person, nowMs, parentIds = [], allowParent = false }) {
  if (intent.state !== 'open') return { intent, result: 'closed' };
  if (Date.parse(intent.expiresAt) <= nowMs) return { intent: { ...intent, state: 'expired' }, result: 'expired' };
  const want = nextParty(intent);
  // '*' = whoever touches next (an "identify anyone" intent): it becomes theirs.
  const anyone = want === '*';
  const byParent = allowParent && parentIds.includes(person) && person !== want;
  if (!anyone && person !== want && !byParent) return { intent, result: 'mismatch', expected: want };
  const confirmed = [...intent.confirmed, want];
  const confirmations = [...(intent.confirmations || []), { party: want, by: person, at: new Date(nowMs).toISOString() }];
  const done = intent.parties.every((p) => confirmed.includes(p));
  const next = { ...intent, confirmed, confirmations, state: done ? 'confirmed' : 'open', ...(anyone && intent.owner === '*' ? { owner: person } : {}) };
  return { intent: next, result: done ? 'confirmed' : 'progress' };
}

/** Whether a quote carried by an intent is still good. */
export const quoteLive = (intent, nowMs) => !intent.quote?.expiresAt || Date.parse(intent.quote.expiresAt) > nowMs;

/** A short code shown at the bank for starting play away from the reader. */
export function startCode(seed) {
  let h = 2166136261;
  for (const c of String(seed)) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); }
  return String(Math.abs(h) % 10000).padStart(4, '0');
}
