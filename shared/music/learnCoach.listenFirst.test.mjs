import { describe, expect, it } from 'vitest';
import { OLD_SILVER_POLICY } from './__fixtures__/oldSilverPolicy.mjs';
import { LISTEN_FIRST_MEDIAN_MS, applyCoachEvent, createCoachPlan, projectCoach, wantsListenFirst } from './learnCoach.mjs';

// LISTEN FIRST (2026-12-02): when the hands join on a passage still read note by note (a median response of 1.2 s or more
// per note on the newest take of that step, or no take of it yet), the coach plays the bars before the child plays.
// ops:docs/superpowers/plans/2026-12-02-piano-learn-hands-on-keys-and-trouble-bars.md (Task 4)
const task = (skill, extra = {}) => ({ passageId: 'tail', skill, depth: 0, track: 'silver', parts: ['rh', 'lh'], ...extra });
const take = (skill, median, passageId = 'tail', extra = {}) => ({ task: { passageId, skill, depth: 0, ...extra },
  result: { diagnostics: { expected_notes: 12, matched_notes: 12, ...(median == null ? {} : { response_median_ms: median }) } } });

describe('wantsListenFirst', () => {
  it('is 1200 ms', () => expect(LISTEN_FIRST_MEDIAN_MS).toBe(1200));

  it('true on a joined-hands step whose newest take on the passage read at 1.2 s a note or slower', () => {
    for (const skill of ['together', 'nearly', 'silver']) {
      expect(wantsListenFirst([take(skill, 900), take(skill, 1200)], task(skill))).toBe(true);
      expect(wantsListenFirst([take(skill, 900), take(skill, 2400)], task(skill))).toBe(true);
    }
  });

  it('true the first time the hands join: no joined-hands step has a take on the passage at all', () => {
    expect(wantsListenFirst([], task('together'))).toBe(true);
    expect(wantsListenFirst(undefined, task('together'))).toBe(true);
    // Fast takes of one-hand steps or other passages say nothing about this one.
    expect(wantsListenFirst([take('right', 500), take('together', 500, 'head')], task('together'))).toBe(true);
    expect(wantsListenFirst([take('right', 500), take('together', 500, 'head')], task('silver'))).toBe(true);
  });

  it('"no evidence" is across the three joined-hands steps, not per step: a quick together take keeps the Silver check from listening first', () => {
    expect(wantsListenFirst([take('together', 700)], task('nearly'))).toBe(false);
    expect(wantsListenFirst([take('together', 700)], task('silver'))).toBe(false);
    expect(wantsListenFirst([take('nearly', 700)], task('together'))).toBe(false);
    // ...and a slow one still has it listen first.
    expect(wantsListenFirst([take('together', 1800)], task('silver'))).toBe(true);
    // The newest timed take of any of the three decides.
    expect(wantsListenFirst([take('together', 1800), take('nearly', 800)], task('silver'))).toBe(false);
    expect(wantsListenFirst([take('together', 800), take('nearly', 1800)], task('silver'))).toBe(true);
    // A drill take (depth > 0) is not the hands joining on the step.
    expect(wantsListenFirst([take('together', 700, 'tail', { depth: 1 })], task('silver'))).toBe(true);
  });

  it('never when the unit already holds the step\'s certificate (a held check, a Practice Bronze replay) or the step is a review', () => {
    const certified = { certification: { silver: { at: '2026-12-01', provenance: 'check' }, gold: null } };
    expect(wantsListenFirst([], task('silver'), certified)).toBe(false);
    expect(wantsListenFirst([], task('together'), certified)).toBe(false);
    expect(wantsListenFirst([take('together', 2400)], task('nearly'), certified)).toBe(false);
    expect(wantsListenFirst([], task('silver', { review: true }))).toBe(false);
    expect(wantsListenFirst([take('silver', 2400)], task('silver', { review: true, reason: 'freshness' }))).toBe(false);
    // An uncertified unit is unchanged.
    expect(wantsListenFirst([], task('silver'), { certification: { silver: null, gold: null } })).toBe(true);
  });

  it('false when the newest median is 900, at depth > 0, and for the one-hand and Gold steps', () => {
    expect(wantsListenFirst([take('together', 2000), take('together', 900)], task('together'))).toBe(false);
    expect(wantsListenFirst([], task('together', { depth: 1 }))).toBe(false);
    expect(wantsListenFirst([take('together', 2000)], task('together', { depth: 2 }))).toBe(false);
    for (const skill of ['right', 'left', 'hands-warm-up']) expect(wantsListenFirst([], task(skill))).toBe(false);
    expect(wantsListenFirst([], task('silver', { track: 'gold', mode: 'cued' }))).toBe(false);
    expect(wantsListenFirst([], task('timed-100', { track: 'gold', mode: 'cued' }))).toBe(false);
    expect(wantsListenFirst([], null)).toBe(false);
  });

  it('a take with no response median (no notes timed) is passed over for the newest one that has one', () => {
    expect(wantsListenFirst([take('together', 900), take('together', null)], task('together'))).toBe(false);
    expect(wantsListenFirst([take('together', 1500), take('together', null)], task('together'))).toBe(true);
    // Takes, but none timed: the hands have joined here before, and nothing says they read slowly.
    expect(wantsListenFirst([take('together', null)], task('silver'))).toBe(false);
  });
});

