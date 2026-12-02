/**
 * Which round comes next (spec §4 Rounds, Order, Time estimates). Shrink-to-fit:
 * a round starts only if its estimate fits the day's remaining active time, so
 * the quiz at its end is never what the cap cuts off.
 */
import { isExcluded, isUnsettled } from "./mastery.mjs";

import { hashString, seededShuffle } from "./checkItem.mjs";

export const ESTIMATE_MS = Object.freeze({ recheckChoice: 15000, recheckTyped: 30000, newWord: 138000, carryWord: 61000 });
const CARRY_STATES = ['notYet', 'introduced', 'familiar', 'claimed'];
const CARRY_RANK = { notYet: 0, introduced: 1, familiar: 1, claimed: 2 };

export function newAllowance({ words, day, settings }) {
  // A word learned on request (Learn more, ruling 2026-09-23) is extra: it
  // never counts against the goal's newPerDay, today's or tomorrow's, nor
  // fills the working set that would otherwise starve tomorrow's goal.
  const all = Object.values(words ?? {}).filter((word) => word?.introducedExtra !== true);
  // A grown-up's Mark mastered is not an introduction the child did today.
  const introducedToday = all.filter((word) => word.introducedDay === day && word.introducedBy !== 'admin').length;
  const unsettled = all.filter(isUnsettled).length;
  return Math.max(0, Math.min(settings.batch.newPerDay - introducedToday, settings.batch.workingSet - unsettled));
}

export function carryCandidates(words, day, roundedToday) {
  return Object.entries(words ?? {})
    .filter(([id, word]) => !isExcluded(word) && CARRY_STATES.includes(word.state) && word.introducedDay && word.introducedDay < day
      && !roundedToday.has(id) && word.verifyFailedDay !== day)
    .sort(([a, x], [b, y]) => (CARRY_RANK[x.state] - CARRY_RANK[y.state]) || a.localeCompare(b))
    .map(([id]) => id);
}

export function planNextRound({ words, pool = [], day, roundedToday = new Set(), settings, remainingMs, roundNumber, canCarry = () => true }) {
  const size = settings.round.size;
  const carry = carryCandidates(words, day, roundedToday).filter(canCarry);
  const allowance = newAllowance({ words, day, settings });
  const fresh = pool.filter((id) => !roundedToday.has(id) && !isExcluded(words?.[id])).slice(0, allowance);
  const id = `r${roundNumber}`;

  if (carry.length >= 2 || (carry.length >= 1 && fresh.length < 2)) {
    let n = Math.min(size, carry.length);
    while (n >= 1 && n * ESTIMATE_MS.carryWord > remainingMs) n -= 1;
    return n >= 1 ? { id, kind: 'carry', words: carry.slice(0, n), newWords: [] } : null;
  }
  const held = carry;
  let n = Math.min(fresh.length, size - held.length);
  while (n >= 2 && n * ESTIMATE_MS.newWord + held.length * ESTIMATE_MS.carryWord > remainingMs) n -= 1;
  if (n < 2) return null;
  const newWords = fresh.slice(0, n);
  return { id, kind: 'new', words: [...newWords, ...held], newWords };
}

/**
 * Learn more words (owner ruling 2026-09-23: never block extra learning;
 * credit stays capped at the daily goal). The next new words in pool (batch)
 * order, at most round.size and newPerDay, for one guided round the child
 * asked for. Neither the goal's allowance nor the session cap limits it, and a
 * lone leftover word is still a round. Pure.
 */
export function extraNewWords({ words, pool = [], roundedToday = new Set(), settings }) {
  const size = Math.max(1, Math.min(settings.round.size, settings.batch.newPerDay));
  return pool.filter((id) => (words?.[id]?.state ?? 'new') === 'new' && !roundedToday.has(id) && !isExcluded(words?.[id])).slice(0, size);
}

/**
 * The order new words are introduced in (config `batch.order`, owner ruling
 * 2026-09-23: config-driven, random by default). `random` shuffles each deck's
 * words once per learner — seeded by learner and deck, so the order is the same
 * every day and every reopen, and two learners meet a deck differently. Decks
 * keep their sequence (an earlier deck's words still come first); `deck` keeps
 * the deck file's authored order. Pure.
 */
export function orderNewWords(groups = [], { order = 'random', learnerId = '' } = {}) {
  const out = [];
  for (const { deckId, ids = [] } of groups) {
    const fresh = ids.filter((id) => !out.includes(id));
    out.push(...(order === 'deck' ? fresh : seededShuffle(fresh, hashString(`${learnerId}|${deckId}|new-order`))));
  }
  return out;
}
