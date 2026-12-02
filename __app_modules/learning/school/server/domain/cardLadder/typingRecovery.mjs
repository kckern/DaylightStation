import { typedAnswers } from './admin.mjs';
import { readyForSignOff, TYPED_TASKS } from './mastery.mjs';

const STUDY_DAY = /^\d{4}-\d{2}-\d{2}$/;
const PHASES = new Set(['support', 'followup']);
const ORIGIN_TASKS = new Set(TYPED_TASKS);
const ORIGIN_OUTCOMES = new Set(['dont-know', 'incorrect']);

function studyDay(value) {
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString().slice(0, 10);
  return typeof value === 'string' && STUDY_DAY.test(value) ? value : null;
}

/** Read a saved recovery cycle. Legacy words and invalid cycles have no recovery. */
export function normalizeTypingRecovery(raw) {
  const queuedDay = studyDay(raw?.queuedDay);
  if (!queuedDay || !PHASES.has(raw.phase) || !Number.isSafeInteger(raw.queuedOrder) || raw.queuedOrder < 0
    || !ORIGIN_TASKS.has(raw.originTask) || !ORIGIN_OUTCOMES.has(raw.originOutcome)) return null;
  return {
    phase: raw.phase,
    queuedDay,
    queuedOrder: raw.queuedOrder,
    supportedDay: studyDay(raw.supportedDay),
    recognitionPassedDay: studyDay(raw.recognitionPassedDay),
    originTask: raw.originTask,
    originOutcome: raw.originOutcome,
  };
}

/** Preserve the first miss while support is pending. A failed follow-up starts a new cycle. */
export function queueTypingRecovery(word, { day, order, task, outcome }) {
  const current = normalizeTypingRecovery(word.typingRecovery);
  if (current?.phase === 'support') return { ...word, typingRecovery: current };
  return {
    ...word,
    typingRecovery: normalizeTypingRecovery({
      phase: 'support', queuedDay: day, queuedOrder: order, originTask: task, originOutcome: outcome,
    }),
  };
}

const MAX_DAILY_SLOTS = 3;
const recoveryItemId = (wordId, step) => `recovery:${wordId}:${step}`;

/** Post-goal practice and dictation cannot enroll an already completed day. */
export function pilotAppliesToDay(enabled, dayFile) {
  return enabled === true && (!dayFile.doneAt || Boolean(dayFile.typingRecovery));
}

export function recoveryDay(dayFile) {
  return dayFile.typingRecovery ??= { slots: [], outcomes: [], pendingWordWrites: {} };
}

export function recoveryOutcome(item, day, recovery, kind, result) {
  return {
    itemId: item.id, wordId: item.wordId, kind, result, day, task: item.task ?? null,
    cycle: { wordId: item.wordId, queuedDay: recovery.queuedDay, queuedOrder: recovery.queuedOrder },
  };
}

/** After due rechecks, offer the oldest eligible independent check or supported word. */
export function selectRecoveryItem(ctx) {
  const { dayFile, day } = ctx;
  const slots = dayFile.typingRecovery?.slots ?? [];
  const words = Object.entries(ctx.status.words).filter(([id, word]) =>
    word.typingRecovery && !word.excluded && ctx.media?.[id]?.audio === true
      && (!ctx.lexicon || ctx.lexicon.entries.has(id)))
    .sort(([a, x], [b, y]) => x.typingRecovery.queuedDay.localeCompare(y.typingRecovery.queuedDay)
      || x.typingRecovery.queuedOrder - y.typingRecovery.queuedOrder || a.localeCompare(b));
  const independent = words.find(([id, word]) => {
    const recovery = word.typingRecovery;
    const answered = dayFile.rechecks.answered[id];
    return recovery.phase === 'followup' && recovery.supportedDay && recovery.supportedDay < day
      && recovery.recognitionPassedDay && readyForSignOff(word)
      && !ORIGIN_TASKS.has(answered?.task) && !dayFile.items[recoveryItemId(id, 'followup')];
  });
  if (independent) {
    const [wordId] = independent;
    return { id: recoveryItemId(wordId, 'followup'), wordId, type: 'typed', source: 'recheck', task: '1.4' };
  }
  const candidates = words.filter(([wordId, word]) => {
    const slot = slots.find(s => s.wordId === wordId);
    return word.typingRecovery.phase === 'support' && (slot ? slot.step !== 'done' : slots.length < MAX_DAILY_SLOTS)
      && !(dayFile.drills ?? []).some(drill => drill.wordId === wordId && !drill.excluded);
  });
  // Finish a reserved slot before assigning another, even when an older
  // word's recording has just become available. A copy from a prior day
  // also leaves an audio step to resume.
  const supported = candidates.find(([id]) => slots.some(slot => slot.wordId === id))
    ?? candidates.find(([, word]) => word.typingRecovery.supportedDay)
    ?? candidates[0];
  if (!supported) return null;
  const [wordId, word] = supported;
  // A waiting support cycle with a supportedDay has already passed its copy,
  // including when that copy was on a previous day.
  const step = slots.find(s => s.wordId === wordId)?.step ?? (word.typingRecovery.supportedDay ? 'audio' : 'copy');
  return {
    id: recoveryItemId(wordId, step), wordId, type: step === 'copy' ? 'copy' : 'typed', source: 'typing-recovery',
    ...(step === 'audio' ? { task: '1.4' } : {}),
  };
}

