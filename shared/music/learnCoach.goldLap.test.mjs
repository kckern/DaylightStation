import { describe, expect, it } from 'vitest';
import { applyCoachEvent, createCoachPlan, projectCoach } from './learnCoach.mjs';
import { OLD_SILVER_POLICY } from './__fixtures__/oldSilverPolicy.mjs';

// ops:docs/superpowers/specs/2026-12-01-learn-gold-lap-routing-and-badge-hold-design.md
const DAY = '2026-12-01';
const seg = (n) => ({ id: `p${n}`, inMeasure: (n - 1) * 4, outMeasure: n * 4 - 1, playableParts: ['rh', 'lh'] });
const planOf = (count, certification) => createCoachPlan({ scoreId: 'files:t.mxl', fingerprint: 'c', segments: Array.from({ length: count }, (_, i) => seg(i + 1)),
  tempoMap: [{ onsetQuarter: 0, bpm: 100 }], goldLadder: { minBpm: 40 }, ...(certification ? { certification } : {}) });
const result = (cleanliness) => ({ status: 'completed', inputContractVersion: 'onsets-v1', criteria: { completeness: 1, cleanliness, placement: 0.9 },
  diagnostics: { expected_notes: 10, matched_notes: 10, wrong_notes: 0, missed_notes: 0 }, spans: {} });
let n = 0;
const play = (state, plan, task, res, dayKey = DAY) => applyCoachEvent(state, { id: `g${n += 1}`, type: 'outcome', task, result: res }, { plan, now: `${dayKey}T12:00:00Z`, dayKey });
const unit = (plan, id) => plan.segments.find((s) => s.id === id);
const check = (plan, id) => unit(plan, id).tasks.find((t) => t.assist === 'none');
const mastery = (plan, id) => unit(plan, id).tasks.find((t) => t.mastery);
const view = (plan, state, dayKey = DAY) => projectCoach({ plan, state, dayKey });
const target = (plan, state, dayKey) => view(plan, state, dayKey).recommended;
const checks = (state, plan, id, count, cleanliness = 1) => Array.from({ length: count }).reduce((acc) => play(acc, plan, check(plan, id), result(cleanliness)), state);
const gold = (state, plan, id) => Array.from({ length: 2 }).reduce((acc) => play(acc, plan, mastery(plan, id), result(1)), state);

const ids8 = ['p1', 'p2', 'join:p1:p2', 'p3', 'p4', 'join:p3:p4', 'join:p1:p4', 'p5', 'p6', 'join:p5:p6', 'p7', 'p8', 'join:p7:p8', 'join:p5:p8'];
const plan = planOf(8);
const oldPlan = planOf(8, OLD_SILVER_POLICY);
const allIds = plan.segments.map((s) => s.id);
// State as an old household has it: Silver earned under the old bar everywhere, no bar state (it did not exist).
// Earned on an earlier day, so today's Gold is not held for piece Silver.
const held = () => { const { silverBar: _b, silverFails: _f, ...state } = allIds.reduce((acc, id) => play(acc, oldPlan, check(oldPlan, id), result(0.85), '2026-11-30'), undefined); return state; };

