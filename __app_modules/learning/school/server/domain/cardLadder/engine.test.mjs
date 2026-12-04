import * as courseEngine from "./engine.mjs";
// __backend/src/2_domains/school/cardLadder/engine.test.mjs
import { describe, expect, it } from 'vitest';
import { emptyWordV3 } from "./mastery.mjs";
import { emptyDay, emptyStatusV3 } from "./statusV3.mjs";
import { addActiveTime, currentItem, ladderMoves, ladderRank, newWordsHeld, openDay, practiceMenu, respond, startPractice, wordTransitions } from "./engine.mjs";

const D = '2026-09-22';
const SET = {
  round: { size: 5, maxPasses: 3 }, batch: { newPerDay: 4, workingSet: 7 },
  review: { gapScale: 1 }, drill: { afterMisses: 2, perSitting: 1 }, session: { capMinutes: 15 }, typing: { passScore: 6 },
};
const E = (id, term, gloss) => [id, { id, term, gloss, kind: 'word', decoys: { term: ['x1', 'x2', 'x3'], gloss: ['g1', 'g2', 'g3'] } }];
const lexicon = { entries: new Map([E('gawi', '가위', 'Scissors'), E('pul', '풀', 'Glue'), E('chaek', '책', 'Book'), E('mul', '물', 'Water')]) };
const media = { gawi: { image: true, audio: true, glossAudio: false }, pul: { image: true, audio: true }, chaek: { image: false, audio: false } };
const pool = ['gawi', 'pul', 'chaek'];
const PASS = { score: 10, judge: 'exact', pass: true };
let clock = Date.parse(`${D}T16:00:00-07:00`);
const at = () => new Date((clock += 5000)).toISOString();

function start(status = emptyStatusV3(), { capabilities = null, dayFile = emptyDay(D) } = {}) {
  const opened = openDay({ status, dayFile, day: D, deckId: 'deck', pool, settings: SET, learnerId: 'test-learner', at: at(), media, capabilities });
  return { ...opened, day: D, lexicon, media, pool, settings: SET, learnerId: 'test-learner' };
}
// The right answer to a recognition item: 2.2 picks the meaning, 3.1 the Korean.
const right = (item) => ({ choice: item.task === '2.2' ? lexicon.entries.get(item.wordId).gloss : lexicon.entries.get(item.wordId).term });
function step(ctx, response, verdict = null) {
  const item = currentItem(ctx);
  const out = respond(ctx, item.id, response, { at: at(), verdict });
  return { ctx: { ...ctx, status: out.status, dayFile: out.dayFile }, item, result: out.result };
}

describe('engine — a fresh day', () => {
  it('introduces, copies, streams, quizzes, then summarises', () => {
    let ctx = start();
    expect(currentItem(ctx)).toMatchObject({ type: 'flashcard', mode: 'intro', wordId: 'gawi' });
    for (const wordId of ['gawi', 'pul', 'chaek']) {
      ({ ctx } = step(ctx, { seen: true }));
      const copy = currentItem(ctx);
      expect(copy).toMatchObject({ type: 'copy', wordId });
      ({ ctx } = step(ctx, { typed: lexicon.entries.get(wordId).term }));
    }
    const sorts = { gawi: 'claimed', pul: 'familiar', chaek: 'notYet' };
    let guard = 0;
    while (currentItem(ctx).type === 'flashcard' && guard++ < 30) {
      const { wordId } = currentItem(ctx);
      ({ ctx } = step(ctx, { sort: wordId === 'chaek' && guard > 6 ? 'familiar' : sorts[wordId] }));
    }
    // Recognition only (ruling 2026-09-23): 3.1 for every word, then 2.2 — never typed.
    const first = currentItem(ctx);
    expect(first).toMatchObject({ type: 'choice', task: '3.1', source: 'verify' });
    while (currentItem(ctx).type === 'choice') ({ ctx } = step(ctx, right(currentItem(ctx))));
    expect(ctx.status.words.gawi).toMatchObject({ state: 'mastered', stage: 0, recognizedCount: 1, typedSignedOff: null });
    // Then the guided Match over the verified words.
    expect(currentItem(ctx)).toMatchObject({ type: 'match', id: 'r1:m' });
    ({ ctx } = step(ctx, { done: true }));
    expect(ctx.status.words.gawi.matched).toBe(true);
    expect(currentItem(ctx)).toMatchObject({ type: 'summary', doneToday: true });
    expect(ctx.dayFile.doneAt).toEqual(expect.any(String));
  });

  // The result card (2026-11-30) shows each card that climbed today and how far.
  it('the summary lists every word that moved up the ladder since the day opened', () => {
    const before = { ...emptyStatusV3(), words: { chaek: { ...emptyWordV3(), state: 'familiar' } } };
    let ctx = start(before);
    expect(ctx.dayFile.atOpen.ladder).toEqual({ chaek: { state: 'familiar', stage: null } });
    let guard = 0;
    while (currentItem(ctx).type !== 'summary' && guard++ < 80) {
      const item = currentItem(ctx);
      if (item.type === 'flashcard' && item.mode === 'intro') ({ ctx } = step(ctx, { seen: true }));
      else if (item.type === 'copy') ({ ctx } = step(ctx, { typed: lexicon.entries.get(item.wordId).term }));
      else if (item.type === 'flashcard') ({ ctx } = step(ctx, { sort: 'claimed' }));
      else if (item.type === 'choice') ({ ctx } = step(ctx, right(item)));
      else if (item.type === 'drill-offer') ({ ctx } = step(ctx, { drill: 'no' }));
      else ({ ctx } = step(ctx, { done: true }));
    }
    const summary = currentItem(ctx);
    expect(summary.type).toBe('summary');
    const moved = Object.fromEntries(summary.movedUp.map((m) => [m.wordId, m]));
    // gawi went new -> mastered: the whole climb; chaek only from familiar.
    expect(moved.gawi).toMatchObject({ from: { state: 'new' }, to: { state: 'mastered', stage: 0 } });
    expect(moved.gawi.steps).toBe(ladderRank({ state: 'mastered', stage: 0 }) - ladderRank({ state: 'new' }));
    // chaek started familiar: it counts only the rungs it climbed past that, if any.
    expect(moved.chaek?.steps ?? 0).toBe(Math.max(0, ladderRank(ctx.status.words.chaek) - ladderRank({ state: 'familiar' })));
    expect(summary.movedUp.every((m) => m.steps > 0)).toBe(true);
  });

  it('a copy mismatch keeps the copy item current', () => {
    let ctx = start();
    ({ ctx } = step(ctx, { seen: true }));
    const { ctx: after, result } = step(ctx, { typed: '가이' });
    expect(result).toMatchObject({ correct: false });
    expect(currentItem(after)).toMatchObject({ type: 'copy', wordId: 'gawi' });
  });

  it('repeating an answered item returns the stored result; a stale id throws', () => {
    let ctx = start();
    const item = currentItem(ctx);
    const out = respond(ctx, item.id, { seen: true }, { at: at() });
    ctx = { ...ctx, status: out.status, dayFile: out.dayFile };
    expect(respond(ctx, item.id, { seen: true }, { at: at() }).result).toEqual(out.result);
    expect(() => respond(ctx, 'r9:s:99', { sort: 'claimed' }, { at: at() })).toThrow(/stale/);
  });
});

describe('engine — rechecks and misses', () => {
  it('rechecks come first; a failed recheck demotes to familiar (re-quizzable in a later carry round)', () => {
    const status = emptyStatusV3();
    status.words.gawi = { ...emptyWordV3(), state: 'mastered', stage: 1, dueDay: D, introducedDay: '2026-09-10' };
    let ctx = start(status);
    const item = currentItem(ctx);
    expect(item).toMatchObject({ id: 'rc:gawi', source: 'recheck' });
    expect(item.type).toBe('choice'); // prerequisites unmet: a recognition recheck
    ({ ctx } = step(ctx, { dontKnow: true }));
    expect(ctx.status.words.gawi).toMatchObject({ state: 'familiar', lostMasteredDay: D });
  });

  it('first-miss stop: a failed 3.1 drops the word\'s 2.2', () => {
    let ctx = start();
    let guard = 0;
    while (currentItem(ctx).source !== 'verify' && guard++ < 60) {
      const item = currentItem(ctx);
      if (item.type === 'flashcard' && item.mode === 'intro') ({ ctx } = step(ctx, { seen: true }));
      else if (item.type === 'copy') ({ ctx } = step(ctx, { typed: lexicon.entries.get(item.wordId).term }));
      else ({ ctx } = step(ctx, { sort: 'claimed' }));
    }
    const failedWord = currentItem(ctx).wordId;
    expect(currentItem(ctx).task).toBe('3.1');
    ({ ctx } = step(ctx, { dontKnow: true }));
    const round = ctx.dayFile.rounds.at(-1);
    expect(round.quiz.queue.slice(round.quiz.index).some((t) => t.wordId === failedWord)).toBe(false);
    expect(ctx.status.words[failedWord]).toMatchObject({ state: 'familiar', verifyFailedDay: D });
  });

  it('Not yet at round end sets notYetCarry', () => {
    let ctx = start();
    let guard = 0;
    while (currentItem(ctx).type !== 'summary' && guard++ < 80) {
      const item = currentItem(ctx);
      if (item.type === 'flashcard' && item.mode === 'intro') ({ ctx } = step(ctx, { seen: true }));
      else if (item.type === 'copy') ({ ctx } = step(ctx, { typed: lexicon.entries.get(item.wordId).term }));
      else if (item.type === 'flashcard') ({ ctx } = step(ctx, { sort: 'notYet' }));
      else if (item.type === 'drill-offer') ({ ctx } = step(ctx, { drill: 'no' }));
      else ({ ctx } = step(ctx, { dontKnow: true }));
    }
    expect(Object.values(ctx.status.words).every((word) => word.notYetCarry === true)).toBe(true);
  });
});

describe('engine — cap and undo', () => {
  it('undo restores the previous sort', () => {
    let ctx = start();
    for (let i = 0; i < 3; i += 1) { ({ ctx } = step(ctx, { seen: true })); const c = currentItem(ctx); ({ ctx } = step(ctx, { typed: lexicon.entries.get(c.wordId).term })); }
    const before = currentItem(ctx);
    ({ ctx } = step(ctx, { sort: 'claimed' }));
    ({ ctx } = step(ctx, { undo: true }));
    expect(currentItem(ctx)).toMatchObject({ type: 'flashcard', wordId: before.wordId });
    expect(ctx.status.words[before.wordId].state).toBe('introduced');
  });
  it('addActiveTime caps idle gaps at 45 s', () => {
    const d = addActiveTime({ ...emptyDay(D), lastInputAt: 0 }, 10000);
    expect(addActiveTime(d, 10000 + 600000).activeMs).toBe(10000 + 45000);
  });
});

describe('engine — undo actually undoes', () => {
  it('sort → undo → sort the same card differently applies the new pile', () => {
    let ctx = start();
    for (let i = 0; i < 3; i += 1) { ({ ctx } = step(ctx, { seen: true })); const c = currentItem(ctx); ({ ctx } = step(ctx, { typed: lexicon.entries.get(c.wordId).term })); }
    const card = currentItem(ctx);
    ({ ctx } = step(ctx, { sort: 'claimed' }));
    const undoItem = currentItem(ctx);
    ({ ctx } = step(ctx, { undo: true }));
    expect(ctx.dayFile.items[card.id]).toBeUndefined();
    expect(ctx.dayFile.items[undoItem.id]).toBeUndefined();
    const again = currentItem(ctx);
    expect(again).toMatchObject({ id: card.id, wordId: card.wordId });
    const { ctx: after, result } = step(ctx, { sort: 'notYet' });
    expect(result).toEqual({ ok: true });
    expect(after.status.words[card.wordId].state).toBe('notYet');
    expect(after.dayFile.rounds.at(-1).stream.latest[card.wordId]).toBe('notYet');
    expect(after.dayFile.items[card.id].response).toEqual({ sort: 'notYet' });
  });

  it('undo with nothing to undo is rejected', () => {
    let ctx = start();
    for (let i = 0; i < 3; i += 1) { ({ ctx } = step(ctx, { seen: true })); const c = currentItem(ctx); ({ ctx } = step(ctx, { typed: lexicon.entries.get(c.wordId).term })); }
    expect(() => step(ctx, { undo: true })).toThrow(/nothing to undo/);
  });
});

