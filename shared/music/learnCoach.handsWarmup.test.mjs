import { describe, expect, it } from 'vitest';
import { OLD_SILVER_POLICY } from './__fixtures__/oldSilverPolicy.mjs';
import { applyCoachEvent, createCoachPlan, projectCoach } from './learnCoach.mjs';

// R5, the hands warm-up (2026-12-02): a passage whose hands were learned on an earlier day and that comes back to join them
// plays each hand once first. ops:docs/superpowers/plans (2026-12-02 learn hands-on-keys and trouble bars, Task 7)
const EARLIER = '2026-11-23';
const TODAY = '2026-12-02';
const one = [{ id: 'tail', inMeasure: 5, outMeasure: 8, playableParts: ['rh', 'lh'] }];
const two = [{ id: 'a', inMeasure: 0, outMeasure: 3, playableParts: ['rh', 'lh'] }, { id: 'b', inMeasure: 4, outMeasure: 7, playableParts: ['rh', 'lh'] }];
const planOf = (segments = one, extra = {}) => createCoachPlan({ scoreId: 'files:t.mxl', fingerprint: 'c', segments, tempoMap: [{ onsetQuarter: 0, bpm: 50 }],
  certification: { ...OLD_SILVER_POLICY }, ...extra });
const good = { status: 'completed', inputContractVersion: 'onsets-v1', criteria: { completeness: 1, cleanliness: 0.95, placement: 0.9 },
  diagnostics: { expected_notes: 12, matched_notes: 12, wrong_notes: 0, missed_notes: 0 }, spans: {} };
const missed = { ...good, criteria: { completeness: 0.75, cleanliness: 0.6, placement: 0.4 }, diagnostics: { expected_notes: 12, matched_notes: 9, wrong_notes: 3, missed_notes: 3 } };
const silent = { ...good, criteria: { completeness: 0, cleanliness: 0, placement: 0 }, diagnostics: { expected_notes: 12, matched_notes: 0, wrong_notes: 0, missed_notes: 12 } };

let n = 0;
const event = (state, plan, payload, dayKey) => applyCoachEvent(state, { id: `h${n += 1}`, ...payload }, { plan, now: `${dayKey}T12:00:00Z`, dayKey });
const play = (state, plan, task, result, dayKey) => event(state, plan, { type: 'outcome', task, result }, dayKey);
const view = (plan, state, dayKey = TODAY) => projectCoach({ plan, state, dayKey });
const step = (plan, id, skill) => plan.tasks.find((t) => t.passageId === id && t.skill === skill);
// Each hand passed once on `dayKey`, then a missed take of both hands: the Silent Night m0-3 day.
const handsThenMiss = (state, plan, id, dayKey = EARLIER) =>
  play(play(play(state, plan, step(plan, id, 'right'), good, dayKey), plan, step(plan, id, 'left'), good, dayKey), plan, step(plan, id, 'together'), missed, dayKey);

