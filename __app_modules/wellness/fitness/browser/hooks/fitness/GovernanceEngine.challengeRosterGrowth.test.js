/**
 * A rider who joins (or becomes a subject) while a zone challenge is running
 * must not raise the bar the riders were shown at the start.
 *
 * Field case 2026-11-27 18:54: "some warm" started with 3 subjects
 * (ceil(0.3 × 3) = 1, the toast said 1). A fourth rider's strap came online
 * during the floor pause; on resume the engine recomputed ceil(0.3 × 4) = 2,
 * so one rider alone in Warm for 24 s did not count, the challenge "failed" with a
 * logged 1/1, and the video locked until a second rider reached Warm.
 */
import { describe, it, expect } from 'vitest';
import { GovernanceEngine } from './GovernanceEngine.js';

const zoneRankMap = { cool: 0, active: 1, warm: 2, hot: 3 };
const zoneInfoMap = { warm: { id: 'warm', name: 'Warm' } };

function engineWith(activeParticipants) {
  const eng = new GovernanceEngine();
  eng.config = { exemptions: ['exempt_kid'], challenge_hold_seconds: 0 };
  eng._captureLatestInputs({ activeParticipants, guestIds: [], zoneRankMap, zoneInfoMap });
  eng._latestInputs.zoneRankMap = zoneRankMap;
  eng._latestInputs.zoneInfoMap = zoneInfoMap;
  return eng;
}

describe('GovernanceEngine — challenge bar is fixed at start', () => {
  it('a rider joining mid-challenge does not raise a "some" requirement', () => {
    const roster = ['rider_a', 'rider_b', 'rider_c', 'exempt_kid', 'rider_d'];
    const eng = engineWith(roster);
    const challenge = { zone: 'warm', rule: 'some', requiredCount: 1 };
    const zones = { rider_a: 'active', rider_b: 'active', rider_c: 'warm', exempt_kid: 'cool', rider_d: 'active' };

    const res = eng.evaluateChallengeZone(challenge, roster, zones, roster.length);

    expect(res.requiredCount).toBe(1);
    expect(res.satisfied).toBe(true);
    expect(res.metUsers).toEqual(['rider_c']);
  });

  it('a rider leaving mid-challenge still lowers the requirement', () => {
    const roster = ['rider_a', 'rider_c'];
    const eng = engineWith(roster);
    const challenge = { zone: 'warm', rule: 'all', requiredCount: 3 };

    const res = eng.evaluateChallengeZone(challenge, roster, { rider_a: 'warm', rider_c: 'warm' }, roster.length);

    expect(res.requiredCount).toBe(2);
    expect(res.satisfied).toBe(true);
  });

  it('without a stored count it uses the live roster as before', () => {
    const roster = ['rider_a', 'rider_b', 'rider_c', 'rider_d'];
    const eng = engineWith(roster);

    const res = eng.evaluateChallengeZone({ zone: 'warm', rule: 'some' }, roster,
      { rider_a: 'active', rider_b: 'active', rider_c: 'warm', rider_d: 'active' }, roster.length);

    expect(res.requiredCount).toBe(2);
    expect(res.satisfied).toBe(false);
  });
});