describe('engine — recheck task choice (ruling 2026-09-23: typed is the sign-off)', () => {
  const taskFor = (word, id = 'gawi') => {
    const status = emptyStatusV3();
    status.words[id] = { ...emptyWordV3(), state: 'mastered', dueDay: D, introducedDay: '2026-09-01', ...word };
    return currentItem(start(status)).task;
  };
  const ready = { recognizedCount: 2, matched: true };
  it('recognition rechecks alternate 2.2 and 3.1 per word, at any stage, until the sign-off is due', () => {
    const tasks = [0, 1, 2, 3].map((rechecks) => taskFor({ stage: 3, rechecks }));
    expect(tasks.every((task) => ['2.2', '3.1'].includes(task))).toBe(true);
    expect(tasks[1]).not.toBe(tasks[0]);
    expect(tasks[2]).toBe(tasks[0]);
  });
  it('the first recheck (stage 0) is recognition even when every other prerequisite is met', () => {
    expect(['2.2', '3.1']).toContain(taskFor({ stage: 0, ...ready }));
  });
  it('recognised twice, matched, stage >= 1: typed — 3.3, alternating with 1.4 dictation only when term audio exists', () => {
    expect(new Set([0, 1, 2, 3].map((rechecks) => taskFor({ stage: 1, rechecks, ...ready })))).toEqual(new Set(['3.3', '1.4']));
    expect([0, 1, 2, 3].map((rechecks) => taskFor({ stage: 2, rechecks, ...ready }, 'chaek'))).toEqual(['3.3', '3.3', '3.3', '3.3']);
  });
});

describe('engine — openDay', () => {
  it('records atOpen once and seeds shuffled rechecks', () => {
    const status = emptyStatusV3();
    status.words.gawi = { ...emptyWordV3(), state: 'mastered', stage: 1, dueDay: D, introducedDay: '2026-09-10' };
    const ctx = start(status);
    expect(ctx.status.decksSeen).toEqual(['deck']);
    expect(ctx.dayFile.atOpen).toMatchObject({ dueRechecks: ['gawi'], tricky: [], newAllowance: 4 });
    expect(ctx.dayFile.rounds).toEqual([]);
    const again = openDay({ status: ctx.status, dayFile: ctx.dayFile, day: D, deckId: 'deck', pool, settings: SET, learnerId: 'test-learner', at: at() });
    expect(again.status.decksSeen).toEqual(['deck']);
    expect(again.dayFile.atOpen).toEqual(ctx.dayFile.atOpen);
  });

  it('an untouched first round is re-planned when the day is re-opened with the real pool', () => {
    const status = emptyStatusV3();
    status.words.chaek = { ...emptyWordV3(), state: 'familiar', introducedDay: '2026-09-20' };
    const first = openDay({ status, dayFile: emptyDay(D), day: D, deckId: 'deck', pool: [], settings: SET, learnerId: 'test-learner', at: at() });
    expect(first.dayFile.rounds).toHaveLength(1);
    expect(first.dayFile.rounds[0]).toMatchObject({ kind: 'carry', words: ['chaek'] });
    const second = openDay({ ...first, day: D, deckId: 'deck', pool: ['gawi', 'pul'], settings: SET, learnerId: 'test-learner', at: at() });
    expect(second.dayFile.rounds).toHaveLength(1);
    expect(second.dayFile.rounds[0]).toMatchObject({ id: 'r1', kind: 'new', newWords: ['gawi', 'pul'], words: ['gawi', 'pul', 'chaek'] });
  });

  it('a started round is never re-planned', () => {
    let ctx = start();
    ({ ctx } = step(ctx, { seen: true }));
    const reopened = openDay({ status: ctx.status, dayFile: ctx.dayFile, day: D, deckId: 'deck', pool: ['pul'], settings: SET, learnerId: 'test-learner', at: at() });
    expect(reopened.dayFile.rounds).toEqual(ctx.dayFile.rounds);
  });
});

function introAll(ctx) {
  for (let i = 0; i < 3; i += 1) {
    ({ ctx } = step(ctx, { seen: true }));
    const c = currentItem(ctx);
    ({ ctx } = step(ctx, { typed: lexicon.entries.get(c.wordId).term }));
  }
  return ctx;
}
function toFirstQuizItem(ctx) {
  ctx = introAll(ctx);
  ({ ctx } = step(ctx, { quizNow: true }));
  return ctx;
}

describe('engine — Quiz me before sorting', () => {
  it('quizNow straight after the introductions quizzes every round word', () => {
    const ctx = toFirstQuizItem(start());
    const round = ctx.dayFile.rounds.at(-1);
    expect(round.phase).toBe('quiz');
    expect(new Set(round.quiz.queue.map((t) => t.wordId))).toEqual(new Set(pool));
    expect(round.quiz.queue).toHaveLength(pool.length * 2);
  });

  it('quizNow still excludes a word that failed verify today', () => {
    let ctx = introAll(start());
    ctx = { ...ctx, status: { ...ctx.status, words: { ...ctx.status.words, pul: { ...ctx.status.words.pul, verifyFailedDay: D } } } };
    ({ ctx } = step(ctx, { quizNow: true }));
    const words = new Set(ctx.dayFile.rounds.at(-1).quiz.queue.map((t) => t.wordId));
    expect(words.has('pul')).toBe(false);
    expect(words.size).toBe(2);
  });
});

describe('engine — responses must fit the item', () => {
  const tryOn = (ctx, response, verdict = null) => () => respond(ctx, currentItem(ctx).id, response, { at: at(), verdict });

  it('intro flashcard requires seen:true', () => {
    const ctx = start();
    expect(tryOn(ctx, {})).toThrow('response does not fit this item');
    expect(tryOn(ctx, { seen: false })).toThrow('response does not fit this item');
    expect(tryOn(ctx, { sort: 'claimed' })).toThrow('response does not fit this item');
    expect(tryOn(ctx, { undo: true })).toThrow('nothing to undo');
  });

  it('copy requires a string typed', () => {
    let ctx = start();
    ({ ctx } = step(ctx, { seen: true }));
    expect(tryOn(ctx, { typed: 5 })).toThrow('response does not fit this item');
    expect(tryOn(ctx, { seen: true })).toThrow('response does not fit this item');
  });

  it('stream flashcard accepts only a valid sort, undo or quizNow', () => {
    const ctx = introAll(start());
    expect(tryOn(ctx, { sort: 'maybe' })).toThrow('response does not fit this item');
    expect(tryOn(ctx, { seen: true })).toThrow('response does not fit this item');
    expect(tryOn(ctx, { sort: 'claimed', quizNow: true })).toThrow('response does not fit this item');
    expect(tryOn(ctx, { choice: 'Glue' })).toThrow('response does not fit this item');
    expect(tryOn(ctx, { sort: 'familiar' })).not.toThrow();
  });

  it('typed accepts only a string typed; undo on a graded item is nothing to undo', () => {
    const status = emptyStatusV3();
    status.words.chaek = { ...emptyWordV3(), state: 'mastered', stage: 1, dueDay: D, introducedDay: '2026-09-01', recognizedCount: 2, matched: true };
    const ctx = start(status);
    expect(currentItem(ctx)).toMatchObject({ type: 'typed', source: 'recheck' });
    expect(tryOn(ctx, { choice: 'Glue' }, PASS)).toThrow('response does not fit this item');
    expect(tryOn(ctx, { dontKnow: true }, PASS)).toThrow('response does not fit this item');
    expect(tryOn(ctx, {}, PASS)).toThrow('response does not fit this item');
    expect(tryOn(ctx, { undo: true }, PASS)).toThrow('nothing to undo');
    expect(tryOn(ctx, { typed: 'x' }, PASS)).not.toThrow();
  });

  it('choice accepts only choice or dontKnow', () => {
    const ctx = toFirstQuizItem(start());
    expect(currentItem(ctx).type).toBe('choice');
    expect(tryOn(ctx, { typed: 'x' })).toThrow('response does not fit this item');
    expect(tryOn(ctx, { sort: 'claimed' })).toThrow('response does not fit this item');
    expect(tryOn(ctx, { undo: true })).toThrow('nothing to undo');
    expect(tryOn(ctx, { dontKnow: true })).not.toThrow();
  });

  it('respond requires at', () => {
    const ctx = start();
    const { id } = currentItem(ctx);
    expect(() => respond(ctx, id, { seen: true }, {})).toThrow('at is required');
    expect(() => respond(ctx, id, { seen: true }, { at: '' })).toThrow('at is required');
    expect(() => respond(ctx, id, { seen: true })).toThrow('at is required');
  });
});

describe('engine — cap-done', () => {
  const CAP = SET.session.capMinutes * 60000;
  const dueStatus = () => {
    const status = emptyStatusV3();
    status.words.gawi = { ...emptyWordV3(), state: 'mastered', stage: 1, dueDay: D, introducedDay: '2026-09-10' };
    return status;
  };
  it('the cap with no round in progress is done even with a recheck pending', () => {
    expect(start(dueStatus()).dayFile.doneAt).toBeNull();
    const openedAt = at();
    const capped = openDay({ status: dueStatus(), dayFile: { ...emptyDay(D), activeMs: CAP }, day: D, deckId: 'deck', pool, settings: SET, learnerId: 'test-learner', at: openedAt });
    expect(currentItem({ ...capped, day: D, lexicon, media, pool, settings: SET, learnerId: 'test-learner' })).toMatchObject({ id: 'rc:gawi', source: 'recheck' });
    expect(capped.dayFile.doneAt).toBe(openedAt);
  });
  it('the cap does not end a round in progress', () => {
    let ctx = start();
    ctx = { ...ctx, dayFile: { ...ctx.dayFile, activeMs: CAP } };
    ({ ctx } = step(ctx, { seen: true }));
    expect(ctx.dayFile.doneAt).toBeNull();
  });
});

describe('engine — a day with nothing to do', () => {
  it('is credited at open when every word is mastered and none is due', () => {
    const status = emptyStatusV3();
    for (const id of pool) status.words[id] = { ...emptyWordV3(), state: 'mastered', stage: 2, dueDay: '2026-10-01', introducedDay: '2026-09-01' };
    const openedAt = at();
    const opened = openDay({ status, dayFile: emptyDay(D), day: D, deckId: 'deck', pool, settings: SET, learnerId: 'test-learner', at: openedAt });
    expect(opened.dayFile.rounds).toEqual([]);
    expect(opened.dayFile.doneAt).toBe(openedAt);
    const again = openDay({ ...opened, day: D, deckId: 'deck', pool, settings: SET, learnerId: 'test-learner', at: at() });
    expect(again.dayFile.doneAt).toBe(openedAt);
  });
  it('requires at', () => {
    expect(() => openDay({ status: emptyStatusV3(), dayFile: emptyDay(D), day: D, deckId: 'deck', pool, settings: SET, learnerId: 'test-learner' })).toThrow('at is required');
  });
});

