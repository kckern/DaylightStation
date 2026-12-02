import { describe, expect, it } from 'vitest';
import { resolveExerciseRunAccess } from './authorization.js';
import { tallyCount, answeredKeysOf, huntKeyLabels, keyboardHintSets, runPassed, wrongEventState } from './ExerciseRun.jsx';

describe('ExerciseRun authorization', () => {
  it('allows guest practice but never downgrades a guest challenge into practice', () => {
    expect(resolveExerciseRunAccess('practice', 'guest')).toEqual({
      challenge: false, persistent: false, allowed: true,
    });
    expect(resolveExerciseRunAccess('challenge', 'guest')).toEqual({
      challenge: true, persistent: false, allowed: false,
    });
  });

  it('allows a persistent player to run either purpose', () => {
    expect(resolveExerciseRunAccess('practice', 'learner4')).toEqual({
      challenge: false, persistent: true, allowed: true,
    });
    expect(resolveExerciseRunAccess('challenge', 'learner4')).toEqual({
      challenge: true, persistent: true, allowed: true,
    });
  });
});

describe('ExerciseRun wrong-note state', () => {
  // `lastWrong` is `null | { midi, eventId }` — never a bare boolean. Every
  // matcher already emits both fields (assessmentAttempt.js wrong events), and
  // the played pitch is what the keyboard footer highlights.
  it('keeps the played midi and the event it was played against', () => {
    expect(wrongEventState({ type: 'wrong', midi: 61, eventId: 'first' }))
      .toEqual({ midi: 61, eventId: 'first' });
  });

  it('clears on any non-wrong event, and on no event at all', () => {
    expect(wrongEventState({ type: 'hit', eventId: 'first' })).toBeNull();
    expect(wrongEventState({ type: 'onset_complete', eventId: 'first' })).toBeNull();
    expect(wrongEventState(undefined)).toBeNull();
  });
});

describe('ExerciseRun pass decision', () => {
  // A non-floor rung carries a passScore and NO rubric, so the engine's
  // verdict is unconditionally true — this is the exact shape the gate sends.
  const rungResult = (score) => ({ score, verdict: { passed: true, failed_criteria: [], failed_gates: [] } });

  it('judges a non-floor rung on its passScore, not the engine verdict', () => {
    expect(runPassed(rungResult(0.7), { challenge: true, passScore: 0.8 })).toBe(false);
    expect(runPassed(rungResult(0.8), { challenge: true, passScore: 0.8 })).toBe(true);
    expect(runPassed(rungResult(0), { challenge: true, passScore: 0.8 })).toBe(false);
  });

  it('leaves the floor to the engine verdict — passScore null is not a score of zero', () => {
    // `Number(null)` is 0 and IS finite. If that reached the numeric branch the
    // floor would become `score >= 0` and stop testing anything at all.
    expect(runPassed({ score: 0.4, verdict: { passed: true } }, { challenge: true, passScore: null })).toBe(true);
    expect(runPassed({ score: 0.4, verdict: { passed: false } }, { challenge: true, passScore: null })).toBe(false);
  });

  it('ignores a passScore outside a challenge, and has no opinion without a result', () => {
    expect(runPassed({ score: 0.1, verdict: { passed: true } }, { challenge: false, passScore: 0.8 })).toBe(true);
    expect(runPassed(null, { challenge: true, passScore: 0.8 })).toBe(false);
  });
});

