import { describe, expect, it } from 'vitest';
import { OLD_SILVER_POLICY } from './__fixtures__/oldSilverPolicy.mjs';
import { REVIEWS_PER_SITTING, applyCoachEvent, coachTaskKey, createCoachPlan, isMemoryTask, projectCoach } from './learnCoach.mjs';

// Stage 6, Task 18: an optional "From memory" step after score-tempo Gold.
// ops:docs/superpowers/plans/2026-12-01-learn-coach-regression-reinforcement.md
const DAY = '2026-12-01';
const one = [{ id: 'tail', inMeasure: 5, outMeasure: 8, playableParts: ['rh', 'lh'] }];
const two = [{ id: 'a', inMeasure: 0, outMeasure: 3, playableParts: ['rh', 'lh'] }, { id: 'b', inMeasure: 4, outMeasure: 7, playableParts: ['rh', 'lh'] }];
const planOf = (segments = one) => createCoachPlan({ scoreId: 'files:t.mxl', fingerprint: 'c', segments,
  tempoMap: [{ onsetQuarter: 0, bpm: 50 }], certification: OLD_SILVER_POLICY, freshness: { rolloutDay: '2026-11-01' } });
const good = { status: 'completed', inputContractVersion: 'onsets-v1', criteria: { completeness: 1, cleanliness: 1, placement: 0.95 },
  diagnostics: { expected_notes: 12, matched_notes: 12, wrong_notes: 0, missed_notes: 0 }, spans: {} };
const lost = { ...good, criteria: { completeness: 0.4, cleanliness: 0.7, placement: 0.3 }, diagnostics: { expected_notes: 12, matched_notes: 5, wrong_notes: 2, missed_notes: 7 } };

let n = 0;
const play = (state, plan, task, result, dayKey = DAY) => applyCoachEvent(state, { id: `m${n += 1}`, type: 'outcome', task, result }, { plan, now: `${dayKey}T12:00:00Z`, dayKey });
const select = (state, plan, task, dayKey = DAY) => applyCoachEvent(state, { id: `s${n += 1}`, type: 'selection', task }, { plan, now: `${dayKey}T12:00:00Z`, dayKey });
const step = (plan, id, skill) => plan.tasks.find((t) => t.passageId === id && t.skill === skill);
const mastery = (plan, id) => plan.tasks.find((t) => t.passageId === id && t.mastery);
const silverOf = (state, plan, id, dayKey) => ['right', 'left', 'together', 'silver'].reduce((s, skill) => play(s, plan, step(plan, id, skill), good, dayKey), state);
const goldOf = (state, plan, id, dayKey) => play(play(silverOf(state, plan, id, dayKey), plan, mastery(plan, id), good, dayKey), plan, mastery(plan, id), good, dayKey);