describe('engine — drill', () => {
  const trickyStatus = () => {
    const s = emptyStatusV3();
    s.words.gawi = { ...emptyWordV3(), state: 'familiar', introducedDay: '2026-09-10', tricky: true, trickySince: '2026-09-20', missStreak: 2 };
    return s;
  };
  // Dictation and type-from-cue are in a drill only for a word ready for its
  // typed sign-off (recognised twice, matched) — a tricky one here.
  const readyTrickyStatus = () => {
    const s = emptyStatusV3();
    s.words.gawi = { ...emptyWordV3(), state: 'mastered', stage: 2, dueDay: '2026-12-01', introducedDay: '2026-09-10', recognizedCount: 2, matched: true, tricky: true, trickySince: '2026-09-20' };
    return s;
  };
  const drillAnswer = (it) => (it.step === 'copy' || it.step === 'dictation' || it.step === 'type' ? { typed: lexicon.entries.get(it.wordId).term }
    : it.step === 'tiles' ? { tiles: [...lexicon.entries.get(it.wordId).term] } : { done: true });
  function finishDrills(c) {
    let guard = 0;
    while (currentItem(c).type === 'drill' && guard++ < 40) ({ ctx: c } = step(c, drillAnswer(currentItem(c))));
    return c;
  }

  it('a tricky word is drilled before rounds, skipping mic steps without a mic', () => {
    const ctx0 = start(trickyStatus());
    const item = currentItem(ctx0);
    expect(item).toMatchObject({ type: 'drill', step: 'look', wordId: 'gawi' });
    expect(ctx0.dayFile.drills[0].steps).not.toContain('say-after');
    expect(ctx0.dayFile.capabilities).toEqual({ microphone: false });
    expect(ctx0.dayFile.rounds).toEqual([]);
  });
  it('with a mic the drill keeps the speaking steps; the latest device wins', () => {
    const ctx = start(trickyStatus(), { capabilities: { microphone: true } });
    expect(ctx.dayFile.drills[0].steps).toContain('say-after');
    const again = openDay({ status: ctx.status, dayFile: ctx.dayFile, day: D, deckId: 'deck', pool, settings: SET, learnerId: 'test-learner', at: at(), media, capabilities: {} });
    expect(again.dayFile.capabilities).toEqual({ microphone: false });
  });
  it('drill never changes word state; copy must match to advance', () => {
    let ctx = start(trickyStatus());
    const before = structuredClone(ctx.status.words.gawi);
    ({ ctx } = step(ctx, { done: true }));
    const copyItem = currentItem(ctx);
    const { ctx: stay, result } = step(ctx, { typed: '가이' });
    expect(result.correct).toBe(false);
    expect(currentItem(stay)).toMatchObject({ step: 'copy' });
    expect(stay.dayFile.items[copyItem.id]).toBeUndefined();
    let c = stay;
    let guard = 0;
    while (currentItem(c).type === 'drill' && guard++ < 20) {
      const it = currentItem(c);
      const r = it.step === 'copy' || it.step === 'dictation' || it.step === 'type' ? { typed: '가위' }
        : it.step === 'tiles' ? { tiles: ['가', '위'] } : { done: true };
      ({ ctx: c } = step(c, r));
    }
    expect(c.status.words.gawi).toEqual(before);
    expect(c.dayFile.drills[0].done).toBe(true);
    expect(currentItem(c)).toMatchObject({ type: 'flashcard', mode: 'intro' });
  });
  it('a dictation miss never carries the answer (the term is what is being recalled); a copy miss may', () => {
    let ctx = start(readyTrickyStatus());
    let guard = 0;
    while (currentItem(ctx).step !== 'copy' && guard++ < 20) ({ ctx } = step(ctx, drillAnswer(currentItem(ctx))));
    let r;
    ({ ctx, result: r } = step(ctx, { typed: '가이' }));
    expect(r).toEqual({ correct: false, answer: '가위' });
    guard = 0;
    while (currentItem(ctx).step !== 'dictation' && guard++ < 20) ({ ctx } = step(ctx, drillAnswer(currentItem(ctx))));
    expect(currentItem(ctx).step).toBe('dictation');
    const dictationId = currentItem(ctx).id;
    ({ ctx, result: r } = step(ctx, { typed: '가이' }));
    expect(r).toEqual({ correct: false });
    expect(currentItem(ctx).id).toBe(dictationId);
    ({ ctx, result: r } = step(ctx, { typed: '가위' }));
    expect(r).toMatchObject({ correct: true });
  });
  it('dictation: miss 1 hides the answer, miss 2 reveals it, the 3rd try advances regardless (stored)', () => {
    let ctx = start(readyTrickyStatus());
    let guard = 0;
    while (currentItem(ctx).step !== 'dictation' && guard++ < 20) ({ ctx } = step(ctx, drillAnswer(currentItem(ctx))));
    const dictation = currentItem(ctx);
    let r;
    ({ ctx, result: r } = step(ctx, { typed: '가이' }));
    expect(r).toEqual({ correct: false });
    expect(currentItem(ctx).id).toBe(dictation.id);
    ({ ctx, result: r } = step(ctx, { typed: '가이' }));
    expect(r).toEqual({ correct: false, answer: '가위' });
    expect(currentItem(ctx).id).toBe(dictation.id);
    expect(ctx.dayFile.items[dictation.id]).toBeUndefined();
    ({ ctx, result: r } = step(ctx, { typed: '가이' }));
    expect(r).toEqual({ correct: false, answer: '가위' });
    expect(currentItem(ctx).id).not.toBe(dictation.id);
    expect(ctx.dayFile.items[dictation.id]).toBeDefined();
  });
  it('dictation: a correct answer after a miss advances, and the next step starts with fresh tries', () => {
    let ctx = start(readyTrickyStatus());
    let guard = 0;
    while (currentItem(ctx).step !== 'dictation' && guard++ < 20) ({ ctx } = step(ctx, drillAnswer(currentItem(ctx))));
    const dictation = currentItem(ctx);
    let r;
    ({ ctx } = step(ctx, { typed: '가이' }));
    ({ ctx, result: r } = step(ctx, { typed: '가위' }));
    expect(r).toEqual({ correct: true, answer: '가위' });
    expect(currentItem(ctx).id).not.toBe(dictation.id);
    expect(ctx.dayFile.drills[0].tries).toBe(0);
  });
  it('tiles: wrong stays, the answer is revealed after the 2nd miss, the 3rd try advances regardless', () => {
    let ctx = start(trickyStatus());
    let guard = 0;
    while (currentItem(ctx).step !== 'tiles' && guard++ < 20) ({ ctx } = step(ctx, drillAnswer(currentItem(ctx))));
    const tilesItem = currentItem(ctx);
    expect(tilesItem.tiles).toEqual(expect.arrayContaining(['가', '위']));
    let r;
    ({ ctx, result: r } = step(ctx, { tiles: ['위', '가'] }));
    expect(r).toMatchObject({ correct: false, answer: null });
    ({ ctx, result: r } = step(ctx, { tiles: ['위', '가'] }));
    expect(r).toMatchObject({ correct: false, answer: '가위' });
    expect(currentItem(ctx).id).toBe(tilesItem.id);
    ({ ctx, result: r } = step(ctx, { tiles: ['위'] }));
    expect(r.correct).toBe(false);
    expect(currentItem(ctx).id).not.toBe(tilesItem.id);
  });
  it('a match step carries a board with the drill word', () => {
    const s = trickyStatus();
    s.words.pul = { ...emptyWordV3(), state: 'mastered', stage: 2, dueDay: '2026-10-30', introducedDay: '2026-09-01' };
    let ctx = start(s);
    expect(ctx.dayFile.drills[0].steps).toContain('match');
    let guard = 0;
    while (currentItem(ctx).step !== 'match' && guard++ < 20) ({ ctx } = step(ctx, drillAnswer(currentItem(ctx))));
    expect(currentItem(ctx).board.pairs.map((p) => p.wordId)).toContain('gawi');
  });
  it('no match step when the board would have fewer than 2 pairs', () => {
    expect(start(trickyStatus()).dayFile.drills[0].steps).not.toContain('match');
  });
  it('a tricky word missing from the lexicon is never drilled', () => {
    const s = trickyStatus();
    s.words.ghost = { ...s.words.gawi, trickySince: '2026-09-01' };
    const ctx = start(s);
    expect(ctx.dayFile.drills.map((d) => d.wordId)).toEqual(['gawi']);
    const withLexicon = openDay({ status: s, dayFile: emptyDay(D), day: D, deckId: 'deck', pool, settings: SET, learnerId: 'test-learner', at: at(), media: {}, lexicon });
    expect(withLexicon.dayFile.drills.map((d) => d.wordId)).toEqual(['gawi']);
  });
  it('an open drill whose word has left the lexicon counts as done — no crash', () => {
    const ctx = start(trickyStatus());
    expect(currentItem(ctx)).toMatchObject({ type: 'drill', wordId: 'gawi' });
    const without = new Map(lexicon.entries); without.delete('gawi');
    const gone = { ...ctx, lexicon: { entries: without } };
    const item = currentItem(gone);
    expect(item.type).not.toBe('drill');
    expect(() => respond(gone, item.id, item.type === 'flashcard' ? { seen: true } : {}, { at: at() })).not.toThrow(TypeError);
  });
  it('the tricky drill is skipped when its estimate does not fit', () => {
    const tight = { ...emptyDay(D), activeMs: SET.session.capMinutes * 60000 - 200000 };
    const ctx = start(trickyStatus(), { dayFile: tight });
    expect(ctx.dayFile.drills).toEqual([]);
  });
  it('the goal waits for the tricky drill', () => {
    const s = trickyStatus();
    for (const id of ['pul', 'chaek']) s.words[id] = { ...emptyWordV3(), state: 'mastered', stage: 2, dueDay: '2026-10-30', introducedDay: '2026-09-01' };
    s.words.gawi.state = 'mastered';
    s.words.gawi.dueDay = '2026-10-30';
    let ctx = start(s);
    expect(ctx.dayFile.doneAt).toBeNull();
    ctx = finishDrills(ctx);
    expect(ctx.dayFile.doneAt).toEqual(expect.any(String));
    expect(currentItem(ctx).type).toBe('summary');
  });
  it('rejects responses that do not fit a drill step', () => {
    const ctx = start(trickyStatus());
    expect(() => step(ctx, { typed: '가위' })).toThrow('response does not fit this item');
    expect(() => step(ctx, { done: false })).toThrow('response does not fit this item');
  });

  function toOffer(ctx) {
    let guard = 0;
    while (currentItem(ctx).type !== 'drill-offer' && currentItem(ctx).type !== 'summary' && guard++ < 80) {
      const item = currentItem(ctx);
      if (item.type === 'flashcard' && item.mode === 'intro') ({ ctx } = step(ctx, { seen: true }));
      else if (item.type === 'copy') ({ ctx } = step(ctx, { typed: lexicon.entries.get(item.wordId).term }));
      else if (item.type === 'say') ({ ctx } = step(ctx, { done: true }));
      else if (item.type === 'flashcard') ({ ctx } = step(ctx, { sort: item.wordId === 'pul' ? 'notYet' : 'claimed' }));
      else if (item.type === 'match') ({ ctx } = step(ctx, { done: true }));
      else ({ ctx } = step(ctx, right(item)));
    }
    return ctx;
  }
  it('round end offers one drill for the chronic Not-yet word', () => {
    let ctx = toOffer(start());
    expect(currentItem(ctx)).toMatchObject({ type: 'drill-offer', wordId: 'pul' });
    expect(() => step(ctx, { drill: 'maybe' })).toThrow('response does not fit this item');
    ({ ctx } = step(ctx, { drill: 'no' }));
    expect(currentItem(ctx).type).not.toBe('drill-offer');
    expect(ctx.status.words.pul.notYetCarry).toBe(true);
  });
  it('yes runs the offered drill, then the day goes on', () => {
    let ctx = toOffer(start());
    const offeredSteps = currentItem(ctx).drillStepCount;
    expect(offeredSteps).toBeGreaterThan(0);
    ({ ctx } = step(ctx, { drill: 'yes' }));
    expect(ctx.dayFile.drills[0].steps).toHaveLength(offeredSteps);
    expect(ctx.dayFile.drills).toEqual([expect.objectContaining({ source: 'offer', wordId: 'pul' })]);
    expect(currentItem(ctx)).toMatchObject({ type: 'drill', wordId: 'pul', step: 'look' });
    expect(ctx.dayFile.doneAt).toBeNull();
    ctx = finishDrills(ctx);
    expect(currentItem(ctx).type).toBe('summary');
    expect(ctx.dayFile.doneAt).toEqual(expect.any(String));
  });
  it('no offer when less than the drill estimate remains', () => {
    let ctx = start();
    ctx = { ...ctx, dayFile: { ...ctx.dayFile, activeMs: SET.session.capMinutes * 60000 - 200000 } };
    ctx = toOffer(ctx);
    expect(currentItem(ctx).type).toBe('summary');
  });
  it('with a mic and audio the intro adds say-after after copy', () => {
    let ctx = start(emptyStatusV3(), { capabilities: { microphone: true } });
    ({ ctx } = step(ctx, { seen: true }));
    ({ ctx } = step(ctx, { typed: '가위' }));
    expect(currentItem(ctx)).toEqual({ id: 'r1:i:gawi:say', type: 'say', mode: 'say-after', wordId: 'gawi' });
    ({ ctx } = step(ctx, { done: true }));
    expect(currentItem(ctx)).toMatchObject({ type: 'flashcard', mode: 'intro', wordId: 'pul' });
  });
  it('no say-after for a word without audio', () => {
    let ctx = start(emptyStatusV3(), { capabilities: { microphone: true } });
    for (const id of ['gawi', 'pul']) {
      ({ ctx } = step(ctx, { seen: true }));
      ({ ctx } = step(ctx, { typed: lexicon.entries.get(id).term }));
      ({ ctx } = step(ctx, { done: true }));
    }
    ({ ctx } = step(ctx, { seen: true }));
    ({ ctx } = step(ctx, { typed: '책' }));
    expect(currentItem(ctx)).toMatchObject({ type: 'flashcard', mode: 'stream' });
  });
});

