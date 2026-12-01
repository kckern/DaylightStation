import { describe, expect, it } from 'vitest';
import { OLD_SILVER_POLICY } from './__fixtures__/oldSilverPolicy.mjs';
import { applyCoachEvent, coachTaskKey, createCoachPlan, projectCoach, MAX_DRILL_DEPTH } from './learnCoach.mjs';

const DAY = '2026-12-01';
const segments = [{ id: 'tail', inMeasure: 5, outMeasure: 8, playableParts: ['rh', 'lh'] }];
const planOf = () => createCoachPlan({ scoreId: 'files:t.mxl', fingerprint: 'c', segments, tempoMap: [{ onsetQuarter: 0, bpm: 50 }], certification: OLD_SILVER_POLICY });
const good = { status: 'completed', inputContractVersion: 'onsets-v1', criteria: { completeness: 1, cleanliness: 0.95, placement: 0.9 },
  diagnostics: { expected_notes: 12, matched_notes: 12, wrong_notes: 0, missed_notes: 0 }, spans: {} };
// Notes missing: the take stopped short, like a learner's 0.375 at 50%.
const lost = { ...good, criteria: { completeness: 0.4, cleanliness: 0.7, placement: 0.3 },
  diagnostics: { expected_notes: 12, matched_notes: 5, wrong_notes: 2, missed_notes: 7 } };
// Every note found, just late: a timing miss, not a notes miss.
const late = { ...good, criteria: { completeness: 1, cleanliness: 0.95, placement: 0.3 } };

let n = 0;
const event = (state, plan, payload, dayKey = DAY) => applyCoachEvent(state, { id: `r${n += 1}`, ...payload }, { plan, now: `${dayKey}T12:00:00Z`, dayKey });
const play = (state, plan, task, result, dayKey) => event(state, plan, { type: 'outcome', task, result }, dayKey);
const twice = (state, plan, task, result) => play(play(state, plan, task, result), plan, task, result);
const view = (plan, state, dayKey = DAY) => projectCoach({ plan, state, dayKey });
const goldStep = (plan) => plan.tasks.find((t) => t.passageId === 'tail' && t.track === 'gold' && t.mode === 'cued' && !t.rhythm);

