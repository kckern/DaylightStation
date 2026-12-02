import { describe, expect, it } from 'vitest';
import { applyCoachEvent, CERTIFICATION_DEFAULTS, coachFeedback, coachSummary, createCoachPlan, normalizeCertification, passageProgress, projectCoach, silverBarProgress, silverBarTake, silverBarWords } from './learnCoach.mjs';
import { OLD_SILVER_POLICY } from './__fixtures__/oldSilverPolicy.mjs';
import { passageAccess, stepAccess } from './learnSkipping.mjs';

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
    expect(check(plan, 'p1')).toMatchObject({ unitKind: 'passage', required: 2, criteria: { completeness: 1, cleanliness: 1 }, allowance: { after: 3, cleanliness: 0.95 } });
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
  it('after 3 failed checks in a day, a take at 0.95 or better counts as one of the two', () => {
    const plan = planOf(1);
    let state = times(undefined, plan, 'p1', FAIL, 2);
    // Two fails: the allowance is not open yet.
    state = play(state, plan, check(plan, 'p1'), take(0.96));
    expect(state.silverBar?.p1).toBeUndefined();
    expect(view(plan, state).segments[0].silverBar.allowanceOpen).toBe(true);
    // The third fail was the 0.96 above; now it is open, and a 0.96 counts.
    state = play(state, plan, check(plan, 'p1'), take(0.96));
    expect(state.silverBar.p1).toMatchObject({ clean: 0, allowed: 1 });
    state = play(state, plan, check(plan, 'p1'), take(1));
    expect(silverOf(plan, state, 'p1')).toMatchObject({ provenance: 'check' });
  });
  it('two allowance passes do not certify: one of the two must be fully clean', () => {
    const plan = planOf(1);
    let state = times(undefined, plan, 'p1', FAIL, 3);
    state = times(state, plan, 'p1', take(0.96), 2);
    // The second allowance take cannot count (one of the two must be clean): it is close, not a second pass.
    expect(state.silverBar.p1).toMatchObject({ clean: 0, allowed: 1 });
    expect(silverOf(plan, state, 'p1')).toBeNull();
    state = play(state, plan, check(plan, 'p1'), take(1));
    expect(silverOf(plan, state, 'p1')).toMatchObject({ provenance: 'check' });
  });
  it('the allowance is judged at its own threshold, and a take under it still fails', () => {
    const plan = planOf(1);
    let state = times(undefined, plan, 'p1', FAIL, 3);
    state = play(state, plan, check(plan, 'p1'), take(0.9));
    expect(state.silverBar?.p1).toBeUndefined();
    expect(state.silverFails.p1.count).toBe(4);
  });
  it('failed checks are counted per day: a new day starts the count again', () => {
    const plan = planOf(1);
    let state = times(undefined, plan, 'p1', FAIL, 3);
    expect(view(plan, state).segments[0].silverBar.allowanceOpen).toBe(true);
    expect(view(plan, state, '2026-12-02').segments[0].silverBar.allowanceOpen).toBe(false);
    state = play(state, plan, check(plan, 'p1'), take(0.96), '2026-12-02');
    expect(state.silverBar?.p1).toBeUndefined();
    expect(state.silverFails.p1).toEqual({ dayKey: '2026-12-02', count: 1 });
  });
  it('while the allowance is open the check is judged at the lower threshold, so the verdict agrees with the count', () => {
    const plan = planOf(1);
    let state = times(undefined, plan, 'p1', FAIL, 3);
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

describe('Silver bars: a pair needs one clean check, or one at 0.95 after three failures', () => {
  const plan = planOf(4);
  const pair = 'join:p1:p2';
  it('one clean check certifies the pair', () => {
    expect(check(plan, pair)).toMatchObject({ unitKind: 'pair', required: 1, criteria: { cleanliness: 1 } });
    const state = play(undefined, plan, check(plan, pair), take(1));
    expect(silverOf(plan, state, pair)).toMatchObject({ provenance: 'check' });
  });
  it('0.96 counts only after three failed checks that day', () => {
    let state = play(undefined, plan, check(plan, pair), take(0.96));
    expect(silverOf(plan, state, pair)).toBeNull();
    state = times(state, plan, pair, FAIL, 1);
    expect(view(plan, state).segments.find((s) => s.id === pair).silverBar.allowanceOpen).toBe(false);
    state = times(state, plan, pair, FAIL, 1);
    state = play(state, plan, check(plan, pair), take(0.96));
    expect(silverOf(plan, state, pair)).toMatchObject({ provenance: 'check' });
    expect(state.silverBar[pair]).toMatchObject({ clean: 0, allowed: 1 });
  });
  it('the final join is wide even when it joins only two passages', () => {
    const two = planOf(2);
    expect(check(two, 'join:p1:p2')).toMatchObject({ unitKind: 'wide', criteria: { cleanliness: 0.9 } });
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
  // Silver earned under the old bar on an earlier day (an old household), so today's Gold is not held for it.
  const earnedOld = () => oldState(play(undefined, oldPlan, check(oldPlan, 'p1'), take(0.85), '2026-11-30'));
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
    expect(p.piece.nextPassageId).toBe('p1');
    expect(p.recommended).toMatchObject({ passageId: 'p1', assist: 'none', reason: 'silver-bar', ready: false, label: 'Play it with no wrong notes to open Gold' });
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
    expect(p.piece.nextPassageId).toBe('p1');
    expect(state.achievements[check(plan, 'p1').key]).toEqual(before);
  });
  it('a wide unit is asked once more, in its own words', () => {
    const wideOld = planOf(5, OLD_SILVER_POLICY);
    const widePlan = planOf(5);
    const state = oldState(['p1', 'p2', 'p3', 'p4', 'p5', 'join:p1:p2', 'join:p3:p4', 'join:p1:p4', 'join:p1:p5'].reduce((acc, id) => play(acc, wideOld, check(wideOld, id), take(0.85)), undefined));
    const p = view(widePlan, state);
    const gated = p.segments.filter((s) => s.silverGated).map((s) => s.id);
    expect(gated).toContain('join:p1:p4');
    // The final join has no Gold to open, so it is never gated, listed, or worded "to open Gold".
    expect(gated).not.toContain('join:p1:p5');
    expect(silverBarWords('wide')).toBe('Play it once more to open Gold');
    expect(silverBarWords('pair')).toBe('Play it with no wrong notes to open Gold');
  });
});

describe('Silver bars: the words of a counted take', () => {
  const plan = planOf(1);
  const bar = (state, dayKey = DAY) => silverBarProgress(check(plan, 'p1'), state, dayKey);
  it('says one check of two counts, and the allowance in its own words', () => {
    expect(coachFeedback(take(1), check(plan, 'p1'), { bar: bar(undefined) })).toMatchObject({ reason: 'silver-count', title: 'That one counts' });
    const open = times(undefined, plan, 'p1', FAIL, 3);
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
    expect(silver.passage).toEqual({ cleanliness: 1, checkPasses: 3, allowance: { after: 3, cleanliness: 0.95 } });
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
    expect(silver.passage).toEqual({ cleanliness: 1, checkPasses: 2, allowance: { after: 3, cleanliness: 0.95 } });
    expect(silver.pair).toEqual({ cleanliness: 1, checkPasses: 1, allowance: { after: 3, cleanliness: 0.95 } });
    expect(silver.wide.cleanliness).toBe(0.9);
  });
  it('an explicit null allowance turns it off', () => {
    expect(normalizeCertification({ silver: { passage: { allowance: null } } }).silver.passage.allowance).toBeNull();
  });
});

describe('Silver bars: edge cases', () => {
  it('an allowance take counts only while it moves a passage toward met; then it is close, not a failure', () => {
    const plan = planOf(1);
    let state = times(undefined, plan, 'p1', FAIL, 3);
    state = play(state, plan, check(plan, 'p1'), take(0.96));
    expect(state.silverBar.p1).toMatchObject({ allowed: 1 });
    const before = view(plan, state).segments[0];
    // One of the two must be clean: a second allowance take cannot count, and the verdict threshold is back to the bar.
    expect(before.silverBar.allowanceUsable).toBe(false);
    expect(before.skills.find((t) => t.assist === 'none').criteria.cleanliness).toBe(1);
    expect(silverBarTake(before.silverBar, take(0.96))).toMatchObject({ counted: null, close: true });
    expect(coachFeedback(take(0.96), check(plan, 'p1'), { bar: before.silverBar })).toMatchObject({ reason: 'silver-close', title: 'Close: now one with no wrong notes' });
    const failsBefore = state.silverFails.p1.count;
    state = play(state, plan, check(plan, 'p1'), take(0.96));
    expect(state.silverBar.p1).toMatchObject({ clean: 0, allowed: 1 });
    expect(state.silverFails.p1.count).toBe(failsBefore);
    state = play(state, plan, check(plan, 'p1'), take(1));
    expect(silverOf(plan, state, 'p1')).toMatchObject({ provenance: 'check' });
  });

  it('a pair that needs two checks may be met by the allowance alone, since it has no clean-check rule', () => {
    const plan = planOf(4, { silver: { pair: { checkPasses: 2 } } });
    const id = 'join:p1:p2';
    let state = times(undefined, plan, id, FAIL, 3);
    state = play(state, plan, check(plan, id), take(0.96));
    expect(silverOf(plan, state, id)).toBeNull();
    state = play(state, plan, check(plan, id), take(0.96));
    expect(state.silverBar[id]).toMatchObject({ allowed: 2 });
    expect(silverOf(plan, state, id)).toMatchObject({ provenance: 'check' });
  });

  it('recovery drills of a failed check do not inherit the bar, and failed checks still open the allowance around them', () => {
    const plan = planOf(1);
    let state = times(undefined, plan, 'p1', take(0.5, 0.5), 2);
    const drill = view(plan, state).recommended;
    expect(drill.depth).toBeGreaterThan(0);
    expect(drill.criteria.cleanliness).toBe(0.8);
    expect(drill.unitKind).toBeUndefined();
    expect(drill.allowance).toBeUndefined();
    state = play(state, plan, drill, take(1));
    state = times(state, plan, 'p1', take(0.5, 0.5), 1);
    expect(state.silverFails.p1.count).toBe(3);
    expect(view(plan, state).segments[0].silverBar.allowanceOpen).toBe(true);
  });

  const oldGated = (count = 1) => {
    const oldPlan = planOf(count, OLD_SILVER_POLICY);
    const { silverBar: _b, silverFails: _f, ...state } = ['p1', 'p2'].slice(0, count).reduce((acc, id) => play(acc, oldPlan, check(oldPlan, id), take(0.85)), undefined);
    return state;
  };

  it('locks the Gold steps of a gated unit in every skipping mode', () => {
    const plan = planOf(1);
    const segment = view(plan, oldGated()).segments[0];
    expect(segment.silverGated).toBe(true);
    const gold = segment.skills.find((t) => t.track === 'gold' && !t.rhythm && t.mode === 'cued');
    for (const mode of ['strict', 'open-to-silver', 'open']) expect(stepAccess(segment, gold, mode)).toBe('locked');
    expect(passageAccess(segment, 'open')[check(plan, 'p1').key]).toBe('open');
  });

  it('a gated unit offers "come back later" after two checks missed in a row today', () => {
    const plan = planOf(1);
    let state = oldGated();
    expect(view(plan, state).canSetAside.p1).toBe(false);
    state = play(state, plan, check(plan, 'p1'), take(0.5));
    expect(view(plan, state).canSetAside.p1).toBe(false);
    state = play(state, plan, check(plan, 'p1'), take(0.5));
    expect(view(plan, state).canSetAside.p1).toBe(true);
    expect(view(plan, state, '2026-12-02').canSetAside.p1).toBe(false);
  });

  it('says "Gold is open" (no coin) when a gated unit meets its bar again', () => {
    const plan = planOf(1);
    let state = oldGated();
    state = play(state, plan, check(plan, 'p1'), take(1));
    const segment = view(plan, state).segments[0];
    expect(coachFeedback(take(1), check(plan, 'p1'), { bar: segment.silverBar })).toMatchObject({ reason: 'gold-open', title: 'Gold is open' });
  });
});

// "Almost on your own" (2026-12-02, owner): a child passed `together` at 80% with 8 wrong notes, then faced two checks with no
// wrong key over 39 notes; his best was 94%. A free step at 95%, notes still shown, bridges the two, and the allowance opens sooner.
describe('Almost on your own: a 95% step before the Silver check', () => {
  const skillsOf = (plan, id) => plan.segments.find((s) => s.id === id).tasks.map((t) => t.skill);
  const stepOf = (plan, id, skill) => plan.segments.find((s) => s.id === id).tasks.find((t) => t.skill === skill);
  const good = take(1);
  it('a passage ladder runs together → nearly → silver; a pair has it, a wide join does not', () => {
    const plan = planOf(4);
    const skills = skillsOf(plan, 'p1');
    expect(skills.slice(skills.indexOf('together'), skills.indexOf('together') + 3)).toEqual(['together', 'nearly', 'silver']);
    expect(stepOf(plan, 'p1', 'nearly')).toMatchObject({ label: 'Almost on your own', mode: 'free', track: 'silver', parts: ['rh', 'lh'],
      criteria: { completeness: 1, cleanliness: 0.95 }, required: 1 });
    expect(stepOf(plan, 'p1', 'nearly').assist).toBeUndefined();
    const pair = skillsOf(plan, 'join:p1:p2');
    expect(pair.slice(pair.indexOf('together'), pair.indexOf('together') + 3)).toEqual(['together', 'nearly', 'silver']);
    expect(skillsOf(plan, 'join:p1:p4')).not.toContain('nearly');
    expect(skillsOf(planOf(2), 'join:p1:p2')).not.toContain('nearly');
  });
  it('a one-part passage runs notes → nearly → silver', () => {
    const plan = createCoachPlan({ scoreId: 'files:t.mxl', fingerprint: 'c', segments: [{ id: 'm1-4', inMeasure: 0, outMeasure: 3, playableParts: ['rh'] }],
      tempoMap: [{ onsetQuarter: 0, bpm: 100 }], goldLadder: { minBpm: 40 } });
    expect(skillsOf(plan, 'm1-4').slice(0, 3)).toEqual(['notes', 'nearly', 'silver']);
  });
  it('a unit whose Silver bar is not 1.0 gets no nearly step; an authored ladder is left alone', () => {
    expect(skillsOf(planOf(1, { silver: { passage: { cleanliness: 0.9 } } }), 'p1')).not.toContain('nearly');
    const authored = createCoachPlan({ scoreId: 'files:t.mxl', fingerprint: 'c', authoredLadder: true, tempoMap: [{ onsetQuarter: 0, bpm: 100 }],
      segments: [{ ...seg(1), ladder: [{ id: 'together', label: 'Together', effectiveParts: ['rh', 'lh'], mode: 'free', sets: 1, reps: 1, completes: 'passage' }] }] });
    expect(skillsOf(authored, 'p1')).toEqual(['together']);
  });
  it('a learner past together lands on nearly and keeps his record', () => {
    const plan = createCoachPlan({ scoreId: 'files:t.mxl', fingerprint: 'c', segments: [{ id: 'm9-12', inMeasure: 8, outMeasure: 11, playableParts: ['rh', 'lh'] }],
      tempoMap: [{ onsetQuarter: 0, bpm: 100 }], goldLadder: { minBpm: 40 } });
    // Together passed at 80% clean (8 wrong notes of 40): enough for the step, not for nearly.
    const hands = [['right', 1], ['left', 1], ['together', 0.8]].reduce((s, [skill, clean]) => play(s, plan, stepOf(plan, 'm9-12', skill), take(clean)), undefined);
    expect(hands.achievements[stepOf(plan, 'm9-12', 'nearly').key]).toBeUndefined();
    const state = { ...hands, silverFails: { 'm9-12': { dayKey: DAY, count: 2 } } };
    const before = structuredClone(state);
    const p = view(plan, state);
    expect(p.recommended).toMatchObject({ skill: 'nearly', passageId: 'm9-12' });
    expect(state.achievements).toEqual(before.achievements);
    expect(state.silverFails).toEqual(before.silverFails);
    expect(Object.keys(state.achievements)).toContain(stepOf(plan, 'm9-12', 'together').key);
    // Passing it at 95% leads to the check, the failed checks still counted toward the allowance.
    const after = play(state, plan, stepOf(plan, 'm9-12', 'nearly'), take(0.96));
    expect(view(plan, after).recommended).toMatchObject({ skill: 'silver', passageId: 'm9-12' });
    expect(after.silverFails).toEqual(before.silverFails);
    expect(after.achievements[stepOf(plan, 'm9-12', 'together').key]).toEqual(before.achievements[stepOf(plan, 'm9-12', 'together').key]);
  });
  it('a take under 95% does not pass nearly', () => {
    const plan = planOf(1);
    const hands = [['right', 1], ['left', 1], ['together', 0.8]].reduce((s, [skill, clean]) => play(s, plan, stepOf(plan, 'p1', skill), take(clean)), undefined);
    const state = play(hands, plan, stepOf(plan, 'p1', 'nearly'), take(0.9));
    expect(state.achievements[stepOf(plan, 'p1', 'nearly').key]).toBeUndefined();
    expect(view(plan, state).segments[0].skills.find((t) => t.skill === 'nearly').ready).toBe(false);
  });
  it('a together take at 95% or better proves nearly too: the child goes straight to the check', () => {
    const plan = planOf(1);
    const state = [['right', 1], ['left', 1], ['together', 1]].reduce((s, [skill, clean]) => play(s, plan, stepOf(plan, 'p1', skill), take(clean)), undefined);
    expect(state.achievements[stepOf(plan, 'p1', 'nearly').key]).toBeTruthy();
    expect(view(plan, state).recommended).toMatchObject({ skill: 'silver', passageId: 'p1' });
  });
  it('a unit already Silver gains no open step', () => {
    const plan = planOf(1);
    const state = times(undefined, plan, 'p1', good, 2);
    const p = view(plan, state);
    const progress = passageProgress(p.segments[0]);
    expect(progress.state).toBe('silver');
    expect(progress.steps.done).toBe(progress.steps.total);
    expect(p.segments[0].skills.find((t) => t.skill === 'nearly').ready).toBe(true);
    expect(p.recommended?.skill).not.toBe('nearly');
  });
  it('the passage and pair allowances open after 3 failed checks', () => {
    expect(CERTIFICATION_DEFAULTS.silver.passage.allowance.after).toBe(3);
    expect(CERTIFICATION_DEFAULTS.silver.pair.allowance.after).toBe(3);
    const plan = planOf(1);
    expect(silverBarProgress(check(plan, 'p1'), times(undefined, plan, 'p1', FAIL, 2), DAY).allowanceOpen).toBe(false);
    expect(silverBarProgress(check(plan, 'p1'), times(undefined, plan, 'p1', FAIL, 3), DAY).allowanceOpen).toBe(true);
  });
  it('a drill of nearly is note practice at the note steps\' 80%; nearly itself still asks 95%', () => {
    const plan = planOf(1);
    const hands = [['right', 1], ['left', 1], ['together', 0.8]].reduce((s, [skill, clean]) => play(s, plan, stepOf(plan, 'p1', skill), take(clean)), undefined);
    let state = play(play(hands, plan, stepOf(plan, 'p1', 'nearly'), take(0.9)), plan, stepOf(plan, 'p1', 'nearly'), take(0.9));
    const drill = view(plan, state).recommended;
    expect(drill).toMatchObject({ skill: 'nearly', passageId: 'p1' });
    expect(drill.depth).toBeGreaterThan(0);
    expect(drill.criteria.cleanliness).toBe(0.8);
    expect(drill.key).not.toBe(stepOf(plan, 'p1', 'nearly').key);
    expect(stepOf(plan, 'p1', 'nearly').criteria.cleanliness).toBe(0.95);
    // A missed drill of the drill keeps 80%.
    state = play(play(state, plan, drill, take(0.5, 0.5)), plan, drill, take(0.5, 0.5));
    const deeper = view(plan, state).recommended;
    expect(deeper).toMatchObject({ skill: 'nearly', passageId: 'p1' });
    expect(deeper.depth).toBeGreaterThan(drill.depth);
    expect(deeper.criteria.cleanliness).toBe(0.8);
  });
  it('no nearly step when the note steps already ask 95% or more', () => {
    const at = (cleanliness) => createCoachPlan({ scoreId: 'files:t.mxl', fingerprint: 'c', segments: [seg(1)], criteria: { cleanliness },
      tempoMap: [{ onsetQuarter: 0, bpm: 100 }], goldLadder: { minBpm: 40 } }).segments[0].tasks.map((t) => t.skill);
    expect(at(0.95)).not.toContain('nearly');
    expect(at(1)).not.toContain('nearly');
    expect(at(0.9)).toContain('nearly');
  });
});