describe('engine — practice', () => {
  function doneCtx({ microphone = false } = {}) {
    const ctx = start();
    return { ...ctx, dayFile: { ...ctx.dayFile, doneAt: 'x', rounds: [], rechecks: { order: [], answered: {} }, summarySeen: true, capabilities: { microphone } } };
  }
  const withWords = (ctx, words) => ({ ...ctx, status: { ...ctx.status, words: { ...ctx.status.words, ...words } } });
  const familiar = { ...emptyWordV3(), state: 'familiar', introducedDay: '2026-09-01' };
  function practise(ctx, opts) {
    const out = startPractice(ctx, opts);
    return { ...ctx, status: out.status, dayFile: out.dayFile };
  }

  // Owner ruling 2026-11-06 (overrules spec §6 "post-goal"): flashcard
  // review is open anytime. A run started before the goal is served ahead of
  // the round, and ending it returns to the round where it was.
  it('menu appears after the goal; practice is open before it too, and ending it returns to the round', () => {
    expect(currentItem(doneCtx())).toMatchObject({ type: 'menu' });
    const early = withWords(start(), { gawi: familiar, pul: familiar });
    const round = currentItem(early);
    expect(practiceMenu(early)).toMatchObject({ type: 'menu' });
    const practising = practise(early, { mode: 'flashcards' });
    expect(currentItem(practising)).toMatchObject({ source: 'practice' });
    const out = respond(practising, currentItem(practising).id, { menu: true }, { at: 'x' });
    expect(currentItem({ ...practising, status: out.status, dayFile: out.dayFile }).id).toBe(round.id);
  });
  // 2026-09-26: a day planned 3 new words, Review misses filled the working
  // set, and the day ended with none met — the summary said nothing about it.
  describe('newWordsHeld — the day planned new words and met none', () => {
    const summaryOf = (dayOver = {}, ctxOver = {}) => {
      const base = doneCtx();
      return currentItem({ ...base, ...ctxOver, dayFile: { ...base.dayFile, summarySeen: false, ...dayOver } });
    };
    it('is true on the summary when new words were planned but none came', () => {
      expect(summaryOf({ atOpen: { ...doneCtx().dayFile.atOpen, newAllowance: 3 } })).toMatchObject({ type: 'summary', newWordsHeld: true });
    });
    it('is false once any round met new words (goal or Learn more)', () => {
      const met = [{ id: 'r1', kind: 'new', extra: true, words: ['gawi', 'pul'], newWords: ['gawi', 'pul'], phase: 'done', stream: { queue: [], latest: {} }, quiz: { queue: [], index: 0, passed: [], failed: [] } }];
      expect(summaryOf({ atOpen: { ...doneCtx().dayFile.atOpen, newAllowance: 3 }, rounds: met }).newWordsHeld).toBe(false);
    });
    it('is false when the day never planned new words', () => {
      expect(summaryOf({ atOpen: { ...doneCtx().dayFile.atOpen, newAllowance: 0 } }).newWordsHeld).toBe(false);
    });
    it('is false when the deck has no new words left', () => {
      const learned = Object.fromEntries(pool.map((id) => [id, { ...emptyWordV3(), state: 'mastered', stage: 2, introducedDay: '2026-09-01', dueDay: '2026-10-30' }]));
      const base = doneCtx();
      expect(summaryOf({ atOpen: { ...base.dayFile.atOpen, newAllowance: 3 } }, { status: { ...base.status, words: learned } }).newWordsHeld).toBe(false);
    });
    it('is false when only one new word is left: no round of one, and the agenda promised none', () => {
      const base = doneCtx();
      const learned = { ...emptyWordV3(), state: 'mastered', stage: 2, introducedDay: '2026-09-01', dueDay: '2026-10-30' };
      const oneLeft = { gawi: learned, pul: learned }; // chaek still new
      expect(summaryOf({ atOpen: { ...base.dayFile.atOpen, newAllowance: 3 } }, { status: { ...base.status, words: oneLeft } }).newWordsHeld).toBe(false);
    });
    it('is false when the allowance itself is below two, however many words are fresh', () => {
      const base = doneCtx();
      expect(newWordsHeld({ ...base, dayFile: { ...base.dayFile, atOpen: { ...base.dayFile.atOpen, newAllowance: 1 } } })).toBe(false);
    });
    it('is exported for the sitting progress', () => {
      const base = doneCtx();
      expect(newWordsHeld({ ...base, dayFile: { ...base.dayFile, atOpen: { ...base.dayFile.atOpen, newAllowance: 3 } } })).toBe(true);
      expect(newWordsHeld({ ...base, dayFile: { ...base.dayFile, atOpen: undefined } })).toBe(false);
    });
  });

  it('the summary shows once, then the menu', () => {
    let ctx = { ...doneCtx(), dayFile: { ...doneCtx().dayFile, summarySeen: false } };
    expect(currentItem(ctx)).toMatchObject({ id: 'summary', type: 'summary' });
    ({ ctx } = step(ctx, { done: true }));
    expect(ctx.dayFile.summarySeen).toBe(true);
    expect(currentItem(ctx)).toMatchObject({ id: 'menu', type: 'menu' });
  });
  it('the menu offers only modes whose default run is not empty', () => {
    // Say is offered without term audio: say-from-cue (Without help) needs none.
    const noAudio = withWords(doneCtx({ microphone: true }), { chaek: familiar });
    expect(currentItem(noAudio).modes).toEqual(['flashcards', 'say', 'write', 'drill', 'quiz']);
    expect(currentItem(noAudio).sayHelp).toEqual([false]);
    const all = withWords(doneCtx({ microphone: true }), { gawi: familiar, pul: familiar, chaek: familiar, mul: familiar });
    expect(currentItem(all).modes).toEqual(['flashcards', 'match', 'say', 'write', 'listen', 'drill', 'quiz']);
    expect(currentItem(all).sayHelp).toEqual([true, false]);
    const noMic = withWords(doneCtx(), { gawi: familiar });
    expect(currentItem(noMic).modes).toEqual(['flashcards', 'write', 'listen', 'drill', 'quiz']);
    expect(currentItem(noMic).sayHelp).toEqual([]);
    const nothingToQuiz = withWords(doneCtx(), { gawi: { ...emptyWordV3(), state: 'mastered', stage: 1, introducedDay: '2026-09-01' } });
    expect(currentItem(nothingToQuiz).modes).not.toContain('quiz');
  });
  it('startPractice refuses an empty run, an unknown filter and an unknown front side', () => {
    const ctx = withWords(doneCtx(), { gawi: familiar });
    expect(() => startPractice(ctx, { mode: 'match' })).toThrow('nothing to practise');
    expect(() => startPractice(ctx, { mode: 'say' })).toThrow('nothing to practise');
    expect(() => startPractice(ctx, { mode: 'flashcards', filter: 'everything' })).toThrow(/unknown practice filter/);
    expect(() => startPractice(ctx, { mode: 'flashcards', frontSide: 'back' })).toThrow(/unknown flashcard front side/);
    expect(startPractice(ctx, { mode: 'flashcards', frontSide: 'gloss' }).dayFile.practice.queue[0].front).toBe('gloss');
  });
  it('an unknown practice task kind is an invariant failure', () => {
    const ctx = practise(withWords(doneCtx(), { gawi: familiar }), { mode: 'flashcards' });
    ctx.dayFile.practice.queue[0].kind = 'juggle';
    expect(() => currentItem(ctx)).toThrow(/unknown practice task kind/);
  });
  it('the menu takes no responses; practice starts via startPractice', () => {
    expect(() => step(doneCtx(), { done: true })).toThrow('response does not fit this item');
    expect(() => startPractice(doneCtx(), { mode: 'nap' })).toThrow(/unknown practice mode/);
  });
  it('practice flashcards can lower a mastered word but not raise past claimed', () => {
    let ctx = doneCtx();
    ctx.status.words.gawi = { ...emptyWordV3(), state: 'mastered', stage: 2, introducedDay: '2026-09-01' };
    ctx.status.words.pul = { ...emptyWordV3(), state: 'familiar', introducedDay: '2026-09-01' };
    ({ status: ctx.status, dayFile: ctx.dayFile } = startPractice(ctx, { mode: 'flashcards', filter: 'introduced' }));
    for (let i = 0; i < 2; i += 1) {
      const it = currentItem(ctx);
      expect(it).toMatchObject({ type: 'flashcard', mode: 'practice', source: 'practice', front: 'term' });
      ({ ctx } = step(ctx, { sort: it.wordId === 'gawi' ? 'familiar' : 'claimed' }));
    }
    expect(ctx.status.words.gawi.state).toBe('familiar');
    expect(ctx.status.words.pul.state).toBe('claimed');
    expect(currentItem(ctx).type).toBe('menu');
    expect(ctx.dayFile.rounds).toEqual([]);
  });
  it('a Got it sort leaves a mastered word mastered; next skips', () => {
    let ctx = withWords(doneCtx(), { gawi: { ...emptyWordV3(), state: 'mastered', stage: 2, introducedDay: '2026-09-01' }, pul: familiar });
    ctx = practise(ctx, { mode: 'flashcards' });
    for (let i = 0; i < 2; i += 1) {
      const it = currentItem(ctx);
      ({ ctx } = step(ctx, it.wordId === 'gawi' ? { sort: 'claimed' } : { next: true }));
    }
    expect(ctx.status.words.gawi).toMatchObject({ state: 'mastered', stage: 2 });
    expect(ctx.status.words.pul.state).toBe('familiar');
  });
  it('practice quiz grades like verify', () => {
    let ctx = doneCtx();
    ctx.status.words.pul = { ...emptyWordV3(), state: 'familiar', introducedDay: '2026-09-01' };
    ({ status: ctx.status, dayFile: ctx.dayFile } = startPractice(ctx, { mode: 'quiz', filter: 'introduced' }));
    expect(currentItem(ctx)).toMatchObject({ type: 'choice', task: '3.1', source: 'practice', graded: true });
    ({ ctx } = step(ctx, { choice: '풀' }));
    ({ ctx } = step(ctx, { choice: 'Glue' }));
    expect(ctx.status.words.pul).toMatchObject({ state: 'mastered', stage: 0 });
    expect(ctx.dayFile.practice).toMatchObject({ passed: ['pul'], failed: [] });
  });
  it('practice quiz stops a word at its first miss', () => {
    let ctx = practise(withWords(doneCtx(), { pul: familiar }), { mode: 'quiz' });
    ({ ctx } = step(ctx, { dontKnow: true }));
    expect(ctx.status.words.pul).toMatchObject({ state: 'familiar', verifyFailedDay: D });
    expect(currentItem(ctx).type).toBe('menu');
  });
  it('write without help: typed practice needs a verdict and never grades', () => {
    const ready = { ...familiar, state: 'mastered', stage: 1, dueDay: '2026-12-01', recognizedCount: 2, matched: true };
    let ctx = practise(withWords(doneCtx(), { pul: ready }), { mode: 'write', help: false });
    const before = structuredClone(ctx.status.words.pul);
    expect(currentItem(ctx)).toMatchObject({ id: 'p1:0', type: 'typed', task: '3.3', source: 'practice', graded: false, wordId: 'pul' });
    expect(() => step(ctx, { typed: '풀' })).toThrow(/judge verdict/);
    let result;
    ({ ctx, result } = step(ctx, { typed: 'zz' }, { score: 2, judge: 'distance', pass: false }));
    expect(result).toMatchObject({ correct: false, answer: '풀' });
    expect(ctx.status.words.pul).toEqual(before);
    expect(currentItem(ctx).type).toBe('menu');
  });
  it('write with help: copy must match to advance', () => {
    let ctx = practise(withWords(doneCtx(), { pul: familiar }), { mode: 'write' });
    expect(currentItem(ctx)).toMatchObject({ type: 'copy', source: 'practice', wordId: 'pul' });
    ({ ctx } = step(ctx, { typed: '불' }));
    expect(currentItem(ctx).type).toBe('copy');
    ({ ctx } = step(ctx, { typed: '풀' }));
    expect(currentItem(ctx).type).toBe('menu');
  });
  it('match, listen and say items take done', () => {
    let ctx = practise(withWords(doneCtx({ microphone: true }), { gawi: familiar, pul: familiar, chaek: familiar, mul: familiar }), { mode: 'match' });
    expect(currentItem(ctx)).toMatchObject({ type: 'match', source: 'practice' });
    expect(currentItem(ctx).board.pairs).toHaveLength(4);
    ({ ctx } = step(ctx, { done: true }));
    expect(currentItem(ctx).type).toBe('menu');
    ctx = practise(withWords(ctx, { chaek: emptyWordV3(), mul: emptyWordV3() }), { mode: 'listen' });
    expect(currentItem(ctx)).toMatchObject({ id: 'p2:0', type: 'listen' });
    expect([...currentItem(ctx).wordIds].sort()).toEqual(['gawi', 'pul']);
    ({ ctx } = step(ctx, { done: true }));
    ctx = practise(ctx, { mode: 'say', help: false });
    expect(currentItem(ctx)).toMatchObject({ type: 'say', mode: 'say-from-cue', cue: expect.any(Object) });
    ({ ctx } = step(ctx, { done: true }));
    ({ ctx } = step(ctx, { done: true }));
    expect(currentItem(ctx).type).toBe('menu');
  });
  it('a practice drill walks the steps with p<run>:<index>:<step> ids', () => {
    let ctx = practise(withWords(doneCtx(), { pul: familiar }), { mode: 'drill', filter: 'chosen', chosen: ['pul'] });
    expect(currentItem(ctx)).toMatchObject({ id: 'p1:0:0', type: 'drill', step: 'look', source: 'practice', wordId: 'pul' });
    let guard = 0;
    while (currentItem(ctx).type === 'drill' && guard++ < 20) {
      const it = currentItem(ctx);
      ({ ctx } = step(ctx, TYPING_OR_TILES(it)));
    }
    expect(currentItem(ctx).type).toBe('menu');
    expect(ctx.status.words.pul).toEqual(familiar);
  });
  it('menu:true on any practice item ends the run', () => {
    let ctx = practise(withWords(doneCtx(), { gawi: familiar, pul: familiar }), { mode: 'flashcards' });
    ({ ctx } = step(ctx, { menu: true }));
    expect(currentItem(ctx).type).toBe('menu');
    expect(ctx.dayFile.practiceRuns).toBe(1);
  });
});

