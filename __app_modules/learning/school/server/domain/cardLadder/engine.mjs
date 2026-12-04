// __backend/src/2_domains/school/cardLadder/engine.mjs
/**
 * The card ladder's day engine (spec §4). Pure reducer over { status, dayFile }:
 * `currentItem` derives what is on screen; `respond` applies one answer. All
 * sitting state lives in the day file, so reloads and idle-closed sittings
 * resume the same day. Drills (spec §3 drill path) walk one word from full
 * support to none and never change word state. Once the day is done, the
 * summary shows once and then the practice menu (spec §6); only a practice
 * Quiz me grades, exactly like a round's verify.
 */
import { isDeepStrictEqual } from 'node:util';
import { DomainInvariantError, ValidationError } from '#domains/core/errors/index.mjs';
import { hashString, seededShuffle } from "./checkItem.mjs";
import { PILES, TYPED_TASKS, applyGraded, applySort, emptyWordV3, introduce, isDue, isExcluded, markMatched, readyForSignOff } from "./mastery.mjs";
import { channelFor, cueFor, pickMeaningChoices, pickTermChoices } from "./choices.mjs";
import { ESTIMATE_MS, extraNewWords, newAllowance, planNextRound } from "./rounds.mjs";
import { answersMatch } from "./scriptRules.mjs";
import { drillSteps, matchBoard, tilesFor } from "./drill.mjs";
import { PRACTICE_MODES, VERIFY_TASKS, buildPractice } from "./practice.mjs";
import { SEE_AND_TYPE_PRACTICE_MODES, SEE_AND_TYPE_TASK, isSeeAndType } from "./seeAndType.mjs";
import { BLIND_PASSES_TO_FINISH, applyDictationAttempt, nextDictationWord } from "./dictation.mjs";

import { pilotAppliesToDay, queueTypingRecovery, recoveryDay, recoveryOutcome, selectRecoveryItem, supportSlot } from './typingRecovery.mjs';
import { addDays } from '../termVerdict.mjs';

const IDLE_CAP_MS = 45000;
const NOT_YET_GAP = 2;
const FAMILIAR_GAP = 5;
const DRILL_MS = 240000;
const PRACTICE_FILTERS = Object.freeze(['working', 'introduced', 'tricky', 'chosen']);
const FRONT_SIDES = Object.freeze(['term', 'gloss']);
const TYPED_DRILL_STEPS = new Set(['copy', 'dictation']);
const TYPING_STEPS = new Set(['copy', 'dictation', 'type']);
const clone = (value) => structuredClone(value);
const wordOf = (status, id) => status.words[id] ?? emptyWordV3();
const gradedSettings = (settings) => ({ afterMisses: settings.drill.afterMisses, gapScale: settings.review.gapScale });

export function addActiveTime(dayFile, atMs) {
  const next = clone(dayFile);
  if (typeof next.lastInputAt === 'number') next.activeMs += Math.max(0, Math.min(atMs - next.lastInputAt, IDLE_CAP_MS));
  next.lastInputAt = atMs;
  return next;
}

export function openDay({ status, dayFile, day, deckId, pool, settings, learnerId, at, media = {}, capabilities = null, lexicon = null, typingRecoveryEnabled = false }) {
  if (typeof at !== 'string' || at.length === 0) throw new ValidationError('at is required');
  typingRecoveryEnabled = pilotAppliesToDay(typingRecoveryEnabled, dayFile);
  const nextStatus = clone(status);
  if (!nextStatus.decksSeen.includes(deckId)) nextStatus.decksSeen.push(deckId);
  const nextDay = clone(dayFile);
  // Day files written before drills existed lack these; the latest device wins.
  nextDay.drills ??= [];
  nextDay.practice ??= null;
  nextDay.practiceRuns ??= 0;
  nextDay.summarySeen ??= false;
  nextDay.capabilities = { microphone: capabilities?.microphone === true };
  const ctx = { status: nextStatus, dayFile: nextDay, day, pool, settings, learnerId, media, typingRecoveryEnabled, ...(lexicon ? { lexicon } : {}) };
  if (typingRecoveryEnabled) {
    recoveryDay(nextDay);
    for (const [id, word] of Object.entries(nextStatus.words)) {
      if (word.typingRecovery && unavailableWord(ctx, id)) word.typingRecovery = null;
    }
  }
  if (!nextDay.atOpen) {
    const due = Object.entries(nextStatus.words).filter(([id, word]) => isDue(word, day) && ordinaryRecheckAllowed(ctx, id)).map(([id]) => id).sort();
    nextDay.atOpen = {
      dueRechecks: due,
      tricky: Object.entries(nextStatus.words).filter(([, word]) => word.tricky && !isExcluded(word)).map(([id]) => id).sort(),
      newAllowance: newAllowance({ words: nextStatus.words, day, settings }),
      settings: clone(settings),
      // Where every known word stood when the day opened, so the day-done
      // result card can show how far each climbed today. A word absent here
      // was new.
      ladder: ladderSnapshot(nextStatus.words),
    };
    nextDay.rechecks.order = seededShuffle(due, hashString(`${learnerId}|${day}|rechecks`));
  }
  // Rounds are planned eagerly so `currentItem` never has to create state. A
  // round nobody has touched yet is re-planned, so a re-open with a different
  // pool (a deck assigned or edited since the last sitting) never leaves a
  // stale plan behind.
  const last = nextDay.rounds.at(-1);
  if (last && last.phase !== 'done' && !roundTouched(nextDay, last)) nextDay.rounds.pop();
  else if (typingRecoveryEnabled && carryNeedsRepair(ctx, last)) repairCarryRound(ctx, last);
  if (typingRecoveryEnabled && dayFile.atOpen) {
    nextDay.rechecks.order = nextDay.rechecks.order.filter(id => nextDay.rechecks.answered[id] || ordinaryRecheckAllowed(ctx, id));
  }
  // A day with nothing to do (everything mastered and not due, or the cap
  // already spent) is credited here — `respond` would never run to do it.
  if (!nextDay.doneAt) settleDay(ctx, at);
  return { status: nextStatus, dayFile: nextDay, typingRecoveryEnabled };
}

/**
 * Today's plan once a grown-up excludes `wordId` (spec §6): its pending
 * recheck leaves the order and any unfinished drill on it ends. Answered
 * rechecks and finished drills are history and stay. With `settle` (the
 * engine context — status already carrying the exclusion — plus `at`), an
 * opened day is re-settled: taking away the only pending thing plans the next
 * round or drill, or credits the day, exactly as an answer would. Without it
 * the child would land on a "done" summary on a day never credited. Pure.
 */
export function excludeWordFromDay(dayFile, wordId, settle = null) {
  const next = clone(dayFile);
  next.rechecks.order = next.rechecks.order.filter((id) => id !== wordId || next.rechecks.answered[id]);
  next.drills = (next.drills ?? []).map((drill) => (drill.wordId === wordId && !drill.done ? { ...drill, done: true, excluded: true } : drill));
  if (settle && next.atOpen && !next.doneAt) {
    const { at, ...ctx } = settle;
    settleDay({ ...ctx, status: clone(ctx.status), dayFile: next }, at);
  }
  return next;
}

function unavailableWord(ctx, id) {
  return !hasEntry(ctx, id) || isExcluded(ctx.status.words[id]);
}

function carryNeedsRepair(ctx, round) {
  return round?.kind === 'carry' && round.phase !== 'done' && (
    round.words.some(id => unavailableWord(ctx, id))
    || (round.phase === 'match' && round.match.wordIds.some(id => unavailableWord(ctx, id)))
  );
}

/** Keep the answered quiz prefix and never give a removed prompt's ID to another card. */
function repairCarryRound(ctx, round) {
  const keep = id => !unavailableWord(ctx, id);
  round.words = round.words.filter(keep);
  if (round.phase === 'stream') {
    if (!keep(round.stream.queue[0])) round.stream.views++;
    round.stream.queue = round.stream.queue.filter(keep);
    round.stream.undo = null;
    endStreamIfDone(ctx, round);
  } else if (round.phase === 'quiz') {
    const quiz = round.quiz;
    while (quiz.index < quiz.queue.length && !keep(quiz.queue[quiz.index].wordId)) quiz.index++;
    quiz.queue = [...quiz.queue.slice(0, quiz.index), ...quiz.queue.slice(quiz.index).filter(task => keep(task.wordId))];
    if (quiz.index === quiz.queue.length) afterQuiz(ctx, round);
  } else if (round.phase === 'match') {
    round.match.wordIds = round.match.wordIds.filter(keep);
    if (round.match.wordIds.length < 2) endRound(ctx, round);
  } else if (round.phase === 'offer' && !keep(round.offer.wordId)) {
    finishRound(ctx, round);
  }
}

/** A live lexicon or enrollment edit can invalidate a plan between requests. */
export function needsRecoveryReconciliation(ctx) {
  return ctx.typingRecoveryEnabled && (
    carryNeedsRepair(ctx, openRound(ctx))
    || Object.entries(ctx.status.words).some(([id, word]) => word.typingRecovery && unavailableWord(ctx, id))
    || ctx.dayFile.rechecks.order.some(id => !ctx.dayFile.rechecks.answered[id] && !ordinaryRecheckAllowed(ctx, id))
  );
}

