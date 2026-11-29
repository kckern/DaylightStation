// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { makeMarket } from '../../testing/marketTestkit.mjs';
import { journalWeekPaid, weekOfRef } from './weekPaid.mjs';
import { walletId } from '../../domain/market/journal.mjs';
import { legacyToJournalSpec } from '../../domain/market/legacyMapping.mjs';
import { earningRef } from '../../domain/earnings/index.mjs';
import { studyDayForInstant } from '../../../../../learning/school/server/domain-study-day.mjs';

// UTC household with a 4am boundary.
const studyDayFor = (ms) => new Date(ms - 4 * 3600000).toISOString().slice(0, 10);
const CURRENCIES = { silver: { precision: 0 }, gold: { precision: 6 }, gems: { precision: 0 } };

function setup() {
  const t = makeMarket({ currencies: CURRENCIES });
  let n = 0;
  // A per-user ledger entry as the earning side writes it, through the journal bridge.
  const entry = async (person, { kind = 'earn', ref, delta, currency = 'silver', at, source = 'payout', meta = null }) => {
    t.clock.now = Date.parse(at);
    const txn = { id: `legacy_${++n}`, at, kind, currency, delta, ref, source, action: `${source}:x`, ...(meta ? { meta } : {}) };
    return t.ledger.post(legacyToJournalSpec(person, txn, { trancheBalances: t.ledger.tranches(walletId(person, currency)), spendOrder: ['earned'] }), { bypassMode: true });
  };
  const line = (person, rule, monday, suffix = '') => `${earningRef({ learnerId: person, ruleId: rule, period: monday })}${suffix}`;
  return { ...t, entry, line, paid: journalWeekPaid({ ledger: t.ledger, studyDayFor }) };
}

describe('weekOfRef', () => {
  it('reads the week Monday from a real earning-line ref, silver or gems', () => {
    const ref = earningRef({ learnerId: 'kid-one', ruleId: 'green-week', period: '2026-11-23' });
    expect(ref).toBe('earn:kid-one:green-week:2026-11-23:on-time');
    expect(weekOfRef(ref)).toBe('2026-11-23');
    expect(weekOfRef(`${ref}:gems`)).toBe('2026-11-23');
    expect(weekOfRef(earningRef({ learnerId: 'kid-one', ruleId: 'r', period: '2026-11-23', timeliness: 'makeup' }))).toBe('2026-11-23');
    expect(weekOfRef('earn:kid-one:r:unknown:on-time')).toBeNull();
    expect(weekOfRef('pass-refund:p1')).toBeNull();
  });
});

describe('journalWeekPaid', () => {
  it('counts payouts in the week their ref names, whenever they posted', async () => {
    const t = setup();
    await t.entry('kid-one', { ref: t.line('kid-one', 'korean', '2026-11-23'), delta: 5, at: '2026-11-25T10:00:00Z' });
    // Last week's grace settle, posted this week, counts in last week.
    await t.entry('kid-one', { ref: t.line('kid-one', 'korean', '2026-11-16'), delta: 3, at: '2026-11-24T10:00:00Z' });
    // A ring-contest prize for this week, posted next week.
    await t.entry('kid-one', { kind: 'prize', ref: t.line('kid-one', 'contest', '2026-11-23'), delta: 7, at: '2026-12-01T10:00:00Z' });
    await t.entry('kid-one', { kind: 'prize', ref: t.line('kid-one', 'contest', '2026-11-23', ':gems'), delta: 1, currency: 'gems', at: '2026-12-01T10:00:00Z' });
    await t.entry('kid-two', { ref: t.line('kid-two', 'korean', '2026-11-23'), delta: 13, at: '2026-11-24T10:00:00Z' });
    expect(await t.paid('kid-one', '2026-11-26')).toEqual({ silver: 12, gems: 1 });
    expect(await t.paid('kid-one', '2026-11-18')).toEqual({ silver: 3, gems: 0 });
    expect(await t.paid('kid-one', '2026-12-02')).toEqual({ silver: 0, gems: 0 });
    expect(await t.paid('kid-two', '2026-11-23')).toEqual({ silver: 13, gems: 0 });
  });

  it('a pass refund, a school earn and a market payout without a legacy entry count nowhere', async () => {
    const t = setup();
    await t.entry('kid-one', { ref: 'pass-refund:pass_1', delta: 4, source: 'pass', at: '2026-11-25T10:00:00Z' });
    await t.entry('kid-one', { ref: 'out:ses_1', delta: 2, source: 'school', at: '2026-11-25T10:00:00Z' });
    await t.fund('kid-one', 'silver', 9);
    expect(await t.paid('kid-one', '2026-11-25')).toEqual({ silver: 0, gems: 0 });
  });

  it('a grown-up\'s reverse:<ref> un-pay nets in the ref\'s week', async () => {
    const t = setup();
    const ref = t.line('kid-one', 'korean', '2026-11-23');
    await t.entry('kid-one', { ref, delta: 10, at: '2026-11-25T10:00:00Z' });
    await t.entry('kid-one', { kind: 'adjust', ref: `reverse:${ref}`, delta: -4, source: 'admin', at: '2026-12-03T10:00:00Z' });
    expect(await t.paid('kid-one', '2026-11-23')).toEqual({ silver: 6, gems: 0 });
  });

  it('nets a journal reversal and puts back a reversed reversal', async () => {
    const t = setup();
    const r0 = await t.entry('kid-one', { ref: t.line('kid-one', 'korean', '2026-11-23'), delta: 6, at: '2026-11-25T10:00:00Z' });
    const r1 = await t.ledger.reverse(r0.txns[0].id, { authorizedBy: { kind: 'admin', person: 'grown-up' } });
    expect(await t.paid('kid-one', '2026-11-23')).toEqual({ silver: 0, gems: 0 });
    await t.ledger.reverse(r1.txns[0].id, { authorizedBy: { kind: 'admin', person: 'grown-up' } });
    expect(await t.paid('kid-one', '2026-11-23')).toEqual({ silver: 6, gems: 0 });
  });

  it('a ref without a date falls back to the batch week, then the posted study day (America/Los_Angeles)', async () => {
    const t = setup();
    await t.entry('kid-one', { ref: 'earn:kid-one:r:unknown:on-time', delta: 5, at: '2026-11-30T11:30:00Z', meta: { correction: { batch: 'b1', week: '2026-11-18', actor: 'grown-up' } } });
    await t.entry('kid-one', { ref: 'earn:kid-one:s:unknown:on-time', delta: 7, at: '2026-11-30T11:30:00Z' }); // Monday 03:30 PST → Sunday's study day
    const paid = journalWeekPaid({ ledger: t.ledger, studyDayFor: (ms) => studyDayForInstant(ms, { timezone: 'America/Los_Angeles', boundaryHour: 4 }) });
    expect(await paid('kid-one', '2026-11-18')).toEqual({ silver: 5, gems: 0 });
    expect(await paid('kid-one', '2026-11-25')).toEqual({ silver: 7, gems: 0 });
  });
});