function TYPING_OR_TILES(it) {
  const term = lexicon.entries.get(it.wordId).term;
  if (['copy', 'dictation', 'type'].includes(it.step)) return { typed: term };
  if (it.step === 'tiles') return { tiles: [...term] };
  return { done: true };
}

describe('engine — transitions and graded records (plan 4, spec §8 events)', () => {
  function stepOut(ctx, response, verdict = null) {
    const item = currentItem(ctx);
    const out = respond(ctx, item.id, response, { at: at(), verdict });
    return { ctx: { ...ctx, status: out.status, dayFile: out.dayFile }, item, out };
  }
  function toStream(ctx) {
    let guard = 0;
    while (guard++ < 40) {
      const item = currentItem(ctx);
      if (item.type === 'flashcard' && item.mode === 'intro') ({ ctx } = stepOut(ctx, { seen: true }));
      else if (item.type === 'copy') ({ ctx } = stepOut(ctx, { typed: lexicon.entries.get(item.wordId).term }));
      else break;
    }
    return ctx;
  }

  it('wordTransitions diffs state and stage only', () => {
    const before = { a: { ...emptyWordV3(), state: 'introduced' }, b: { ...emptyWordV3(), state: 'familiar', missStreak: 0 } };
    const after = { a: { ...emptyWordV3(), state: 'notYet' }, b: { ...emptyWordV3(), state: 'familiar', missStreak: 1 }, c: { ...emptyWordV3(), state: 'introduced' } };
    expect(wordTransitions(before, after, 'sort')).toEqual([
      { wordId: 'a', from: { state: 'introduced', stage: null }, to: { state: 'notYet', stage: null }, source: 'sort' },
      { wordId: 'c', from: { state: 'new', stage: null }, to: { state: 'introduced', stage: null }, source: 'sort' },
    ]);
  });

  it('an intro flashcard is new → introduced (source intro); a copy transitions nothing and grades nothing', () => {
    let ctx = start();
    const intro = stepOut(ctx, { seen: true });
    expect(intro.out.transitions).toEqual([{ wordId: 'gawi', from: { state: 'new', stage: null }, to: { state: 'introduced', stage: null }, source: 'intro' }]);
    expect(intro.out.graded).toBeNull();
    const copy = stepOut(intro.ctx, { typed: '가위' });
    expect(copy.out.transitions).toEqual([]);
    expect(copy.out.graded).toBeNull();
  });

  it('a sort yields introduced → notYet (source sort); an undo reverses it', () => {
    let ctx = toStream(start());
    const { wordId } = currentItem(ctx);
    const sorted = stepOut(ctx, { sort: 'notYet' });
    expect(sorted.out.transitions).toEqual([{ wordId, from: { state: 'introduced', stage: null }, to: { state: 'notYet', stage: null }, source: 'sort' }]);
    expect(sorted.out.graded).toBeNull();
    const undone = stepOut(sorted.ctx, { undo: true });
    expect(undone.out.transitions).toEqual([{ wordId, from: { state: 'notYet', stage: null }, to: { state: 'introduced', stage: null }, source: 'sort' }]);
  });

  it('a plain sort (wordId, no task) still keeps its wordId in the day file — the trace day-file fallback needs it to show words for flashcards', () => {
    let ctx = toStream(start());
    const item = currentItem(ctx);
    const sorted = stepOut(ctx, { sort: 'notYet' });
    expect(sorted.ctx.dayFile.items[item.id]).toMatchObject({ wordId: item.wordId });
    expect(sorted.ctx.dayFile.items[item.id].task).toBeUndefined();
  });

  it('a verify pass yields claimed → mastered and a graded record per task', () => {
    let ctx = toStream(start());
    let guard = 0;
    while (currentItem(ctx).type === 'flashcard' && guard++ < 30) ({ ctx } = stepOut(ctx, { sort: 'claimed' }));
    const pick = currentItem(ctx);
    expect(pick).toMatchObject({ type: 'choice', task: '3.1', source: 'verify' });
    const first = stepOut(ctx, right(pick));
    expect(first.out.graded).toEqual({ wordId: pick.wordId, task: '3.1', source: 'verify', correct: true });
    expect(first.out.transitions).toEqual([]); // the word passes on its last task
    ctx = first.ctx;
    while (currentItem(ctx).task === '3.1') ({ ctx } = stepOut(ctx, right(currentItem(ctx))));
    const choice = currentItem(ctx);
    expect(choice).toMatchObject({ type: 'choice', task: '2.2', wordId: pick.wordId });
    const last = stepOut(ctx, { choice: lexicon.entries.get(choice.wordId).gloss });
    expect(last.out.graded).toEqual({ wordId: choice.wordId, task: '2.2', source: 'verify', correct: true });
    expect(last.out.transitions).toEqual([{ wordId: choice.wordId, from: { state: 'claimed', stage: null }, to: { state: 'mastered', stage: 0 }, source: 'verify' }]);
  });

  it('a spelling near miss on a typed recheck is not credit and leaves the word as it was (owner 2026-11-20)', () => {
    const status = emptyStatusV3();
    status.words.chaek = { ...emptyWordV3(), state: 'mastered', stage: 1, dueDay: D, introducedDay: '2026-09-01', recognizedCount: 2, matched: true };
    const ctx = start(status);
    const item = currentItem(ctx);
    expect(item).toMatchObject({ type: 'typed', source: 'recheck' });
    const before = structuredClone(ctx.status.words.chaek);
    const { out } = stepOut(ctx, { typed: '착' }, { score: 6, judge: 'spelling', reason: null, pass: false, near: true });
    expect(out.result).toMatchObject({ correct: false, near: true });
    expect(out.status.words.chaek).toEqual(before);
    expect(out.transitions).toEqual([]);
    expect(out.dayFile.rechecks.answered.chaek).toMatchObject({ correct: false, near: true });
  });

  it('a recheck miss is graded (source recheck) and transitions mastered → familiar', () => {
    const status = emptyStatusV3();
    status.words.gawi = { ...emptyWordV3(), state: 'mastered', stage: 1, dueDay: D, introducedDay: '2026-09-10' };
    const ctx = start(status);
    const item = currentItem(ctx);
    expect(item.type).toBe('choice');
    const { out } = stepOut(ctx, { dontKnow: true });
    expect(out.graded).toMatchObject({ wordId: 'gawi', task: item.task, source: 'recheck', correct: false });
    expect(out.transitions).toEqual([{ wordId: 'gawi', from: { state: 'mastered', stage: 1 }, to: { state: 'familiar', stage: null }, source: 'recheck' }]);
  });

  it('practice: a Quiz me answer is graded (source practice); a practice sort transitions but is not graded; a replay reports nothing', () => {
    const base = start();
    const done = { ...base, dayFile: { ...base.dayFile, doneAt: 'x', rounds: [], rechecks: { order: [], answered: {} }, summarySeen: true } };
    done.status.words.pul = { ...emptyWordV3(), state: 'familiar', introducedDay: '2026-09-01' };
    let ctx = { ...done, ...startPractice(done, { mode: 'quiz' }) };
    const q = stepOut(ctx, { choice: '풀' });
    expect(q.out.graded).toEqual({ wordId: 'pul', task: '3.1', source: 'practice', correct: true });
    const q2 = stepOut(q.ctx, { choice: 'Glue' });
    expect(q2.out.transitions).toEqual([{ wordId: 'pul', from: { state: 'familiar', stage: null }, to: { state: 'mastered', stage: 0 }, source: 'practice' }]);
    const replay = respond(q2.ctx, q2.item.id, { choice: 'Glue' }, { at: at() });
    expect(replay.transitions).toEqual([]);
    expect(replay.graded).toBeNull();

    ctx = { ...q2.ctx, ...startPractice(q2.ctx, { mode: 'flashcards' }) };
    const sorted = stepOut(ctx, { sort: 'notYet' });
    expect(sorted.out.graded).toBeNull();
    expect(sorted.out.transitions).toEqual([{ wordId: 'pul', from: { state: 'mastered', stage: 0 }, to: { state: 'notYet', stage: null }, source: 'practice' }]);
  });

  it('write without help (type-practice) is never a graded record', () => {
    const base = start();
    const done = { ...base, dayFile: { ...base.dayFile, doneAt: 'x', rounds: [], rechecks: { order: [], answered: {} }, summarySeen: true } };
    done.status.words.pul = { ...emptyWordV3(), state: 'mastered', stage: 1, dueDay: '2026-12-01', introducedDay: '2026-09-01', recognizedCount: 2, matched: true };
    const ctx = { ...done, ...startPractice(done, { mode: 'write', help: false }) };
    const { out } = stepOut(ctx, { typed: '풀' }, PASS);
    expect(out.graded).toBeNull();
    expect(out.transitions).toEqual([]);
  });
});