// A recognition pass banked on an earlier day leaves just the audio prompt.
function ordinaryRecheckAllowed(ctx, id) {
  if (!ctx.typingRecoveryEnabled) return true;
  const word = ctx.status.words[id];
  if (unavailableWord(ctx, id)) return false;
  const recovery = word?.typingRecovery;
  return !(recovery?.phase === 'followup' && recovery.recognitionPassedDay
    && readyForSignOff(word) && ctx.media?.[id]?.audio === true);
}

export function nextTypingRecoveryItem(ctx) {
  if (!ctx.typingRecoveryEnabled || ctx.dayFile.doneAt || remainingMs(ctx) < ESTIMATE_MS.recheckTyped) return null;
  return selectRecoveryItem(ctx);
}

/** Called when the service hands the prompt to a learner, including an unanswered prompt. */
export function recordTypingRecoveryServed(ctx, item) {
  if (!ctx.typingRecoveryEnabled || item?.id !== `recovery:${item?.wordId}:followup`) return ctx.dayFile;
  const recovery = ctx.status.words[item.wordId]?.typingRecovery;
  if (recovery?.phase !== 'followup' || ctx.dayFile.typingRecovery?.outcomes.some(e => e.kind === 'served' && e.itemId === item.id)) return ctx.dayFile;
  const dayFile = clone(ctx.dayFile);
  recoveryDay(dayFile).outcomes.push(recoveryOutcome(item, ctx.day, recovery, 'served', 'served'));
  return dayFile;
}

function hasPendingRecheck(dayFile) {
  return dayFile.rechecks.order.some((id) => !dayFile.rechecks.answered[id]);
}

// Spec §4 Done for today: goal met, or the day's cap reached with no round in
// progress. With no round or drill open and no recheck pending, the tricky
// drill starts if it fits, else the next round is planned; if neither can be,
// the goal is met. A pending recheck stays answerable (currentItem still
// offers it) but no longer holds the day open once the cap has elapsed. A done
// day plans nothing more (practice cannot reopen it). Mutates ctx.dayFile.
function settleDay(ctx, at) {
  if (ctx.dayFile.doneAt) return;
  if (openRound(ctx) || openDrill(ctx)) return;
  if (!hasPendingRecheck(ctx.dayFile)) {
    const recovery = nextTypingRecoveryItem(ctx);
    if (recovery) {
      if (recovery.source === 'typing-recovery') supportSlot(ctx.dayFile, recovery);
      return;
    }
    if (maybeStartTrickyDrill(ctx)) return;
    const upcoming = nextRound(ctx);
    if (upcoming) { ctx.dayFile.rounds.push(upcoming); return; }
  } else if (remainingMs(ctx) > 0) return;
  ctx.dayFile.doneAt = at;
  // The active time at the credit: later practice or Learn more time is not the goal's (tuning).
  ctx.dayFile.goalActiveMs = ctx.dayFile.activeMs;
}

function roundTouched(dayFile, round) {
  const prefix = `${round.id}:`;
  return Object.keys(dayFile.items).some((id) => id.startsWith(prefix));
}

// Rechecks (ruling 2026-09-23): typing from memory is the final sign-off only.
// A word ready for it (`readyForSignOff`: recognised twice, claimed, matched,
// stage ≥ 1) is typed — 3.3 from the cue, or 1.4 dictation from the term audio
// when there is some, alternating per word from a side seeded by the word id.
// Every other recheck is recognition: 2.2 and 3.1 alternate the same way.
function recheckTask(word, wordId, media = {}, seeAndType = false, typingRecoveryEnabled = false) {
  if (seeAndType) return SEE_AND_TYPE_TASK;
  const n = (word.rechecks ?? 0) + 1;
  const side = (n + hashString(wordId)) % 2 === 0;
  if (readyForSignOff(word)) {
    if (!typingRecoveryEnabled) return media.audio === true && !side ? '1.4' : '3.3';
    if (!word.typingRecovery && media.audio === true) return word.typedSignedOff && side ? '3.3' : '1.4';
  }
  return side ? '2.2' : '3.1';
}

function introducedSameKind(ctx, entry) {
  return Object.entries(ctx.status.words)
    .filter(([id, word]) => id !== entry.id && word.state !== 'new' && !isExcluded(word))
    .map(([id]) => ctx.lexicon.entries.get(id))
    .filter((other) => other && other.kind === entry.kind);
}

function gradedItem(ctx, id, wordId, task, source) {
  const entry = ctx.lexicon.entries.get(wordId);
  const media = ctx.media[wordId] ?? {};
  const seed = `${ctx.learnerId}|${ctx.day}|${id}`;
  // 1.4 graded dictation: the term's audio is the whole prompt (the service sends it).
  // See-and-type (K.1): the card itself, graded on the first attempt — the
  // term on screen, its audio played, typed exactly. No cue, no choices.
  if (task === SEE_AND_TYPE_TASK) return { id, type: 'copy', task, source, wordId, graded: true };
  if (task === '1.4') return { id, type: 'typed', task, source, wordId };
  if (task === '3.3') return { id, type: 'typed', task, source, wordId, cue: cueFor(entry, media, seed) };
  if (task === '3.1') {
    return { id, type: 'choice', task, source, wordId, cue: cueFor(entry, media, seed), choices: pickTermChoices(entry, introducedSameKind(ctx, entry), seed).choices };
  }
  return { id, type: 'choice', task: '2.2', source, wordId, channel: channelFor(media), choices: pickMeaningChoices(entry, seed).choices };
}

function answerFor(ctx, item) {
  const entry = ctx.lexicon.entries.get(item.wordId);
  if (item.task === '2.2') return pickMeaningChoices(entry, `${ctx.learnerId}|${ctx.day}|${item.id}`).answer;
  return entry.term;
}

function roundedToday(dayFile) {
  return new Set(dayFile.rounds.flatMap((round) => round.words));
}

function remainingMs(ctx) {
  return ctx.settings.session.capMinutes * 60000 - ctx.dayFile.activeMs;
}

// A drill whose word has since left the lexicon (the deck was edited
// mid-day) is treated as done: there is nothing left to render or grade.
function openDrill(ctx) {
  return (ctx.dayFile.drills ?? []).find((drill) => !drill.done && hasEntry(ctx, drill.wordId)) ?? null;
}

// A word the engine can render. `openDay` may run without the lexicon; the
// service's media map is keyed by exactly the lexicon's entries, so it stands in.
function hasEntry(ctx, id) {
  if (ctx.lexicon?.entries) return ctx.lexicon.entries.has(id);
  return Object.prototype.hasOwnProperty.call(ctx.media ?? {}, id);
}

// Other introduced words a drill's match board can pair with the drill word.
function matchPartners(ctx, wordId) {
  return Object.entries(ctx.status.words)
    .filter(([id, word]) => id !== wordId && word.state !== 'new' && !isExcluded(word) && hasEntry(ctx, id))
    .map(([id]) => id);
}

// Steps fixed at creation: mic/audio steps per drillSteps, typing from memory
// only for a word ready for its sign-off, and no match step when the board
// would have fewer than 2 pairs.
function stepsFor(ctx, wordId, capabilities) {
  const steps = drillSteps(ctx.media?.[wordId] ?? {}, capabilities ?? {}, { ready: readyForSignOff(wordOf(ctx.status, wordId)) });
  return matchPartners(ctx, wordId).length ? steps : steps.filter((name) => name !== 'match');
}

function newDrill(ctx, wordId, source) {
  const drills = ctx.dayFile.drills ?? (ctx.dayFile.drills = []);
  return {
    id: `d${drills.length + 1}`, source, wordId,
    steps: stepsFor(ctx, wordId, ctx.dayFile.capabilities), index: 0, tries: 0, done: false,
  };
}

function hasRecoveryPractice(ctx, id) {
  return ctx.typingRecoveryEnabled && (ctx.status.words[id]?.typingRecovery
    || ctx.dayFile.typingRecovery?.slots.some(slot => slot.wordId === id));
}

// Spec §4 Order 2: up to drill.perSitting tricky words per study day, oldest
// tricky first, from the at-open snapshot, only while the drill estimate fits.
function maybeStartTrickyDrill(ctx) {
  // See-and-type has one card variety; a drill walks through others.
  if (isSeeAndType(ctx.lexicon)) return false;
  const drills = ctx.dayFile.drills ?? (ctx.dayFile.drills = []);
  const perDay = ctx.settings.drill?.perSitting ?? 1;
  // A drill a grown-up's exclusion ended never ran; it does not use up the day's drill.
  if (drills.filter((drill) => drill.source === 'tricky' && drill.excluded !== true).length >= perDay) return false;
  if (remainingMs(ctx) < DRILL_MS) return false;
  const since = (id) => String(wordOf(ctx.status, id).trickySince ?? '');
  const candidates = (ctx.dayFile.atOpen?.tricky ?? [])
    .filter((id) => !hasRecoveryPractice(ctx, id) && hasEntry(ctx, id) && wordOf(ctx.status, id).tricky && !isExcluded(wordOf(ctx.status, id)) && !drills.some((drill) => drill.wordId === id))
    .sort((a, b) => since(a).localeCompare(since(b)) || a.localeCompare(b));
  if (!candidates.length) return false;
  drills.push(newDrill(ctx, candidates[0], 'tricky'));
  return true;
}