describe('R1: a cued Gold take that misses on notes steps back to the same bars without the beat', () => {
  it('after two misses with completeness under 0.6, the next Gold task is free play of the same bars and hands', () => {
    const plan = planOf();
    const step = goldStep(plan);
    const resume = view(plan, twice(undefined, plan, step, lost)).goldResume;
    expect(resume).toMatchObject({ passageId: 'tail', mode: 'free', reason: 'no-beat', depth: 1, range: step.range, parts: step.parts });
    expect(resume.criteria.placement).toBeUndefined();
    expect(resume.skill).toBe('no-beat');
  });

  it('a timing-only miss keeps today\'s step (slower beat), never the no-beat step', () => {
    const plan = planOf();
    const resume = view(plan, twice(undefined, plan, goldStep(plan), late)).goldResume;
    expect(resume).not.toBeNull();
    // 50% is already the slowest speed, so the timing-only path goes to the rhythm step.
    expect(resume.reason).toBe('rhythm');
  });

  it('two passes of the no-beat step return to the timed step it came from', () => {
    const plan = planOf();
    const step = goldStep(plan);
    let state = twice(undefined, plan, step, lost);
    const free = view(plan, state).goldResume;
    state = twice(state, plan, free, good);
    expect(view(plan, state).goldResume).toMatchObject({ key: step.key });
  });

  it('the no-beat step proves nothing: no Silver or Gold achievement changes', () => {
    const plan = planOf();
    const step = goldStep(plan);
    let state = twice(undefined, plan, step, lost);
    const before = Object.keys(state.achievements).sort();
    const counts = structuredClone(state.counts);
    const free = view(plan, state).goldResume;
    state = twice(state, plan, free, good);
    expect(Object.keys(state.achievements).sort()).toEqual(before);
    expect(state.counts).toEqual(counts);
    const planKeys = new Set(plan.tasks.map((t) => t.key));
    for (const item of state.evidence.filter((e) => e.task.reason === 'no-beat')) expect(item.eligible.filter((k) => planKeys.has(k))).toEqual([]);
  });

  it('keeps the no-beat step in the Gold slot, not the Silver resume slot', () => {
    const plan = planOf();
    const state = twice(undefined, plan, goldStep(plan), lost);
    expect(view(plan, state).goldResume.reason).toBe('no-beat');
    expect(state.resume ?? null).toBeNull();
  });

  it('does not apply to the rhythm step or to a take already at the deepest drill', () => {
    const plan = planOf();
    const step = goldStep(plan);
    const rhythm = plan.tasks.find((t) => t.passageId === 'tail' && t.rhythm);
    if (rhythm) expect(view(plan, twice(undefined, plan, rhythm, lost)).goldResume?.reason).not.toBe('no-beat');
    const deep = { ...step, depth: MAX_DRILL_DEPTH, parent: step };
    expect(view(plan, twice(undefined, plan, deep, lost)).goldResume?.reason).not.toBe('no-beat');
  });

  it('never recurses: a failed no-beat take does not yield another no-beat step', () => {
    const plan = planOf();
    let state = twice(undefined, plan, goldStep(plan), lost);
    const free = view(plan, state).goldResume;
    state = twice(state, plan, free, lost);
    expect(view(plan, state).goldResume.reason).not.toBe('no-beat');
  });

  it('the old floor still holds: a cued take at the deepest drill with low completeness reaches find-notes', () => {
    const plan = planOf();
    const step = goldStep(plan);
    const deep = { ...step, depth: MAX_DRILL_DEPTH, parent: step };
    const state = twice(undefined, plan, deep, lost);
    expect(view(plan, state).goldResume.reason).toBe('find-notes');
  });

  it('leaves the key of an existing task shape unchanged', () => {
    const plan = planOf();
    const step = goldStep(plan);
    expect(coachTaskKey(step)).toBe(step.key);
    expect(coachTaskKey({ ...step, reason: 'focus-bars' })).toBe(step.key);
    expect(coachTaskKey({ ...step, reason: 'no-beat' })).toBe(`${step.key.slice(0, -1)},["no-beat"]]`);
  });

  it('after a passed no-beat step, a further miss at the timed step escalates instead of looping, until a new day', () => {
    const plan = planOf();
    const step = goldStep(plan);
    let state = twice(undefined, plan, step, lost);
    state = twice(state, plan, view(plan, state).goldResume, good);
    expect(view(plan, state).goldResume.key).toBe(step.key);
    state = play(state, plan, step, lost);
    const next = view(plan, state).goldResume;
    expect(next.reason).not.toBe('no-beat');
    expect(next.key).not.toBe(step.key);
    // The next day the same parent steps back to no-beat again.
    let day2 = twice(undefined, plan, step, lost);
    day2 = twice(day2, plan, view(plan, day2).goldResume, good);
    day2 = play(day2, plan, step, lost, '2026-12-02');
    expect(view(plan, day2, '2026-12-02').goldResume.reason).toBe('no-beat');
  });

  it('a no-beat step that shrinks still proves nothing in its descendants', () => {
    const plan = planOf();
    let state = twice(undefined, plan, goldStep(plan), lost);
    const free = view(plan, state).goldResume;
    state = twice(state, plan, free, { ...good, criteria: { completeness: 0.5, cleanliness: 0.9, placement: 0 } });
    const child = view(plan, state).goldResume;
    expect(child.depth).toBeGreaterThan(free.depth);
    const achievements = Object.keys(state.achievements).sort();
    const counts = structuredClone(state.counts);
    state = twice(state, plan, child, good);
    expect(Object.keys(state.achievements).sort()).toEqual(achievements);
    expect(state.counts).toEqual(counts);
  });
});