export function supportSlot(dayFile, item) {
  const { slots } = recoveryDay(dayFile);
  let slot = slots.find(s => s.wordId === item.wordId);
  if (!slot) {
    slot = { wordId: item.wordId, step: item.type === 'copy' ? 'copy' : 'audio',
      copyItemId: recoveryItemId(item.wordId, 'copy'), audioItemId: recoveryItemId(item.wordId, 'audio') };
    slots.push(slot);
  }
  return slot;
}

const PILOT_COMPLETED_DAYS = 10;
const ATTEMPT_RESULTS = new Set(['correct', 'incorrect', 'dont-know']);

function typedResult(answer) {
  if (answer.correct === true) return 'correct';
  return answer.judge === 'dont-know' || !answer.typed.trim() ? 'dont-know' : 'incorrect';
}

// Opening a sitting or being shown a prompt need not involve any study.
// A first answer can be saved before the active-time counter starts.
function hasStudyActivity(file) {
  return Boolean(file.doneAt) || file.activeMs > 0
    || Object.entries(file.items ?? {}).some(([id, row]) => id !== 'summary' && row?.response && !row.response.menu)
    || (file.typingRecovery?.outcomes ?? []).some(event => event.kind !== 'served');
}

/** Save each step once and return the cycle only on its first independent attempt. */
function recordCycleOutcome(cycles, event, day, studyDateOrder) {
  const queuedDay = studyDay(event.cycle?.queuedDay);
  if (!queuedDay || !event.wordId || event.wordId !== event.cycle.wordId) return;
  const { wordId, kind, task, result } = event;
  const { queuedOrder } = event.cycle;
  const key = JSON.stringify([wordId, queuedDay, queuedOrder]);
  if (!cycles.has(key)) cycles.set(key, { wordId, queuedDay, queuedOrder });
  const cycle = cycles.get(key);
  if (kind === 'eligible') cycle.eligibleDay ??= day;
  if (kind === 'served') cycle.servedDay ??= day;
  if (kind === 'origin' || kind === 'copy' || kind === 'audio') cycle[kind] ??= { day, task, result };
  if (kind !== 'followup' || task !== '1.4' || !ATTEMPT_RESULTS.has(result) || cycle.followup) return;
  const supportedDay = cycle.audio?.day ?? cycle.copy?.day;
  const elapsedStudyDays = supportedDay ? studyDateOrder.get(day) - studyDateOrder.get(supportedDay) : null;
  cycle.followup = { day, result, elapsedStudyDays };
  return cycle;
}

/** The first ten completed pilot days, across sittings and package history. */
export function summarizeTypingRecovery(days) {
  const summary = {
    completedDays: 0, eligible: 0, reached: 0, attempted: 0, passed: 0, deferred: 0, dontKnow: 0, incorrect: 0,
    matchedAudioComparisons: [], englishCueAfterAudio: { attempted: 0, passed: 0 }, dailyTimes: [], cycles: [],
  };
  if (!days.some(file => file.typingRecovery)) return summary;
  const studyDateOrder = new Map();
  const cycles = new Map();
  const priorAudio = new Map();
  const passedAudio = new Set();
  const ordered = [...days].sort((a, b) => studyDay(a.day).localeCompare(studyDay(b.day)));
  for (const file of ordered) {
    const day = studyDay(file.day);
    if (!studyDateOrder.has(day) && hasStudyActivity(file)) studyDateOrder.set(day, studyDateOrder.size);
    const pilot = file.typingRecovery;
    const completed = Boolean(file.doneAt);
    const rechecks = typedAnswers(file).filter(a => a.source === 'recheck' && typeof a.correct === 'boolean');
    if (pilot) {
      summary.dailyTimes.push({ day, activeMs: file.activeMs ?? null, completed });
      if (completed) summary.completedDays++;
      // English is scheduled on a later study day than the independent pass.
      for (const answer of rechecks) {
        if (answer.task !== '3.3' || !passedAudio.has(answer.wordId)) continue;
        summary.englishCueAfterAudio.attempted++;
        if (answer.correct) summary.englishCueAfterAudio.passed++;
      }
      for (const event of pilot.outcomes ?? []) {
        const cycle = recordCycleOutcome(cycles, event, day, studyDateOrder);
        if (event.kind === 'origin') passedAudio.delete(event.wordId);
        if (!cycle) continue;
        if (cycle.followup.result === 'correct') passedAudio.add(cycle.wordId);
        const prior = priorAudio.get(cycle.wordId);
        if (prior) summary.matchedAudioComparisons.push({
          wordId: cycle.wordId, queuedDay: cycle.queuedDay, queuedOrder: cycle.queuedOrder,
          priorDay: prior.day, priorResult: prior.result, followupDay: day, followupResult: cycle.followup.result,
          elapsedStudyDays: cycle.followup.elapsedStudyDays,
        });
      }
    }
    if (summary.completedDays === PILOT_COMPLETED_DAYS) break;
    for (const answer of rechecks) {
      if (answer.task === '1.4') priorAudio.set(answer.wordId, { day, result: typedResult(answer) });
    }
  }
  summary.cycles = [...cycles.values()];
  for (const cycle of summary.cycles) {
    if (cycle.eligibleDay) summary.eligible++;
    if (cycle.servedDay) summary.reached++;
    if (cycle.followup) {
      summary.attempted++;
      if (cycle.followup.result === 'correct') summary.passed++;
      else if (cycle.followup.result === 'dont-know') summary.dontKnow++;
      else summary.incorrect++;
    } else if (cycle.eligibleDay) summary.deferred++;
  }
  return summary;
}