function drillItem(ctx, drill, extra = {}) {
  const stepName = drill.steps[drill.index];
  const entry = ctx.lexicon.entries.get(drill.wordId);
  const seed = `${ctx.learnerId}|${ctx.day}|${drill.id}|${drill.index}`;
  const base = { id: `${drill.id}:${drill.index}`, type: 'drill', step: stepName, wordId: drill.wordId, of: drill.steps.length, at: drill.index + 1, ...extra };
  if (stepName === 'tiles') {
    const deckTerms = [...ctx.lexicon.entries.values()].filter((other) => other.id !== drill.wordId).map((other) => other.term);
    return { ...base, tiles: tilesFor(entry, deckTerms, seed) };
  }
  if (stepName === 'match') {
    const others = matchPartners(ctx, drill.wordId).map((id) => ctx.lexicon.entries.get(id));
    const board = [entry, ...seededShuffle(others, hashString(`${seed}|others`)).slice(0, 3)];
    return { ...base, board: matchBoard(board, ctx.media ?? {}, seed) };
  }
  if (stepName === 'say-from-cue' || stepName === 'type') return { ...base, cue: cueFor(entry, ctx.media?.[drill.wordId] ?? {}, seed) };
  return base;
}

// An empty answer is the child's give-up (owner, 2026-11-03 — not knowing is
// never a wall): the step ends at once with the word shown, a miss like any
// other. Copy's is a Skip — the word was on screen, so it is not a "Don't
// know" and is tagged apart, out of the tuner's dontKnow count.
const gaveUp = (response) => (typeof response.typed === 'string' && !response.typed.trim())
  || (Array.isArray(response.tiles) && response.tiles.length === 0);
const gaveUpResult = (term, isCopy) => ({ correct: false, answer: term, ...(isCopy ? { skipped: true } : { dontKnow: true }) });

// Nothing here grades. copy advances only on an exact (normalized) match;
// dictation and tiles advance on a match or after the third try, revealing the
// answer after the second miss. Every typing step and tiles advances on a give-up.
// Mutates `drill`.
function respondDrill(ctx, drill, response) {
  const stepName = drill.steps[drill.index];
  const term = ctx.lexicon.entries.get(drill.wordId).term;
  let result = { ok: true };
  if ((stepName === 'tiles' || TYPING_STEPS.has(stepName)) && gaveUp(response)) {
    result = gaveUpResult(term, stepName === 'copy');
  } else if (stepName === 'dictation') {
    // Like tiles, never a dead end: the first miss hides the term (recalling it
    // IS the step), the second reveals it (the step becomes a copy), and the
    // third try advances regardless.
    const correct = answersMatch(response.typed, term, ctx.lexicon?.targetScript);
    if (!correct) drill.tries = (drill.tries ?? 0) + 1;
    result = correct || drill.tries >= 2 ? { correct, answer: term } : { correct };
    if (!correct && drill.tries < 3) return { result, advance: false };
  } else if (TYPED_DRILL_STEPS.has(stepName)) {
    // copy: the term is on screen, so a miss may carry it; must match to advance.
    const correct = answersMatch(response.typed, term, ctx.lexicon?.targetScript);
    result = { correct, answer: term };
    if (!correct) return { result, advance: false };
  } else if (stepName === 'tiles') {
    const correct = answersMatch(response.tiles.join(''), term, ctx.lexicon?.targetScript);
    drill.tries = (drill.tries ?? 0) + 1;
    result = { correct, answer: correct || drill.tries >= 2 ? term : null };
    if (!correct && drill.tries < 3) return { result, advance: false };
  } else if (stepName === 'type') {
    result = { correct: answersMatch(response.typed, term, ctx.lexicon?.targetScript), answer: term };
  }
  drill.index += 1;
  drill.tries = 0;
  if (drill.index >= drill.steps.length) drill.done = true;
  return { result, advance: true };
}

function openRound(ctx) {
  const current = ctx.dayFile.rounds.at(-1);
  return current && current.phase !== 'done' ? current : null;
}

function nextRound(ctx) {
  if (remainingMs(ctx) <= 0) return null;
  const pool = ctx.pool.filter((id) => wordOf(ctx.status, id).state === 'new' && !isExcluded(wordOf(ctx.status, id)) && (!ctx.typingRecoveryEnabled || hasEntry(ctx, id)));
  const planned = planNextRound({
    words: ctx.status.words, pool, day: ctx.day, roundedToday: roundedToday(ctx.dayFile),
    settings: ctx.settings, remainingMs: remainingMs(ctx), roundNumber: ctx.dayFile.rounds.length + 1,
    canCarry: ctx.typingRecoveryEnabled ? id => hasEntry(ctx, id) : undefined,
  });
  return planned ? roundFrom(ctx, planned) : null;
}

function roundFrom(ctx, planned) {
  const round = {
    ...planned,
    phase: planned.newWords.length ? 'intro' : 'stream',
    intro: { index: 0, step: 'flash' },
    stream: { queue: seededShuffle(planned.words, hashString(`${ctx.learnerId}|${ctx.day}|${planned.id}`)), latest: {}, views: 0, viewsPer: {}, undo: null },
    quiz: { queue: [], index: 0, failed: [], passed: [] },
  };
  if (!isSeeAndType(ctx.lexicon)) return round;
  // See-and-type: Learn (copy, ungraded) › Quiz (the same card, graded). No
  // flash, no sort, no match. A carry round has nothing to learn: its quiz.
  round.variety = 'see-and-type';
  round.intro.step = 'copy';
  if (!planned.newWords.length) startSeeAndTypeQuiz(ctx, round);
  return round;
}

// Every word of the round not already failed today, in the stream's shuffled order.
function startSeeAndTypeQuiz(ctx, round) {
  const eligible = round.stream.queue.filter((id) => wordOf(ctx.status, id).verifyFailedDay !== ctx.day);
  round.stream.queue = [];
  round.quiz.queue = eligible.map((wordId) => ({ wordId, task: SEE_AND_TYPE_TASK }));
  round.phase = round.quiz.queue.length ? 'quiz' : 'done';
}

// A Match board for words just verified (a round's quiz or a practice Quiz
// me): every one of them — a verified word must be matched before it can be
// signed off — padded to 3 from other introduced, non-excluded words. The
// pad prefers a recognised word still owed its match (so a word verified
// where no board could be made is swept into the next one), then known
// (mastered) words, then any introduced word. Null when nothing was verified
// or the board would still be a single pair.
function matchWordIds(ctx, passed, seed) {
  const verified = [...new Set(passed)].filter((id) => hasEntry(ctx, id) && !isExcluded(wordOf(ctx.status, id)));
  if (!verified.length) return null;
  const others = matchPartners(ctx, null).filter((id) => !verified.includes(id)).sort();
  const word = (id) => ctx.status.words[id];
  const owed = others.filter((id) => word(id).state === 'mastered' && word(id).matched !== true);
  const known = others.filter((id) => word(id).state === 'mastered' && !owed.includes(id));
  const rest = others.filter((id) => word(id).state !== 'mastered');
  const pad = [owed, known, rest].flatMap((ids, i) => seededShuffle(ids, hashString(`${seed}|${i}`)))
    .slice(0, Math.max(0, 3 - verified.length));
  const wordIds = [...verified, ...pad];
  return wordIds.length >= 2 ? wordIds : null;
}

// The guided Match after a round's quiz (Learn › Sort › Quiz › Match), over
// `matchWordIds`. Skipped when the round verified nothing or no board of 2
// pairs can be made. Returns true when it starts.
function startMatch(ctx, round) {
  const wordIds = matchWordIds(ctx, round.quiz.passed, `${ctx.learnerId}|${ctx.day}|${round.id}|match`);
  if (!wordIds) return false;
  round.match = { wordIds };
  round.phase = 'match';
  return true;
}

// A practice Quiz me that verified words ends on a Match of them (a round's
// quiz does the same), so a word verified in practice can still be signed
// off. Mutates `run`.
function appendPracticeMatch(ctx, run) {
  if (run.mode !== 'quiz' || run.matchAdded || isSeeAndType(ctx.lexicon)) return;
  run.matchAdded = true;
  const seed = `${ctx.learnerId}|${ctx.day}|${run.id}|match`;
  const wordIds = matchWordIds(ctx, run.passed, seed);
  if (!wordIds) return;
  const entries = wordIds.map((id) => ctx.lexicon.entries.get(id));
  run.queue.push({ kind: 'match', board: matchBoard(entries, ctx.media ?? {}, seed) });
}

/**
 * Whether a round shows (or will show) the guided Match step, for the header
 * trail. Before its quiz ends a round plans one — unless the quiz is under
 * way with nothing passed and nothing left that could pass. Once the quiz is
 * over, only a round that actually started a Match has one. Pure, read-only.
 */
export function roundHasMatch(round) {
  if (!round || round.variety === 'see-and-type') return false;
  if (round.match || round.phase === 'match') return true;
  if (round.phase === 'intro' || round.phase === 'stream') return true;
  if (round.phase === 'quiz') return (round.quiz?.passed?.length ?? 0) > 0 || (round.quiz?.index ?? 0) < (round.quiz?.queue?.length ?? 0);
  return false;
}

function afterQuiz(ctx, round) {
  if (round.variety === 'see-and-type' || !startMatch(ctx, round)) endRound(ctx, round);
}

