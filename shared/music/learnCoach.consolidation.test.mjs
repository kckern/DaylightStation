import { describe, expect, it } from 'vitest';
import { OLD_SILVER_POLICY } from './__fixtures__/oldSilverPolicy.mjs';
import { applyCoachEvent, createCoachPlan, normalizeCertification, projectCoach } from './learnCoach.mjs';

// Stage 2 (consolidation): ops:docs/superpowers/plans/2026-12-01-learn-coach-regression-reinforcement.md
const DAY = '2026-12-01';
const NEXT_DAY = '2026-12-02';
const one = [{ id: 'tail', inMeasure: 5, outMeasure: 8, playableParts: ['rh', 'lh'] }];
const two = [{ id: 'a', inMeasure: 0, outMeasure: 3, playableParts: ['rh', 'lh'] }, { id: 'b', inMeasure: 4, outMeasure: 7, playableParts: ['rh', 'lh'] }];
// The overnight Gold hold is a household setting, off by default (`sheetmusic.learn.certification.goldHoldOvernight`).
// These tests turn it on unless they say otherwise.
const planOf = (segments = one, { hold = true } = {}) => createCoachPlan({ scoreId: 'files:t.mxl', fingerprint: 'c', segments, tempoMap: [{ onsetQuarter: 0, bpm: 50 }],
  certification: { ...OLD_SILVER_POLICY, goldHoldOvernight: hold } });
const good = { status: 'completed', inputContractVersion: 'onsets-v1', criteria: { completeness: 1, cleanliness: 0.95, placement: 0.9 },
  diagnostics: { expected_notes: 12, matched_notes: 12, wrong_notes: 0, missed_notes: 0 }, spans: {} };

let n = 0;
const event = (state, plan, payload, dayKey = DAY) => applyCoachEvent(state, { id: `c${n += 1}`, ...payload }, { plan, now: `${dayKey}T12:00:00Z`, dayKey });
const play = (state, plan, task, result, dayKey = DAY) => event(state, plan, { type: 'outcome', task, result }, dayKey);
const view = (plan, state, dayKey = DAY) => projectCoach({ plan, state, dayKey });
const step = (plan, id, skill) => plan.tasks.find((t) => t.passageId === id && t.skill === skill);
// The note steps and the check of one unit, passed on `dayKey`.
const silverOf = (state, plan, id, dayKey = DAY) => ['right', 'left', 'together', 'silver'].reduce((s, skill) => play(s, plan, step(plan, id, skill), good, dayKey), state);

describe('Task 6: Gold opens the day after piece Silver', () => {
  it('Gold is not recommended on the day the piece got Silver, and is the next day', () => {
    const plan = planOf();
    const state = silverOf(undefined, plan, 'tail');
    const today = view(plan, state, DAY);
    expect(today.piece.pieceSilver).toBe(true);
    expect(today.gold.tail).toBeNull();
    expect(today.recommended).toBeNull();
    expect(today.piece.nextPassageId).toBeNull();
    expect(today.goldOpensOn).toBe(NEXT_DAY);
    const tomorrow = view(plan, state, NEXT_DAY);
    expect(tomorrow.gold.tail).not.toBeNull();
    expect(tomorrow.recommended).not.toBeNull();
    expect(tomorrow.goldOpensOn).toBeNull();
  });

  it('a piece certified long ago is unaffected', () => {
    const plan = planOf();
    const state = silverOf(undefined, plan, 'tail', '2026-11-20');
    expect(view(plan, state, DAY).goldOpensOn).toBeNull();
    expect(view(plan, state, DAY).gold.tail).not.toBeNull();
  });

  it('Silver on a passage alone does not hold its Gold; only piece Silver does', () => {
    const plan = planOf(two);
    const state = silverOf(silverOf(undefined, plan, 'a'), plan, 'b');
    const p = view(plan, state, DAY);
    expect(p.piece.pieceSilver).toBe(false);
    expect(p.goldOpensOn).toBeNull();
    // The join's Silver steps stay recommended on the day (they are not Gold work).
    expect(p.recommended).toMatchObject({ passageId: 'join:a:b' });
  });

  it('a child who picks a Gold step on the day still plays it and it records', () => {
    const plan = planOf();
    const state = silverOf(undefined, plan, 'tail');
    const rhythm = step(plan, 'tail', 'rhythm');
    const after = play(state, plan, rhythm, good, DAY);
    expect(after.counts[rhythm.key]).toMatchObject({ attempts: 1, passes: 1 });
    expect(after.evidence.at(-1).passedCredits).toContain(rhythm.key);
  });
});