describe('hands-together input helpers', () => {
  it('keeps the after-wrong hint when a key is lifted', async () => {
    const { nextLastWrong } = await import('./ExerciseRun.jsx');
    const wrong = { midi: 61, eventId: 'a' };
    expect(nextLastWrong(wrong, { type: 'ignored', reason: 'held_released' })).toBe(wrong);
    expect(nextLastWrong(wrong, { type: 'onset_complete', eventId: 'a' })).toBeNull();
    expect(nextLastWrong(null, { type: 'wrong', midi: 62, eventId: 'b' })).toEqual({ midi: 62, eventId: 'b' });
  });

  // Owner rule (2026-12-01): once a wrong key reveals the answer, it stays
  // revealed until the answer is played. Hands moving is not progress.
  it('keeps the hint while hands move, and clears it only when the owed note is played', async () => {
    const { nextLastWrong } = await import('./ExerciseRun.jsx');
    const wrong = { midi: 62, eventId: 'b' };
    expect(nextLastWrong(wrong, { type: 'partial', eventId: 'b', held: [69] })).toBe(wrong);
    expect(nextLastWrong(wrong, { type: 'ignored', reason: 'held_wrong_latched' })).toBe(wrong);
    expect(nextLastWrong(wrong, { type: 'ignored', reason: 'held_released' })).toBe(wrong);
    expect(nextLastWrong(wrong, { type: 'ignored', reason: 'tie_restrike' })).toBe(wrong);
    // Part of a chord played: the rest is still owed, so the hint stays.
    expect(nextLastWrong(wrong, { type: 'hit', eventId: 'b' })).toBe(wrong);
    expect(nextLastWrong(wrong, { type: 'wrong', midi: 64, eventId: 'b' })).toEqual({ midi: 64, eventId: 'b' });
    expect(nextLastWrong(wrong, { type: 'onset_complete', eventId: 'b' })).toBeNull();
    expect(nextLastWrong(wrong, { type: 'span_complete', spanId: 's1' })).toBeNull();
    expect(nextLastWrong(wrong, { type: 'attempt_complete' })).toBeNull();
    expect(nextLastWrong(wrong, { type: 'ignored', reason: 'complete' })).toBeNull();
    expect(nextLastWrong(wrong, { type: 'ignored', reason: 'terminated' })).toBeNull();
    // A cued take moves on by the clock: the owed note's miss ends the hint.
    expect(nextLastWrong(wrong, { type: 'miss', eventId: 'b', noteId: 'n1' })).toBeNull();
    // The cursor left the note: any event naming another owed event clears it.
    expect(nextLastWrong(wrong, { type: 'partial', eventId: 'c', held: [60] })).toBeNull();
    expect(nextLastWrong(wrong, { type: 'hit', eventId: 'c' })).toBeNull();
    expect(nextLastWrong(null, { type: 'partial', eventId: 'b', held: [69] })).toBeNull();
  });

  it('replays the field take: the hint stays from the wrong key until the chord completes', async () => {
    const { nextLastWrong } = await import('./ExerciseRun.jsx');
    const take = [
      [{ type: 'partial', eventId: 'e7', held: [69] }, null],
      [{ type: 'wrong', eventId: 'e7', midi: 50 }, { midi: 50, eventId: 'e7' }],
      [{ type: 'partial', eventId: 'e7', held: [69, 50] }, { midi: 50, eventId: 'e7' }],
      [{ type: 'ignored', reason: 'held_released' }, { midi: 50, eventId: 'e7' }],
      [{ type: 'ignored', reason: 'held_released' }, { midi: 50, eventId: 'e7' }],
      [{ type: 'partial', eventId: 'e7', held: [57, 66, 69] }, { midi: 50, eventId: 'e7' }],
      [{ type: 'onset_complete', eventId: 'e7' }, null],
    ];
    let state = null;
    for (const [event, expected] of take) {
      state = nextLastWrong(state, event);
      expect(state, `${event.type} ${event.reason ?? ''}`).toEqual(expected);
    }
  });

  it('hands over only the armed chord and marks other down keys as baseline', async () => {
    const { armingHeldObservation, heldSignatureOf } = await import('./ExerciseRun.jsx');
    expect(heldSignatureOf(new Map([[60, { timestamp: 1 }]]))).not.toBe(heldSignatureOf(new Map([[60, { timestamp: 2 }]])));
    const observed = armingHeldObservation(new Map([[60, {}], [48, {}], [72, {}]]), new Set([60, 48]), 5);
    expect([...observed.held.keys()].sort()).toEqual([48, 60]);
    expect(observed).toMatchObject({ baseline: [72], time: 5, clock: 'date-now' });
  });
});