describe('engine — graded item records (plan 4, grown-up controls)', () => {
  it('a typed answer\'s record keeps its word, task, source and the judge reason', () => {
    const status = emptyStatusV3();
    status.words.chaek = { ...emptyWordV3(), state: 'mastered', stage: 2, dueDay: D, introducedDay: '2026-09-10', recognizedCount: 2, matched: true };
    const ctx = start(status);
    const item = currentItem(ctx);
    expect(item).toMatchObject({ type: 'typed', task: '3.3', wordId: 'chaek' });
    const out = respond(ctx, item.id, { typed: '착' }, { at: at(), verdict: { score: 5, judge: 'model', reason: 'close', pass: false } });
    expect(out.dayFile.items[item.id]).toMatchObject({
      response: { typed: '착' }, wordId: 'chaek', task: '3.3', source: 'recheck', reason: 'close', result: { correct: false, score: 5, judge: 'model' },
    });
  });
});

describe('engine — copy steps compare under the target script', () => {
  it('a Latin copy is case-insensitive ("cat" copies "Cat")', () => {
    const latin = { targetScript: 'latin', entries: new Map([E('cat', 'Cat', 'a small pet'), E('dog', 'Dog', 'a loyal pet'), E('owl', 'Owl', 'a night bird')]) };
    const opened = openDay({ status: emptyStatusV3(), dayFile: emptyDay(D), day: D, deckId: 'deck', pool: ['cat', 'dog', 'owl'], settings: SET, learnerId: 'test-learner', at: at(), media: {} });
    let ctx = { ...opened, day: D, lexicon: latin, media: {}, pool: ['cat', 'dog', 'owl'], settings: SET, learnerId: 'test-learner' };
    ({ ctx } = step(ctx, { seen: true }));
    expect(currentItem(ctx)).toMatchObject({ type: 'copy', wordId: 'cat' });
    const { result } = step(ctx, { typed: 'cat' });
    expect(result).toMatchObject({ correct: true });
  });
});

describe('course review', () => {
  it('studies mastered cards before the daily goal, records fresh checks, and preserves review stages on success', () => {
    const status = emptyStatusV3();
    status.words.gawi = { ...emptyWordV3(), state: 'mastered', stage: 3, recognizedCount: 4, matched: true, dueDay: '2026-10-01' };
    let ctx = start(status);
    const original = structuredClone(ctx.status.words.gawi);
    expect(ctx.dayFile.doneAt).toBeNull();
    const run = courseEngine.startCourseReview(ctx, { unitId: 'course.01', chosen: ['gawi'], after: '2026-09-22T00:00:00Z' });
    ctx = { ...ctx, ...run };
    expect(currentItem(ctx)).toMatchObject({ type: 'flashcard', source: 'course-review', wordId: 'gawi' });
    ({ ctx } = step(ctx, { next: true }));
    expect(currentItem(ctx)).toMatchObject({ task: '3.1', source: 'course-review' });
    ({ ctx } = step(ctx, right(currentItem(ctx))));
    ({ ctx } = step(ctx, right(currentItem(ctx))));
    expect(ctx.status.words.gawi).toEqual(original);
    expect(Object.values(ctx.dayFile.items).filter((i) => i.courseUnitId === 'course.01' && i.result.correct === true)).toHaveLength(2);
    expect(currentItem(ctx).source).not.toBe('course-review');
    expect(ctx.dayFile.doneAt).toBeNull();
  });
  it('a recognition miss ends that card check and applies the normal miss rule', () => {
    const status = emptyStatusV3();
    status.words.gawi = { ...emptyWordV3(), state: 'mastered', stage: 3, recognizedCount: 4, matched: true };
    let ctx = start(status);
    ctx = { ...ctx, ...courseEngine.startCourseReview(ctx, { unitId: 'course.01', chosen: ['gawi'], after: '2026-09-22T00:00:00Z' }) };
    ({ ctx } = step(ctx, { next: true }));
    ({ ctx } = step(ctx, { dontKnow: true }));
    expect(ctx.status.words.gawi.state).toBe('familiar');
    expect(currentItem(ctx).source).not.toBe('course-review');
    expect(() => courseEngine.startCourseReview(ctx, { unitId: 'course.01', chosen: ['ghost'] })).toThrow();
  });
});

// ── Dictation (spec 2026-11-06 Revision 1): its own run, its own steps, never the goal or the clock.
import { startDictation as startDictationRun } from "./engine.mjs";
import { dictationState } from "./dictation.mjs";

describe('engine — dictation run', () => {
  const SID = 'korean-vocab.live.1';
  const LIST = { week: '2026-11-09', words: ['gawi', 'pul'] };
  const stateOf = (progress = null) => dictationState(LIST, progress, { hasAudio: () => true, inLexicon: (id) => lexicon.entries.has(id) });
  function dictating(progress = null) {
    const base = { ...start(), sittingId: SID, dictation: stateOf(progress) };
    return { ...base, ...startDictationRun(base, { sittingId: SID }) };
  }
  // One answer; the returned state stands in for the service's re-read of the progress file.
  function answer(ctx, response) {
    const item = currentItem(ctx);
    const out = respond(ctx, item.id, response, { at: at() });
    return { ctx: { ...ctx, status: out.status, dayFile: out.dayFile, dictation: out.dictation?.state ?? ctx.dictation }, item, out };
  }
  const blindOf = (id, blindPasses = 0) => ({ week: LIST.week, words: { gawi: { step: 'match', blindPasses: 0 }, pul: { step: 'match', blindPasses: 0 }, [id]: { step: 'blind', blindPasses } } });

  it('starts before the daily goal, serves D.1 first, and leaves the goal and the clock alone', () => {
    const plain = start();
    expect(plain.dayFile.doneAt).toBeNull();
    const ctx = dictating();
    expect(ctx.dayFile.doneAt).toBeNull();
    expect(ctx.dayFile.activeMs).toBe(plain.dayFile.activeMs);
    expect(ctx.dayFile.lastInputAt).toBe(plain.dayFile.lastInputAt);
    const item = currentItem(ctx);
    expect(item).toMatchObject({ type: 'choice', task: 'D.1', source: 'dictation', wordId: 'gawi', dictationStep: 'match' });
    expect(item.choices).toContain('가위');
    expect(item.choices).toEqual(expect.arrayContaining(['x1', 'x2', 'x3']));
  });

  it('Stop for now: { stop: true } ends the run, records no attempt, and the sitting goes back to the ladder', () => {
    let ctx = dictating();
    let step;
    ({ ctx, out: step } = answer(ctx, { stop: true }));
    expect(step.result).toEqual({ stopped: true });
    expect(step.dictation ?? null).toBeNull();
    expect(ctx.dayFile.dictation).toMatchObject({ ended: 'stopped' });
    expect(ctx.dayFile.dictation.endedAt).toBeTruthy();
    expect(Object.values(ctx.dayFile.items ?? {}).some((row) => row.source === 'dictation')).toBe(false);
    expect(currentItem(ctx).source).not.toBe('dictation');
    expect(currentItem(ctx).type).not.toBe('dictation-ready');
  });

  it('is bound to its own sitting: another sitting of the day sees the regular ladder', () => {
    const ctx = dictating();
    expect(currentItem({ ...ctx, sittingId: 'korean-vocab.live.2' }).source).not.toBe('dictation');
    expect(currentItem({ ...ctx, dictation: undefined }).source).not.toBe('dictation');
  });

  it('match pass -> copy -> blind; a blind miss goes back to copy and never names the answer', () => {
    let ctx = dictating();
    let step;
    ({ ctx, out: step } = answer(ctx, { choice: '가위' }));
    expect(step.result).toMatchObject({ correct: true });
    expect(step.dictation).toMatchObject({ wordId: 'gawi', step: 'match', pass: true, word: { step: 'copy', blindPasses: 0 } });
    // A pass moves on: pul is served next; miss it in match — it stays in match, and pul comes straight back (audit #3).
    ({ ctx, out: step } = answer(ctx, { choice: 'x1' }));
    expect(step.dictation).toMatchObject({ wordId: 'pul', pass: false, word: { step: 'match' } });
    expect(currentItem(ctx)).toMatchObject({ wordId: 'pul', dictationStep: 'match' });
    ({ ctx } = answer(ctx, { choice: '풀' }));
    const copy = currentItem(ctx);
    expect(copy).toMatchObject({ type: 'drill', step: 'copy', source: 'dictation', wordId: 'gawi', dictationStep: 'copy' });
    ({ ctx, out: step } = answer(ctx, { typed: '가위' }));
    expect(step.dictation.word.step).toBe('blind');
    ({ ctx } = answer(ctx, { typed: '풀' }));
    const blind = currentItem(ctx);
    expect(blind).toMatchObject({ type: 'drill', step: 'dictation', source: 'dictation', wordId: 'gawi', dictationStep: 'blind' });
    expect(JSON.stringify(blind)).not.toContain('가위');
    ({ ctx, out: step } = answer(ctx, { typed: '가이' }));
    expect(step.result.correct).toBe(false);
    expect(JSON.stringify(step.result)).not.toContain('가위');
    expect(step.dictation.word).toMatchObject({ step: 'copy', blindPasses: 0 });
  });

  it('a mixed-script typed answer is a miss, never a crash', () => {
    let ctx = dictating(blindOf('gawi'));
    const { out } = answer(ctx, { typed: '가wi' });
    expect(out.result.correct).toBe(false);
    expect(out.dictation.word.step).toBe('copy');
  });

  it("Don't know steps back one, in copy and in blind", () => {
    const ctx = dictating({ week: LIST.week, words: { gawi: { step: 'copy', blindPasses: 0 }, pul: { step: 'blind', blindPasses: 1 } } });
    const first = answer(ctx, { dontKnow: true });
    expect(first.out.dictation).toMatchObject({ wordId: 'gawi', dontKnow: true, word: { step: 'match' } });
    // A Don't-know is a miss: gawi comes back at match; a pass there moves on to pul (audit #3).
    const again = answer(first.ctx, { choice: '가위' });
    expect(again.out.dictation).toMatchObject({ wordId: 'gawi', pass: true });
    const second = answer(again.ctx, { typed: '' });
    expect(second.out.dictation).toMatchObject({ wordId: 'pul', dontKnow: true, word: { step: 'copy', blindPasses: 1 } });
  });

  it('two blind passes per word end the run; the regular ladder comes back', () => {
    let ctx = dictating({ week: LIST.week, words: { gawi: { step: 'blind', blindPasses: 1 }, pul: { step: 'blind', blindPasses: 1 } } });
    let step;
    ({ ctx, out: step } = answer(ctx, { typed: '가위' }));
    expect(step.dictation).toMatchObject({ done: false, remaining: 1 });
    ({ ctx, out: step } = answer(ctx, { typed: '풀' }));
    expect(step.dictation).toMatchObject({ done: true, remaining: 0, word: { blindPasses: 2 } });
    expect(ctx.dayFile.dictation.ended).toBe('done');
    // An explicit ending first (audit #4); acknowledging it brings the regular ladder back.
    const ready = currentItem(ctx);
    expect(ready).toMatchObject({ type: 'dictation-ready', source: 'dictation', ready: true });
    const acked = respond(ctx, ready.id, { done: true }, { at: at() });
    expect(currentItem({ ...ctx, dayFile: acked.dayFile }).source).not.toBe('dictation');
    expect(ctx.dayFile.doneAt).toBeNull();
  });

  it('records each attempt as a day-file item and never touches word status or active time', () => {
    let ctx = dictating();
    const before = structuredClone(ctx.status);
    const activeMs = ctx.dayFile.activeMs;
    let item;
    ({ ctx, item } = answer(ctx, { choice: '가위' }));
    expect(ctx.dayFile.items[item.id]).toMatchObject({ response: { choice: '가위' }, result: { correct: true }, wordId: 'gawi', task: 'D.1', source: 'dictation', dictationStep: 'match' });
    expect(ctx.status).toEqual(before);
    expect(ctx.dayFile.activeMs).toBe(activeMs);
    // A replayed id reports the stored result and no new attempt.
    const replay = respond(ctx, item.id, { choice: '가위' }, { at: at() });
    expect(replay.dictation).toBeUndefined();
  });

  it('refuses to start without a list, or with nothing left to drill', () => {
    const base = { ...start(), sittingId: SID };
    expect(() => startDictationRun({ ...base, dictation: null }, { sittingId: SID })).toThrow(/dictation/);
    const done = { week: LIST.week, words: { gawi: { step: 'blind', blindPasses: 2 }, pul: { step: 'blind', blindPasses: 2 } } };
    expect(() => startDictationRun({ ...base, dictation: stateOf(done) }, { sittingId: SID })).toThrow(/done/);
  });
});

