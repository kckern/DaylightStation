/**
 * Admin corrections: what a batch of adjustments would post, before anything
 * is posted. Pure.
 *
 *   planAdjust    one signed line for one person and currency
 *   planClawback  how an overpayment (in silver) is taken back: silver first,
 *                 then gold at the week-close rate, never below zero; what
 *                 cannot be taken is written off
 *   planReprice   per person, owed − paid over the given weeks: a backfill
 *                 when positive, a clawback when negative
 *
 * A line is { person, currency, delta, tranche, reason }. On a negative line
 * the tranche is the one to draw first; the service spreads the rest by the
 * spend order so no tranche goes negative.
 */
import { snap, toUnits, fromUnits, roundOn } from './amounts.mjs';

const fail = (code, message) => Object.assign(new Error(message), { code });

export function planAdjust({ person, currency, delta, tranche = 'earned', reason = null }) {
  if (typeof delta !== 'number' || !Number.isFinite(delta) || delta === 0) {
    throw fail('BAD_AMOUNT', 'an adjustment needs a non-zero amount');
  }
  return { lines: [{ person, currency, delta, tranche, reason }] };
}

/**
 * Take back `amount` silver-equivalent from `balances` ({ silver, gold }).
 * `closeRate` is gold per silver. Returns { take: { silver, gold }, writtenOff }.
 */
export function planClawback({ amount, balances = {}, closeRate, goldPrecision = 6 }) {
  if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0) throw fail('BAD_AMOUNT', 'a clawback needs a positive amount');
  if (typeof closeRate !== 'number' || !Number.isFinite(closeRate) || closeRate <= 0) throw fail('BAD_RATE', 'a clawback needs a positive close rate');
  // Whole silver coins only; a fraction of a coin owed is covered in gold.
  const silver = Math.max(0, Math.floor(Math.min(amount, balances.silver || 0) + 1e-9));
  const rest = Math.max(0, amount - silver);
  const haveGold = Math.max(0, roundOn(balances.gold || 0, goldPrecision, 'down'));
  const gold = rest > 0 ? Math.min(haveGold, roundOn(rest * closeRate, goldPrecision, 'up')) : 0;
  // What the gold taken covers, in silver; the remainder is written off.
  const covered = gold / closeRate;
  const writtenOff = Math.max(0, snap(rest - covered, goldPrecision));
  return { take: { silver, gold: snap(gold, goldPrecision) }, writtenOff };
}

/**
 * rows: [{ person, week, paid: { silver }, owed: { silver } }]
 * balances: { [person]: { silver, gold } }
 * → { people: [{ person, lines, writtenOff }] } (people whose total is even are left out)
 */
export function planReprice({ rows = [], balances = {}, closeRate, reason = null, goldPrecision = 6, silverPrecision = 0 }) {
  const diffs = new Map();
  for (const r of rows) {
    const d = toUnits(r.owed?.silver || 0, silverPrecision) - toUnits(r.paid?.silver || 0, silverPrecision);
    diffs.set(r.person, (diffs.get(r.person) || 0) + d);
  }
  const people = [];
  for (const [person, units] of diffs) {
    const diff = fromUnits(units, silverPrecision);
    if (diff === 0) continue;
    const line = (currency, delta) => ({ person, currency, delta, tranche: 'earned', reason });
    if (diff > 0) { people.push({ person, lines: [line('silver', diff)], writtenOff: 0 }); continue; }
    const { take, writtenOff } = planClawback({ amount: -diff, balances: balances[person] || {}, closeRate, goldPrecision });
    const lines = [];
    if (take.silver > 0) lines.push(line('silver', -take.silver));
    if (take.gold > 0) lines.push(line('gold', -take.gold));
    people.push({ person, lines, writtenOff });
  }
  return { people };
}