describe('Task 8 (R4): the first Gold step of a day on a unit is preceded by one free warm-up', () => {
  const lost = { ...good, criteria: { completeness: 0.4, cleanliness: 0.7, placement: 0.3 }, diagnostics: { expected_notes: 12, matched_notes: 5, wrong_notes: 2, missed_notes: 7 } };
  const silent = { ...good, diagnostics: { expected_notes: 12, matched_notes: 0, wrong_notes: 0, missed_notes: 12 } };

  it('offers one free play-through of the unit before its first Gold step of the day; any take clears it and proves nothing', () => {
    const plan = planOf();
    const state = silverOf(undefined, plan, 'tail');
    const p = view(plan, state, NEXT_DAY);
    const warm = p.gold.tail;
    expect(warm).toMatchObject({ reason: 'warm-up', skill: 'warm-up', label: 'Warm up', mode: 'free', passageId: 'tail', depth: 0, range: { start: 5, end: 8 }, parts: ['rh', 'lh'] });
    expect(p.recommended.key).toBe(warm.key);
    expect(p.piece.nextPassageId).toBe('tail');
    // Its own key: never the free Silver steps it resembles.
    expect(JSON.parse(warm.key).at(-1)).toEqual(['warm-up']);
    expect(plan.tasks.some((t) => t.key === warm.key)).toBe(false);
    // Even a poor take clears it.
    const after = play(state, plan, warm, lost, NEXT_DAY);
    expect(after.warmups).toEqual({ tail: NEXT_DAY });
    expect(view(plan, after, NEXT_DAY).gold.tail).toMatchObject({ passageId: 'tail', track: 'gold', mode: 'cued', skill: 'rhythm' });
    expect(after.achievements).toEqual(state.achievements);
    expect(after.counts).toEqual(state.counts);
    expect(after.evidence).toEqual(state.evidence);
    // The day after, it is asked again.
    expect(view(plan, after, '2026-12-03').gold.tail).toMatchObject({ reason: 'warm-up' });
  });

  it('a take with no notes received does not clear it', () => {
    const plan = planOf();
    const state = silverOf(undefined, plan, 'tail');
    const warm = view(plan, state, NEXT_DAY).gold.tail;
    const after = play(state, plan, warm, silent, NEXT_DAY);
    expect(view(plan, after, NEXT_DAY).gold.tail).toMatchObject({ reason: 'warm-up' });
  });

  it('no warm-up when the unit was played free and passed today', () => {
    const plan = planOf();
    const state = play(silverOf(undefined, plan, 'tail'), plan, step(plan, 'tail', 'together'), good, NEXT_DAY);
    expect(view(plan, state, NEXT_DAY).gold.tail).toMatchObject({ passageId: 'tail', track: 'gold', skill: 'rhythm' });
  });

  it('no warm-up once a Gold take was played on the unit today', () => {
    const plan = planOf();
    const state = play(silverOf(undefined, plan, 'tail'), plan, step(plan, 'tail', 'rhythm'), lost, NEXT_DAY);
    expect(view(plan, state, NEXT_DAY).gold.tail?.reason).not.toBe('warm-up');
  });

  it('a warm-up take never steps back, sets aside or counts as a Silver miss', () => {
    const plan = planOf();
    const state = silverOf(undefined, plan, 'tail');
    const warm = view(plan, state, NEXT_DAY).gold.tail;
    const after = play(play(state, plan, warm, lost, NEXT_DAY), plan, warm, lost, NEXT_DAY);
    const p = view(plan, after, NEXT_DAY);
    expect(p.canSetAside.tail).toBe(false);
    expect(after.regressions).toBeUndefined();
    expect(p.goldResume).toBeNull();
  });

  it('Stage 2 exit: piece Silver on day one holds Gold; on day two the first Gold stop is the warm-up, then the Gold step', () => {
    const plan = planOf(two);
    let state = silverOf(silverOf(undefined, plan, 'a'), plan, 'b');
    state = silverOf(state, plan, 'join:a:b');
    const dayOne = view(plan, state, DAY);
    expect(dayOne.piece.pieceSilver).toBe(true);
    expect(dayOne).toMatchObject({ lap: 'gold', recommended: null, goldOpensOn: NEXT_DAY, gold: { a: null, b: null } });
    const dayTwo = view(plan, state, NEXT_DAY);
    expect(dayTwo.goldOpensOn).toBeNull();
    expect(dayTwo.recommended).toMatchObject({ passageId: 'a', reason: 'warm-up', mode: 'free' });
    state = play(state, plan, dayTwo.recommended, good, NEXT_DAY);
    expect(view(plan, state, NEXT_DAY).recommended).toMatchObject({ passageId: 'a', track: 'gold', mode: 'cued' });
    // B has not been warmed up today.
    expect(view(plan, state, NEXT_DAY).gold.b).toMatchObject({ passageId: 'b', reason: 'warm-up' });
  });
});