describe('the Gold lap is one interleaved order for every piece', () => {
  it('walks A, B, A+B, C, D, C+D, then the joins of joins, each join straight after its second half, and never lists the final join', () => {
    const state = allIds.reduce((acc, id) => play(acc, oldPlan, check(oldPlan, id), result(1)), undefined);
    const p = view(oldPlan, state);
    expect(p.lap).toBe('gold');
    expect(p.goldLapOrder).toEqual(ids8);
    expect(p.goldLapOrder).not.toContain('join:p1:p8');
  });

  it('a piece whose passages are all held walks A check, A Gold, B check, B Gold, A+B check', () => {
    let state = held();
    expect(target(plan, state)).toMatchObject({ passageId: 'p1', assist: 'none', reason: 'silver-bar' });
    expect(view(plan, state).piece.nextPassageId).toBe('p1');
    state = checks(state, plan, 'p1', 2);
    expect(target(plan, state)).toMatchObject({ passageId: 'p1', track: 'gold' });
    state = gold(state, plan, 'p1');
    expect(target(plan, state)).toMatchObject({ passageId: 'p2', assist: 'none', reason: 'silver-bar' });
    state = gold(checks(state, plan, 'p2', 2), plan, 'p2');
    expect(target(plan, state)).toMatchObject({ passageId: 'join:p1:p2', assist: 'none', reason: 'silver-bar' });
    state = checks(state, plan, 'join:p1:p2', 1);
    expect(target(plan, state)).toMatchObject({ passageId: 'join:p1:p2', track: 'gold' });
  });

  it('a join is never the target before both halves have Gold, even when a half was set aside today', () => {
    let state = gold(checks(held(), plan, 'p1', 2), plan, 'p1');
    state = applyCoachEvent(state, { id: 'aside-p2', type: 'set-aside', task: check(plan, 'p2') }, { plan, now: `${DAY}T12:00:00Z`, dayKey: DAY });
    const t = target(plan, state);
    expect(t.passageId).toBe('p3');
    expect(view(plan, state).goldLapOrder.indexOf('join:p1:p2')).toBeGreaterThan(-1);
    expect(t.passageId).not.toBe('join:p1:p2');
    // The next day p2 is back in its place.
    expect(target(plan, state, '2026-12-02').passageId).toBe('p2');
  });

  it('a unit set aside today goes to the back of the lap', () => {
    const state = applyCoachEvent(held(), { id: 'aside-p1', type: 'set-aside', task: check(plan, 'p1') }, { plan, now: `${DAY}T12:00:00Z`, dayKey: DAY });
    expect(target(plan, state)).toMatchObject({ passageId: 'p2', assist: 'none' });
    expect(view(plan, state).afterSetAside.p2).toBe('p3');
  });

  it('a never-held piece uses the same interleaved order', () => {
    // With the overnight Gold hold on (off by default).
    const plan = planOf(8, { goldHoldOvernight: true });
    let state = undefined;
    for (const id of allIds) state = checks(state, plan, id, id.startsWith('join:') ? 1 : 2);
    expect(view(plan, state).segments.some((s) => s.silverGated)).toBe(false);
    // Piece Silver today: the Gold steps open tomorrow.
    expect(target(plan, state)).toBeNull();
    // The next day each stop opens on its warm-up (R4: nothing was played on it that day).
    const D2 = '2026-12-02';
    expect(target(plan, state, D2)).toMatchObject({ passageId: 'p1', reason: 'warm-up' });
    state = gold(state, plan, 'p1');
    expect(target(plan, state, D2)).toMatchObject({ passageId: 'p2', reason: 'warm-up' });
    state = gold(state, plan, 'p2');
    expect(target(plan, state, D2)).toMatchObject({ passageId: 'join:p1:p2', reason: 'warm-up' });
    state = gold(state, plan, 'join:p1:p2');
    expect(target(plan, state, D2)).toMatchObject({ passageId: 'p3', reason: 'warm-up' });
  });

  it('recommended and piece.nextPassageId name the same unit all through the Gold lap', () => {
    let state = held();
    for (const id of ['p1', 'p2']) {
      expect(view(plan, state).piece.nextPassageId).toBe(target(plan, state).passageId);
      state = checks(state, plan, id, 2);
      expect(view(plan, state).piece.nextPassageId).toBe(target(plan, state).passageId);
      state = gold(state, plan, id);
    }
    expect(view(plan, state).piece.nextPassageId).toBe('join:p1:p2');
  });
});

describe('a Gold lap never has no target', () => {
  it('a join without Silver (the piece was played through first) is a stop on its next Silver step once both halves have Gold', () => {
    const four = planOf(4, OLD_SILVER_POLICY);
    let state = ['p1', 'p2', 'p3', 'p4', 'join:p1:p4'].reduce((acc, id) => play(acc, four, check(four, id), result(1)), undefined);
    for (const id of ['p1', 'p2', 'p3', 'p4']) state = gold(state, four, id);
    const p = view(four, state);
    expect(p.lap).toBe('gold');
    expect(p.recommended).toMatchObject({ passageId: 'join:p1:p2', track: 'silver' });
    expect(p.piece.nextPassageId).toBe('join:p1:p2');
    // Once it has Silver and Gold the lap moves on to the next pair.
    state = gold(play(state, four, check(four, 'join:p1:p2'), result(1)), four, 'join:p1:p2');
    expect(view(four, state).recommended).toMatchObject({ passageId: 'join:p3:p4', track: 'silver' });
  });

  it('piece.nextPassageId is the recommended unit, always', () => {
    const state = held();
    expect(view(plan, state).piece.nextPassageId).toBe(view(plan, state).recommended.passageId);
  });
});
