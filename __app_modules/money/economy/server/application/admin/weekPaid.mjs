/**
 * What the journal actually paid a person for one school week, per currency
 * the payouts mint (silver, gems): the positive lines on the person's wallet
 * from payout and prize transactions in that Monday→Sunday week, in household
 * study days (`studyDayFor(ms)` applies the household timezone and the 4am
 * boundary), net of any reversal of them. The Admin's corrections compare it
 * with what the earnings preview says was owed. `week` is any study day
 * inside the week.
 *
 * Which week a payout counts in:
 *   - a payout an Admin batch made (backfill, reprice) carries the week it
 *     paid for in `authorized_by.week`, so a backfill applied later still
 *     counts in the week it fills;
 *   - any other payout counts in the study day it was posted.
 * A reversal (`links.reverses`) takes back what the transaction it reverses
 * counted, in that transaction's week; a reversal of a reversal puts it back.
 * Clawbacks are `adjust` transactions and are not netted here: the
 * corrections service nets its own applied reprice batches.
 */
import { weekWindowFor, isInWindow } from '../../../../../learning/school/server/study-calendar.mjs';
import { walletId } from '../../domain/market/journal.mjs';

const PAID_TYPES = new Set(['payout', 'prize']);
export const PAID_CURRENCIES = Object.freeze(['silver', 'gems']);

export function journalWeekPaid({ ledger, studyDayFor }) {
  if (!ledger || typeof studyDayFor !== 'function') throw new Error('journalWeekPaid needs ledger and studyDayFor');
  return async (person, week) => {
    const window = weekWindowFor(week);
    const accounts = new Map(PAID_CURRENCIES.map((c) => [walletId(person, c), c]));
    const txns = ledger.transactions();
    const byId = new Map(txns.map((t) => [t.id, t]));
    const inWeek = (t) => {
      const day = typeof t.authorized_by?.week === 'string' ? t.authorized_by.week : studyDayFor(Date.parse(t.at));
      return isInWindow(day, window);
    };
    // What one transaction counts toward the week, per currency (memoized).
    const memo = new Map();
    const counted = (t, depth = 0) => {
      if (memo.has(t.id)) return memo.get(t.id);
      let out = null;
      if (PAID_TYPES.has(t.type) && inWeek(t)) {
        out = {};
        for (const l of t.lines || []) {
          const c = accounts.get(l.account);
          if (c && l.delta > 0) out[c] = (out[c] || 0) + l.delta;
        }
      } else if (t.type === 'reversal' && t.links?.reverses && depth < 50) {
        const target = byId.get(t.links.reverses);
        const inner = target ? counted(target, depth + 1) : null;
        if (inner) out = Object.fromEntries(Object.entries(inner).map(([c, v]) => [c, -v]));
      }
      memo.set(t.id, out);
      return out;
    };
    const total = Object.fromEntries(PAID_CURRENCIES.map((c) => [c, 0]));
    for (const t of txns) {
      const c = counted(t);
      if (c) for (const [cur, v] of Object.entries(c)) total[cur] = Math.round((total[cur] + v) * 1e6) / 1e6;
    }
    return total;
  };
}
