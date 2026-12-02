import { describe, expect, it } from 'vitest';
import { normalizeTypingRecovery, queueTypingRecovery, summarizeTypingRecovery } from './typingRecovery.mjs';

describe('typing recovery', () => {
  it('preserves priority across repeated queueing', () => {
    const queued = queueTypingRecovery({ missStreak: 1 }, {
      day: '2026-12-02', order: 0, task: '3.3', outcome: 'dont-know',
    });
    const again = queueTypingRecovery({ ...queued, missStreak: 2 }, {
      day: '2026-12-03', order: 2, task: '1.4', outcome: 'incorrect',
    });

    expect(again).toEqual({
      missStreak: 2,
      typingRecovery: {
        phase: 'support', queuedDay: '2026-12-02', queuedOrder: 0,
        supportedDay: null, recognitionPassedDay: null,
        originTask: '3.3', originOutcome: 'dont-know',
      },
    });
  });

  it('starts a new cycle after an independent follow-up miss', () => {
    const word = {
      typingRecovery: {
        phase: 'followup', queuedDay: '2026-12-01', queuedOrder: 2,
        supportedDay: '2026-12-01', recognitionPassedDay: '2026-12-02',
        originTask: '3.3', originOutcome: 'dont-know',
      },
    };

    expect(queueTypingRecovery(word, { day: '2026-12-02', order: 1, task: '1.4', outcome: 'incorrect' }).typingRecovery).toEqual({
      phase: 'support', queuedDay: '2026-12-02', queuedOrder: 1,
      supportedDay: null, recognitionPassedDay: null,
      originTask: '1.4', originOutcome: 'incorrect',
    });
  });

  it('normalizes unquoted YAML dates and defaults a pending recognition pass to null', () => {
    expect(normalizeTypingRecovery({
      phase: 'followup', queuedDay: new Date('2026-12-01'), queuedOrder: 0,
      supportedDay: new Date('2026-12-01'), originTask: '3.3', originOutcome: 'incorrect',
    })).toEqual({
      phase: 'followup', queuedDay: '2026-12-01', queuedOrder: 0,
      supportedDay: '2026-12-01', recognitionPassedDay: null,
      originTask: '3.3', originOutcome: 'incorrect',
    });
  });

  it('treats missing and malformed records as no recovery', () => {
    expect(normalizeTypingRecovery(undefined)).toBeNull();
    expect(normalizeTypingRecovery({ phase: 'support', queuedDay: '2026-12-02', queuedOrder: 0 })).toBeNull();
  });
});