describe('Task 18: the From memory step', () => {
  it('the plan carries one optional memory task per unit with a mastery step, after it, with its own key', () => {
    const plan = planOf();
    const segment = plan.segments[0];
    expect(segment.memory).toMatchObject({ skill: 'memory', track: 'gold', mode: 'cued', tempoPercent: 100, hideNotation: true, optional: true, passageId: 'tail' });
    expect(isMemoryTask(segment.memory)).toBe(true);
    // Judged like the mastery step: its criteria, never the mastery flag (no certificate, no review write).
    expect(segment.memory.criteria).toEqual(mastery(plan, 'tail').criteria);
    expect(segment.memory.mastery).toBe(false);
    // Its own key ('memory' tag), and it is no plan step: the ladder and every existing key are unchanged.
    expect(segment.memory.key).not.toBe(mastery(plan, 'tail').key);
    expect(JSON.parse(segment.memory.key).at(-1)).toEqual(['memory']);
    expect(segment.memory.key).toBe(coachTaskKey(segment.memory));
    expect(plan.tasks.some((task) => task.key === segment.memory.key)).toBe(false);
    expect(segment.tasks.some((task) => task.key === segment.memory.key)).toBe(false);
    expect(coachTaskKey({ ...mastery(plan, 'tail') })).toBe(mastery(plan, 'tail').key);
  });

  it('is exposed only once the unit has Gold, and never as the Gold step or a recommendation', () => {
    const plan = planOf();
    let state = silverOf(undefined, plan, 'tail', '2026-11-20');
    expect(projectCoach({ plan, state, dayKey: '2026-11-21' }).memory.tail).toBeNull();
    state = goldOf(state, plan, 'tail', '2026-11-20');
    const view = projectCoach({ plan, state, dayKey: '2026-11-20' });
    expect(view.certifications.tail.gold).not.toBeNull();
    expect(view.memory.tail).toMatchObject({ key: plan.segments[0].memory.key });
    expect(view.gold.tail).toBeNull();
    expect(view.recommended?.key).not.toBe(plan.segments[0].memory.key);
  });

  it('a pass records state.memory and nothing else that pays: no achievement, no count, no evidence, no resume', () => {
    const plan = planOf();
    const state = goldOf(undefined, plan, 'tail', '2026-11-20');
    const memory = projectCoach({ plan, state, dayKey: '2026-11-20' }).memory.tail;
    const selected = select(state, plan, memory, '2026-11-20');
    // Choosing it writes nothing: it must never become the saved Gold step to resume.
    expect(selected).toBe(state);
    const after = play(state, plan, memory, good, '2026-11-20');
    expect(after.memory).toEqual({ tail: { at: '2026-11-20T12:00:00Z', dayKey: '2026-11-20' } });
    expect(after.achievements).toEqual(state.achievements);
    expect(after.counts).toEqual(state.counts);
    expect(after.evidence).toEqual(state.evidence);
    expect(after.goldResume ?? null).toEqual(state.goldResume ?? null);
    expect(after.reviews).toEqual(state.reviews);
    // A mastery take never credits the memory step either (it is no plan task).
    const masteryAgain = play(state, plan, mastery(plan, 'tail'), good, '2026-11-20');
    expect(masteryAgain.memory).toBeUndefined();
  });

  it('a miss costs nothing: no regression, no step-back count, no lapse, no state at all', () => {
    const plan = planOf();
    const state = goldOf(undefined, plan, 'tail', '2026-11-20');
    const memory = plan.segments[0].memory;
    // Due the next day: a miss there must not lapse it.
    const once = play(state, plan, memory, lost, '2026-11-21');
    const twice = play(once, plan, memory, lost, '2026-11-21');
    expect(twice).toBe(state);
    expect(twice.regressions).toBeUndefined();
    expect(twice.retention).toBeUndefined();
  });

  it('a pass on a due unit refreshes it once a day, within the day\'s review cap', () => {
    const plan = planOf();
    const state = goldOf(undefined, plan, 'tail', '2026-11-20');
    const memory = plan.segments[0].memory;
    expect(projectCoach({ plan, state, dayKey: '2026-11-21' }).freshness.tail.due).toBe(true);
    const fresh = play(state, plan, memory, good, '2026-11-21');
    expect(fresh.retention.tail).toMatchObject({ level: 1, lastDay: '2026-11-21' });
    expect(projectCoach({ plan, state: fresh, dayKey: '2026-11-21' }).freshness.tail.due).toBe(false);
    // Once a day: a second pass the same day writes no second refresh.
    expect(play(fresh, plan, memory, good, '2026-11-21').retention).toEqual(fresh.retention);
    // Not due: no refresh.
    expect(play(state, plan, memory, good, '2026-11-20').retention).toBeUndefined();
  });

  it('a pass does not refresh when the day\'s reviews are already used up', () => {
    const plan = planOf(two);
    let state = goldOf(undefined, plan, 'a', '2026-11-20');
    state = goldOf(state, plan, 'b', '2026-11-20');
    // Use the cap today with reviews elsewhere in the piece (two entries written today).
    const used = { ...state, retention: Object.fromEntries(Array.from({ length: REVIEWS_PER_SITTING }, (_, i) => [`x${i}`, { level: 1, lapses: 0, lastDay: '2026-11-21', dueDay: '2026-11-24' }])) };
    const after = play(used, plan, plan.segments.find((s) => s.id === 'a').memory, good, '2026-11-21');
    expect(after.memory.a).toBeTruthy();
    expect(after.retention.a).toBeUndefined();
  });

  it('a join below the top has one too; the final join (no Gold of its own) has none', () => {
    const plan = planOf(two);
    expect(plan.segments.find((s) => s.id === 'join:a:b').memory).toBeNull();
    expect(plan.segments.find((s) => s.id === 'a').memory).toMatchObject({ skill: 'memory' });
  });
});
