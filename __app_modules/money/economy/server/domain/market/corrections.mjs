/**
 * Admin corrections: what a batch of adjustments would post, before anything
 * is posted. Pure.
 *
 *   planAdjust    one signed line for one person and currency
 *   planClawback  how an overpayment (in silver) is taken back: silver first,
 *                 then gold at the week-close rate, never below zero; what
 *                 cannot be taken is written off
 *   planReprice   the clawback side of a reprice: per person, the weeks
 *                 paid over what is owed (the positive side pays through
 *                 the payout, not a line planned here)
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
 * The clawback side of a reprice. The positive side is not planned here: it
 * pays through the payout (PayoutService.settle), per earning-line ref, and
 * arrives as each row's `paying` (what that settle would mint now).
 *
 * rows: [{ person, week, paid: { silver }, owed: { silver }, paying?: { silver } }]
 * balances: { [person]: { silver, gold } } (after the paying side lands)
 * → { people: [{ person, lines, writtenOff, clawback: { [week]: silver } }] }
 *
 * A week is overpaid by paid + paying − owed when that is positive; the
 * person's overpaid weeks are clawed back together (silver first, then gold
 * at the close rate, never below zero, the rest written off). `clawback`
 * keeps the overpayment per week, taken or written off, so a later reprice
 * nets it and never claws the same week twice. People with nothing overpaid
 * are left out.
 */
export function planReprice({ rows = [], balances = {}, closeRate, reason = null, goldPrecision = 6, silverPrecision = 0 }) {
  const over = new Map();
  for (const r of rows) {
    const d = toUnits(r.paid?.silver || 0, silverPrecision) + toUnits(r.paying?.silver || 0, silverPrecision) - toUnits(r.owed?.silver || 0, silverPrecision);
    if (!(d > 0)) continue;
    if (!over.has(r.person)) over.set(r.person, {});
    const weeks = over.get(r.person);
    weeks[r.week] = (weeks[r.week] || 0) + d;
  }
  const people = [];
  for (const [person, weeksUnits] of over) {
    const clawback = Object.fromEntries(Object.entries(weeksUnits).map(([w, u]) => [w, fromUnits(u, silverPrecision)]));
    const amount = fromUnits(Object.values(weeksUnits).reduce((a, b) => a + b, 0), silverPrecision);
    const line = (currency, delta) => ({ person, currency, delta, tranche: 'earned', reason });
    const { take, writtenOff } = planClawback({ amount, balances: balances[person] || {}, closeRate, goldPrecision });
    const lines = [];
    if (take.silver > 0) lines.push(line('silver', -take.silver));
    if (take.gold > 0) lines.push(line('gold', -take.gold));
    people.push({ person, lines, writtenOff, clawback });
  }
  return { people };
}
