import { describe, expect, it } from 'vitest';
import { OLD_SILVER_POLICY } from './__fixtures__/oldSilverPolicy.mjs';
import { applyCoachEvent, coachFeedback, coachSummary, createCoachPlan, makeCoachTask, projectCoach, reviewsPlayedOn } from './learnCoach.mjs';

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

// Stage 4: the in-piece review queue (owner, 2026-12-01): due units recommended first, at most two a household day.
describe('Stage 4: the review queue', () => {
  const four = ['a', 'b', 'c', 'd'].map((id, i) => ({ id, inMeasure: i * 4, outMeasure: i * 4 + 3, playableParts: ['rh', 'lh'] }));
  // Each passage certified a day apart, so their first reviews fall due a day apart (a on 11-21 ... d on 11-24).
  const staggered = (plan) => ['a', 'b', 'c', 'd'].reduce((s, id, i) => silverOf(s, plan, id, `2026-11-${20 + i}`), undefined);
  const queue = (plan, state, dayKey = DAY) => view(plan, state, dayKey).dueReviews;

  it('is the due units, oldest due day first, at most two, each its hints-off check flagged as a freshness review', () => {
    const plan = planOf(four);
    const due = queue(plan, staggered(plan));
    expect(due.map((t) => t.passageId)).toEqual(['a', 'b']);
    expect(due[0]).toMatchObject({ assist: 'none', review: true, reason: 'freshness', key: check(plan, 'a').key });
  });

  it('counts the reviews already played today against the two', () => {
    const plan = planOf(four);
    const state = play(staggered(plan), plan, queue(plan, staggered(plan))[0], good, DAY);
    expect(state.retention.a).toMatchObject({ lastDay: DAY });
    expect(queue(plan, state).map((t) => t.passageId)).toEqual(['b']);
    const both = play(state, plan, queue(plan, state)[0], good, DAY);
    expect(queue(plan, both)).toEqual([]);
    // A missed review counts too: it lapsed the unit, which is due again tomorrow.
    const missed = play(staggered(plan), plan, queue(plan, staggered(plan))[0], lost, DAY);
    expect(queue(plan, missed).map((t) => t.passageId)).toEqual(['b']);
    // The next day the cap is fresh.
    expect(queue(plan, both, '2026-12-02').map((t) => t.passageId)).toEqual(['c', 'd']);
  });

  it('a unit skipped today leaves the queue for the day, and comes back the next', () => {
    const plan = planOf(four);
    const state = { ...staggered(plan), reviewSkipped: { a: DAY } };
    expect(queue(plan, state).map((t) => t.passageId)).toEqual(['b', 'c']);
    expect(queue(plan, state, '2026-12-02').map((t) => t.passageId)).toEqual(['a', 'b']);
  });

  it('a Gold unit is reviewed at score tempo, never on its Silver check', () => {
    const plan = planOf();
    let state = silverOf(undefined, plan, 'tail', '2026-11-20');
    state = play(play(state, plan, mastery(plan, 'tail'), good, '2026-11-21'), plan, mastery(plan, 'tail'), good, '2026-11-22');
    const [review] = queue(plan, state);
    expect(review).toMatchObject({ passageId: 'tail', mastery: true, mode: 'cued', tempoPercent: 100, review: true, reason: 'freshness', key: mastery(plan, 'tail').key });
  });

  it('the final join is reviewed on its check; it has no Gold', () => {
    const plan = planOf(two);
    let state = silverOf(silverOf(undefined, plan, 'a', '2026-11-20'), plan, 'b', '2026-11-20');
    state = play(state, plan, check(plan, 'join:a:b'), good, '2026-11-25');
    const due = queue(plan, { ...state, reviewSkipped: { a: DAY, b: DAY } });
    expect(due.map((t) => t.passageId)).toEqual(['join:a:b']);
    expect(due[0]).toMatchObject({ assist: 'none', key: check(plan, 'join:a:b').key });
  });

  it('a unit held on its Silver bar is not reviewed: its clean check is already what is recommended', () => {
    const certified = silverOf(undefined, planOf(), 'tail', '2026-11-20');
    const current = planOf(one, {}); // the current per-unit bars: the old check does not meet them
    expect(view(current, certified).segments.find((s) => s.id === 'tail').silverGated).toBe(true);
    expect(queue(current, certified)).toEqual([]);
  });

  it('on the rollout week no sitting gets more than two, however many old certificates there are', () => {
    const twelve = Array.from({ length: 12 }, (_, i) => ({ id: `p${i}`, inMeasure: i * 2, outMeasure: i * 2 + 1, playableParts: ['rh'] }));
    const plan = planOf(twelve, OLD_SILVER_POLICY, { rolloutDay: '2026-12-08' });
    const state = twelve.reduce((s, seg) => play(play(s, plan, step(plan, seg.id, 'notes'), good, '2026-10-01'), plan, check(plan, seg.id), good, '2026-10-01'), undefined);
    const days = ['2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12', '2026-12-13', '2026-12-14', '2026-12-15'];
    const sizes = days.map((d) => queue(plan, state, d).length);
    expect(Math.max(...sizes)).toBeLessThanOrEqual(2);
    expect(Object.values(view(plan, state, '2026-12-15').freshness).filter((f) => f?.due).length).toBeGreaterThan(2);
  });

  it('the first due review is recommended ahead of new work, and is the board\'s review', () => {
    const plan = planOf(two);
    const state = silverOf(undefined, plan, 'a', '2026-11-30');
    const projected = view(plan, state);
    expect(projected.recommended).toMatchObject({ passageId: 'a', review: true, reason: 'freshness' });
    expect(projected.review).toMatchObject({ passageId: 'a', review: true, reason: 'freshness' });
    // The lap's own next unit is unchanged.
    expect(projected.piece.nextPassageId).toBe('b');
  });

  it('a live recovery drill continues before a due review', () => {
    const plan = planOf(two);
    let state = silverOf(undefined, plan, 'a', '2026-11-30');
    state = play(play(state, plan, step(plan, 'b', 'right'), lost), plan, step(plan, 'b', 'right'), lost);
    const projected = view(plan, state);
    expect(projected.recommended).toMatchObject({ passageId: 'b', depth: 1 });
    expect(projected.dueReviews.map((t) => t.passageId)).toEqual(['a']);
  });

  it('a due review comes ahead of the Gold lap\'s stop', () => {
    const plan = planOf(two);
    let state = silverOf(silverOf(undefined, plan, 'a', '2026-11-20'), plan, 'b', '2026-11-20');
    state = play(state, plan, check(plan, 'join:a:b'), good, '2026-11-20');
    const projected = view(plan, { ...state, reviewSkipped: { a: DAY } });
    expect(projected.lap).toBe('gold');
    expect(projected.recommended).toMatchObject({ passageId: 'b', review: true, reason: 'freshness' });
  });
});