function itemForRound(ctx, round) {
  if (round.phase === 'intro') {
    const wordId = round.newWords[round.intro.index];
    if (round.intro.step === 'flash') return { id: `${round.id}:i:${wordId}:flash`, type: 'flashcard', mode: 'intro', wordId };
    if (round.intro.step === 'say') return { id: `${round.id}:i:${wordId}:say`, type: 'say', mode: 'say-after', wordId };
    return { id: `${round.id}:i:${wordId}:copy`, type: 'copy', wordId };
  }
  if (round.phase === 'offer') {
    const { wordId } = round.offer;
    return {
      id: `${round.id}:offer`, type: 'drill-offer', wordId,
      drillStepCount: stepsFor(ctx, wordId, ctx.dayFile.capabilities).length,
    };
  }
  if (round.phase === 'match') {
    const entries = round.match.wordIds.map((id) => ctx.lexicon.entries.get(id)).filter(Boolean);
    return { id: `${round.id}:m`, type: 'match', mode: 'round', board: matchBoard(entries, ctx.media ?? {}, `${ctx.learnerId}|${ctx.day}|${round.id}:m`) };
  }
  if (round.phase === 'stream') {
    return { id: `${round.id}:s:${round.stream.views}`, type: 'flashcard', mode: 'stream', wordId: round.stream.queue[0] };
  }
  const task = round.quiz.queue[round.quiz.index];
  return gradedItem(ctx, `${round.id}:q:${round.quiz.index}`, task.wordId, task.task, 'verify');
}

export function currentItem(ctx) {
  const ending = dictationEnding(ctx);
  if (ending) return ending;
  const dictation = openDictation(ctx);
  if (dictation) return dictationItem(ctx, dictation);
  const course = ctx.dayFile.courseReview;
  if (course && course.index < course.queue.length) return { ...practiceItem(ctx, course), courseUnitId: course.unitId };
  // A practice run started before the goal (owner, 2026-11-06) is served
  // ahead of the day's round; ending it returns to the round where it was.
  const early = !ctx.dayFile.doneAt ? openPractice(ctx) : null;
  if (early) return practiceItem(ctx, early);
  const pending = ctx.dayFile.rechecks.order.find((id) => !ctx.dayFile.rechecks.answered[id]);
  if (pending) return gradedItem(ctx, `rc:${pending}`, pending, recheckTask(wordOf(ctx.status, pending), pending, ctx.media?.[pending], isSeeAndType(ctx.lexicon), ctx.typingRecoveryEnabled), 'recheck');
  const recovery = nextTypingRecoveryItem(ctx);
  if (recovery) return recovery;
  const drill = openDrill(ctx);
  if (drill) return drillItem(ctx, drill);
  const round = openRound(ctx);
  if (round) return itemForRound(ctx, round);
  if (!ctx.dayFile.doneAt || !ctx.dayFile.summarySeen) return { id: 'summary', type: 'summary', quizzed: quizzedCount(ctx.dayFile), doneToday: true, learnMore: extraFor(ctx).length, newWordsHeld: newWordsHeld(ctx), movedUp: ladderMoves(ctx.dayFile.atOpen?.ladder, ctx.status.words) };
  const run = openPractice(ctx);
  if (run) return practiceItem(ctx, run);
  return menuItem(ctx);
}

function openPractice(ctx) {
  const run = ctx.dayFile.practice;
  return run && run.index < run.queue.length ? run : null;
}

function buildRun(ctx, capabilities, { mode, help = true, filter = 'introduced', chosen = [], frontSide = 'term' }, seed) {
  const seeAndType = isSeeAndType(ctx.lexicon);
  return buildPractice({
    mode, help, filter, chosen, frontSide, words: ctx.status.words, entries: ctx.lexicon.entries,
    media: ctx.media ?? {}, day: ctx.day, seed, capabilities: capabilities ?? {},
    ...(seeAndType ? { verifyTasks: [SEE_AND_TYPE_TASK], writeFromMemory: false } : {}),
  });
}

/** The practice modes this lexicon's card variety offers. */
const practiceModesFor = (lexicon) => (isSeeAndType(lexicon) ? SEE_AND_TYPE_PRACTICE_MODES : PRACTICE_MODES);

// A mode is offered only when its default run (with help, every introduced
// word) would have something in it. Say is the exception: With help
// (say-after) needs term audio, Without help (say-from-cue) does not, so it
// is offered when EITHER has a run, and `sayHelp` lists the ones that do.
/** The practice menu, on request at any time (owner, 2026-11-06). */
export function practiceMenu(ctx) { return menuItem(ctx); }

function menuItem(ctx) {
  const seed = `${ctx.learnerId}|${ctx.day}|menu`;
  const runs = (opts) => buildRun(ctx, ctx.dayFile.capabilities, opts, seed).queue.length > 0;
  const sayHelp = [true, false].filter((help) => runs({ mode: 'say', help }));
  // Write Without help types from memory, so it has a run only once a word is
  // ready for its sign-off; the menu shows it locked until then.
  const writeHelp = [true, false].filter((help) => runs({ mode: 'write', help }));
  const modes = practiceModesFor(ctx.lexicon).filter((mode) => (mode === 'say' ? sayHelp.length > 0 : runs({ mode })));
  return { id: 'menu', type: 'menu', modes, sayHelp, writeHelp, quizzed: quizzedCount(ctx.dayFile), learnMore: extraFor(ctx).length };
}

/**
 * The day planned new words (its at-open allowance and the fresh pool could
 * make a round of at least 2 — the start card's own rule) and none has been
 * met in any round yet. Review
 * misses fill the working set and a catch-up round comes first, so the day
 * can end without the new words the agenda named (2026-09-26). The summary
 * says "new words next time" and the catch-up round says why. Pure.
 */
export function newWordsHeld(ctx) {
  const dayFile = ctx?.dayFile;
  if (!dayFile || !ctx.status || (dayFile.atOpen?.newAllowance ?? 0) < 2) return false;
  if ((dayFile.rounds ?? []).some((round) => round.newWords?.length > 0)) return false;
  // Mirror the preview's promise (`introPreview`): new words are promised only
  // when the allowance AND the fresh pool both reach 2, since `planNextRound`
  // never makes a round of one. One word left was never promised, so it is
  // never "held" either.
  const words = ctx.status.words ?? {};
  const rounded = roundedToday({ rounds: dayFile.rounds ?? [] });
  const fresh = (ctx.pool ?? []).filter((id) => (words[id]?.state ?? 'new') === 'new' && !rounded.has(id) && !isExcluded(words[id])).length;
  return Math.min(dayFile.atOpen.newAllowance, fresh) >= 2;
}

// The words one more Learn more round would introduce (none left: []).
function extraFor(ctx) {
  return extraNewWords({ words: ctx.status.words, pool: ctx.pool ?? [], roundedToday: roundedToday(ctx.dayFile), settings: ctx.settings });
}

/**
 * Learn more words (owner ruling 2026-09-23: never block extra learning;
 * credit stays capped at the daily goal). Starts one more guided round —
 * Learn › Sort › Quiz › Match — over the next new words, whenever nothing
 * guided is open (a recheck, drill or round comes first). Allowed before or
 * after the goal and past the session cap: the cap only stops the guided day
 * continuing on its own. The words climb the ladder for real, flagged
 * `introducedExtra` so they never count toward a day's newPerDay; `doneAt`
 * never moves. Ends any practice run and passes the summary.
 */
export function learnMore(ctx, { at } = {}) {
  if (typeof at !== 'string' || at.length === 0) throw new ValidationError('at is required');
  if (hasPendingRecheck(ctx.dayFile) || openRound(ctx) || openDrill(ctx)) throw new ValidationError('finish what is on screen first');
  const newWords = extraFor(ctx);
  if (!newWords.length) throw new ValidationError('no new words left to learn');
  const dayFile = clone(ctx.dayFile);
  const planned = { id: `r${dayFile.rounds.length + 1}`, kind: 'new', extra: true, words: [...newWords], newWords };
  dayFile.rounds.push(roundFrom({ ...ctx, dayFile }, planned));
  if (dayFile.practice && dayFile.practice.index < dayFile.practice.queue.length) {
    dayFile.practice = { ...dayFile.practice, index: dayFile.practice.queue.length, ended: 'learn-more' };
  }
  dayFile.summarySeen = true;
  return { status: clone(ctx.status), dayFile };
}

// Practice item ids are p<run>:<index>, and p<run>:<index>:<step> inside a drill.
function practiceItem(ctx, run) {
  const task = run.queue[run.index];
  const id = `${run.id}:${run.index}`;
  const source = run.unitId ? 'course-review' : 'practice';
  const cue = () => cueFor(ctx.lexicon.entries.get(task.wordId), ctx.media?.[task.wordId] ?? {}, `${ctx.learnerId}|${ctx.day}|${id}`);
  switch (task.kind) {
    case 'flashcard': return { id, type: 'flashcard', mode: 'practice', source, wordId: task.wordId, front: task.front };
    case 'match': return { id, type: 'match', source, board: task.board };
    case 'say-after': return { id, type: 'say', mode: 'say-after', source, wordId: task.wordId };
    case 'say-from-cue': return { id, type: 'say', mode: 'say-from-cue', source, wordId: task.wordId, cue: cue() };
    case 'copy': return { id, type: 'copy', source, wordId: task.wordId };
    case 'type-practice': return { id, type: 'typed', task: '3.3', source, graded: false, wordId: task.wordId, cue: cue() };
    case 'listen': return { id, type: 'listen', source, wordIds: task.wordIds };
    case 'drill': return drillItem(ctx, task.drill, { source });
    case 'graded': return { ...gradedItem(ctx, id, task.wordId, task.task, source), graded: true };
    default: throw new DomainInvariantError(`unknown practice task kind '${task.kind}'`);
  }
}

