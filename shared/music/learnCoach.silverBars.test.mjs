import { describe, expect, it } from 'vitest';
import { applyCoachEvent, coachFeedback, coachSummary, createCoachPlan, normalizeCertification, projectCoach, silverBarProgress, silverBarTake, silverBarWords } from './learnCoach.mjs';
import { OLD_SILVER_POLICY } from './__fixtures__/oldSilverPolicy.mjs';

const DAY = '2026-12-01';
const seg = (n) => ({ id: `p${n}`, inMeasure: (n - 1) * 4, outMeasure: n * 4 - 1, playableParts: ['rh', 'lh'] });
const planOf = (count, certification) => createCoachPlan({ scoreId: 'files:t.mxl', fingerprint: 'c', segments: Array.from({ length: count }, (_, i) => seg(i + 1)),
  tempoMap: [{ onsetQuarter: 0, bpm: 100 }], goldLadder: { minBpm: 40 }, ...(certification ? { certification } : {}) });
const take = (cleanliness, completeness = 1) => ({ status: 'completed', inputContractVersion: 'onsets-v1', criteria: { completeness, cleanliness, placement: 0.9 },
  diagnostics: { expected_notes: 10, matched_notes: Math.round(10 * completeness), wrong_notes: Math.round(10 * (1 - cleanliness)), missed_notes: Math.round(10 * (1 - completeness)) }, spans: {} });
let n = 0;
const play = (state, plan, task, result, dayKey = DAY) => applyCoachEvent(state, { id: `s${n += 1}`, type: 'outcome', task, result }, { plan, now: `${dayKey}T12:00:00Z`, dayKey });
const check = (plan, id) => plan.segments.find((s) => s.id === id).tasks.find((t) => t.assist === 'none');
const times = (state, plan, id, result, count, dayKey) => Array.from({ length: count }).reduce((acc) => play(acc, plan, check(plan, id), result, dayKey), state);
const view = (plan, state, dayKey = DAY) => projectCoach({ plan, state, dayKey });
const silverOf = (plan, state, id, dayKey = DAY) => view(plan, state, dayKey).certifications[id].silver;
const FAIL = take(0.5);

describe('Silver bars by unit size: a passage needs two checks, and one of them clean', () => {
  it('carries the unit kind, its bar and its allowance on the check', () => {
    const plan = planOf(1);
    expect(check(plan, 'p1')).toMatchObject({ unitKind: 'passage', required: 2, criteria: { completeness: 1, cleanliness: 1 }, allowance: { after: 5, cleanliness: 0.95 } });
  });
  it('one clean check does not certify; two clean checks do', () => {
    const plan = planOf(1);
    let state = play(undefined, plan, check(plan, 'p1'), take(1));
    expect(silverOf(plan, state, 'p1')).toBeNull();
    expect(state.silverBar.p1).toMatchObject({ clean: 1, allowed: 0 });
    state = play(state, plan, check(plan, 'p1'), take(1));
    expect(silverOf(plan, state, 'p1')).toMatchObject({ provenance: 'check' });
  });
  it('a take under 1.0 fails the bar, before any allowance', () => {
    const plan = planOf(1);
    const state = times(undefined, plan, 'p1', take(0.97), 2);
    expect(silverOf(plan, state, 'p1')).toBeNull();
    expect(state.silverBar?.p1).toBeUndefined();
    expect(state.silverFails.p1).toEqual({ dayKey: DAY, count: 2 });
  });
  it('after 5 failed checks in a day, a take at 0.95 or better counts as one of the two', () => {
    const plan = planOf(1);
    let state = times(undefined, plan, 'p1', FAIL, 4);
    // Four fails: the allowance is not open yet.
    state = play(state, plan, check(plan, 'p1'), take(0.96));
    expect(state.silverBar?.p1).toBeUndefined();
    expect(view(plan, state).segments[0].silverBar.allowanceOpen).toBe(true);
    // The fifth fail was the 0.96 above; now it is open, and a 0.96 counts.
    state = play(state, plan, check(plan, 'p1'), take(0.96));
    expect(state.silverBar.p1).toMatchObject({ clean: 0, allowed: 1 });
    state = play(state, plan, check(plan, 'p1'), take(1));
    expect(silverOf(plan, state, 'p1')).toMatchObject({ provenance: 'check' });
  });
  it('two allowance passes do not certify: one of the two must be fully clean', () => {
    const plan = planOf(1);
    let state = times(undefined, plan, 'p1', FAIL, 5);
    state = times(state, plan, 'p1', take(0.96), 2);
    expect(state.silverBar.p1).toMatchObject({ clean: 0, allowed: 2 });
    expect(silverOf(plan, state, 'p1')).toBeNull();
    state = play(state, plan, check(plan, 'p1'), take(1));
    expect(silverOf(plan, state, 'p1')).toMatchObject({ provenance: 'check' });
  });
  it('the allowance is judged at its own threshold, and a take under it still fails', () => {
    const plan = planOf(1);
    let state = times(undefined, plan, 'p1', FAIL, 5);
    state = play(state, plan, check(plan, 'p1'), take(0.9));
    expect(state.silverBar?.p1).toBeUndefined();
    expect(state.silverFails.p1.count).toBe(6);
  });
  it('failed checks are counted per day: a new day starts the count again', () => {
    const plan = planOf(1);
    let state = times(undefined, plan, 'p1', FAIL, 5);
    expect(view(plan, state).segments[0].silverBar.allowanceOpen).toBe(true);
    expect(view(plan, state, '2026-12-02').segments[0].silverBar.allowanceOpen).toBe(false);
    state = play(state, plan, check(plan, 'p1'), take(0.96), '2026-12-02');
    expect(state.silverBar?.p1).toBeUndefined();
    expect(state.silverFails.p1).toEqual({ dayKey: '2026-12-02', count: 1 });
  });
  it('while the allowance is open the check is judged at the lower threshold, so the verdict agrees with the count', () => {
    const plan = planOf(1);
    let state = times(undefined, plan, 'p1', FAIL, 5);
    const open = view(plan, state).segments[0].skills.find((t) => t.assist === 'none');
    expect(open.criteria.cleanliness).toBe(0.95);
    expect(view(plan, state, '2026-12-02').segments[0].skills.find((t) => t.assist === 'none').criteria.cleanliness).toBe(1);
    state = play(state, plan, check(plan, 'p1'), take(1));
    expect(state.silverBar.p1.clean).toBe(1);
  });
  it('a check that stops short (missing notes) is a fail whatever its cleanliness', () => {
    const plan = planOf(1);
    const state = play(undefined, plan, check(plan, 'p1'), take(1, 0.8));
    expect(state.silverFails.p1.count).toBe(1);
    expect(state.silverBar?.p1).toBeUndefined();
  });
});

