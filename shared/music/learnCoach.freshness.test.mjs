import { describe, expect, it } from 'vitest';
import { OLD_SILVER_POLICY } from './__fixtures__/oldSilverPolicy.mjs';
import { applyCoachEvent, createCoachPlan, makeCoachTask, projectCoach } from './learnCoach.mjs';

// Stage 3 (freshness): ops:docs/superpowers/plans/2026-12-01-learn-coach-regression-reinforcement.md
const DAY = '2026-12-01';
const DUE = '2026-12-02';
const one = [{ id: 'tail', inMeasure: 5, outMeasure: 8, playableParts: ['rh', 'lh'] }];
const two = [{ id: 'a', inMeasure: 0, outMeasure: 3, playableParts: ['rh', 'lh'] }, { id: 'b', inMeasure: 4, outMeasure: 7, playableParts: ['rh', 'lh'] }];
// A rollout day in the past, so certificates earned in these tests keep their natural first review day.
const EARLY = { rolloutDay: '2026-11-01' };
const planOf = (segments = one, certification = OLD_SILVER_POLICY, freshness = EARLY) => createCoachPlan({ scoreId: 'files:t.mxl', fingerprint: 'c', segments,
  tempoMap: [{ onsetQuarter: 0, bpm: 50 }], certification, freshness });
const good = { status: 'completed', inputContractVersion: 'onsets-v1', criteria: { completeness: 1, cleanliness: 0.95, placement: 0.9 },
  diagnostics: { expected_notes: 12, matched_notes: 12, wrong_notes: 0, missed_notes: 0 }, spans: {} };
const perfect = { ...good, criteria: { completeness: 1, cleanliness: 1, placement: 1 } };
const lost = { ...good, criteria: { completeness: 0.4, cleanliness: 0.7, placement: 0.3 }, diagnostics: { expected_notes: 12, matched_notes: 5, wrong_notes: 2, missed_notes: 7 } };

let n = 0;
const play = (state, plan, task, result, dayKey = DAY) => applyCoachEvent(state, { id: `f${n += 1}`, type: 'outcome', task, result }, { plan, now: `${dayKey}T12:00:00Z`, dayKey });
const view = (plan, state, dayKey = DAY) => projectCoach({ plan, state, dayKey });
const step = (plan, id, skill) => plan.tasks.find((t) => t.passageId === id && t.skill === skill);
const check = (plan, id) => plan.tasks.find((t) => t.passageId === id && t.assist === 'none');
const mastery = (plan, id) => plan.tasks.find((t) => t.passageId === id && t.mastery);
const silverOf = (state, plan, id, dayKey = DAY, result = good) => ['right', 'left', 'together', 'silver'].reduce((s, skill) => play(s, plan, step(plan, id, skill), result, dayKey), state);

describe('Stage 3: the projection carries freshness', () => {
  it('a certified unit is fresh on its day and due the next; an uncertified unit has none', () => {
    const plan = planOf(two);
    const state = silverOf(undefined, plan, 'a');
    expect(view(plan, state, DAY).freshness).toMatchObject({ a: { level: 0, lapses: 0, dueDay: DUE, due: false }, b: null, 'join:a:b': null });
    expect(view(plan, state, DUE).freshness.a.due).toBe(true);
    // The certificate's own take does not refresh it: there was nothing to refresh.
    expect(state.retention).toBeUndefined();
  });

  it('the Gold certificate wins over the Silver one', () => {
    const plan = planOf();
    let state = silverOf(undefined, plan, 'tail', '2026-11-20');
    state = play(play(state, plan, mastery(plan, 'tail'), good, '2026-12-05'), plan, mastery(plan, 'tail'), good, '2026-12-05');
    expect(view(plan, state, '2026-12-05').certifications.tail.gold).not.toBeNull();
    const { retention: _r, ...noEntry } = state;
    expect(view(plan, noEntry, '2026-12-05').freshness.tail).toMatchObject({ dueDay: '2026-12-06', due: false });
  });

  it('old certificates are seeded over the week from the plan\'s rollout day', () => {
    const plan = planOf(one, OLD_SILVER_POLICY, { rolloutDay: '2026-12-08' });
    expect(plan.freshness).toEqual({ rolloutDay: '2026-12-08' });
    const state = silverOf(undefined, plan, 'tail', '2026-10-01');
    const f = view(plan, state, '2026-12-07').freshness.tail;
    expect(f.due).toBe(false);
    expect(f.dueDay >= '2026-12-08' && f.dueDay <= '2026-12-14').toBe(true);
  });

  it('a plan with no freshness policy uses the default rollout day', () => {
    expect(createCoachPlan({ scoreId: 'files:t.mxl', fingerprint: 'c', segments: one }).freshness).toEqual({ rolloutDay: '2026-12-08' });
  });
});