// ── Dictation (spec 2026-11-06, Revision 1) ──────────────────────────────
// The week's dictation list is drilled in its own run, bound to the sitting
// that started it: other sittings of the day keep the regular ladder. The
// run's per-word state is NOT in the day file — the service reads it from
// the dictation progress file and hands it in as `ctx.dictation` (a
// `dictationState`); each answer returns the word's next progress row for the
// service to persist. A dictation answer never adds active time, never
// settles the day and never touches word status (ruling 10). It is an
// explicit exception to the 2026-09-23 readiness rule (ruling 9): every list
// word may reach the blind step through dictation's own scaffolding.
const DICTATION_TASK = Object.freeze({ match: 'D.1', copy: 'D.2', blind: 'D.3' });
const DICTATION_MIN_CHOICES = 3;

function openDictation(ctx) {
  const run = ctx.dayFile?.dictation;
  const state = ctx.dictation;
  if (!run || run.ended || !state || run.sittingId !== ctx.sittingId || state.week !== run.week) return null;
  return nextDictationWord(state, { lastWordId: run.lastWordId, repeat: run.retry === true }) ? run : null;
}

// The run's explicit ending (UX audit #4): once every word is drilled, the
// sitting that ran it is served a `dictation-ready` item until it is
// acknowledged with `{ done: true }` — never a ladder item by surprise. It
// reads only the outcome the finishing answer stored on the run, so it needs
// no progress file. `ready` is false while any word is excluded (audit #5).
function dictationEnding(ctx) {
  const run = ctx.dayFile?.dictation;
  if (!run || run.ended !== 'done' || run.readyAt || run.sittingId !== ctx.sittingId) return null;
  const outcome = run.outcome ?? {};
  return {
    id: `${run.id}:ready`, type: 'dictation-ready', source: 'dictation', week: run.week,
    ready: outcome.ready === true, wordCount: outcome.wordCount ?? 0, wordsDone: outcome.wordsDone ?? 0,
    needsRecording: [...(outcome.needsRecording ?? [])], unknown: [...(outcome.unknown ?? [])],
  };
}

const excludedIds = (state, reason) => (state?.excluded ?? []).filter((row) => row.reason === reason).map((row) => row.id);

// Hear the term, pick its spelling. Decoys in order: the lexicon's authored
// `decoys.term` (seeded order), then other list words of any kind, then other
// lexicon terms — deduped, never the answer, so the pick is always the answer
// plus three decoys when the lexicon has that many. Only the first three
// reach `pickTermChoices`, so its own shuffle can never drop an authored one.
const choiceKey = (text) => String(text ?? '').normalize('NFC').trim().toLowerCase();

function dictationChoices(ctx, entry, seed) {
  const listIds = (ctx.dictation?.words ?? []).map((w) => w.id).filter((id) => id !== entry.id);
  const listTerms = listIds.map((id) => ctx.lexicon.entries.get(id)?.term);
  const listSet = new Set(listIds);
  const lexiconTerms = seededShuffle([...ctx.lexicon.entries.values()].filter((other) => other.id !== entry.id && !listSet.has(other.id)).map((other) => other.term), hashString(`${seed}|lexicon`));
  const seen = new Set([choiceKey(entry.term)]);
  const decoys = [];
  for (const term of [...seededShuffle(entry.decoys?.term ?? [], hashString(`${seed}|authored`)), ...listTerms, ...lexiconTerms]) {
    const key = choiceKey(term);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    decoys.push(term);
    if (decoys.length === DICTATION_MIN_CHOICES) break;
  }
  return pickTermChoices({ ...entry, decoys: { ...entry.decoys, term: decoys } }, [], seed).choices;
}

function dictationItem(ctx, run) {
  const state = ctx.dictation;
  const wordId = nextDictationWord(state, { lastWordId: run.lastWordId, repeat: run.retry === true });
  const word = state.words.find((w) => w.id === wordId);
  const entry = ctx.lexicon.entries.get(wordId);
  const id = `${run.id}:${run.index}`;
  // Every step hears the word (audit #2): `channel: 'hear'` and `listen: true`.
  // The header is the list's, not the drill's step trail (audit #7).
  const base = {
    id, source: 'dictation', wordId, dictationStep: word.step, channel: 'hear', listen: true,
    wordIndex: state.words.findIndex((w) => w.id === wordId) + 1, wordCount: state.words.length, wordsDone: state.words.filter((w) => w.done).length,
    // Each word's done flag, in list order, so the header's dots are per word (M8).
    wordsDoneFlags: state.words.map((w) => w.done === true),
    dictation: { step: word.step, blindPasses: word.blindPasses, remaining: state.remaining, total: state.words.length },
  };
  if (word.step === 'match') return { ...base, type: 'choice', task: DICTATION_TASK.match, choices: dictationChoices(ctx, entry, `${ctx.learnerId}|${ctx.day}|${id}`) };
  // The drill's copy / dictation shapes; the blind step is the drill's dictation (audio only).
  return { ...base, type: 'drill', step: word.step === 'copy' ? 'copy' : 'dictation' };
}

/**
 * Opens a dictation run for `sittingId` over `ctx.dictation` (the list's
 * `dictationState`). Allowed before or after the daily goal; never touches
 * the goal, the clock or word status. Replaces any earlier run.
 */
export function startDictation(ctx, { sittingId, review = null }) {
  const state = ctx.dictation;
  if (typeof sittingId !== 'string' || !sittingId) throw new ValidationError('sittingId is required');
  if (!state?.week) throw new ValidationError('no dictation list is set');
  if (state.done) throw new ValidationError('this dictation list is already done');
  if (!state.words.some((w) => !w.done)) throw new ValidationError('this dictation list has no word left to drill');
  const dayFile = clone(ctx.dayFile);
  const number = (dayFile.dictationRuns ?? 0) + 1;
  dayFile.dictationRuns = number;
  dayFile.dictation = { id: `dc${number}`, sittingId, week: state.week, index: 0, lastWordId: null, ended: null, endedAt: null };
  // A review of a finished week (final review I2): its word state lives on
  // the run itself, so the learner's progress file is never touched.
  if (review) dayFile.dictation.review = { words: clone(review.words) };
  return { status: clone(ctx.status), dayFile };
}

function dictationFits(item, response) {
  const keys = keysOf(response);
  const only = (key) => keys.length === 1 && keys[0] === key;
  if (item.type === 'dictation-ready') return only('done') && response.done === true;
  if (only('dontKnow')) return response.dontKnow === true;
  if (only('stop')) return response.stop === true;
  return item.type === 'choice' ? only('choice') && typeof response.choice === 'string' : only('typed') && typeof response.typed === 'string';
}

// Strict spelling (ruling 8): `answersMatch`, the drill's own compare — no
// judge, no model. An empty answer or `dontKnow` is a Don't-know: a miss.
// The blind step's result never carries the answer. Mutates ctx.dayFile.
function respondDictation(ctx, item, itemId, response, at) {
  const run = ctx.dayFile.dictation;
  const state = ctx.dictation;
  const word = state.words.find((w) => w.id === item.wordId);
  const term = ctx.lexicon.entries.get(item.wordId).term;
  const step = word.step;
  const dontKnow = response.dontKnow === true || (typeof response.typed === 'string' && !response.typed.trim());
  if (!dontKnow && item.type === 'choice' && !item.choices.includes(response.choice)) throw new ValidationError('choice is not one of the offered answers');
  const pass = !dontKnow && (item.type === 'choice' ? response.choice === term : answersMatch(response.typed, term, ctx.lexicon?.targetScript));
  const next = applyDictationAttempt({ step, blindPasses: word.blindPasses }, { step, pass, dontKnow }, at);
  const result = { correct: pass, ...(dontKnow ? { dontKnow: true } : {}), ...(step === 'blind' ? {} : { answer: term }) };
  const words = state.words.map((w) => (w.id === word.id ? { ...w, step: next.step, blindPasses: next.blindPasses, done: next.blindPasses >= BLIND_PASSES_TO_FINISH } : w));
  const remaining = words.filter((w) => !w.done).length;
  const nextState = { ...state, words, remaining, finished: remaining === 0, done: remaining === 0 && words.length > 0 && !(state.excluded?.length) };
  if (run.review) run.review.words[word.id] = { step: next.step, blindPasses: next.blindPasses };
  run.index += 1;
  run.lastWordId = word.id;
  // A miss keeps the word (audit #3): the next item is the same word at its new step.
  run.retry = !pass;
  if (nextState.finished) {
    run.ended = 'done'; run.endedAt = at;
    run.outcome = {
      ready: nextState.done, wordCount: words.length, wordsDone: words.filter((w) => w.done).length,
      needsRecording: excludedIds(state, 'needs-recording'), unknown: excludedIds(state, 'unknown-word'),
    };
  }
  ctx.dayFile.items[itemId] = { at, response, result, wordId: item.wordId, task: item.task ?? DICTATION_TASK[step], source: 'dictation', dictationStep: step };
  return {
    status: ctx.status, dayFile: ctx.dayFile, result,
    dictation: { wordId: word.id, week: state.week, step, pass, dontKnow, word: next, remaining, done: nextState.done, state: nextState, review: Boolean(run.review) },
  };
}