describe('Silver bars: a pair needs one clean check, or one at 0.95 after five failures', () => {
  it('one clean check certifies the pair', () => {
    const plan = planOf(2);
    expect(check(plan, 'join:p1:p2')).toMatchObject({ unitKind: 'pair', required: 1, criteria: { cleanliness: 1 } });
    const state = play(undefined, plan, check(plan, 'join:p1:p2'), take(1));
    expect(silverOf(plan, state, 'join:p1:p2')).toMatchObject({ provenance: 'check' });
  });
  it('0.96 counts only after five failed checks that day', () => {
    const plan = planOf(2);
    let state = play(undefined, plan, check(plan, 'join:p1:p2'), take(0.96));
    expect(silverOf(plan, state, 'join:p1:p2')).toBeNull();
    state = times(state, plan, 'join:p1:p2', FAIL, 4);
    state = play(state, plan, check(plan, 'join:p1:p2'), take(0.96));
    expect(silverOf(plan, state, 'join:p1:p2')).toMatchObject({ provenance: 'check' });
    expect(state.silverBar['join:p1:p2']).toMatchObject({ clean: 0, allowed: 1 });
  });
});

describe('Silver bars: a wide join needs 0.9, with no allowance', () => {
  const plan = planOf(4);
  const wide = 'join:p1:p4';
  it('is wide: a join of joins', () => {
    expect(check(plan, wide)).toMatchObject({ unitKind: 'wide', required: 1, criteria: { cleanliness: 0.9 } });
    expect(check(plan, wide).allowance).toBeUndefined();
    expect(check(plan, 'join:p1:p2').unitKind).toBe('pair');
  });
  it('0.9 certifies and 0.85 does not, even after many failures', () => {
    let state = times(undefined, plan, wide, take(0.85), 8);
    expect(silverOf(plan, state, wide)).toBeNull();
    expect(view(plan, state).segments.find((s) => s.id === wide).silverBar.allowanceOpen).toBe(false);
    state = play(state, plan, check(plan, wide), take(0.9));
    expect(silverOf(plan, state, wide)).toMatchObject({ provenance: 'check' });
  });
});