describe('engine — dictation, UX audit fixes (Task 2b)', () => {
  const SID = 'korean-vocab.live.1';
  const LIST = { week: '2026-W46', words: ['gawi', 'pul', 'chaek'] };
  const stateOf = (progress = null, rules = {}) => dictationState(LIST, progress, { hasAudio: () => true, inLexicon: (id) => lexicon.entries.has(id), ...rules });
  function dictating(progress = null, rules = {}) {
    const base = { ...start(), sittingId: SID, dictation: stateOf(progress, rules) };
    return { ...base, ...startDictationRun(base, { sittingId: SID }) };
  }
  function answer(ctx, response) {
    const item = currentItem(ctx);
    const out = respond(ctx, item.id, response, { at: at() });
    return { ctx: { ...ctx, status: out.status, dayFile: out.dayFile, dictation: out.dictation?.state ?? ctx.dictation }, item, out };
  }

  it('#3 a copy miss serves the same word again at its new step; only a pass moves on', () => {
    let ctx = dictating({ week: LIST.week, words: { gawi: { step: 'copy', blindPasses: 0 } } });
    expect(currentItem(ctx)).toMatchObject({ wordId: 'gawi', dictationStep: 'copy' });
    ({ ctx } = answer(ctx, { typed: '가이' }));
    expect(currentItem(ctx)).toMatchObject({ wordId: 'gawi', dictationStep: 'match' });
    ({ ctx } = answer(ctx, { choice: '가위' }));
    expect(currentItem(ctx).wordId).toBe('pul');
  });

  it('#3 a blind miss serves that word\'s copy next', () => {
    let ctx = dictating({ week: LIST.week, words: { gawi: { step: 'blind', blindPasses: 1 } } });
    ({ ctx } = answer(ctx, { typed: '가이' }));
    expect(currentItem(ctx)).toMatchObject({ wordId: 'gawi', dictationStep: 'copy', type: 'drill', step: 'copy' });
  });

  it('#4 the finishing answer is followed by an explicit dictation-ready item, never a ladder item', () => {
    const two = { step: 'blind', blindPasses: 2 };
    let ctx = dictating({ week: LIST.week, words: { gawi: { step: 'blind', blindPasses: 1 }, pul: two, chaek: two } });
    ({ ctx } = answer(ctx, { typed: '가위' }));
    const ready = currentItem(ctx);
    expect(ready).toEqual({
      id: `${ctx.dayFile.dictation.id}:ready`, type: 'dictation-ready', source: 'dictation', week: LIST.week,
      ready: true, wordCount: 3, wordsDone: 3, needsRecording: [], unknown: [],
    });
    // It stays until acknowledged with { done: true } — a reload of the sitting sees it again.
    expect(currentItem({ ...ctx, dictation: undefined }).type).toBe('dictation-ready');
    expect(() => respond(ctx, ready.id, { choice: 'x' }, { at: at() })).toThrow();
    const acked = respond(ctx, ready.id, { done: true }, { at: at() });
    expect(acked.dayFile.dictation.readyAt).toEqual(expect.any(String));
    expect(acked.dayFile.items[ready.id]).toBeUndefined();
    expect(currentItem({ ...ctx, dayFile: acked.dayFile }).type).not.toBe('dictation-ready');
    // Another sitting never sees it.
    expect(currentItem({ ...ctx, sittingId: 'korean-vocab.live.2' }).type).not.toBe('dictation-ready');
  });

  it('#5 drilling every word with one excluded ends the run, but the ending is not ready and names the excluded word', () => {
    const two = { step: 'blind', blindPasses: 2 };
    let ctx = dictating({ week: LIST.week, words: { gawi: { step: 'blind', blindPasses: 1 }, pul: two } }, { hasAudio: (id) => id !== 'chaek' });
    let step;
    ({ ctx, out: step } = answer(ctx, { typed: '가위' }));
    expect(step.dictation).toMatchObject({ done: false, remaining: 0 });
    expect(ctx.dayFile.dictation.ended).toBe('done');
    expect(currentItem(ctx)).toMatchObject({ type: 'dictation-ready', ready: false, wordCount: 2, wordsDone: 2, needsRecording: ['chaek'], unknown: [] });
  });

  it('#5 an all-excluded list cannot start', () => {
    const base = { ...start(), sittingId: SID, dictation: stateOf(null, { hasAudio: () => false }) };
    expect(() => startDictationRun(base, { sittingId: SID })).toThrow(/dictation/);
  });

  it('#2/#7 every dictation item hears the word and carries the dictation header fields', () => {
    let ctx = dictating({ week: LIST.week, words: { pul: { step: 'copy', blindPasses: 0 }, chaek: { step: 'blind', blindPasses: 2 } } });
    const match = currentItem(ctx);
    expect(match).toMatchObject({ task: 'D.1', channel: 'hear', listen: true, wordIndex: 1, wordCount: 3, wordsDone: 1 });
    ({ ctx } = answer(ctx, { choice: '가위' }));
    const copy = currentItem(ctx);
    expect(copy).toMatchObject({ wordId: 'pul', dictationStep: 'copy', channel: 'hear', listen: true, wordIndex: 2, wordCount: 3, wordsDone: 1 });
    expect(copy.at).toBeUndefined();
    expect(copy.of).toBeUndefined();
  });
});


describe('ladderMoves', () => {
  it('lists only words that climbed, biggest climb first', () => {
    const atOpen = { a: { state: 'familiar', stage: null }, b: { state: 'mastered', stage: 1 } };
    const words = {
      a: { state: 'mastered', stage: 0 }, b: { state: 'notYet', stage: null },
      c: { state: 'introduced', stage: null }, d: { state: 'new', stage: null },
    };
    expect(ladderMoves(atOpen, words).map((m) => [m.wordId, m.steps])).toEqual([['a', 2], ['c', 1]]);
  });
  it('is null for a day opened before the snapshot existed', () => {
    expect(ladderMoves(undefined, { a: { state: 'mastered', stage: 0 } })).toBeNull();
  });
});