describe('keyboard hint drawing', () => {
  const chord = [{ midi: 57 }, { midi: 66 }, { midi: 69 }];
  const base = { notes: chord, policy: 'after-wrong', lastWrong: null, held: [], hitMidis: [], fullHints: false };

  it('shows nothing before a wrong key under after-wrong', () => {
    expect(keyboardHintSets(base)).toMatchObject({ target: [], correct: [], wrong: [], dim: true, pulse: false });
  });

  it('a wrong key then release: the answer stays lit at full strength, no red key', () => {
    const hint = keyboardHintSets({ ...base, lastWrong: { midi: 50, eventId: 'e' }, held: [] });
    expect(hint).toMatchObject({ target: [57, 66, 69], correct: [], wrong: [], dim: false, pulse: true });
  });

  it('the wrong key is red only while it is held', () => {
    expect(keyboardHintSets({ ...base, lastWrong: { midi: 50, eventId: 'e' }, held: [50, 69] }))
      .toMatchObject({ target: [57, 66], correct: [69], wrong: [50] });
  });

  it('a partial chord shows the held owed keys green and the missing ones lit', () => {
    expect(keyboardHintSets({ ...base, lastWrong: { midi: 50, eventId: 'e' }, held: [69], hitMidis: [57] }))
      .toMatchObject({ target: [66], correct: [69], wrong: [] });
  });

  it('always keeps the half shade until a wrong key, and full strength for a full-hint learner', () => {
    expect(keyboardHintSets({ ...base, policy: 'always' })).toMatchObject({ target: [57, 66, 69], dim: true, pulse: false });
    expect(keyboardHintSets({ ...base, policy: 'always', fullHints: true }).dim).toBe(false);
    expect(keyboardHintSets({ ...base, policy: 'always', lastWrong: { midi: 50, eventId: 'e' } }).dim).toBe(false);
  });

  it('never (the Silver check) lights no target and no correct key', () => {
    expect(keyboardHintSets({ ...base, policy: 'never', lastWrong: { midi: 50, eventId: 'e' }, held: [69] }))
      .toMatchObject({ target: [], correct: [], pulse: false });
  });
});

describe('stuck help key labels', () => {
  const notes = [{ midi: 60, finger: 1 }, { midi: 64 }];
  it('names the lit keys, with the finger when the note carries one, from the three-wrong rung', () => {
    const labels = huntKeyLabels({ help: 'recue', notes, target: [60, 64], accidental: 'sharp' });
    expect([...labels]).toEqual([[60, { name: 'C', finger: 1 }], [64, { name: 'E', finger: null }]]);
    expect([...huntKeyLabels({ help: 'reveal', notes, target: [60, 64] }).keys()]).toEqual([60, 64]);
    expect(huntKeyLabels({ help: null, notes, target: [60, 64] })).toBeNull();
  });
  it('labels only keys that are lit: none when nothing is lit (the Silver check)', () => {
    expect(huntKeyLabels({ help: 'reveal', notes, target: [] })).toBeNull();
    expect([...huntKeyLabels({ help: 'reveal', notes, target: [64] }).keys()]).toEqual([64]);
  });
});

describe('answered keys (the green on a correct key)', () => {
  const attempt = { expectation: { events: [{ id: 'a', notes: [{ id: 'n1', midi: 60 }, { id: 'n2', midi: 64 }] }] } };
  it('names the pitches a hit or a completed onset credited', () => {
    expect(answeredKeysOf(attempt, { type: 'onset_complete', eventId: 'a', noteIds: ['n1', 'n2'] })).toEqual([60, 64]);
    expect(answeredKeysOf(attempt, { type: 'hit', eventId: 'a', noteIds: ['n2'] })).toEqual([64]);
    expect(answeredKeysOf(attempt, { type: 'offbeat', eventId: 'a', noteIds: ['n1'] })).toEqual([60]);
  });
  it('names nothing for any other event', () => {
    expect(answeredKeysOf(attempt, { type: 'wrong', eventId: 'a', midi: 61 })).toEqual([]);
    expect(answeredKeysOf(attempt, { type: 'partial', eventId: 'a', held: [60] })).toEqual([]);
    expect(answeredKeysOf(attempt, { type: 'hit', eventId: 'zz', noteIds: ['n1'] })).toEqual([]);
  });
});

describe('tally chips never wrap and never change width', () => {
  it('shows the count up to 999 and 999+ beyond', () => {
    expect([2, 98, 100, 999, 1234].map(tallyCount)).toEqual(['2', '98', '100', '999', '999+']);
    expect(tallyCount(undefined)).toBe('0');
  });
  it('the chip and its number box carry the one-line, tabular, reserved-width contract', async () => {
    const { readFileSync } = await import('node:fs');
    const scss = readFileSync(new URL('./Exercises.scss', import.meta.url), 'utf8');
    expect(scss).toMatch(/\.piano-exercise-run__tally span \{[^}]*white-space: nowrap[^}]*font-variant-numeric: tabular-nums/);
    expect(scss).toMatch(/\.piano-exercise-run__tally-n \{[^}]*min-width: 4ch/);
  });
});