describe('Stage 4: skipping a review', () => {
  const skip = (state, plan, task, dayKey = DAY) => applyCoachEvent(state, { id: `s${n += 1}`, type: 'review-skip', task }, { plan, now: `${dayKey}T12:00:00Z`, dayKey });
  const twoDue = (plan) => silverOf(silverOf(undefined, plan, 'a', '2026-11-20'), plan, 'b', '2026-11-21');

  it('sets the unit aside from the queue for the household day; nothing is earned or lapsed', () => {
    const plan = planOf(two);
    const state = twoDue(plan);
    const [review] = view(plan, state).dueReviews;
    expect(review.passageId).toBe('a');
    const skipped = skip(state, plan, review);
    expect(skipped.reviewSkipped).toEqual({ a: DAY });
    expect(skipped.revision).toBe(state.revision + 1);
    expect(skipped.achievements).toEqual(state.achievements);
    expect(skipped.retention).toEqual(state.retention);
    expect(view(plan, skipped).dueReviews.map((t) => t.passageId)).toEqual(['b']);
    expect(view(plan, skipped, DUE).dueReviews.map((t) => t.passageId)).toEqual(['a', 'b']);
  });

  it('leaves the review and its recovery drill: neither is resumed', () => {
    const plan = planOf(two);
    let state = twoDue(plan);
    const [review] = view(plan, state).dueReviews;
    state = play(play(state, plan, review, lost), plan, review, lost);
    const drill = view(plan, state).recommended;
    expect(drill).toMatchObject({ passageId: 'a', depth: 1 });
    expect(drill.parent).toMatchObject({ review: true, reason: 'freshness' });
    const skipped = skip(state, plan, drill);
    expect(skipped.resume).toBeNull();
    expect(view(plan, skipped).recommended?.depth ?? 0).toBe(0);
  });

  it('keeps a resume that is not this unit\'s review', () => {
    const plan = planOf(two);
    let state = twoDue(plan);
    state = applyCoachEvent(state, { id: 'sel', type: 'selection', task: step(plan, 'b', 'right') }, { plan, now: `${DAY}T12:00:00Z`, dayKey: DAY });
    const skipped = skip(state, plan, view(plan, state).dueReviews[0]);
    expect(skipped.resume.key).toBe(step(plan, 'b', 'right').key);
  });
});