describe('typing recovery pilot report', () => {
  const date = n => `2026-12-${String(n).padStart(2, '0')}`;
  const day = n => ({
    day: date(n), doneAt: date(n) + 'T12:00:00Z', activeMs: 1000 * n, items: {},
    typingRecovery: { slots: [], outcomes: [] },
  });
  function event(file, wordId, kind, result, { queuedDay = date(2), queuedOrder = 0, task = '1.4' } = {}) {
    file.typingRecovery.outcomes.push({ day: file.day, wordId, kind, result, task, itemId: `${wordId}:${kind}`,
      cycle: { wordId, queuedDay, queuedOrder } });
  }
  function recheck(file, wordId, task, correct, source = 'recheck') {
    file.items[`${wordId}:${task}:${source}`] = { wordId, task, source, response: { typed: correct ? 'right' : 'wrong' }, result: { correct } };
  }

  it('reports a later same-word audio outcome and deferrals separately', () => {
    const files = Array.from({ length: 13 }, (_, i) => day(i + 1));
    const [history, origin, incomplete, followups, english] = files;
    delete history.typingRecovery;
    incomplete.doneAt = null;
    recheck(history, 'one', '1.4', false);
    recheck(history, 'two', '3.3', false);
    recheck(history, 'three', '1.4', true, 'dictation');
    recheck(history, 'four', '1.4', true);
    event(origin, 'one', 'origin', 'incorrect', { task: '3.3' });
    event(origin, 'one', 'copy', 'correct', { task: null });
    event(origin, 'one', 'audio', 'dont-know');
    recheck(origin, 'one', '1.4', true, 'typing-recovery');
    recheck(origin, 'one', '3.3', false);
    for (const id of ['one', 'two', 'three', 'four', 'five']) event(followups, id, 'eligible', 'correct', { task: '2.2' });
    for (const id of ['one', 'two', 'three', 'four']) event(followups, id, 'served', 'served');
    event(followups, 'one', 'followup', 'correct');
    event(followups, 'two', 'followup', 'dont-know');
    event(followups, 'three', 'followup', 'incorrect');
    event(english, 'one', 'served', 'served');
    event(english, 'one', 'followup', 'incorrect'); // replay of the same cycle
    recheck(english, 'one', '3.3', true);
    recheck(english, 'two', '3.3', true);
    recheck(english, 'four', '3.3', true); // only the historical audio pass
    for (const [kind, result] of [['eligible', 'correct'], ['served', 'served'], ['followup', 'incorrect']]) {
      event(files[6], 'two', kind, result, { queuedDay: date(4), queuedOrder: 1 });
    }
    event(files.at(-1), 'four', 'followup', 'correct'); // after the tenth completed pilot day

    const report = summarizeTypingRecovery([...files].reverse());
    expect(report).toMatchObject({
      completedDays: 10, eligible: 6, reached: 5, attempted: 4, passed: 1, deferred: 2, dontKnow: 1, incorrect: 2,
      englishCueAfterAudio: { attempted: 1, passed: 1 },
    });
    expect(report.matchedAudioComparisons).toEqual([expect.objectContaining({
      wordId: 'one', priorDay: date(1), priorResult: 'incorrect', followupDay: date(4), followupResult: 'correct',
    })]);
    expect(report.cycles.find(c => c.wordId === 'one')).toMatchObject({
      origin: { day: date(2), task: '3.3', result: 'incorrect' },
      copy: { day: date(2), result: 'correct' }, audio: { day: date(2), result: 'dont-know' },
      followup: { day: date(4), result: 'correct', elapsedStudyDays: 2 },
    });
    expect(report.dailyTimes).toContainEqual({ day: date(3), activeMs: 3000, completed: false });
    expect(report.dailyTimes.at(-1)).toEqual({ day: date(12), activeMs: 12000, completed: true });
  });

  it('counts Friday to Monday as the next study day and a Wednesday return as delayed', () => {
    const friday = day(4), saturday = day(5), monday = day(7), wednesday = day(9);
    saturday.doneAt = null;
    saturday.activeMs = 0;
    saturday.sittings = { first: { reason: 'idle' } };
    monday.doneAt = null;
    monday.activeMs = 0; // A first response can be recorded before time accrues.
    for (const wordId of ['next', 'delayed']) {
      recheck(friday, wordId, '1.4', false);
      event(friday, wordId, 'copy', 'skipped', { task: null });
    }
    event(saturday, 'next', 'served', 'served');
    event(monday, 'next', 'followup', 'correct');
    event(wednesday, 'delayed', 'followup', 'incorrect');
    const report = summarizeTypingRecovery([friday, saturday, monday, wednesday]);
    expect(report.cycles.map(c => [c.wordId, c.followup.elapsedStudyDays])).toEqual([['next', 1], ['delayed', 2]]);
    expect(report.matchedAudioComparisons.map(c => [c.wordId, c.elapsedStudyDays])).toEqual([['next', 1], ['delayed', 2]]);
  });

  it('keeps cycles across incomplete pilot days while only completed days advance the window', () => {
    const first = day(2), incomplete = day(3), complete = day(4);
    incomplete.doneAt = null;
    event(first, 'one', 'copy', 'skipped', { task: null });
    event(incomplete, 'one', 'eligible', 'correct', { task: '2.2' });
    event(incomplete, 'one', 'served', 'served');
    event(complete, 'one', 'served', 'served');
    event(complete, 'one', 'followup', 'correct');
    expect(summarizeTypingRecovery([first, incomplete, complete])).toMatchObject({
      completedDays: 2, eligible: 1, reached: 1, attempted: 1, passed: 1, deferred: 0,
    });
  });

  it('reports a completed pilot day with no attempts', () => {
    expect(summarizeTypingRecovery([day(2)])).toMatchObject({
      completedDays: 1, eligible: 0, reached: 0, attempted: 0, passed: 0, deferred: 0, dontKnow: 0, incorrect: 0,
      englishCueAfterAudio: { attempted: 0, passed: 0 }, matchedAudioComparisons: [],
    });
  });
});