/** A course-owned study/check run; never alters the frozen daily plan. */
export function startCourseReview(ctx, { unitId, chosen = [], after = null }) {
  if (typeof unitId !== 'string' || !unitId) throw new ValidationError('course unit is required');
  const ids = [...new Set(chosen)];
  if (!ids.length || ids.some((id) => !ctx.lexicon.entries.has(id) || !ctx.status.words[id] || ctx.status.words[id].state === 'new' || ctx.status.words[id].excluded === true)) throw new ValidationError('course review requires introduced, included cards');
  const dayFile = clone(ctx.dayFile);
  const number = (dayFile.courseReviewRuns ?? 0) + 1;
  dayFile.courseReviewRuns = number;
  dayFile.courseReview = { id: `cr${number}`, unitId, after, index: 0, queue: ids.flatMap((wordId) => [
    { kind: 'flashcard', wordId, front: 'gloss' }, ...VERIFY_TASKS.map((task) => ({ kind: 'graded', wordId, task })),
  ]) };
  return { status: clone(ctx.status), dayFile };
}

function respondCourseReview(ctx, item, response, verdict) {
  const run = ctx.dayFile.courseReview;
  let result = { ok: true };
  if (item.type === 'choice') {
    const correct = gradedCorrect(ctx, item, response, verdict);
    result = gradedResult(ctx, item, correct, verdict);
    if (!correct) {
      ctx.status.words[item.wordId] = applyGraded(wordOf(ctx.status, item.wordId), { source: 'verify', correct: false, day: ctx.day, task: item.task, settings: gradedSettings(ctx.settings) });
      run.queue = [...run.queue.slice(0, run.index + 1), ...run.queue.slice(run.index + 1).filter((t) => t.wordId !== item.wordId)];
    }
  }
  run.index += 1;
  return { result, advance: true };
}

/**
 * Opens a practice run (spec §6 practice menu) once the day is done. Replaces
 * any earlier run; starting one also passes the summary.
 */
export function startPractice(ctx, { mode, help = true, filter = 'introduced', chosen = [], frontSide = 'term' } = {}) {
  // Owner ruling 2026-11-06: flashcard review is open anytime, goal or not.
  if (!practiceModesFor(ctx.lexicon).includes(mode)) throw new ValidationError(`unknown practice mode '${mode}'`);
  if (!PRACTICE_FILTERS.includes(filter)) throw new ValidationError(`unknown practice filter '${filter}'`);
  if (!FRONT_SIDES.includes(frontSide)) throw new ValidationError(`unknown flashcard front side '${frontSide}'`);
  const dayFile = clone(ctx.dayFile);
  const runNumber = (dayFile.practiceRuns ?? 0) + 1;
  const id = `p${runNumber}`;
  const run = buildRun(ctx, dayFile.capabilities, { mode, help: help !== false, filter, chosen: Array.isArray(chosen) ? chosen : [], frontSide }, `${ctx.learnerId}|${ctx.day}|${id}`);
  if (run.queue.length === 0) throw new ValidationError('nothing to practise');
  run.queue = run.queue.map((task, index) => {
    if (task.kind !== 'drill') return task;
    const steps = stepsFor(ctx, task.wordId, dayFile.capabilities);
    return { ...task, steps, drill: { id: `${id}:${index}`, wordId: task.wordId, steps, index: 0, tries: 0, done: false } };
  });
  dayFile.practice = { ...run, id };
  dayFile.practiceRuns = runNumber;
  dayFile.summarySeen = true;
  return { status: clone(ctx.status), dayFile };
}

function quizzedCount(dayFile) {
  return dayFile.rounds.reduce((n, round) => n + round.quiz.passed.length + round.quiz.failed.length, 0);
}

// `quizNow`: the child asked to be quizzed, so words not yet sorted this round
// are quizzed too. Words that failed verify today never are. Recognition only
// (VERIFY_TASKS), whether the stream ended or the child asked.
function startQuiz(ctx, round, { quizNow = false } = {}) {
  const eligible = round.words.filter((id) => {
    const word = wordOf(ctx.status, id);
    const pile = round.stream.latest[id];
    if (word.verifyFailedDay === ctx.day) return false;
    return pile === 'familiar' || pile === 'claimed' || word.notYetCarry === true || (quizNow && !pile);
  });
  round.quiz.queue = VERIFY_TASKS.flatMap((task) => eligible.map((wordId) => ({ wordId, task })));
  round.phase = round.quiz.queue.length ? 'quiz' : 'done';
  if (round.phase === 'done') endRound(ctx, round);
}

// Spec §4 Drill offer: at most one per round, for the round's word whose latest
// sort is Not yet with the most Not-yet sorts, and only while the drill
// estimate still fits the day.
function offerFor(ctx, round) {
  if (round.offerSettled || remainingMs(ctx) < DRILL_MS) return null;
  const ranked = round.words
    .filter((id) => !hasRecoveryPractice(ctx, id) && round.stream.latest[id] === 'notYet' && !round.quiz.passed.includes(id) && !isExcluded(wordOf(ctx.status, id)) && hasEntry(ctx, id))
    .map((id) => [id, round.stream.notYetCount?.[id] ?? 1])
    .sort(([a, x], [b, y]) => (y - x) || a.localeCompare(b));
  return ranked[0]?.[0] ?? null;
}

function endRound(ctx, round) {
  const wordId = offerFor(ctx, round);
  if (!wordId) { finishRound(ctx, round); return; }
  round.phase = 'offer';
  round.offer = { wordId };
}

function finishRound(ctx, round) {
  round.phase = 'done';
  for (const id of round.words) {
    const quizzed = round.quiz.passed.includes(id) || round.quiz.failed.includes(id);
    if (!quizzed && round.stream.latest[id] === 'notYet') ctx.status.words[id] = { ...wordOf(ctx.status, id), notYetCarry: true };
  }
}

function endStreamIfDone(ctx, round) {
  const allSorted = round.words.every((id) => round.stream.latest[id]);
  const anyNotYet = round.words.some((id) => round.stream.latest[id] === 'notYet');
  if (round.stream.queue.length === 0 || (allSorted && !anyNotYet)) startQuiz(ctx, round);
}

function applyStreamSort(ctx, round, pile) {
  const wordId = round.stream.queue[0];
  round.stream.undo = { stream: clone({ ...round.stream, undo: null }), word: clone(wordOf(ctx.status, wordId)), wordId };
  ctx.status.words[wordId] = applySort(wordOf(ctx.status, wordId), pile, ctx.day);
  round.stream.latest[wordId] = pile;
  if (pile === 'notYet') round.stream.notYetCount = { ...round.stream.notYetCount, [wordId]: (round.stream.notYetCount?.[wordId] ?? 0) + 1 };
  round.stream.views += 1;
  round.stream.viewsPer[wordId] = (round.stream.viewsPer[wordId] ?? 0) + 1;
  const queue = round.stream.queue.slice(1);
  const canReturn = round.stream.viewsPer[wordId] < ctx.settings.round.maxPasses;
  if (pile !== 'claimed' && canReturn) {
    const gap = pile === 'notYet' ? NOT_YET_GAP : FAMILIAR_GAP;
    queue.splice(Math.min(gap, queue.length), 0, wordId);
  }
  round.stream.queue = queue;
  endStreamIfDone(ctx, round);
}

// One verify task graded over a holder { queue, index, passed, failed } — a
// round's quiz or a practice Quiz me run. First-miss stop drops the word's
// remaining tasks; a word passes on its last task. Returns true when the
// holder's queue is exhausted.
function gradeVerifyTask(ctx, holder, task, correct) {
  const word = wordOf(ctx.status, task.wordId);
  const lastTaskOfWord = !holder.queue.slice(holder.index + 1).some((t) => t.wordId === task.wordId);
  if (!correct) {
    ctx.status.words[task.wordId] = applyGraded(word, { source: 'verify', correct: false, day: ctx.day, task: task.task, settings: gradedSettings(ctx.settings) });
    holder.failed.push(task.wordId);
    holder.queue = [...holder.queue.slice(0, holder.index + 1), ...holder.queue.slice(holder.index + 1).filter((t) => t.wordId !== task.wordId)];
  } else if (lastTaskOfWord) {
    ctx.status.words[task.wordId] = applyGraded(word, { source: 'verify', correct: true, day: ctx.day, task: task.task, settings: gradedSettings(ctx.settings) });
    holder.passed.push(task.wordId);
  }
  holder.index += 1;
  return holder.index >= holder.queue.length;
}

function gradeQuizTask(ctx, round, task, correct) {
  if (gradeVerifyTask(ctx, round.quiz, task, correct)) afterQuiz(ctx, round);
}

function gradedResult(ctx, item, correct, verdict, response = null) {
  const dontKnow = item.task === SEE_AND_TYPE_TASK && response && gaveUp(response) ? { dontKnow: true } : {};
  return { correct, answer: answerFor(ctx, item), ...dontKnow, ...(verdict ? { score: verdict.score, judge: verdict.judge, ...(verdict.match ? { match: verdict.match } : {}), ...(verdict.near ? { near: true } : {}) } : {}) };
}