describe('Stage 3 review fixes', () => {
  it('a failed review on a unit that is not due changes nothing', () => {
    const plan = planOf();
    const state = silverOf(undefined, plan, 'tail');
    const review = { ...check(plan, 'tail'), review: true };
    expect(play(state, plan, review, lost, DAY).retention).toBeUndefined();
  });

  it('a failed review before the rollout day changes nothing', () => {
    const plan = planOf(one, OLD_SILVER_POLICY, { rolloutDay: '2026-12-08' });
    const state = silverOf(undefined, plan, 'tail', '2026-10-01');
    expect(view(plan, state, '2026-12-07').freshness.tail.due).toBe(false);
    expect(play(state, plan, { ...check(plan, 'tail'), review: true }, lost, '2026-12-07').retention).toBeUndefined();
  });

  it('reads only legacy progress for this content: another score version never certifies a unit for freshness', () => {
    const plan = planOf();
    const legacy = { fingerprint: { contentSha256: 'another-version' }, learn: { passages: { tail: { complete: true } } } };
    expect(view(plan, undefined).freshness.tail).toBeNull();
    const state = ['right', 'left', 'together'].reduce((s, skill) => play(s, plan, step(plan, 'tail', skill), good), undefined);
    const after = applyCoachEvent(state, { id: 'legacy-check', type: 'outcome', task: check(plan, 'tail'), result: good }, { plan, now: `${DAY}T12:00:00Z`, dayKey: DAY, legacy });
    expect(after.retention).toBeUndefined();
  });
});

describe('Stage 4: the words for a review', () => {
  it('a passing freshness review says "Still sharp!", a check and a score-tempo take alike', () => {
    const plan = planOf();
    expect(coachFeedback(perfect, { ...check(plan, 'tail'), review: true, reason: 'freshness' })).toMatchObject({ title: 'Still sharp!', reason: 'still-sharp' });
    expect(coachFeedback(perfect, { ...mastery(plan, 'tail'), review: true, reason: 'freshness' })).toMatchObject({ title: 'Still sharp!', reason: 'still-sharp' });
    // A miss is worded like any take of that step.
    expect(coachFeedback(lost, { ...check(plan, 'tail'), review: true, reason: 'freshness' }).reason).not.toBe('still-sharp');
  });
});

