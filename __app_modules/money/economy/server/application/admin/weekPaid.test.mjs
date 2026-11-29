// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { makeMarket } from '../../testing/marketTestkit.mjs';
import { journalWeekPaid } from './weekPaid.mjs';
import { houseId, walletId } from '../../domain/market/journal.mjs';
import { studyDayForInstant } from '../../../../../learning/school/server/domain-study-day.mjs';

// UTC household with a 4am boundary.
const studyDayFor = (ms) => new Date(ms - 4 * 3600000).toISOString().slice(0, 10);

describe('journalWeekPaid', () => {
  it('sums payout and prize silver inside the Monday→Sunday week only', async () => {
    const t = makeMarket();
    const post = (type, person, amount, at, ref) => { t.clock.now = Date.parse(at); return t.ledger.post({ type, ref, authorizedBy: { kind: 'system', job: 'test' }, lines: [{ account: houseId('mint', 'silver'), delta: -amount }, { account: walletId(person, 'silver'), delta: amount, tranche: 'earned' }] }); };
    await post('payout', 'kid-one', 5, '2026-11-23T10:00:00Z', 'a'); // Monday
    await post('prize', 'kid-one', 3, '2026-11-29T20:00:00Z', 'b'); // Sunday
    await post('payout', 'kid-one', 7, '2026-11-30T03:00:00Z', 'c'); // Monday 03:00 = still Sunday's study day
    await post('payout', 'kid-one', 11, '2026-11-30T05:00:00Z', 'd'); // next week
    await post('payout', 'kid-two', 13, '2026-11-24T10:00:00Z', 'e');
    await post('adjust', 'kid-one', 17, '2026-11-24T10:00:00Z', 'f');
    const paid = journalWeekPaid({ ledger: t.ledger, studyDayFor });
    expect(await paid('kid-one', '2026-11-26')).toEqual({ silver: 15, gems: 0 });
    expect(await paid('kid-two', '2026-11-23')).toEqual({ silver: 13, gems: 0 });
    expect(await paid('kid-one', '2026-12-01')).toEqual({ silver: 11, gems: 0 });
  });

  it('with the real study day in America/Los_Angeles: local Monday 03:30 counts toward the week before', async () => {
    const t = makeMarket();
    const post = (amount, at, ref) => { t.clock.now = Date.parse(at); return t.ledger.post({ type: 'payout', ref, authorizedBy: { kind: 'system', job: 'test' }, lines: [{ account: houseId('mint', 'silver'), delta: -amount }, { account: walletId('kid-one', 'silver'), delta: amount, tranche: 'earned' }] }); };
    await post(5, '2026-11-30T11:30:00Z', 'mon-0330'); // Monday 03:30 PST → Sunday's study day
    await post(7, '2026-11-30T12:30:00Z', 'mon-0430'); // Monday 04:30 PST → the new week
    const paid = journalWeekPaid({ ledger: t.ledger, studyDayFor: (ms) => studyDayForInstant(ms, { timezone: 'America/Los_Angeles', boundaryHour: 4 }) });
    expect(await paid('kid-one', '2026-11-25')).toEqual({ silver: 5, gems: 0 });
    expect(await paid('kid-one', '2026-11-30')).toEqual({ silver: 7, gems: 0 });
  });

  it('counts a batch payout in the week it paid for, nets reversals, and puts back a reversed reversal', async () => {
    const t = makeMarket({ currencies: { silver: { precision: 0 }, gold: { precision: 6 }, gems: { precision: 0 } } });
    t.clock.now = Date.parse('2026-12-02T10:00:00Z'); // the week after
    const pay = (ref, cur, amount, by) => t.ledger.post({ type: 'payout', ref, authorizedBy: by, lines: [{ account: houseId('mint', cur), delta: -amount }, { account: walletId('kid-one', cur), delta: amount, tranche: 'earned' }] });
    await pay('late', 'silver', 6, { kind: 'admin', person: 'grown-up', batch: 'b1', week: '2026-11-25' });
    await pay('gem', 'gems', 2, { kind: 'admin', person: 'grown-up', batch: 'b1', week: '2026-11-25' });
    await pay('now', 'silver', 4, { kind: 'system', job: 'test' });
    const paid = journalWeekPaid({ ledger: t.ledger, studyDayFor });
    expect(await paid('kid-one', '2026-11-23')).toEqual({ silver: 6, gems: 2 });
    expect(await paid('kid-one', '2026-12-01')).toEqual({ silver: 4, gems: 0 });
    const r1 = await t.ledger.reverse(t.ledger.findByRef('late').id, { authorizedBy: { kind: 'admin', person: 'grown-up' } });
    expect(await paid('kid-one', '2026-11-23')).toEqual({ silver: 0, gems: 2 });
    await t.ledger.reverse(r1.txns[0].id, { authorizedBy: { kind: 'admin', person: 'grown-up' } });
    expect(await paid('kid-one', '2026-11-23')).toEqual({ silver: 6, gems: 2 });
  });
});
