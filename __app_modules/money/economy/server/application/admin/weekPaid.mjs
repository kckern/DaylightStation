/**
 * What the journal actually paid a person for one school week: the positive
 * silver on `acct:<person>:wallet:silver` from payout and prize transactions
 * whose time falls in that Monday→Sunday week, in household study days
 * (`studyDayFor(ms)` applies the household timezone and the 4am boundary).
 * The Admin's corrections compare it with what the earnings preview says was
 * owed. `week` is any study day inside the week.
 */
import { weekWindowFor, isInWindow } from '../../../../../learning/school/server/study-calendar.mjs';
import { walletId } from '../../domain/market/journal.mjs';

const PAID_TYPES = new Set(['payout', 'prize']);

export function journalWeekPaid({ ledger, studyDayFor }) {
  if (!ledger || typeof studyDayFor !== 'function') throw new Error('journalWeekPaid needs ledger and studyDayFor');
  return async (person, week) => {
    const window = weekWindowFor(week);
    const account = walletId(person, 'silver');
    let silver = 0;
    for (const t of ledger.transactions()) {
      if (!PAID_TYPES.has(t.type)) continue;
      if (!isInWindow(studyDayFor(Date.parse(t.at)), window)) continue;
      for (const l of t.lines || []) if (l.account === account && l.delta > 0) silver += l.delta;
    }
    return { silver };
  };
}