describe('R1 on joins', () => {
  const seg = (n) => ({ id: `p${n}`, inMeasure: (n - 1) * 4, outMeasure: n * 4 - 1, printedMeasures: [String((n - 1) * 4 + 1), String(n * 4)], playableParts: ['rh', 'lh'] });
  const jplan = () => createCoachPlan({ scoreId: 'files:t.musicxml', fingerprint: 'fp', segments: [1, 2, 3, 4].map(seg), tempoMap: [{ onsetQuarter: 0, bpm: 100 }], goldLadder: { minBpm: 40 }, certification: OLD_SILVER_POLICY });
  const check = (plan, id) => plan.segments.find((s) => s.id === id).tasks.find((t) => t.assist === 'none');
  const ready = (plan) => ['join:p1:p2', 'join:p3:p4'].reduce((acc, id) => play(acc, plan, check(plan, id)),
    ['p1', 'p2', 'p3', 'p4'].reduce((acc, id) => play(acc, plan, check(plan, id)), undefined));
  const span = (missed) => ({ diagnostics: { expected_notes: 4, missed_notes: missed, wrong_notes: 0 } });
  const spansOf = (map) => Object.fromEntries(Object.entries(map).map(([m, x]) => [`measure:${m}`, span(x)]));
  const bad = { ...good, criteria: { completeness: 0.4, cleanliness: 0.4, placement: 0.4 }, diagnostics: { expected_notes: 10, matched_notes: 4, wrong_notes: 6, missed_notes: 6 } };
  const timed = (plan, id) => plan.segments.find((s) => s.id === id).tasks.find((t) => t.skill === 'timed-70');

  it('a join take with misses spread evenly (no heavy half) steps back to no-beat over the whole join', () => {
    const plan = jplan();
    const top = timed(plan, 'join:p1:p2');
    const even = { ...bad, spans: spansOf({ 0: 1, 1: 1, 2: 1, 3: 1, 4: 1, 5: 1, 6: 1, 7: 1 }) };
    const next = view(plan, twice(ready(plan), plan, top, even)).goldResume;
    expect(next).toMatchObject({ reason: 'no-beat', mode: 'free', range: top.range });
  });

  it('two misses at the smaller-join half step give no-beat over the half, parented by that step', () => {
    const plan = jplan();
    const top = timed(plan, 'join:p1:p2');
    let state = twice(ready(plan), plan, top, { ...bad, spans: spansOf({ 1: 3, 2: 2 }) });
    const half = view(plan, state).goldResume;
    expect(half.reason).toBe('smaller-join');
    state = twice(state, plan, half, bad);
    const next = view(plan, state).goldResume;
    expect(next).toMatchObject({ reason: 'no-beat', mode: 'free', range: half.range });
    expect(next.parent.reason).toBe('smaller-join');
  });
});

describe('R3: the second step-back on one unit in one day offers "come back later", persisted', () => {
  // Two different timed Gold steps of one unit: the same-parent guard allows one no-beat per step, so the unit's count
  // is what climbs.
  const rich = () => createCoachPlan({ scoreId: 'files:t.mxl', fingerprint: 'c', segments, tempoMap: [{ onsetQuarter: 0, bpm: 100 }], certification: OLD_SILVER_POLICY });
  const steps = (plan) => plan.tasks.filter((t) => t.passageId === 'tail' && t.track === 'gold' && t.mode === 'cued' && !t.rhythm);
  const twoStepBacks = (plan, dayKey = DAY) => {
    const [a, b] = steps(plan);
    let state = twice(undefined, plan, a, lost);
    state = twice(state, plan, view(plan, state, dayKey).goldResume, good);
    return { state: twice(state, plan, b, lost), a, b };
  };

  it('counts step-backs per unit per day in saved state and offers set-aside on the second', () => {
    const plan = rich();
    expect(steps(plan).length).toBeGreaterThan(1);
    let state = twice(undefined, plan, steps(plan)[0], lost);
    expect(state.regressions.tail).toEqual({ dayKey: DAY, count: 1 });
    expect(view(plan, state).canSetAside.tail).toBe(false);
    ({ state } = twoStepBacks(plan));
    expect(state.regressions.tail).toEqual({ dayKey: DAY, count: 2 });
    expect(view(plan, state).canSetAside.tail).toBe(true);
  });

  it('the count does not apply on a new day', () => {
    const plan = rich();
    const { state } = twoStepBacks(plan);
    expect(view(plan, state, '2026-12-02').canSetAside.tail).toBe(false);
    // A step-back on the new day starts the count again.
    const [a] = steps(plan);
    const next = play(state, plan, a, lost, '2026-12-02');
    expect(next.regressions.tail).toEqual({ dayKey: '2026-12-02', count: 1 });
  });

  it('a set-aside clears the unit\'s Gold resume and its counter, and records the day', () => {
    const plan = rich();
    let { state, b } = twoStepBacks(plan);
    expect(view(plan, state).goldResume.reason).toBe('no-beat');
    state = event(state, plan, { type: 'set-aside', task: b });
    expect(state.goldResume).toBeNull();
    expect(state.regressions.tail).toBeUndefined();
    expect(state.setAside.tail).toBe(DAY);
  });

  it('a certified unit can still be set aside once it has stepped back twice', () => {
    const plan = rich();
    let { state } = twoStepBacks(plan);
    state = { ...state, achievements: { ...state.achievements, ...Object.fromEntries(plan.tasks.filter((t) => t.passageId === 'tail' && t.track === 'silver').map((t) => [t.key, { at: 'x', dayKey: DAY, provenance: 'demonstrated', evidenceIds: [] }])) } };
    const p = view(plan, state);
    expect(p.segments.find((x) => x.id === 'tail').certification.silver).toBeTruthy();
    expect(p.canSetAside.tail).toBe(true);
  });
});