// Practice never grades except a Quiz me task (rule 1). Sorts obey rule 2 via
// applySort, so they never lift a word past claimed. Mutates ctx.
function respondPractice(ctx, item, response, verdict) {
  const run = ctx.dayFile.practice;
  if (response.menu === true) {
    run.index = run.queue.length;
    run.ended = 'menu';
    return { result: { ok: true, ended: true }, advance: true };
  }
  const task = run.queue[run.index];
  if (task.kind === 'graded') {
    const correct = gradedCorrect(ctx, item, response, verdict);
    if (gradeVerifyTask(ctx, run, task, correct)) appendPracticeMatch(ctx, run);
    return { result: gradedResult(ctx, item, correct, verdict, response), advance: true };
  }
  if (task.kind === 'match') matchWords(ctx, task.board.pairs.map((pair) => pair.wordId));
  if (task.kind === 'drill') {
    const out = respondDrill(ctx, task.drill, response);
    if (task.drill.done) run.index += 1;
    return out;
  }
  let result = { ok: true };
  if (task.kind === 'flashcard' && response.sort) {
    ctx.status.words[task.wordId] = applySort(wordOf(ctx.status, task.wordId), response.sort, ctx.day);
  } else if (task.kind === 'copy') {
    const term = ctx.lexicon.entries.get(task.wordId).term;
    if (gaveUp(response)) result = gaveUpResult(term, true);
    else {
      result = { correct: answersMatch(response.typed, term, ctx.lexicon?.targetScript), answer: term };
      if (!result.correct) return { result, advance: false };
    }
  } else if (task.kind === 'type-practice') {
    result = gradedResult(ctx, item, gradedCorrect(ctx, item, response, verdict), verdict);
  }
  run.index += 1;
  return { result, advance: true };
}

function matchWords(ctx, wordIds) {
  for (const id of wordIds) if (ctx.status.words[id]) ctx.status.words[id] = markMatched(ctx.status.words[id]);
}

function gradedCorrect(ctx, item, response, verdict) {
  if (item.type === 'copy' && item.task === SEE_AND_TYPE_TASK) {
    // Exact, under the target script's normalize — no judge: the answer is on screen.
    if (gaveUp(response)) return false;
    return answersMatch(response.typed, ctx.lexicon.entries.get(item.wordId).term, ctx.lexicon?.targetScript);
  }
  if (item.type === 'typed') {
    if (!verdict || typeof verdict.pass !== 'boolean') throw new ValidationError('typed answers need a judge verdict');
    return verdict.pass;
  }
  if (response.dontKnow === true) return false;
  if (!item.choices.includes(response.choice)) throw new ValidationError('choice is not one of the offered answers');
  return response.choice === answerFor(ctx, item);
}

function nextIntro(ctx, round) {
  const seeAndType = round.variety === 'see-and-type';
  round.intro = { index: round.intro.index + 1, step: seeAndType ? 'copy' : 'flash' };
  if (round.intro.index < round.newWords.length) return;
  round.phase = 'stream';
  if (seeAndType) startSeeAndTypeQuiz(ctx, round);
}

const NOT_FIT = 'response does not fit this item';
const keysOf = (response) => Object.keys(response ?? {}).filter((key) => response[key] !== undefined);

function validateResponse(item, response) {
  if (!response || typeof response !== 'object' || Array.isArray(response)) throw new ValidationError(NOT_FIT);
  if (item.source === 'dictation') {
    if (!dictationFits(item, response)) throw new ValidationError(NOT_FIT);
    return;
  }
  const keys = keysOf(response);
  const isStream = item.type === 'flashcard' && item.mode === 'stream';
  if (!isStream && keys.includes('undo')) throw new ValidationError('nothing to undo');
  const only = (key) => keys.length === 1 && keys[0] === key;
  if (item.source === 'practice' && only('menu') && response.menu === true) return;
  let fits = false;
  if (item.type === 'flashcard' && item.mode === 'intro') fits = only('seen') && response.seen === true;
  else if (item.type === 'flashcard' && item.mode === 'practice') {
    fits = (only('sort') && PILES.includes(response.sort)) || (only('next') && response.next === true);
  }
  else if (isStream) {
    fits = (only('sort') && PILES.includes(response.sort)) || (only('undo') && response.undo === true)
      || (only('quizNow') && response.quizNow === true);
  } else if (item.type === 'choice') {
    fits = (only('choice') && typeof response.choice === 'string') || (only('dontKnow') && response.dontKnow === true);
  } else if (item.type === 'typed' || item.type === 'copy') fits = only('typed') && typeof response.typed === 'string';
  else if (item.type === 'drill') {
    if (TYPING_STEPS.has(item.step)) fits = only('typed') && typeof response.typed === 'string';
    else if (item.step === 'tiles') fits = only('tiles') && Array.isArray(response.tiles) && response.tiles.every((tile) => typeof tile === 'string');
    else fits = only('done') && response.done === true;
  } else if (['say', 'match', 'listen', 'summary'].includes(item.type)) fits = only('done') && response.done === true;
  else if (item.type === 'drill-offer') fits = only('drill') && (response.drill === 'yes' || response.drill === 'no');
  if (!fits) throw new ValidationError(NOT_FIT);
}

const STATE_OF = (word) => ({ state: word?.state ?? 'new', stage: word?.stage ?? null });

// The ladder's rungs in climbing order. A sorted pile is a rung, a mastered
// word climbs one more per review stage. `notYet` sits with `introduced`: the
// child has met it and not yet placed it.
const RUNG_OF_STATE = Object.freeze({ new: 0, introduced: 1, notYet: 1, familiar: 2, claimed: 3, mastered: 4 });
/** How high a word stands on the ladder (pure). */
export function ladderRank(word) {
  const { state, stage } = STATE_OF(word);
  return (RUNG_OF_STATE[state] ?? 0) + (state === 'mastered' ? Math.max(0, Number(stage) || 0) : 0);
}

function ladderSnapshot(words = {}) {
  const out = {};
  for (const [id, word] of Object.entries(words ?? {})) if ((word?.state ?? 'new') !== 'new') out[id] = STATE_OF(word);
  return out;
}

/**
 * Every word standing higher now than when the day opened (`atOpen.ladder`),
 * biggest climb first, then by word id: `[{wordId, from, to, steps}]`. Null
 * when the day opened before the snapshot existed — the card then leaves the
 * row out rather than counting every known word as climbed from new.
 */
export function ladderMoves(atOpenLadder, words = {}) {
  if (!atOpenLadder || typeof atOpenLadder !== 'object') return null;
  const out = [];
  for (const [wordId, word] of Object.entries(words ?? {})) {
    const from = atOpenLadder[wordId] ?? { state: 'new', stage: null };
    const steps = ladderRank(word) - ladderRank(from);
    if (steps > 0) out.push({ wordId, from, to: STATE_OF(word), steps });
  }
  return out.sort((a, b) => b.steps - a.steps || (a.wordId < b.wordId ? -1 : a.wordId > b.wordId ? 1 : 0));
}

/**
 * Every word whose `state` or `stage` differs between two `status.words` maps
 * (spec §8 `transition` events), in word-id order. Pure; `source` labels them.
 */
export function wordTransitions(beforeWords = {}, afterWords = {}, source) {
  const ids = [...new Set([...Object.keys(beforeWords ?? {}), ...Object.keys(afterWords ?? {})])].sort();
  const out = [];
  for (const wordId of ids) {
    const from = STATE_OF(beforeWords?.[wordId]);
    const to = STATE_OF(afterWords?.[wordId]);
    if (from.state !== to.state || from.stage !== to.stage) out.push({ wordId, from, to, source });
  }
  return out;
}

// What moved a word on this item (spec §8 transition `source`).
function transitionSource(item) {
  if (item.source === 'practice') return 'practice';
  if (item.source === 'recheck') return 'recheck';
  if (item.source === 'verify') return 'verify';
  if (item.type === 'flashcard' && item.mode === 'intro') return 'intro';
  return 'sort';
}

// A graded answer (a verify, recheck or practice Quiz me task) as a record;
// null for everything else, including an ended practice run.
function gradedRecord(item, response, result, verdict) {
  const graded = item.source === 'verify' || item.source === 'recheck' || (['practice', 'course-review'].includes(item.source) && item.graded === true);
  if (!graded || response?.menu === true || typeof result?.correct !== 'boolean') return null;
  return {
    wordId: item.wordId, task: item.task, source: item.source, correct: result.correct,
    ...(verdict ? { score: verdict.score, judge: verdict.judge, ...(verdict.match ? { match: verdict.match } : {}) } : {}),
  };
}

/**
 * Applies one answer. Returns `{ status, dayFile, result, transitions, graded }`:
 * `transitions` lists every word whose state or stage this answer changed, and
 * `graded` is the graded record (or null). A replayed item reports neither.
 */
