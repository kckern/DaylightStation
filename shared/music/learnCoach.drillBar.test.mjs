import { describe, expect, it } from 'vitest';
import { OLD_SILVER_POLICY } from './__fixtures__/oldSilverPolicy.mjs';
import { applyCoachEvent, createCoachPlan, projectCoach } from './learnCoach.mjs';

// A four-bar passage played with both hands, the shape of the passage a learner
// kept stalling on in its last bar (2026-11-20): the run reaches the final chord,
// finds none of its left-hand note, and the stall timer ends the take.
const DAY = '2026-11-20';
const segments = [
  { id: 'tail', inMeasure: 5, outMeasure: 8, playableParts: ['rh', 'lh'] },
  { id: 'next', inMeasure: 9, outMeasure: 12, playableParts: ['rh', 'lh'] },
];
const planOf = () => createCoachPlan({ scoreId: 'files:t.mxl', fingerprint: 'c', segments, tempoMap: [{ onsetQuarter: 0, bpm: 50 }], certification: OLD_SILVER_POLICY });
const span = (expected, missed = 0, wrong = 0) => ({ diagnostics: { expected_notes: expected, missed_notes: missed, wrong_notes: wrong } });
const good = { status: 'completed', inputContractVersion: 'onsets-v1', criteria: { completeness: 1, cleanliness: 0.95 },
  diagnostics: { expected_notes: 12, matched_notes: 12, wrong_notes: 0, missed_notes: 0 }, spans: {} };
// Every bar played, then stuck on the last chord until the stall ended the take.
const stalledAtEnd = { ...good, criteria: { completeness: 0.92, cleanliness: 0.6 },
  diagnostics: { expected_notes: 43, matched_notes: 40, wrong_notes: 20, missed_notes: 3 },
  parts: { rh: { diagnostics: { expected_notes: 32, missed_notes: 2, wrong_notes: 8 } }, lh: { diagnostics: { expected_notes: 11, missed_notes: 1, wrong_notes: 12 } } },
  spans: { 'measure:5': span(12), 'measure:6': span(12), 'measure:7': span(12, 0, 2), 'measure:8': span(7, 3, 18) } };
// A short drill with the notes found but too many wrong ones.
const messy = { ...good, criteria: { completeness: 1, cleanliness: 0.4 },
  diagnostics: { expected_notes: 7, matched_notes: 7, wrong_notes: 10, missed_notes: 0 },
  parts: { rh: { diagnostics: { expected_notes: 4, missed_notes: 0, wrong_notes: 1 } }, lh: { diagnostics: { expected_notes: 3, missed_notes: 0, wrong_notes: 9 } } },
  spans: { 'measure:8': span(7, 0, 10) } };

let n = 0;
const event = (state, plan, payload, dayKey = DAY) => applyCoachEvent(state, { id: `e${n += 1}`, ...payload }, { plan, now: `${dayKey}T12:00:00Z`, dayKey });
const play = (state, plan, task, result) => event(state, plan, { type: 'outcome', task, result });
const twice = (state, plan, task, result) => play(play(state, plan, task, result), plan, task, result);
const select = (state, plan, task) => event(state, plan, { type: 'selection', task });
const view = (plan, state) => projectCoach({ plan, state, dayKey: DAY });
const check = (plan, passageId = 'tail') => plan.tasks.find((t) => t.skill === 'silver' && t.passageId === passageId);
// The note steps (each hand, then together) done, so the Silver check is what is left.
const atCheck = (plan) => ['right', 'left', 'together'].reduce((state, skill) =>
  play(state, plan, plan.tasks.find((t) => t.skill === skill && t.passageId === 'tail'), good), undefined);


const takeWith = (spans) => ({ ...good, criteria: { completeness: 1, cleanliness: 0.5 }, spans });
const focusOf = (spans) => {
  const plan = planOf();
  return view(plan, twice(undefined, plan, check(plan, 'next'), takeWith(spans))).recommended;
};

describe('which bar a drill goes to', () => {
  it('drills the run, not the short chord bar', () => {
    const drill = focusOf({ 'measure:9': span(7, 0, 5), 'measure:10': span(12), 'measure:11': span(12), 'measure:12': span(9, 0, 6) });
    expect(drill).toMatchObject({ passageId: 'next', reason: 'focus-bars', range: { start: 11, end: 12 } });
  });

  it('ties on total fall back to burden, then bar order', () => {
    // Equal totals (4): the shorter bar has the higher burden.
    expect(focusOf({ 'measure:9': span(8, 2, 2), 'measure:10': span(12), 'measure:11': span(12), 'measure:12': span(4, 2, 2) }).range)
      .toEqual({ start: 11, end: 12 });
    // Equal totals and burden: the lower measure.
    expect(focusOf({ 'measure:9': span(8, 2, 2), 'measure:10': span(12), 'measure:11': span(12), 'measure:12': span(8, 2, 2) }).range)
      .toEqual({ start: 9, end: 9 }); // bar 9 is the passage start: no bar before it
  });
});