describe('Stage 2 review: the held day, the selection write, the day fallback', () => {
  const three = [0, 1, 2].map((i) => ({ id: `p${i + 1}`, inMeasure: i * 4, outMeasure: i * 4 + 3, playableParts: ['rh', 'lh'] }));
  const check = (plan, id) => plan.tasks.find((t) => t.passageId === id && t.assist === 'none');
  const mastery = (plan, id) => plan.tasks.find((t) => t.passageId === id && t.mastery);

  it('on the Silver day a held unit (Silver under an older bar) is still recommended its clean check, with no Gold and no warm-up', () => {
    const oldPlan = planOf(two);
    const newPlan = createCoachPlan({ scoreId: 'files:t.mxl', fingerprint: 'c', segments: two, tempoMap: [{ onsetQuarter: 0, bpm: 50 }], certification: { goldHoldOvernight: true } });
    const take = { ...good, criteria: { ...good.criteria, cleanliness: 0.85 } };
    const earned = ['a', 'b', 'join:a:b'].reduce((s, id) => play(s, oldPlan, check(oldPlan, id), take), undefined);
    const { silverBar: _b, silverFails: _f, ...state } = earned;
    const p = view(newPlan, state, DAY);
    expect(p.piece.pieceSilver).toBe(true);
    expect(p.goldOpensOn).toBe(NEXT_DAY);
    expect(p.recommended).toMatchObject({ passageId: 'a', assist: 'none', reason: 'silver-bar' });
    expect(p.gold.a).toBeNull();
    expect(p.gold.b).toBeNull();
  });

  it('on the Silver day a join with no Silver yet (its halves Gold) is recommended its Silver step, with no Gold and no warm-up', () => {
    const plan = planOf(three);
    let state = ['p1', 'p2', 'p3', 'join:p1:p3'].reduce((s, id) => play(s, plan, check(plan, id), good), undefined);
    for (const id of ['p1', 'p2']) state = play(play(state, plan, mastery(plan, id), good), plan, mastery(plan, id), good);
    const p = view(plan, state, DAY);
    expect(p.piece.pieceSilver).toBe(true);
    expect(p.goldOpensOn).toBe(NEXT_DAY);
    expect(p.recommended).toMatchObject({ passageId: 'join:p1:p2', track: 'silver' });
    expect(p.recommended.reason).not.toBe('warm-up');
    expect(p.gold['join:p1:p2']).toBeNull();
  });

  it('choosing a warm-up does not overwrite the saved resume', () => {
    const plan = planOf();
    let state = silverOf(undefined, plan, 'tail');
    const resume = step(plan, 'tail', 'left');
    state = event(state, plan, { type: 'selection', task: resume }, NEXT_DAY);
    const warm = view(plan, state, NEXT_DAY).gold.tail;
    expect(warm.reason).toBe('warm-up');
    const after = event(state, plan, { type: 'selection', task: warm }, NEXT_DAY);
    expect(after.resume.key).toBe(resume.key);
  });

  it('a piece Silver with no household day on its achievement is not held', () => {
    const plan = planOf();
    const state = silverOf(undefined, plan, 'tail');
    const key = step(plan, 'tail', 'silver').key;
    const { dayKey: _d, ...undated } = state.achievements[key];
    const p = view(plan, { ...state, achievements: { ...state.achievements, [key]: undated } }, DAY);
    expect(p.goldOpensOn).toBeNull();
    expect(p.gold.tail).not.toBeNull();
  });
});

