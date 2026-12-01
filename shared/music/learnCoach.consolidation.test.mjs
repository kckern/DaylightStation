import { describe, expect, it } from 'vitest';
import { OLD_SILVER_POLICY } from './__fixtures__/oldSilverPolicy.mjs';
import { applyCoachEvent, createCoachPlan, projectCoach } from './learnCoach.mjs';

// Stage 2 (consolidation): ops:docs/superpowers/plans/2026-12-01-learn-coach-regression-reinforcement.md
const DAY = '2026-12-01';
const NEXT_DAY = '2026-12-02';
const one = [{ id: 'tail', inMeasure: 5, outMeasure: 8, playableParts: ['rh', 'lh'] }];
const two = [{ id: 'a', inMeasure: 0, outMeasure: 3, playableParts: ['rh', 'lh'] }, { id: 'b', inMeasure: 4, outMeasure: 7, playableParts: ['rh', 'lh'] }];
const planOf = (segments = one) => createCoachPlan({ scoreId: 'files:t.mxl', fingerprint: 'c', segments, tempoMap: [{ onsetQuarter: 0, bpm: 50 }], certification: OLD_SILVER_POLICY });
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