describe('Silver bars: a certificate earned under the old bar keeps its coin but waits for the new one before Gold', () => {
  const plan = planOf(1);
  const oldPlan = planOf(1, OLD_SILVER_POLICY);
  // State as an old household has it: the achievement and counts, and no bar state (it did not exist).
  const oldState = (state) => { const { silverBar: _bar, silverFails: _fails, ...kept } = state; return kept; };
  const earnedOld = () => oldState(play(undefined, oldPlan, check(oldPlan, 'p1'), take(0.85)));
  it('is the same task key under both policies, so the achievement is kept', () => {
    expect(check(plan, 'p1').key).toBe(check(oldPlan, 'p1').key);
    expect(check(plan, 'p1').key).toBe(JSON.stringify(['silver-check', 'files:t.mxl', 'c', 0, 3, ['rh', 'lh']]));
  });
  it('keeps Silver, closes Gold, and recommends the Silver check as "silver-bar"', () => {
    const state = earnedOld();
    const p = view(plan, state);
    expect(p.certifications.p1.silver).toBeTruthy();
    expect(p.segments[0].silverGated).toBe(true);
    expect(p.gold.p1).toBeNull();
    expect(p.piece.nextGoldPassageId).toBeNull();
    expect(p.silverBarNext).toMatchObject({ passageId: 'p1', assist: 'none', reason: 'silver-bar', ready: false, label: 'Play it with no wrong notes to open Gold' });
    expect(coachSummary(p, { state }).silver).toBe(1);
  });
  it('opens Gold again once the new bar is met, without re-celebrating the coin', () => {
    let state = earnedOld();
    state = play(state, plan, check(plan, 'p1'), take(1));
    expect(view(plan, state).segments[0].silverGated).toBe(true);
    const before = state.achievements[check(plan, 'p1').key];
    state = play(state, plan, check(plan, 'p1'), take(1));
    const p = view(plan, state);
    expect(p.segments[0].silverGated).toBe(false);
    expect(p.piece.nextGoldPassageId).toBe('p1');
    expect(state.achievements[check(plan, 'p1').key]).toEqual(before);
  });
  it('a wide unit is asked once more, in its own words', () => {
    const wideOld = planOf(4, OLD_SILVER_POLICY);
    const widePlan = planOf(4);
    const state = oldState(['p1', 'p2', 'p3', 'p4', 'join:p1:p2', 'join:p3:p4', 'join:p1:p4'].reduce((acc, id) => play(acc, wideOld, check(wideOld, id), take(0.85)), undefined));
    const p = view(widePlan, state);
    const gated = p.segments.filter((s) => s.silverGated).map((s) => s.id);
    expect(gated).toContain('join:p1:p4');
    expect(silverBarWords('wide')).toBe('Play it once more to open Gold');
    expect(silverBarWords('pair')).toBe('Play it with no wrong notes to open Gold');
  });
});

describe('Silver bars: the words of a counted take', () => {
  const plan = planOf(1);
  const bar = (state, dayKey = DAY) => silverBarProgress(check(plan, 'p1'), state, dayKey);
  it('says one check of two counts, and the allowance in its own words', () => {
    expect(coachFeedback(take(1), check(plan, 'p1'), { bar: bar(undefined) })).toMatchObject({ reason: 'silver-count', title: 'That one counts' });
    const open = times(undefined, plan, 'p1', FAIL, 5);
    expect(coachFeedback(take(0.96), check(plan, 'p1'), { bar: bar(open) })).toMatchObject({ reason: 'silver-allowed', title: 'Close enough: that one counts' });
    const almost = play(undefined, plan, check(plan, 'p1'), take(1));
    expect(coachFeedback(take(1), check(plan, 'p1'), { bar: bar(almost) })).toMatchObject({ reason: 'silver' });
    expect(coachFeedback(take(0.9), check(plan, 'p1'), { bar: bar(undefined) })).toMatchObject({ reason: 'notes' });
  });
  it('silverBarTake reports what a take did and whether the bar is met after it', () => {
    expect(silverBarTake(bar(undefined), take(1))).toMatchObject({ counted: 'clean', clean: 1, met: false });
    expect(silverBarTake(bar(play(undefined, plan, check(plan, 'p1'), take(1))), take(1))).toMatchObject({ counted: 'clean', met: true });
    expect(silverBarTake(bar(undefined), take(0.97))).toMatchObject({ counted: null, met: false });
  });
});

describe('Silver bars: configuration', () => {
  it('nested overrides merge over the defaults, per unit and per field', () => {
    const silver = normalizeCertification({ silver: { passage: { checkPasses: 3 }, pair: { allowance: { after: 8 } } } }).silver;
    expect(silver.passage).toEqual({ cleanliness: 1, checkPasses: 3, allowance: { after: 5, cleanliness: 0.95 } });
    expect(silver.pair.allowance).toEqual({ after: 8, cleanliness: 0.95 });
    expect(silver.wide).toEqual({ cleanliness: 0.9, checkPasses: 1, allowance: null });
  });
  it('the old flat keys feed wide only, and only while wide is absent', () => {
    expect(normalizeCertification({ silver: { cleanliness: 0.8, checkPasses: 2 } }).silver)
      .toMatchObject({ wide: { cleanliness: 0.8, checkPasses: 2 }, passage: { cleanliness: 1, checkPasses: 2 }, pair: { cleanliness: 1, checkPasses: 1 } });
    expect(normalizeCertification({ silver: { cleanliness: 0.8, wide: { checkPasses: 2 } } }).silver.wide).toEqual({ cleanliness: 0.9, checkPasses: 2, allowance: null });
  });
  it('invalid values fall back to the defaults', () => {
    const silver = normalizeCertification({ silver: { passage: { cleanliness: 4, checkPasses: 2.5, allowance: { after: 0, cleanliness: -1 } }, pair: 'x', wide: { cleanliness: 'a' } } }).silver;
    expect(silver.passage).toEqual({ cleanliness: 1, checkPasses: 2, allowance: { after: 5, cleanliness: 0.95 } });
    expect(silver.pair).toEqual({ cleanliness: 1, checkPasses: 1, allowance: { after: 5, cleanliness: 0.95 } });
    expect(silver.wide.cleanliness).toBe(0.9);
  });
  it('an explicit null allowance turns it off', () => {
    expect(normalizeCertification({ silver: { passage: { allowance: null } } }).silver.passage.allowance).toBeNull();
  });
});
