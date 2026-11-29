/**
 * What the payout actually paid a person for one school week, per currency
 * it mints (silver, gems), read from the journal the way the payout itself
 * counts "paid" (PayoutService, EconomyService.mint): per earning-line ref,
 * through the legacy entry each journal transaction carries (`meta.legacy`)
 * and `paidRefOf` (an earn/prize pays its ref; an `adjust` under
 * `reverse:<ref>` un-pays it). Only earning-line refs count
 * (`earn:<learner>:<rule>:<week Monday>:<timeliness>[:gems]`,
 * domain/earnings/evaluate.mjs `earningRef`): a pass refund, a school
 * session's `earn()`, a hand-made earn are not payouts and count nowhere.
 * The Admin's corrections compare it with what the earnings preview says was
 * owed. `week` is any study day inside the week.
 *
 * Which week an entry counts in: the week its ref names, so a payout posted
 * late (the grace settle of last week, a ring-contest prize, a workout that
 * finished after the rollover) counts in the week it paid for. Only a ref
 * without a date falls back to the batch's `authorized_by.week`, then the
 * study day it was posted (`studyDayFor(ms)`: household timezone, 4am
 * boundary).
 *
 * A journal reversal (`links.reverses`) takes back what the transaction it
 * reverses counted, in that transaction's week; a reversed reversal puts it
 * back. The payout does NOT un-pay on a journal reversal (it reads one as a
 * spend, not a `reverse:<ref>` un-pay), so after one the what-if shows a gap
 * the payout will not fill: that is an Adjust. Clawbacks are `adjust`s under their own refs and are not netted here:
 * the corrections service nets its own applied reprice batches.
 */
import { weekWindowFor, isInWindow } from '../../../../../learning/school/server/study-calendar.mjs';
import { walletId } from '../../domain/market/journal.mjs';
import { paidRefOf } from '../../domain/index.mjs';

export const PAID_CURRENCIES = Object.freeze(['silver', 'gems']);
const EARNING_REF = 'earn:';
const REF_WEEK = /:(\d{4}-\d{2}-\d{2}):[a-z-]+(?::gems)?$/;

/** The study day an earning-line ref names (its week's Monday), or null. */
export function weekOfRef(ref) {
  const m = typeof ref === 'string' ? REF_WEEK.exec(ref) : null;
  return m ? m[1] : null;
}

export function journalWeekPaid({ ledger, studyDayFor }) {
  if (!ledger || typeof studyDayFor !== 'function') throw new Error('journalWeekPaid needs ledger and studyDayFor');
  return async (person, week) => {
    const window = weekWindowFor(week);
    const wallets = new Set(PAID_CURRENCIES.map((c) => walletId(person, c)));
    const txns = ledger.transactions();
    const byId = new Map(txns.map((t) => [t.id, t]));
    // What one transaction counts toward the week, per currency (memoized).
    const memo = new Map();
    const counted = (t, depth = 0) => {
      if (memo.has(t.id)) return memo.get(t.id);
      let out = null;
      const legacy = t.meta?.legacy;
      if (legacy && (t.lines || []).some((l) => wallets.has(l.account))) {
        const ref = paidRefOf(legacy);
        const currency = legacy.currency ?? 'silver';
        if (ref && ref.startsWith(EARNING_REF) && PAID_CURRENCIES.includes(currency)) {
          const day = weekOfRef(ref) ?? (typeof t.authorized_by?.week === 'string' ? t.authorized_by.week : studyDayFor(Date.parse(t.at)));
          if (isInWindow(day, window)) out = { [currency]: Number(legacy.delta) || 0 };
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