describe('projectCoach: recommended.listenFirst', () => {
  const plan = createCoachPlan({ scoreId: 'files:t.mxl', fingerprint: 'c', segments: [{ id: 'tail', inMeasure: 5, outMeasure: 8, playableParts: ['rh', 'lh'] }],
    tempoMap: [{ onsetQuarter: 0, bpm: 50 }], certification: { ...OLD_SILVER_POLICY, testOutFirst: false } });
  const step = (skill) => plan.tasks.find((t) => t.passageId === 'tail' && t.skill === skill);
  const good = (median) => ({ status: 'completed', inputContractVersion: 'onsets-v1', criteria: { completeness: 1, cleanliness: 0.95, placement: 0.9 },
    diagnostics: { expected_notes: 12, matched_notes: 12, wrong_notes: 0, missed_notes: 0, response_median_ms: median }, spans: {} });
  const missed = (median) => ({ ...good(median), criteria: { completeness: 0.75, cleanliness: 0.6, placement: 0.4 },
    diagnostics: { expected_notes: 12, matched_notes: 9, wrong_notes: 3, missed_notes: 3, response_median_ms: median } });
  let n = 0;
  const play = (state, t, result) => applyCoachEvent(state, { id: `l${n += 1}`, type: 'outcome', task: t, result }, { plan, now: '2026-12-02T12:00:00Z', dayKey: '2026-12-02' });
  const view = (state) => projectCoach({ plan, state, dayKey: '2026-12-02' }).recommended;

  it('a hand step is never listened first; the hands joining for the first time is', () => {
    expect(view(undefined)).toMatchObject({ skill: 'right', listenFirst: false });
    const hands = play(play(undefined, step('right'), good(500)), step('left'), good(500));
    expect(view(hands)).toMatchObject({ skill: 'together', listenFirst: true });
  });

  it('follows the newest joined-hands take: slow reading listens first, quick reading does not', () => {
    const hands = play(play(undefined, step('right'), good(500)), step('left'), good(500));
    const slow = play(hands, step('together'), missed(1800));
    const quick = play(hands, step('together'), missed(700));
    expect(view(slow)).toMatchObject({ skill: 'together', depth: 0, listenFirst: true });
    expect(view(quick)).toMatchObject({ skill: 'together', depth: 0, listenFirst: false });
    // The hands have joined on this passage quickly: the next step (the Silver check) is not listened first.
    expect(view(play(hands, step('together'), good(700)))).toMatchObject({ skill: 'silver', listenFirst: false });
    expect(view(play(hands, step('together'), good(1600)))).toMatchObject({ skill: 'silver', listenFirst: true });
  });
});