export function respond(inputCtx, itemId, response = {}, { at, verdict = null, presentedActiveMs = inputCtx.dayFile.activeMs } = {}) {
  if (typeof at !== 'string' || at.length === 0) throw new ValidationError('at is required');
  if (inputCtx.dayFile.items[itemId]) {
    return { status: inputCtx.status, dayFile: inputCtx.dayFile, result: inputCtx.dayFile.items[itemId].result, transitions: [], graded: null };
  }
  const ctx = { ...inputCtx, status: clone(inputCtx.status), dayFile: clone(inputCtx.dayFile) };
  // The service charges the time spent answering before this reducer runs.
  // Validate the item using its presentation budget, then settle with the charged time.
  const item = currentItem({ ...ctx, dayFile: { ...ctx.dayFile, activeMs: presentedActiveMs } });
  if (item.id !== itemId) throw new ValidationError('stale item');
  validateResponse(item, response);
  if (item.type === 'dictation-ready') {
    // Acknowledged: the sitting goes back to wherever it was. Not a day-file item.
    ctx.dayFile.dictation.readyAt = at;
    return { status: ctx.status, dayFile: ctx.dayFile, result: { done: true }, transitions: [], graded: null };
  }
  if (item.source === 'dictation' && response.stop === true) {
    // Stop for now (UX audit #6): the run ends without an answer; progress
    // already on disk stays, and the sitting goes back to its own ladder.
    ctx.dayFile.dictation = { ...ctx.dayFile.dictation, ended: 'stopped', endedAt: at };
    return { status: ctx.status, dayFile: ctx.dayFile, result: { stopped: true }, transitions: [], graded: null };
  }
  if (item.source === 'dictation') return { ...respondDictation(ctx, item, itemId, response, at), transitions: [], graded: null };
  const out = applyResponse(ctx, item, itemId, response, { at, verdict });
  if (ctx.typingRecoveryEnabled) {
    const writes = [];
    for (const [wordId, after] of Object.entries(out.status.words)) {
      const before = inputCtx.status.words[wordId] ?? null;
      if (!isDeepStrictEqual(before, after)) writes.push({ wordId, before, after });
    }
    if (writes.length) recoveryDay(out.dayFile).pendingWordWrites[itemId] = writes;
  }
  return {
    ...out,
    transitions: wordTransitions(inputCtx.status.words, out.status.words, transitionSource(item)),
    graded: gradedRecord(item, response, out.result, verdict),
  };
}

// A task item's record names its word (whenever it has one, e.g. a plain
// flashcard sort) and its task (whenever it has one) independently — a
// flashcard carries a wordId but never a task, and dropping it whenever task
// was absent left the day file (and its trace fallback, spec §8) unable to
// say which word a sort was ever about. Source/reason (for a grown-up to
// re-grade, spec §6) only mean anything once there's a word or task to hang them on.
function itemMeta(item, verdict) {
  const meta = {};
  if (item.wordId) meta.wordId = item.wordId;
  if (item.courseUnitId) meta.courseUnitId = item.courseUnitId;
  if (item.task) meta.task = item.task;
  if (item.wordId || item.task) {
    meta.source = item.source ?? null;
    if (verdict) meta.reason = verdict.reason ?? null;
  }
  return meta;
}

function respondSupported(ctx, item, response) {
  const term = ctx.lexicon.entries.get(item.wordId).term;
  const copy = item.type === 'copy';
  const result = gaveUp(response) ? gaveUpResult(term, copy)
    : { correct: answersMatch(response.typed, term, ctx.lexicon.targetScript), answer: term };
  const before = ctx.status.words[item.wordId];
  const slot = supportSlot(ctx.dayFile, item);
  slot.step = copy && result.correct ? 'audio' : 'done';
  const done = slot.step === 'done';
  const recovery = { ...before.typingRecovery, supportedDay: ctx.day, phase: done ? 'followup' : 'support' };
  const after = { ...before, typingRecovery: recovery };
  // Even a word that waited several days for support owes recognition on the
  // next study day. A Familiar word re-enters through its normal carry round.
  if (done && before.state === 'mastered') after.dueDay = addDays(ctx.day, 1);
  const log = recoveryDay(ctx.dayFile);
  const outcome = result.skipped ? 'skipped' : result.dontKnow ? 'dont-know' : result.correct ? 'correct' : 'incorrect';
  log.outcomes.push(recoveryOutcome(item, ctx.day, recovery, copy ? 'copy' : 'audio', outcome));
  ctx.status.words[item.wordId] = after;
  return result;
}

function respondRecheck(ctx, item, response, verdict) {
  const before = wordOf(ctx.status, item.wordId);
  const correct = gradedCorrect(ctx, item, response, verdict);
  const near = !correct && verdict?.near === true;
  const typed = TYPED_TASKS.includes(item.task);
  const independent = item.id === `recovery:${item.wordId}:followup`;
  let word = near ? before : applyGraded(before, { source: 'recheck', correct, day: ctx.day,
    task: item.task, settings: gradedSettings(ctx.settings) });
  if (!independent) ctx.dayFile.rechecks.answered[item.wordId] = { task: item.task, correct, ...(near ? { near: true } : {}) };
  const result = gradedResult(ctx, item, correct, verdict, response);
  if (ctx.typingRecoveryEnabled) {
    const log = recoveryDay(ctx.dayFile);
    const recovery = before.typingRecovery;
    const outcome = correct ? 'correct' : gaveUp(response) ? 'dont-know' : 'incorrect';
    if (independent) {
      log.outcomes.push(recoveryOutcome(item, ctx.day, recovery, 'followup', outcome));
      if (correct) word = { ...word, typingRecovery: null };
    }
    if (typed && !correct) {
      const order = log.outcomes.filter(e => e.kind === 'origin').length;
      word = queueTypingRecovery(word, { day: ctx.day, order, task: item.task, outcome });
      log.outcomes.push(recoveryOutcome(item, ctx.day, word.typingRecovery, 'origin', outcome));
    } else if (!typed && recovery?.phase === 'followup' && recovery.supportedDay < ctx.day) {
      if (correct && readyForSignOff(word) && !recovery.recognitionPassedDay) {
        word = { ...word, typingRecovery: { ...recovery, recognitionPassedDay: ctx.day } };
        log.outcomes.push(recoveryOutcome(item, ctx.day, recovery, 'eligible', 'correct'));
      } else if (!correct && recovery.recognitionPassedDay) {
        word = { ...word, typingRecovery: { ...recovery, recognitionPassedDay: null } };
      }
    }
  }
  ctx.status.words[item.wordId] = word;
  return result;
}

function applyResponse(ctx, item, itemId, response, { at, verdict }) {
  let result = { ok: true };

  if (item.source === 'course-review' || item.source === 'practice' || item.type === 'drill') {
    const { result: stepResult, advance } = item.source === 'course-review'
      ? respondCourseReview(ctx, item, response, verdict)
      : item.source === 'practice'
      ? respondPractice(ctx, item, response, verdict)
      : respondDrill(ctx, openDrill(ctx), response);
    // A retry is not stored: the same item id must accept the next attempt.
    if (!advance) return { status: ctx.status, dayFile: ctx.dayFile, result: stepResult };
    result = stepResult;
  } else if (item.type === 'summary') {
    ctx.dayFile.summarySeen = true;
  } else if (item.source === 'typing-recovery') {
    result = respondSupported(ctx, item, response);
  } else if (item.source === 'recheck') {
    result = respondRecheck(ctx, item, response, verdict);
  } else {
    const round = openRound(ctx);
    if (!round) throw new ValidationError('stale item');
    if (item.type === 'flashcard' && item.mode === 'intro') {
      const met = introduce(wordOf(ctx.status, item.wordId), ctx.day);
      ctx.status.words[item.wordId] = round.extra && wordOf(ctx.status, item.wordId).state === 'new' ? { ...met, introducedExtra: true } : met;
      round.intro.step = 'copy';
    } else if (item.type === 'copy' && !item.task) {
      const term = ctx.lexicon.entries.get(item.wordId).term;
      if (gaveUp(response)) result = gaveUpResult(term, true);
      else {
        const correct = answersMatch(response.typed, term, ctx.lexicon?.targetScript);
        result = { correct, answer: term };
        if (!correct) return { status: ctx.status, dayFile: ctx.dayFile, result };
      }
      if (round.variety === 'see-and-type') {
        // No flash card: the copy IS the introduction.
        const met = introduce(wordOf(ctx.status, item.wordId), ctx.day);
        ctx.status.words[item.wordId] = round.extra && wordOf(ctx.status, item.wordId).state === 'new' ? { ...met, introducedExtra: true } : met;
        nextIntro(ctx, round);
      } else if (ctx.dayFile.capabilities?.microphone === true && ctx.media?.[item.wordId]?.audio === true) round.intro.step = 'say';
      else nextIntro(ctx, round);
    } else if (item.type === 'say') {
      nextIntro(ctx, round);
    } else if (item.type === 'match') {
      matchWords(ctx, round.match.wordIds);
      endRound(ctx, round);
    } else if (item.type === 'drill-offer') {
      round.offerSettled = true;
      if (response.drill === 'yes') (ctx.dayFile.drills ??= []).push(newDrill(ctx, round.offer.wordId, 'offer'));
      finishRound(ctx, round);
    } else if (item.type === 'flashcard') {
      if (response.undo === true) {
        if (!round.stream.undo) throw new ValidationError('nothing to undo');
        ctx.status.words[round.stream.undo.wordId] = round.stream.undo.word;
        round.stream = round.stream.undo.stream;
        // The restored card re-renders under the undone sort's item id; drop
        // that record so the child's next sort is applied, not replayed. The
        // undo itself is not stored (its id is no longer the current card).
        delete ctx.dayFile.items[`${round.id}:s:${round.stream.views}`];
        return { status: ctx.status, dayFile: ctx.dayFile, result: { undone: true } };
      }
      if (response.quizNow === true) startQuiz(ctx, round, { quizNow: true });
      else applyStreamSort(ctx, round, response.sort);
    } else {
      const correct = gradedCorrect(ctx, item, response, verdict);
      gradeQuizTask(ctx, round, round.quiz.queue[round.quiz.index], correct);
      result = gradedResult(ctx, item, correct, verdict, response);
    }
  }
  ctx.dayFile.items[itemId] = { at, response, result, ...itemMeta(item, verdict) };
  settleDay(ctx, at);
  return { status: ctx.status, dayFile: ctx.dayFile, result };
}