describe('Stage 5: the summary and the household cap', () => {
  const four = ['a', 'b', 'c', 'd'].map((id, i) => ({ id, inMeasure: i * 4, outMeasure: i * 4 + 3, playableParts: ['rh', 'lh'] }));
  const staggered = (plan) => ['a', 'b', 'c', 'd'].reduce((s, id, i) => silverOf(s, plan, id, `2026-11-${20 + i}`), undefined);

  it('coachSummary carries each certified unit\'s freshness, the due count and the next due day', () => {
    const plan = planOf(four);
    const projection = view(plan, staggered(plan), '2026-11-22');
    const { fresh } = coachSummary(projection, { now: '2026-11-22T12:00:00Z' });
    // Certified a day apart from 11-20: a and b are due on 11-22, c falls due on 11-23 and d on 11-24.
    expect(fresh.due).toBe(2);
    expect(fresh.nextDueDay).toBe('2026-11-23');
    expect(fresh.units).toEqual([
      { id: 'a', dueDay: '2026-11-21', level: 0, due: true },
      { id: 'b', dueDay: '2026-11-22', level: 0, due: true },
      { id: 'c', dueDay: '2026-11-23', level: 0, due: false },
      { id: 'd', dueDay: '2026-11-24', level: 0, due: false },
    ]);
  });

  it('a summary with nothing certified has no due units and no next day', () => {
    const plan = planOf(four);
    expect(coachSummary(view(plan, undefined), { now: 'x' }).fresh).toEqual({ due: 0, nextDueDay: null, units: [] });
  });

  it('reviewsPlayedOn counts the units a review touched that household day', () => {
    const plan = planOf(four);
    const base = staggered(plan);
    const once = play(base, plan, view(plan, base).dueReviews[0], good, DAY);
    expect(reviewsPlayedOn(base, DAY)).toBe(0);
    expect(reviewsPlayedOn(once, DAY)).toBe(1);
    expect(reviewsPlayedOn(once, '2026-12-02')).toBe(0);
    expect(reviewsPlayedOn(null, DAY)).toBe(0);
  });

  it('reviews played in other pieces today count against the same two', () => {
    const plan = planOf(four);
    const state = staggered(plan);
    expect(projectCoach({ plan, state, dayKey: DAY, reviewedElsewhere: 1 }).dueReviews.map((t) => t.passageId)).toEqual(['a']);
    expect(projectCoach({ plan, state, dayKey: DAY, reviewedElsewhere: 2 }).dueReviews).toEqual([]);
    // With none queued, the recommendation is the lap again (the review is not forced).
    expect(projectCoach({ plan, state, dayKey: DAY, reviewedElsewhere: 2 }).recommended?.review).toBeFalsy();
    // Played here and elsewhere add up.
    const once = play(state, plan, view(plan, state).dueReviews[0], good, DAY);
    expect(projectCoach({ plan, state: once, dayKey: DAY, reviewedElsewhere: 1 }).dueReviews).toEqual([]);
  });
});

describe('Stage 4 review fixes', () => {
  it('a review never writes an achievement, even on a unit certified only by legacy progress (M4)', () => {
    const plan = planOf(one, OLD_SILVER_POLICY, { rolloutDay: '2026-11-01' });
    const legacy = { fingerprint: { contentSha256: 'c' }, learn: { passages: { tail: { complete: true } } } };
    const due = projectCoach({ plan, state: undefined, legacy, dayKey: DAY }).dueReviews;
    expect(due).toHaveLength(1);
    let state;
    for (const id of ['r1', 'r2', 'r3']) state = applyCoachEvent(state, { id, type: 'outcome', task: due[0], result: perfect }, { plan, now: `${DAY}T12:00:00Z`, dayKey: DAY, legacy });
    expect(state.achievements).toEqual({});
    expect(state.retention.tail).toMatchObject({ level: 1, lastDay: DAY });
  });

  it('due reviews on the same day follow the Gold lap\'s walk, so the first one is the next Gold stop', () => {
    const four = ['a', 'b', 'c', 'd'].map((id, i) => ({ id, inMeasure: i * 4, outMeasure: i * 4 + 3, playableParts: ['rh', 'lh'] }));
    const plan = planOf(four);
    let state = ['a', 'b', 'c', 'd'].reduce((s, id) => silverOf(s, plan, id, '2026-11-20'), undefined);
    state = play(state, plan, check(plan, 'join:a:b'), good, '2026-11-20');
    expect(view(plan, state, '2026-11-21').goldLapOrder.slice(0, 4)).toEqual(['a', 'b', 'join:a:b', 'c']);
    // a and b skipped: A+B walks before C, though the plan lists the joins after every passage.
    const queue = view(plan, { ...state, reviewSkipped: { a: '2026-11-21', b: '2026-11-21' } }, '2026-11-21').dueReviews;
    expect(queue.map((t) => t.passageId)).toEqual(['join:a:b', 'c']);
  });
});