describe('R5: rejoining the hands on a later day starts with each hand', () => {
  it('right hand, then left hand, then the step; the warm-ups prove nothing', () => {
    const plan = planOf();
    const state = handsThenMiss(undefined, plan, 'tail');
    expect(state.achievements[step(plan, 'tail', 'right').key]).toBeTruthy();
    expect(state.achievements[step(plan, 'tail', 'left').key]).toBeTruthy();
    const first = view(plan, state).recommended;
    expect(first).toMatchObject({ skill: 'hands-warm-up', reason: 'hands-warm-up', label: 'Warm up: right hand', parts: ['rh'], mode: 'free',
      track: 'silver', depth: 0, passageId: 'tail', range: { start: 5, end: 8 } });
    // Its own key: never the right-hand step it resembles.
    expect(JSON.parse(first.key).at(-1)).toEqual(['hands-warm-up', 'rh']);
    expect(plan.tasks.some((t) => t.key === first.key)).toBe(false);
    const afterRight = play(state, plan, first, good, TODAY);
    expect(afterRight.handWarmups).toEqual({ tail: { dayKey: TODAY, parts: ['rh'] } });
    const second = view(plan, afterRight).recommended;
    expect(second).toMatchObject({ skill: 'hands-warm-up', label: 'Warm up: left hand', parts: ['lh'] });
    const afterLeft = play(afterRight, plan, second, good, TODAY);
    expect(view(plan, afterLeft).recommended).toMatchObject({ skill: 'together', passageId: 'tail' });
    for (const after of [afterRight, afterLeft]) {
      expect(after.evidence).toEqual(state.evidence);
      expect(after.achievements).toEqual(state.achievements);
      expect(after.counts).toEqual(state.counts);
    }
    // The next household day, it is asked again.
    expect(view(plan, afterLeft, '2026-12-03').recommended).toMatchObject({ skill: 'hands-warm-up', parts: ['rh'] });
  });

  it('a missed warm-up take still clears it; a take with no notes received does not', () => {
    const plan = planOf();
    const state = handsThenMiss(undefined, plan, 'tail');
    const warm = view(plan, state).recommended;
    const quiet = play(state, plan, warm, silent, TODAY);
    expect(view(plan, quiet).recommended).toMatchObject({ skill: 'hands-warm-up', parts: ['rh'] });
    const poor = play(play(state, plan, warm, missed, TODAY), plan, warm, missed, TODAY);
    const p = view(plan, poor);
    expect(p.recommended).toMatchObject({ skill: 'hands-warm-up', parts: ['lh'] });
    // Never a step-back, a set-aside or a regression.
    expect(poor.resume ?? null).toEqual(state.resume ?? null);
    expect(p.canSetAside.tail).toBe(false);
    expect(poor.regressions).toEqual(state.regressions);
  });

  it('choosing a hands warm-up writes nothing', () => {
    const plan = planOf();
    const state = handsThenMiss(undefined, plan, 'tail');
    const warm = view(plan, state).recommended;
    expect(event(state, plan, { type: 'selection', task: warm }, TODAY)).toBe(state);
  });

  it('a both-hands drill saved on an earlier day waits behind the hands warm-up, then resumes', () => {
    const plan = planOf();
    // Two missed takes of both hands on the earlier day leave a recovery drill to resume.
    const state = play(handsThenMiss(undefined, plan, 'tail'), plan, step(plan, 'tail', 'together'), missed, EARLIER);
    expect(state.resume?.depth).toBeGreaterThan(0);
    const drill = state.resume;
    const first = view(plan, state).recommended;
    expect(first).toMatchObject({ reason: 'hands-warm-up', parts: ['rh'] });
    const afterRight = play(state, plan, first, missed, TODAY);
    expect(view(plan, afterRight).recommended).toMatchObject({ reason: 'hands-warm-up', parts: ['lh'] });
    const afterLeft = play(afterRight, plan, view(plan, afterRight).recommended, good, TODAY);
    expect(afterLeft.resume).toEqual(drill);
    expect(view(plan, afterLeft).recommended.key).toBe(drill.key);
  });

  it('a drill started today is never preceded by the warm-up', () => {
    const plan = planOf();
    // The warm-up was due, but the child chose both hands directly and missed twice: the drill they earned today goes on.
    const state = play(play(handsThenMiss(undefined, plan, 'tail'), plan, step(plan, 'tail', 'together'), missed, TODAY),
      plan, step(plan, 'tail', 'together'), missed, TODAY);
    expect(state.resume?.depth).toBeGreaterThan(0);
    expect(view(plan, state).recommended.key).toBe(state.resume.key);
  });

  it('hands earned today: no warm-up', () => {
    const plan = planOf();
    const state = handsThenMiss(undefined, plan, 'tail', TODAY);
    expect(view(plan, state).recommended).toMatchObject({ skill: 'together' });
  });

  it('a hand played today: no warm-up', () => {
    const plan = planOf();
    const state = play(handsThenMiss(undefined, plan, 'tail'), plan, step(plan, 'tail', 'right'), missed, TODAY);
    expect(view(plan, state).recommended).toMatchObject({ skill: 'together' });
  });

  it('a passage with Silver, a join, or an authored ladder never gets one', () => {
    // Silver: the passage is off the Bronze lap; its R4 warm-up is Gold's business.
    const plan = planOf(two);
    const silvered = ['right', 'left', 'together', 'silver'].reduce((s, skill) => play(s, plan, step(plan, 'a', skill), good, EARLIER), undefined);
    const withB = ['right', 'left', 'together', 'silver'].reduce((s, skill) => play(s, plan, step(plan, 'b', skill), good, EARLIER), silvered);
    // The join: its hands learned on an earlier day, both hands missed.
    const join = handsThenMiss(withB, plan, 'join:a:b');
    const p = view(plan, join);
    expect(p.recommended).toMatchObject({ passageId: 'join:a:b', skill: 'together' });
    expect(Object.values(p.handsWarmUp).every((task) => task === null)).toBe(true);
    // An authored ladder whose steps are named like the generated ones.
    const authored = planOf([{ ...one[0], ladder: [
      { id: 'right', label: 'Right', effectiveParts: ['rh'], mode: 'free', sets: 1, reps: 1 },
      { id: 'left', label: 'Left', effectiveParts: ['lh'], mode: 'free', sets: 1, reps: 1 },
      { id: 'together', label: 'Together', effectiveParts: ['rh', 'lh'], mode: 'free', sets: 1, reps: 2, completes: 'passage' }] }], { authoredLadder: true });
    const ladderState = handsThenMiss(undefined, authored, 'tail');
    expect(view(authored, ladderState).recommended?.reason).not.toBe('hands-warm-up');
  });

  it('with the check next but together already achieved: no warm-up', () => {
    const plan = planOf();
    const state = play(play(play(undefined, plan, step(plan, 'tail', 'right'), good, EARLIER), plan, step(plan, 'tail', 'left'), good, EARLIER),
      plan, step(plan, 'tail', 'together'), good, EARLIER);
    expect(view(plan, state).recommended).toMatchObject({ skill: 'silver', passageId: 'tail' });
  });

  it('`handsWarmUp` names each passage\'s warm-up, the same task `recommended` names', () => {
    const plan = planOf();
    const p = view(plan, handsThenMiss(undefined, plan, 'tail'));
    expect(p.handsWarmUp.tail?.key).toBe(p.recommended.key);
  });

  it('nearly ("Almost on your own") is a both-hands step: it waits behind the warm-up while together has no achievement', () => {
    // The default bars (a passage's check at 1.0) give the ladder its nearly step.
    const plan = createCoachPlan({ scoreId: 'files:t.mxl', fingerprint: 'c', segments: one, tempoMap: [{ onsetQuarter: 0, bpm: 50 }] });
    expect(plan.segments[0].tasks.map((t) => t.skill).slice(0, 5)).toEqual(['right', 'left', 'together', 'nearly', 'silver']);
    const state = play(play(undefined, plan, step(plan, 'tail', 'right'), good, EARLIER), plan, step(plan, 'tail', 'left'), good, EARLIER);
    // Together carried by the old ladder's record (no achievement), so nearly is the next step.
    const legacy = { learn: { passages: { tail: { rungs: { together: { passCount: 6 } } } } } };
    const p = projectCoach({ plan, state, legacy, dayKey: TODAY });
    expect(p.segments[0].skills.find((t) => t.skill === 'together').ready).toBe(true);
    expect(p.recommended).toMatchObject({ skill: 'hands-warm-up', parts: ['rh'] });
    const warmed = play(play(state, plan, p.recommended, good, TODAY), plan, { ...p.recommended, ...projectCoach({ plan, state: play(state, plan, p.recommended, good, TODAY), legacy, dayKey: TODAY }).recommended }, good, TODAY);
    expect(projectCoach({ plan, state: warmed, legacy, dayKey: TODAY }).recommended).toMatchObject({ skill: 'nearly', passageId: 'tail' });
  });
});