describe('set-aside on the Gold lap', () => {
  const seg2 = [{ id: 'one', inMeasure: 0, outMeasure: 3, playableParts: ['rh', 'lh'] }, { id: 'two', inMeasure: 4, outMeasure: 7, playableParts: ['rh', 'lh'] }];
  const plan2 = () => createCoachPlan({ scoreId: 'files:t.mxl', fingerprint: 'c', segments: seg2, tempoMap: [{ onsetQuarter: 0, bpm: 100 }], certification: OLD_SILVER_POLICY });
  // Piece Silver the day before, so the Gold lap is open today (Gold opens the day after piece Silver).
  const silverAll = (plan) => plan.tasks.filter((t) => t.track === 'silver').reduce((state, t) => play(state, plan, t, good, '2026-11-30'), undefined);
  const stepsOf = (plan, id) => plan.tasks.filter((t) => t.passageId === id && t.track === 'gold' && t.mode === 'cued' && !t.rhythm);
  const checkOf = (plan, id) => plan.tasks.find((t) => t.passageId === id && t.assist === 'none');

  it('moves the Gold lap on to the next unit once a unit is set aside, and names it after the set-aside', () => {
    const plan = plan2();
    let state = silverAll(plan);
    expect(view(plan, state).piece.nextPassageId).toBe('one');
    const [a, b] = stepsOf(plan, 'one');
    state = twice(state, plan, a, lost);
    state = twice(state, plan, view(plan, state).goldResume, good);
    state = twice(state, plan, b, lost);
    expect(view(plan, state).canSetAside.one).toBe(true);
    state = event(state, plan, { type: 'set-aside', task: checkOf(plan, 'one') });
    const after = view(plan, state);
    expect(after.piece.nextPassageId).toBe('two');
    expect(after.afterSetAside.one).toBe('two');
  });

  it("a set-aside of one unit leaves another unit's Gold resume alone", () => {
    const plan = plan2();
    let state = silverAll(plan);
    state = twice(state, plan, stepsOf(plan, 'two')[0], lost);
    const resume = view(plan, state).goldResume;
    expect(resume.passageId).toBe('two');
    state = event(state, plan, { type: 'set-aside', task: checkOf(plan, 'one') });
    expect(view(plan, state).goldResume).toMatchObject({ passageId: 'two', key: resume.key });
  });
});

describe('R3 counter honesty', () => {
  it('does not climb when the same no-beat step is handed again, or when the guard falls through', () => {
    const plan = planOf();
    const step = goldStep(plan);
    let state = twice(undefined, plan, step, lost);
    expect(state.regressions.tail.count).toBe(1);
    // The child ignores the step back and misses the timed step a third time: the same no-beat step is handed again.
    state = play(state, plan, step, lost);
    expect(view(plan, state).goldResume.reason).toBe('no-beat');
    expect(state.regressions.tail.count).toBe(1);
    // Two passes of it return to the timed step; a further miss falls through the guard (a smaller step, not no-beat).
    state = twice(state, plan, view(plan, state).goldResume, good);
    state = play(state, plan, step, lost);
    expect(view(plan, state).goldResume.reason).not.toBe('no-beat');
    expect(state.regressions.tail.count).toBe(1);
  });

  it('writes no count when the day is unknown', () => {
    const plan = planOf();
    const once = applyCoachEvent(undefined, { id: 'u1', type: 'outcome', task: goldStep(plan), result: lost }, { plan, now: `${DAY}T12:00:00Z`, dayKey: null });
    const state = applyCoachEvent(once, { id: 'u2', type: 'outcome', task: goldStep(plan), result: lost }, { plan, now: `${DAY}T12:00:00Z`, dayKey: null });
    expect(state.regressions?.tail).toBeUndefined();
  });
});