describe('goldOnChoice: the Gold step a child who chooses Gold plays, the hold set aside', () => {
  it('while Gold is held, `gold` is null and `goldOnChoice` names the Gold step; the hold still governs the recommendation', () => {
    const plan = planOf();
    const state = silverOf(undefined, plan, 'tail');
    const p = view(plan, state, DAY);
    expect(p.goldOpensOn).toBe(NEXT_DAY);
    expect(p.gold.tail).toBeNull();
    expect(p.recommended).toBeNull();
    // Played free and passed today: no warm-up.
    expect(p.goldOnChoice.tail).toMatchObject({ passageId: 'tail', track: 'gold', mode: 'cued', skill: 'rhythm' });
  });

  it('when nothing is held it is identical to `gold`', () => {
    const plan = planOf(two);
    const state = silverOf(silverOf(silverOf(undefined, plan, 'a', '2026-11-20'), plan, 'b', '2026-11-20'), plan, 'join:a:b', '2026-11-20');
    const p = view(plan, state, DAY);
    expect(p.goldOpensOn).toBeNull();
    expect(p.gold.a).not.toBeNull();
    expect(p.goldOnChoice).toEqual(p.gold);
  });

  it('a unit not played today gets the warm-up first, even while held', () => {
    const plan = planOf(two);
    // The passages got Silver on an earlier day; the piece (the final join) today.
    let state = silverOf(silverOf(undefined, plan, 'a', '2026-11-20'), plan, 'b', '2026-11-20');
    state = play(play(state, plan, step(plan, 'join:a:b', 'together'), good), plan, step(plan, 'join:a:b', 'silver'), good);
    const p = view(plan, state, DAY);
    expect(p.goldOpensOn).toBe(NEXT_DAY);
    expect(p.gold.a).toBeNull();
    expect(p.goldOnChoice.a).toMatchObject({ passageId: 'a', reason: 'warm-up', mode: 'free' });
  });

  it('a rhythm step the child skipped is left out', () => {
    const plan = planOf();
    let state = silverOf(undefined, plan, 'tail');
    state = event(state, plan, { type: 'skip-rhythm', task: step(plan, 'tail', 'rhythm') });
    const choice = view(plan, state, DAY).goldOnChoice.tail;
    expect(choice).toMatchObject({ passageId: 'tail', track: 'gold', mode: 'cued' });
    expect(choice.rhythm).toBeFalsy();
  });
});

describe('goldHoldOvernight: the overnight Gold hold is a setting, off by default', () => {
  it('defaults to off, and is on only when set to true', () => {
    expect(normalizeCertification(undefined).goldHoldOvernight).toBe(false);
    expect(normalizeCertification({ goldHoldOvernight: 'yes' }).goldHoldOvernight).toBe(false);
    expect(normalizeCertification({ goldHoldOvernight: true }).goldHoldOvernight).toBe(true);
    expect(createCoachPlan({ scoreId: 'files:t.mxl', fingerprint: 'c', segments: one }).certification.goldHoldOvernight).toBe(false);
  });

  it('off: on the evening the piece got Silver Gold is recommended at once and nothing says "opens tomorrow"', () => {
    const plan = planOf(one, { hold: false });
    const state = silverOf(undefined, plan, 'tail');
    const p = view(plan, state, DAY);
    expect(p.piece.pieceSilver).toBe(true);
    expect(p.goldOpensOn).toBeNull();
    expect(p.gold.tail).toMatchObject({ passageId: 'tail', track: 'gold', mode: 'cued', skill: 'rhythm' });
    expect(p.recommended.key).toBe(p.gold.tail.key);
    expect(p.goldOnChoice).toEqual(p.gold);
  });

  it('off: a held unit (Silver under an older bar) is recommended its clean check, and once the bar is met its Gold step the same evening', () => {
    const oldPlan = planOf(two, { hold: false });
    const newPlan = createCoachPlan({ scoreId: 'files:t.mxl', fingerprint: 'c', segments: two, tempoMap: [{ onsetQuarter: 0, bpm: 50 }] });
    const check = (plan, id) => plan.tasks.find((t) => t.passageId === id && t.assist === 'none');
    const take = { ...good, criteria: { ...good.criteria, cleanliness: 0.85 } };
    const earned = ['a', 'b', 'join:a:b'].reduce((s, id) => play(s, oldPlan, check(oldPlan, id), take), undefined);
    const { silverBar: _b, silverFails: _f, ...held } = earned;
    expect(view(newPlan, held, DAY)).toMatchObject({ goldOpensOn: null, recommended: { passageId: 'a', assist: 'none', reason: 'silver-bar' } });
    const clean = { ...good, criteria: { ...good.criteria, cleanliness: 1 } };
    const met = play(play(held, newPlan, check(newPlan, 'a'), clean), newPlan, check(newPlan, 'a'), clean);
    const p = view(newPlan, met, DAY);
    expect(p.goldOpensOn).toBeNull();
    expect(p.gold.a).toMatchObject({ passageId: 'a', track: 'gold', mode: 'cued' });
  });
});