describe('Stage 3: what refreshes a unit', () => {
  it('a passing hints-off check on a due Silver unit moves it up one level', () => {
    const plan = planOf();
    const state = play(silverOf(undefined, plan, 'tail'), plan, check(plan, 'tail'), good, DUE);
    expect(state.retention.tail).toEqual({ level: 1, lapses: 0, lastDay: DUE, dueDay: '2026-12-05' });
    expect(view(plan, state, DUE).freshness.tail).toMatchObject({ level: 1, due: false, dueDay: '2026-12-05' });
  });

  it('a passing mastery take on a due Gold unit does the same', () => {
    const plan = planOf();
    let state = silverOf(undefined, plan, 'tail', '2026-11-20');
    state = play(play(state, plan, mastery(plan, 'tail'), good, '2026-11-21'), plan, mastery(plan, 'tail'), good, '2026-11-22');
    const { retention: _r, ...gold } = state;
    expect(view(plan, gold, DAY).freshness.tail).toMatchObject({ dueDay: '2026-11-23', due: true });
    const after = play(gold, plan, mastery(plan, 'tail'), good, DAY);
    expect(after.retention.tail).toMatchObject({ level: 1, lastDay: DAY, dueDay: '2026-12-04' });
  });

  it('a replayed easy step does not refresh', () => {
    const plan = planOf();
    let state = silverOf(undefined, plan, 'tail');
    for (const skill of ['together', 'right', 'left']) state = play(state, plan, step(plan, 'tail', skill), good, DUE);
    expect(state.retention).toBeUndefined();
  });

  it('one refresh per unit per day: a second pass the same day leaves the entry unchanged', () => {
    const plan = planOf();
    const once = play(silverOf(undefined, plan, 'tail'), plan, check(plan, 'tail'), good, DUE);
    const twice = play(once, plan, check(plan, 'tail'), good, DUE);
    expect(twice.retention).toEqual(once.retention);
  });

  it('a pass before the unit is due changes nothing', () => {
    const plan = planOf();
    const once = play(silverOf(undefined, plan, 'tail'), plan, check(plan, 'tail'), good, DUE);
    const early = play(once, plan, check(plan, 'tail'), good, '2026-12-03');
    expect(early.retention).toEqual(once.retention);
  });

  it('a check that missed the current Silver bar does not refresh, and is not a lapse', () => {
    const plan = planOf(one, {}); // the current per-unit bars: a passage check must be error-free
    const certified = play(play(silverOf(undefined, plan, 'tail', DAY, perfect), plan, check(plan, 'tail'), perfect), plan, check(plan, 'tail'), perfect);
    expect(view(plan, certified, DUE).certifications.tail.silver).not.toBeNull();
    const near = play(certified, plan, check(plan, 'tail'), { ...good, criteria: { ...good.criteria, cleanliness: 0.97 } }, DUE);
    expect(near.retention).toBeUndefined();
    expect(play(near, plan, check(plan, 'tail'), perfect, DUE).retention.tail).toMatchObject({ level: 1 });
  });

  it('the warm-up, a no-beat step and a chosen tempo below mastery do not refresh', () => {
    const plan = planOf();
    const state = silverOf(undefined, plan, 'tail');
    const warm = view(plan, state, DUE).gold.tail;
    expect(warm.reason).toBe('warm-up');
    expect(play(state, plan, warm, good, DUE).retention).toBeUndefined();
    const slower = makeCoachTask(plan, { ...mastery(plan, 'tail'), tempoPercent: 70, stepTempoPercent: 100 });
    expect(play(state, plan, slower, good, DUE).retention).toBeUndefined();
    const timed = plan.tasks.find((t) => t.passageId === 'tail' && t.track === 'gold' && t.mode === 'cued' && !t.rhythm);
    let missed = play(play(state, plan, timed, lost, DUE), plan, timed, lost, DUE);
    const noBeat = view(plan, missed, DUE).goldResume;
    expect(noBeat.reason).toBe('no-beat');
    missed = play(play(missed, plan, noBeat, good, DUE), plan, noBeat, good, DUE);
    expect(missed.retention).toBeUndefined();
  });

  it('a chosen tempo below score tempo does not refresh', () => {
    const plan = createCoachPlan({ scoreId: 'files:t.mxl', fingerprint: 'c', segments: one, tempoMap: [{ onsetQuarter: 0, bpm: 100 }], certification: OLD_SILVER_POLICY, freshness: EARLY });
    const state = silverOf(undefined, plan, 'tail');
    // A timed step taken faster than it asks, still below score tempo.
    const timed = plan.tasks.find((t) => t.passageId === 'tail' && t.track === 'gold' && t.mode === 'cued' && !t.rhythm && !t.mastery && t.parts.length === 2);
    const chosen = makeCoachTask(plan, { ...timed, tempoPercent: 90, stepTempoPercent: timed.tempoPercent });
    expect(chosen.stepTempoPercent).toBe(timed.tempoPercent);
    expect(play(state, plan, chosen, good, DUE).retention).toBeUndefined();
    // The score-tempo step played under score tempo is not a mastery proof either.
    const slower = makeCoachTask(plan, { ...mastery(plan, 'tail'), tempoPercent: 85 });
    expect(play(state, plan, slower, good, DUE).retention).toBeUndefined();
  });

  it('a failed review take lapses the unit: level 0, due tomorrow, one lapse; the coin stays', () => {
    const plan = planOf();
    const state = play(silverOf(undefined, plan, 'tail'), plan, check(plan, 'tail'), good, DUE);
    const review = view(plan, state, '2026-12-05').review;
    expect(review).toMatchObject({ passageId: 'tail', review: true });
    const after = play(state, plan, review, lost, '2026-12-05');
    expect(after.retention.tail).toEqual({ level: 0, lapses: 1, lastDay: '2026-12-05', dueDay: '2026-12-06' });
    expect(view(plan, after, '2026-12-05').certifications.tail.silver).not.toBeNull();
  });

  it('a passing review take refreshes like a check', () => {
    const plan = planOf();
    const state = play(silverOf(undefined, plan, 'tail'), plan, check(plan, 'tail'), good, DUE);
    const review = view(plan, state, '2026-12-05').review;
    expect(play(state, plan, review, good, '2026-12-05').retention.tail).toMatchObject({ level: 2, dueDay: '2026-12-12' });
  });
});
