import { describe, expect, it } from 'vitest';
import { applyCoachEvent, createCoachPlan, projectCoach } from './learnCoach.mjs';

const DAY = '2026-12-01';
const segments = [{ id: 'tail', inMeasure: 5, outMeasure: 8, playableParts: ['rh', 'lh'] }];
const planOf = () => createCoachPlan({ scoreId: 'files:t.mxl', fingerprint: 'c', segments, tempoMap: [{ onsetQuarter: 0, bpm: 50 }] });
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
  });

  it('a timing-only miss keeps today\'s step (slower beat), never the no-beat step', () => {
    const plan = planOf();
    const resume = view(plan, twice(undefined, plan, goldStep(plan), late)).goldResume;
    expect(resume?.reason).not.toBe('no-beat');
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
    state = twice(state, plan, view(plan, state).goldResume, good);
    expect(Object.keys(state.achievements).sort()).toEqual(before);
  });
});
