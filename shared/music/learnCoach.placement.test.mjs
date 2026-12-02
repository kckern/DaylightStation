import { describe, expect, it } from 'vitest';
import { createCoachPlan, learnerCertification, projectCoach } from './learnCoach.mjs';

// Stage 6, Task 19: where a NEW piece opens, per learner. The durable PianoChallenge profile names only a game-gate
// repertoire level (`startLevel`), which says nothing about reading a score or the hands together, so the coach does not
// map it: `certification.testOutFirst` is set per learner instead (`sheetmusic.learners.<id>.testOutFirst`).
const two = [{ id: 'a', inMeasure: 0, outMeasure: 3, playableParts: ['rh', 'lh'] }, { id: 'b', inMeasure: 4, outMeasure: 7, playableParts: ['rh', 'lh'] }];
const learners = { Learner1: { testOutFirst: false, keyboardHints: 'always' }, learner2: { testOutFirst: true }, learner3: { testOutFirst: 'no' } };

describe('Task 19: a learner\'s own testOutFirst', () => {
  it('reads the learner\'s entry by trimmed, case-folded id, as every learner setting is read', () => {
    expect(learnerCertification(learners, 'learner1')).toEqual({ testOutFirst: false });
    expect(learnerCertification(learners, ' LEARNER2 ')).toEqual({ testOutFirst: true });
    // Anything but a boolean, no entry, or no id: no layer.
    expect(learnerCertification(learners, 'learner3')).toBeNull();
    expect(learnerCertification(learners, 'nobody')).toBeNull();
    expect(learnerCertification(null, 'learner1')).toBeNull();
    expect(learnerCertification(learners, null)).toBeNull();
  });

  it('a learner with testOutFirst false opens a new piece on the hands step; the household default opens the check', () => {
    const household = createCoachPlan({ scoreId: 'files:t.mxl', fingerprint: 'c', segments: two });
    expect(projectCoach({ plan: household, dayKey: '2026-12-01' }).recommended).toMatchObject({ passageId: 'a', assist: 'none' });
    const theirs = createCoachPlan({ scoreId: 'files:t.mxl', fingerprint: 'c', segments: two,
      certification: { ...household.certification, ...learnerCertification(learners, 'learner1') } });
    expect(projectCoach({ plan: theirs, dayKey: '2026-12-01' }).recommended).toMatchObject({ passageId: 'a', skill: 'right' });
  });
});