describe('engine — daily typing recovery', () => {
  const nextDay = '2026-09-23';
  const thirdDay = '2026-09-24';
  const FAIL = { pass: false, score: 0, judge: 'exact' };
  const audio = Object.fromEntries([...lexicon.entries.keys()].map(id => [id, { audio: true }]));
  const mastered = (overrides = {}) => ({
    ...emptyWordV3(), state: 'mastered', stage: 2, recognizedCount: 3, matched: true,
    dueDay: D, introducedDay: '2026-09-01', ...overrides,
  });
  const queued = (order, queuedDay = D) => ({
    phase: 'support', queuedDay, queuedOrder: order, originTask: '3.3', originOutcome: 'dont-know',
    supportedDay: null, recognitionPassedDay: null,
  });
  function pilot(words, { day = D, dayFile = emptyDay(day), media = audio } = {}) {
    const input = { status: { ...emptyStatusV3(), words }, day, dayFile, pool: [], lexicon, media,
      settings: SET, deckId: 'deck', learnerId: 'learner', at: at(), typingRecoveryEnabled: true };
    const opened = openDay(input);
    return { ...input, ...opened, typingRecoveryEnabled: opened.typingRecoveryEnabled };
  }
  const reOpen = (ctx, options = {}) => pilot(ctx.status.words, { day: ctx.day, dayFile: ctx.dayFile, ...options });
  const startMiss = () => step(pilot({ gawi: mastered() }), { typed: '' }, FAIL).ctx;
  const afterSupport = () => step(step(startMiss(), { typed: '가위' }).ctx, { typed: '가위' }).ctx;
  const gradeCount = (ctx) => Object.values(ctx.dayFile.items).filter(row =>
    row.wordId === 'gawi' && row.source === 'recheck' && ['1.4', '3.3'].includes(row.task)).length;

  it('queues a typed lapse and leaves recognition misses on the Familiar path', () => {
    const ctx = pilot({ gawi: mastered({ typedSignedOff: '2026-09-01' }) });
    const item = currentItem(ctx);
    const out = respond(ctx, item.id, { typed: '' }, { at: at(), verdict: FAIL });
    expect(out.result).toMatchObject({ correct: false, answer: '가위' });
    expect(out.graded).toMatchObject({ correct: false, source: 'recheck' });
    expect(out.status.words.gawi).toMatchObject({ missStreak: 1, typedSignedOff: null,
      typingRecovery: { phase: 'support', queuedDay: D, originTask: item.task, originOutcome: 'dont-know' } });
    expect(out.dayFile.typingRecovery.pendingWordWrites[item.id]).toEqual([
      { wordId: 'gawi', before: ctx.status.words.gawi, after: out.status.words.gawi },
    ]);
    const repeat = respond({ ...ctx, ...out }, item.id, { typed: '' }, { at: at(), verdict: FAIL });
    expect(repeat.graded).toBeNull();
    expect(repeat.dayFile.typingRecovery.outcomes).toHaveLength(1);
    const near = step(ctx, { typed: '가이' }, { ...FAIL, near: true });
    expect(near.result.near).toBe(true);
    expect(near.ctx.status.words.gawi).toEqual({ ...ctx.status.words.gawi, typingRecovery: {
      ...queued(0), originOutcome: 'incorrect', originTask: item.task,
    } });
    const choice = step(pilot({ gawi: mastered({ matched: false }) }), { dontKnow: true });
    expect(choice.ctx.status.words.gawi).toMatchObject({ state: 'familiar', typingRecovery: null });
    expect(choice.ctx.dayFile.typingRecovery.outcomes).toEqual([]);
  });

  it('journals carry verification and every word changed by matching', () => {
    const waiting = { ...queued(0, '2026-09-20'), phase: 'followup', supportedDay: '2026-09-21' };
    const carry = { ...emptyWordV3(), state: 'familiar', introducedDay: '2026-09-01', typingRecovery: waiting };
    let ctx = pilot({ gawi: carry, pul: { ...carry, typingRecovery: null } });
    while (currentItem(ctx).type === 'flashcard') ctx = step(ctx, { sort: 'claimed' }).ctx;
    while (currentItem(ctx).type === 'choice') {
      const before = ctx.status.words;
      const item = currentItem(ctx);
      ctx = step(ctx, right(item)).ctx;
      if (ctx.status.words[item.wordId].state !== before[item.wordId].state) {
        expect(ctx.dayFile.typingRecovery.pendingWordWrites[item.id]).toEqual([
          { wordId: item.wordId, before: before[item.wordId], after: ctx.status.words[item.wordId] },
        ]);
      }
    }
    const match = currentItem(ctx);
    expect(match.type).toBe('match');
    const matched = step(ctx, { done: true }).ctx;
    const writes = matched.dayFile.typingRecovery.pendingWordWrites[match.id];
    expect(writes).toHaveLength(2);
    for (const id of ['gawi', 'pul']) {
      expect(matched.status.words[id].matched).toBe(true);
      expect(writes).toContainEqual({ wordId: id, before: ctx.status.words[id], after: matched.status.words[id] });
    }
  });

  it('limits supported slots to three across sittings', () => {
    const words = Object.fromEntries([['chaek', 1, D], ['mul', 0, D], ['pul', 2, D], ['gawi', 1, '2026-09-21']]
      .map(([id, order, day]) => [id, mastered({ dueDay: null, typingRecovery: queued(order, day) })]));
    let ctx = pilot(words);
    for (const id of ['gawi', 'mul', 'chaek']) {
      expect(currentItem(ctx)).toMatchObject({ id: 'recovery:' + id + ':copy', type: 'copy', source: 'typing-recovery' });
      ctx = step(ctx, { typed: lexicon.entries.get(id).term }).ctx;
      ctx = reOpen(ctx);
      expect(currentItem(ctx)).toMatchObject({ id: 'recovery:' + id + ':audio', type: 'typed', source: 'typing-recovery' });
      ctx = step(ctx, { typed: '' }).ctx;
    }
    expect(currentItem(ctx).type).toBe('summary');
    expect(ctx.dayFile.typingRecovery.slots.map(s => s.wordId)).toEqual(['gawi', 'mul', 'chaek']);
    expect(ctx.status.words.pul.typingRecovery.phase).toBe('support');
  });

  it('resumes an open supported slot when an older queued word regains audio', () => {
    const words = {
      gawi: mastered({ dueDay: null, typingRecovery: queued(0) }),
      pul: mastered({ dueDay: null, typingRecovery: queued(1) }),
    };
    const opened = pilot(words, { media: { pul: { audio: true } } });
    expect(currentItem(opened).id).toBe('recovery:pul:copy');
    const copied = step(opened, { typed: '풀' }).ctx;
    const resumed = reOpen(copied, { media: audio });
    expect(currentItem(resumed).id).toBe('recovery:pul:audio');
    expect(resumed.dayFile.typingRecovery.slots.map(s => s.wordId)).toEqual(['pul']);
    const finished = step(resumed, { typed: '풀' }).ctx;
    expect(currentItem(finished).id).toBe('recovery:gawi:copy');
  });

  it('keeps a signed-off pilot word on recognition while its audio is unavailable', () => {
    const signed = mastered({ typedSignedOff: '2026-09-13' });
    const ctx = pilot({ gawi: signed }, { media: {} });
    expect(currentItem(ctx).type).toBe('choice');
    const passed = step(ctx, right(currentItem(ctx))).ctx;
    expect(passed.status.words.gawi.typedSignedOff).toBe('2026-09-13');
    expect(passed.status.words.gawi.typingRecovery).toBeNull();
  });

  it('defers before a supported slot and resumes an interrupted audio step on another day', () => {
    const words = { gawi: mastered({ dueDay: null, typingRecovery: queued(0) }) };
    const cap = SET.session.capMinutes * 60000;
    const full = pilot(words, { dayFile: { ...emptyDay(D), activeMs: cap } });
    expect(currentItem(full).type).toBe('summary');
    expect(full.dayFile.typingRecovery?.slots ?? []).toEqual([]);
    const ctx = pilot(words);
    const copy = currentItem(ctx);
    expect(copy.type).toBe('copy');
    const out = respond({ ...ctx, dayFile: { ...ctx.dayFile, activeMs: cap } }, copy.id, { typed: '가위' },
      { at: at(), presentedActiveMs: ctx.dayFile.activeMs });
    expect(currentItem({ ...ctx, ...out }).type).toBe('summary');
    expect(out.dayFile.typingRecovery.slots[0].step).toBe('audio');
    const resumed = pilot(out.status.words, { day: nextDay });
    expect(currentItem(resumed).id).toBe('recovery:gawi:audio');
    const finished = step(resumed, { typed: '가이' });
    expect(finished.result).toMatchObject({ correct: false, answer: '가위' });
    expect(finished.ctx.dayFile.typingRecovery.slots.map(s => s.step)).toEqual(['done']);
    expect(finished.ctx.status.words.gawi.typingRecovery.supportedDay).toBe(nextDay);
    expect(finished.ctx.status.words.gawi.dueDay).toBe(thirdDay);
  });

  it('requires independent audio on a later study day', () => {
    const ctx = afterSupport();
    expect(ctx.status.words.gawi).toMatchObject({ typedSignedOff: null, missStreak: 1, typingRecovery: { phase: 'followup', supportedDay: D } });
    expect(gradeCount(ctx)).toBe(1);
    expect(currentItem(ctx).type).toBe('summary');
    const today = pilot({ ...ctx.status.words, pul: mastered({ dueDay: null, typingRecovery: queued(1) }) }, { day: nextDay });
    expect(currentItem(today)).toMatchObject({ wordId: 'gawi', type: 'choice' });
    const recognized = step(today, right(currentItem(today))).ctx;
    const followup = currentItem(recognized);
    expect(followup).toMatchObject({ id: 'recovery:gawi:followup', type: 'typed', task: '1.4', source: 'recheck' });
    expect(followup.cue).toBeUndefined();
    const passed = step(recognized, { typed: '가위' }, PASS).ctx;
    expect(passed.status.words.gawi).toMatchObject({ typedSignedOff: nextDay, typingRecovery: null });
    expect(gradeCount(passed)).toBe(1);
    const missed = step(recognized, { typed: '' }, FAIL).ctx;
    expect(gradeCount(missed)).toBe(1);
    expect(missed.status.words.gawi).toMatchObject({ typedSignedOff: null, typingRecovery: { phase: 'support', queuedDay: nextDay, originTask: '1.4' } });
    const oldCycle = ctx.dayFile.typingRecovery.outcomes[0].cycle;
    const events = missed.dayFile.typingRecovery.outcomes;
    expect(events.find(e => e.kind === 'followup')).toMatchObject({ result: 'dont-know', cycle: oldCycle });
    expect(events.find(e => e.kind === 'origin')).toMatchObject({ cycle: { wordId: 'gawi', queuedDay: nextDay } });
    const failedRecognition = step(today, { dontKnow: true }).ctx;
    expect(failedRecognition.status.words.gawi).toMatchObject({ state: 'familiar', typingRecovery: { recognitionPassedDay: null } });
    expect(currentItem(failedRecognition).id).not.toBe('recovery:gawi:followup');
    // Carry round regains recognition, then its due recheck unlocks audio.
    let carry = pilot({ gawi: failedRecognition.status.words.gawi }, { day: thirdDay });
    carry = step(carry, { sort: 'claimed' }).ctx;
    while (currentItem(carry).type === 'choice') carry = step(carry, right(currentItem(carry))).ctx;
    expect(carry.status.words.gawi.state).toBe('mastered');
    const due = pilot(carry.status.words, { day: '2026-09-25' });
    expect(currentItem(step(due, right(currentItem(due))).ctx).id).toBe('recovery:gawi:followup');
  });

  it('carries passed recognition when the audio check is deferred', () => {
    const words = afterSupport().status.words;
    const dayFile = { ...emptyDay(nextDay), activeMs: SET.session.capMinutes * 60000 };
    const today = pilot(words, { day: nextDay, dayFile });
    const checked = step(today, right(currentItem(today))).ctx;
    expect(checked.status.words.gawi.typingRecovery.recognitionPassedDay).toBe(nextDay);
    const later = pilot(checked.status.words, { day: thirdDay });
    const item = currentItem(later);
    expect(item.id).toBe('recovery:gawi:followup');
    const served = courseEngine.recordTypingRecoveryServed(later, item);
    const again = courseEngine.recordTypingRecoveryServed({ ...later, dayFile: served }, item);
    expect(again.typingRecovery.outcomes.filter(e => e.kind === 'served')).toHaveLength(1);
    expect(again.typingRecovery.outcomes[0].cycle).toEqual({ wordId: 'gawi', queuedDay: D, queuedOrder: 0 });
  });

  it('skips recovery for missing audio or excluded cards and uses audio for new sign-offs', () => {
    const ctx = pilot({ gawi: mastered({ tricky: true, typingRecovery: queued(0), dueDay: null }),
      pul: mastered({ excluded: true, typingRecovery: queued(1) }), removed: mastered({ typingRecovery: queued(2) }) });
    expect(ctx.status.words.pul.typingRecovery).toBeNull();
    expect(ctx.status.words.removed.typingRecovery).toBeNull();
    const ended = step(ctx, { typed: '틀림' });
    expect(ended.result).toMatchObject({ correct: false, answer: '가위' });
    expect(ended.ctx.dayFile.drills).toEqual([]);
    const skipped = step(ctx, { typed: '' });
    expect(skipped.result).toMatchObject({ correct: false, skipped: true });
    expect(currentItem(ended.ctx).type).toBe('summary');
    const silent = pilot({ gawi: mastered({ typingRecovery: queued(0) }) }, { media: {} });
    expect(currentItem(silent).type).toBe('choice');
    expect(currentItem(step(silent, right(currentItem(silent))).ctx).type).toBe('summary');
    expect(currentItem(pilot({ gawi: mastered() }, { media: {} })).type).toBe('choice');
    for (const id of ['gawi', 'pul']) expect(currentItem(pilot({ [id]: mastered() })).task).toBe('1.4');
  });
});
