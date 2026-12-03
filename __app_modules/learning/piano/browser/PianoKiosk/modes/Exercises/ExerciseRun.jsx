import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import getLogger from '../../../../../../../frontend/src/lib/logging/Logger.js';
import { PianoKeyboard } from '../../../components/PianoKeyboard.jsx';
import { resolveBoardRange, getNoteName } from '../../../noteUtils.js';
import { usePianoMidi, usePianoMidiNotes } from '../../PianoMidiContext.jsx';
import { usePianoUser } from '../../PianoUserContext.jsx';
import PianoEmpty from '../../PianoEmpty.jsx';
import { usePianoKioskConfigOptional } from '../../PianoConfig.jsx';
import { usePianoExitGesture } from '../../../game-platform/input/usePianoExitGesture.js';
import { SkeletonStage } from '../../Skeleton.jsx';
import {
  assessmentProgress,
  createAssessmentAttempt,
  createAssessmentRuntime,
} from '../../../performance/assessmentSession.js';
import {
  buildPianoAttemptEvidence,
  pianoAssessmentTelemetry,
  pianoAttemptClient,
  pianoPersistenceOutcome,
} from '../../../performance/attemptEvidence.js';
import DrillProgress, { DrillPlacard } from './DrillProgress.jsx';
import { deckSets, deckProjection, deckWindow } from './deckProgress.js';
import ExerciseNotation from './ExerciseNotation.jsx';
import { timedRunPresentation } from './timedRunPresentation.js';
import { assessmentVerdicts, verdictSummary, timedRunSummary, roundScore } from '../../../performance/timedVerdicts.js';
import { timedTarget, timedWindowMs } from '../../../performance/timedJudge.js';
import KeysAsk from './KeysAsk.jsx';
import ScorePassage from './ScorePassage.jsx';
import { titleFromScoreId } from '../SheetMusic/scoreTitle.js';
import { SvgSequenceStaff, sequenceStaffViewBox } from "../../../../../../../__capabilities/music-notation/browser/renderers/SvgSequenceStaff.jsx";
import { prepareExerciseAssessment } from './assessment.js';
import { resolveExerciseRunAccess } from './authorization.js';
import {
  accidentalForKey,
  instanceKeySignature,
  clefForInstance,
  deriveRunTier,
  eventsToStaffNotes,
  staffFitsAsk,
} from './runPresentation.js';
import { askTupleFor, deriveStage } from '../../../ask/askSchema.js';
import useRepCompletionHold, { REP_HOLD_MS } from './useRepCompletionHold.js';
export { REP_HOLD_MS };
import { nextHuntState, huntingArmed, NO_HUNT } from './stuckLadder.js';
import { useMetronomeClick } from '../SheetMusic/useMetronomeClick.js';
import { resolveClickLead, logClickAnchored } from '../SheetMusic/clickLead.js';
import { audioContext } from '../SheetMusic/click.js';
import CountInOverlay from '../SheetMusic/CountInOverlay.jsx';
import CountUpOverlay from '../SheetMusic/CountUpOverlay.jsx';
import { beatLoopPosition, BEAT_LOOP_LEAD_MS } from './beatLoop.js';
import { rhythmNotes, rhythmScoreVerdicts, toRhythmExpectation } from './rhythmOnly.js';
import useRunDemonstration from './useRunDemonstration.js';
import { withoutEchoes } from '../../midiEchoLedger.js';
import { isRisingEdge } from '../SheetMusic/pedalEdge.js';
import { exerciseCountInPlan, countdownPresentation, countUpPresentation, askPace, countInSentence } from '../SheetMusic/countIn.js';
import { detectEntryShift, lateEntryWaitUntil, entryShiftSentence, entryShiftReason, missedCue, missedCueDueAt } from '../../../performance/entryShift.js';
import { tallyWrongs, troubleSpots } from './scoreTroubleSpots.js';
import Icon from '../../../ui/icons/Icon.jsx';
import './Exercises.scss';

const NO_FEEDBACK_NOTES = new Map();
const EMPTY_SNAPSHOT = Object.freeze({ status: 'prepared', result: null, musicalInput: false });

/**
 * The surface's own windows. A requirement's `policy` is layered over these.
 *
 * `windowFraction` / `windowMinMs` / `windowMaxMs` put every TIMED run on this
 * surface (a cued exercise, and a cued score passage, practice or challenge) on
 * the judge's gap-relative policy: each beat's window is 40% of the gap to its
 * nearest neighbour, clamped to 80..400 ms, and a right note outside it is
 * recorded on its own beat as early/late rather than cascading onto the next
 * one (performance/timedJudge.js). The fixed `matchWindowMs`/`missWindowMs`
 * stay for any requirement that turns the fraction off, and the untimed
 * matchers ignore all of these.
 */
/** Scheduler headroom before the first anchored click (tick 100 ms + margin). */
export const CLICK_PREROLL_MS = 150;
/**
 * A LEARN PASSAGE'S START IS BEAT ONE OF ITS COUNT (2026-11-24).
 *
 * A key or pedal pressed on the piano feels like a downbeat, so it IS the count's
 * first click: the run starts at the press itself (`downbeatAt`), the click grid
 * is anchored there (its first beat already past, so it is not sounded over the
 * press), and the count reads press, 2, 3, 4, play. A key held through the count
 * is ignored until it is struck again. A start that did not come from the piano
 * (a missed-cue restart, `startOnReady`) keeps a pre-roll of min(one click,
 * START_GAP_MAX_MS) and sounds every click.
 */
export const START_GAP_MAX_MS = 600;

/**
 * A cued Learn take whose first note never came in on the cue goes back to the count
 * on its own, up to this many times in a row, then plays on as it always did. A missed
 * cue is not a take: scoring the rest of a take that was lost at the start only teaches
 * the child to play behind the click.
 */
export const MAX_CUE_RESTARTS = 3;
/** The breath between the missed cue and the count starting again. */
const CUE_RESTART_PAUSE_MS = 900;
/** How long past the cue window the onset log is read, so a note at the window's edge is already in it. */
const CUE_LOG_MARGIN_MS = 150;
/** The oldest MIDI stamp a start press is trusted at: older (or in the future) is a stale or foreign clock. */
const PRESS_STAMP_MAX_AGE_MS = 1000;
/**
 * A cued Learn take does not arm in its first moments. The key that dismissed the last result card is
 * often the song's first note and the child plays straight on (Jingle Bells: E E E), so the next E armed
 * the new count-in 60-150 ms after the run appeared, and the count was nearly over by the time the child
 * looked up (2026-11-29). A press this soon after the run is installed is ignored, like a count-in press.
 * The host opts in with `armSettleMs` (LearnLab passes 500 ms); a bare run arms on its first key.
 */
const DEFAULT_POLICY = Object.freeze({
  matchWindowMs: 220, missWindowMs: 420, timingToleranceMs: 80, timingWindowMs: 320,
  windowFraction: 0.4, windowMinMs: 80, windowMaxMs: 400,
});

/**
 * The policy one attempt is judged with: the surface defaults, the
 * requirement's own policy over them, and — for a score played below full
 * tempo (Learn's slowed steps scale the score's tempo map) — that tempo, so
 * the judge widens the window cap by 100 / tempoPercent. A bank instance, and
 * a score at full tempo, keep the plain 400 ms cap.
 */
export function runAttemptPolicy(requirement, score = null) {
  const policy = { ...DEFAULT_POLICY, ...(requirement?.policy ?? {}) };
  const tempoPercent = Number(score?.tempoPercent);
  if (Number.isFinite(tempoPercent) && tempoPercent > 0 && tempoPercent < 100) policy.tempoPercent = tempoPercent;
  return policy;
}

/**
 * The two statuses that carry a JUDGED attempt — one a child played and this
 * surface is entitled to report an outcome for.
 *
 * `completed` is every note eventually accounted for. `timeout` is the stall
 * below: a challenge that was started, took real notes, and then stopped. Both
 * are outcomes; `aborted` (an unmount) is not, and is
 * deliberately absent — a walk-away has nothing to judge.
 */
const JUDGED_STATUSES = Object.freeze(new Set(['completed', 'timeout']));

/**
 * How long a started FREE challenge may sit with no note-on before it is judged
 * as it stands.
 *
 * A free attempt cannot fail on its own. The cursor matcher produces no misses
 * — there is no beat to be late for — so completeness only ever rises, and a
 * completeness-only rubric (every tier 0-2 level, D9) is satisfied the instant
 * the last note lands and at no point before it. A child who cannot play the
 * ask therefore sits on a `running` attempt forever: no result, no fail panel,
 * no way down the ladder, and Exit costs them the game they earned.
 *
 * The stall is what ends it. Twenty seconds is long enough that a child working
 * a hard passage out under their hands is never interrupted (the clock resets
 * on every note-on, so thinking between notes is free) and short enough that
 * being stuck is over before it becomes being stranded.
 *
 * It does NOT run before the first note: an attempt with no musical input in it
 * is an abandonment, not a failure, and moving the ladder on those would let a
 * child reach the unfailable floor by walking away `retriesBeforeDegrade`
 * times without touching a key. Cued asks are excluded because they already
 * fail on their own — the timed matcher misses notes that never arrive.
 *
 * It does not touch D9's unfailable floor, and does not need a carve-out to
 * avoid it: no criterion is added, and the built-in floor's ask is ONE lit key,
 * so the note that arms it is the note that completes it. There is no interval
 * during which that attempt can be stalled.
 */
const FREE_STALL_MS = 20000;
/** A recall hint must arrive with enough time left to use it before the stall. */
const HINT_REVEAL_MS = 12000;
/**
 * How long a resolved staff stays up before the host is told. `onPassed` and
 * `onFailed` used to fire in the very commit that made the result judged, so
 * the host swapped the card before the final note's verdict was ever painted
 * and the child never saw the last note confirmed. The staff holds this long
 * (long enough to read the colour and see one swell), input is ignored, and
 * only then does the host hear about it.
 */
export const RESOLVE_HOLD_MS = 700;
/** A passed Bronze or Silver take with trouble spots keeps its badges up this long, or until any piano key (the pass is already recorded). */
export const TROUBLE_HOLD_MS = 6000;
/**
 * How long a failed take's result card must have been on screen before a key
 * takes its action. The host's action (a slower tempo, one hand, fewer bars)
 * arrives with the card, when the hold above has fired; a child who plays on
 * past the last note would otherwise be switched onto the help step by a note
 * that was never an answer to the card. Counted from the hold firing.
 */
export const RESULT_ARM_MS = 700;
/** The swell on the confirmed notes lasts this long, then the notes settle. */
const RESOLVE_PULSE_MS = 280;

/**
 * How long metronome practice clicks at a piano nobody is sitting at.
 *
 * The pre-pulse exists so the grid is audible BEFORE the first note (the first
 * note is what starts the run, so a click that waits for `running` arrives
 * after the moment it exists to guide). Nothing stopped it: a kiosk left on this
 * screen clicked until someone closed the tab. Once it stops there is nothing
 * to resume — a child arms by playing, and the run brings its own click.
 */
const PRE_PULSE_LIMIT_MS = 60000;

/**
 * When the first beat's hit window opens, on the attempt's clock. An onset
 * stamped before it is a count-in gesture, not a note of the run.
 */
function firstWindowOpensAt(attempt) {
  const events = attempt?.expectation?.events ?? [];
  const index = events.findIndex((event) => event.notes.length);
  const start = (attempt?.startedAt ?? 0) + (attempt?.leadInMs ?? 0);
  if (index < 0) return start;
  const opens = timedTarget(attempt, events[index]) - timedWindowMs(attempt, index);
  return Number.isFinite(opens) ? opens : start;
}

/**
 * Is the hit window of the event the clock cursor is on open at `nowMs`?
 * `undefined` when there is no cursor to light (count-in, prepared, done, or a
 * rest): renderers then draw their cursor exactly as they always have.
 */
export function timedWindowOpen(attempt, cursorIndex, nowMs) {
  const events = attempt?.expectation?.events ?? [];
  const event = events[cursorIndex];
  if (!event || !event.notes.length || !Number.isFinite(attempt?.startedAt)) return undefined;
  // ANY beat's window, not only the cursor's. The clock cursor moves on at the
  // next onset, but that note's window opens before it — asking only about the
  // cursor's event dimmed the lane during the early half of every window, i.e.
  // told the child "not now" at a moment an on-time note would have counted.
  return events.some((candidate, index) => candidate.notes.length
    && Math.abs(nowMs - timedTarget(attempt, candidate)) <= timedWindowMs(attempt, index));
}

/** One decimal of a second, as a child is told it: 450 ms → "0.5". */
const seconds = (ms) => (Math.abs(ms) / 1000).toFixed(1);

/**
 * WHY A TIMED RUN FAILED, WHEN IT WAS THE TIMING — the result line for a run
 * that played every right note but not on the click (`timedRunSummary` kind
 * `timing`). Any other summary answers null and the caller keeps its own copy.
 */
export function timingSentence(summary, totalNotes) {
  if (summary?.kind !== 'timing') return null;
  const { late = 0, early = 0, offbeat = 0, medianDriftMs = null } = summary;
  const drift = Number.isFinite(medianDriftMs) && seconds(medianDriftMs) !== '0.0' ? seconds(medianDriftMs) : null;
  if (late && !early) {
    return `Every note was right, but ${late} of ${totalNotes} came late${drift && medianDriftMs > 0 ? ` — about ${drift} s behind the click` : ''}.`;
  }
  if (early && !late) {
    return `Every note was right, but ${early} of ${totalNotes} came early${drift && medianDriftMs < 0 ? ` — about ${drift} s ahead of the click` : ''}.`;
  }
  if (offbeat) return `Every note was right, but ${offbeat} of ${totalNotes} were off the beat.`;
  return `Every note was right, but not quite on the click${drift ? ` — about ${drift} s ${medianDriftMs > 0 ? 'behind' : 'ahead of'} it` : ''}.`;
}

function makeId(prefix) {
  return `${prefix}-${globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`}`;
}

/**
 * A verdict map re-keyed to a window of its events: `[offset, offset+length)`
 * becomes `[0, length)`, which is how a stage showing part of a deck indexes
 * the notes it was handed.
 */
export function windowOfVerdicts(verdicts, offset, length) {
  const windowed = new Map();
  for (const [index, byMidi] of verdicts ?? []) {
    if (index >= offset && index < offset + length) windowed.set(index - offset, byMidi);
  }
  return windowed;
}

/**
 * The wrong-note state kept by the run: `null | { midi, eventId }`, never a
 * bare boolean. Every matcher emits both fields, and the played pitch is what
 * the keyboard footer highlights — a boolean would throw it away. Exported so
 * the shape is pinned by a test rather than only by whatever happens to read it.
 */
export function wrongEventState(event) {
  return event?.type === 'wrong' ? { midi: event.midi, eventId: event.eventId } : null;
}

/** The events the run asks for: the bank instance's, or the compiled score's. One source for the hold, the badges and the log. */
const askEventsOf = (instance, snapshot) => (instance ? instance.events : (snapshot.expectation?.events ?? []));

/**
 * Matcher events (assessmentAttempt.js) that mean the owed note is answered or gone:
 * the onset completed (`onset_complete`, `offbeat` on a timed claim), a span or the
 * take finished, or a cued take's clock passed it (`miss`). A plain `hit` is part of
 * a chord and leaves the rest still owed, so it is not here.
 */
const HINT_PROGRESS = new Set(['onset_complete', 'offbeat', 'span_complete', 'attempt_complete', 'miss', 'integrity_error']);
const HINT_ENDED = new Set(['complete', 'terminated']);

/**
 * Once a wrong key reveals the answer it stays revealed until the answer is played
 * (owner, 2026-12-01). Hands moving — a lifted key, part of a chord held, a wrong
 * chord still down — is not progress and keeps the hint. Drawing only: nothing
 * here touches scoring.
 */
/** A tally number for its chip: three digits' room, `999+` beyond (the chip never changes width). */
export function tallyCount(n) {
  const value = Number(n) || 0;
  return value > 999 ? '999+' : String(value);
}

export function nextLastWrong(previous, event) {
  if (event?.type === 'wrong') return wrongEventState(event);
  if (!previous) return null;
  if (HINT_PROGRESS.has(event?.type)) return null;
  if (event?.type === 'ignored' && HINT_ENDED.has(event.reason)) return null;
  if (event?.eventId != null && previous.eventId != null && event.eventId !== previous.eventId) return null;
  return previous;
}

/**
 * What the footer keyboard lights for the owed event. Drawing only.
 *
 * - `target`: the owed notes still missing (not held, not already hit this onset),
 *   revealed under `always`, or under `after-wrong` once a wrong key was played.
 * - `correct`: held keys that are part of the owed answer (green), while revealed.
 * - `wrong`: the wrong key, red only while it is still held. Not "every held key that
 *   is not owed": a note carried over from the last event is held and not owed, and
 *   is not a mistake.
 * - `dim`: the half shade, kept only before any wrong key for a learner without full hints.
 */
export function keyboardHintSets({ notes = [], policy = 'always', lastWrong = null, held = [], hitMidis = [], fullHints = false }) {
  const reveal = policy === 'always' || (policy === 'after-wrong' && lastWrong !== null);
  const heldSet = new Set(held);
  const hitSet = new Set(hitMidis);
  const owed = [...new Set(notes.map((note) => note.midi))].sort((a, b) => a - b);
  return {
    target: reveal ? owed.filter((midi) => !heldSet.has(midi) && !hitSet.has(midi)) : [],
    correct: reveal ? owed.filter((midi) => heldSet.has(midi)) : [],
    wrong: lastWrong !== null && heldSet.has(lastWrong.midi) && !owed.includes(lastWrong.midi) ? [lastWrong.midi] : [],
    dim: !fullHints && lastWrong === null,
    pulse: policy === 'after-wrong' && lastWrong !== null,
  };
}

/**
 * The stuck help's words on the keyboard: from the three-wrong `recue` rung (stuckLadder.js), each lit key
 * shows its letter, spelled as `huntNames` spells it, and the finger when the event's note
 * carries one (`finger`, as bank drills author it). Nothing is labelled unless it is lit.
 */
export function huntKeyLabels({ help, notes = [], target = [], accidental }) {
  if ((help !== 'recue' && help !== 'reveal') || !target.length) return null;
  const lit = new Set(target);
  const labels = new Map();
  for (const note of notes) {
    if (!lit.has(note.midi) || labels.has(note.midi)) continue;
    const finger = Number(note.finger ?? note.fingering);
    labels.set(note.midi, { name: getNoteName(note.midi, accidental).replace(/-?\d+$/, ''), finger: finger >= 1 && finger <= 5 ? finger : null });
  }
  return labels.size ? labels : null;
}

/** The pitches a `hit`, `onset_complete` or `offbeat` event credited: drawn green while still held. */
export function answeredKeysOf(attempt, event) {
  if (!['hit', 'onset_complete', 'offbeat'].includes(event?.type) || !Array.isArray(event.noteIds)) return [];
  const owed = (attempt?.expectation?.events ?? []).find((candidate) => candidate.id === event.eventId);
  return (owed?.notes ?? []).filter((note) => event.noteIds.includes(note.id)).map((note) => note.midi);
}

/** The pitches of `event` the attempt has already credited in this onset. */
function hitMidisOf(attempt, event) {
  if (!event || !attempt?.hits) return [];
  const expectationEvent = (attempt.expectation?.events ?? []).find((candidate) => candidate.id === event.id);
  const notes = expectationEvent?.notes ?? event.notes ?? [];
  return notes.filter((note) => attempt.hits[note.id]).map((note) => note.midi);
}

/** Identifies the held keys and each key's latest strike, so a re-strike is observed. */
export function heldSignatureOf(activeNotes) {
  return [...activeNotes].map(([midi, note]) => `${midi}:${note?.timestamp ?? ''}`).sort().join(',');
}

/** The first held observation of an armed run: the chord, with other down keys set aside. */
export function armingHeldObservation(activeNotes, armingPitches, time) {
  const keys = [...activeNotes];
  return {
    held: new Map(keys.filter(([midi]) => armingPitches.has(midi))),
    baseline: keys.filter(([midi]) => !armingPitches.has(midi)).map(([midi]) => midi),
    time,
    clock: 'date-now',
  };
}

/**
 * THE CURSOR A CHILD IS SHOWN, WHICH IS NEVER BEHIND THE ONE BEING GRADED.
 *
 * This used to roll the index back one entry whenever the just-completed key
 * was still held. The reason was real at the time: the assessor advances the
 * moment a correct key goes DOWN, the child still has that key under a finger,
 * and the renderers drew any held pitch that was not a target of the current
 * entry as a wrong note — so moving on turned the note they were still playing
 * into an accusation.
 *
 * That defence now lives a layer down, and lives there correctly.
 * `classifyHeldPitch` (MusicNotation/model/heldPitch.js, 2026-09-11) calls a key
 * that was already down when the cursor ARRIVED a sustain: logged, never drawn.
 * The note under the finger is safe whether or not the cursor moves on, and has
 * been for as long as that rule has existed. Nobody came back here.
 *
 * By then the rollback was doing nothing but harm, because this index is not
 * only the staff's. THE LIT KEY IS THIS INDEX (`KeysAsk` reads
 * `events[cursorIndex]` for what to light) and so are the numbered badges. A
 * child who does not lift a finger — which is most four-year-olds — was shown
 * the key they had just played while the engine graded the next one, so every
 * key they then pressed came back wrong, including the right one.
 *
 * Measured in the field before this changed: 289 rolled-back frames across four
 * learners in a week, every one of them exactly one entry behind the assessor,
 * and one four-year-old firing thirty wrong notes in twenty seconds at a target
 * that was never on screen (2026-09-13 19:58, `keys/lit` pick=15).
 *
 * `reason` survives as the log's own tell: `held-completed` must never appear
 * in the store again.
 */
export function visualCursorFor(events = [], assessmentCursor = 0, status = 'prepared') {
  const cursor = Math.min(Math.max(Number.isInteger(assessmentCursor) ? assessmentCursor : 0, 0), events.length);
  if (status === 'completed' || status === 'aborted' || status === 'timeout' || cursor >= events.length) {
    return { index: cursor, reason: 'complete' };
  }
  return { index: cursor, reason: 'engine-current' };
}

/**
 * Did this run clear its bar?
 *
 * Two inputs, in this order, and both are needed:
 *
 *  - **A host-supplied `passScore`.** No level a `gateRepertoire` can express
 *    produces one — `requirementForLevel` writes `passScore: null` everywhere,
 *    because pass is verdict-driven and a second `score >= passScore` gate
 *    living alongside the rubric is exactly the cleanliness bar D9 forbids
 *    below tier 3. The branch survives for the OTHER host: a program step,
 *    whose requirement is authored by hand and may carry a numeric bar with no
 *    rubric beside it. On such a requirement `rubric.criteria` is empty, so
 *    `failedCriteria` and `failedGates` are both `[]` and `verdict.passed` is
 *    unconditionally true at any score — the number is the only real contract
 *    there, and reading the verdict would tell every child "Passed" the
 *    instant the run opened.
 *  - **Otherwise the engine's verdict.** Practice, and every repertoire rung.
 *    The rubric IS the contract, and at tier 0-2 that rubric is
 *    completeness-only, which is what keeps the floor unfailable (D9).
 *
 * A result with NO verdict is not a pass, and that is load-bearing rather than
 * incidental: a stalled attempt (`status: 'timeout'`) is finalized without one
 * — no score, no criteria, no verdict — so it falls to `verdict?.passed` being
 * `undefined` and answers `false` on its own, with nothing here forcing it.
 *
 * `passScore: null` must be excluded BEFORE the numeric check: `Number(null)`
 * is 0, which is finite, so a bare `Number.isFinite` would quietly turn a
 * verdict-driven rung into `score >= 0` and stop testing anything.
 */
export function runPassed(result, { challenge = false, passScore = null } = {}) {
  if (!result) return false;
  if (challenge && passScore != null && Number.isFinite(Number(passScore))) return result.score >= Number(passScore);
  return Boolean(result.verdict?.passed);
}

/**
 * @param {object} props
 * @param {object|null|undefined} [props.instance] The bank instance this run is
 *   OF, already resolved by whoever mounted it (`AskSession`). `undefined` is
 *   "still resolving" and shows the skeleton; `null` is "resolved, and there is
 *   none". Pass a stable reference — a fresh object rebuilds the attempt.
 * @param {object|null|undefined} [props.score] The MusicXML DOCUMENT, for score
 *   material, which resolves to no instance at all. It takes a materially
 *   different path: there is no authored event list, so the attempt cannot be
 *   built until the ENGRAVER has reported where the notes are. The stage
 *   (`ScorePassage`) mounts first and publishes the compiled expectation; the
 *   attempt is created from it directly, and `prepareExerciseAssessment` —
 *   which reads `instance.events` — is never called for a score.
 * @param {object|null} [props.requirement] What this run is judged by, chosen
 *   above. Practice passes none.
 * @param {((result:object, meta?:{held:true})=>void)} [props.onPassed] A passed take. A Learn free take with trouble spots
 *   reports at once with `{ held: true }` and then holds its finished staff (badges) before the host starts the next take:
 *   `onHoldEnd` says the hold is over (any piano key, or TROUBLE_HOLD_MS). Every other pass reports after the resolve hold.
 * @param {(() => void)} [props.onHoldEnd] The trouble-spot hold ended; the host may start the next take.
 * @param {string|null} [props.holdCaption] The host's words for the status slot during the hold (default: the circled-notes line).
 * @param {((result:object)=>void)} [props.onFailed] A JUDGED attempt that did
 *   not pass — one the child actually played. Two results reach it: a
 *   `completed` attempt below its bar, and a `timeout` one, which is a free
 *   challenge that took real notes and then stalled (`FREE_STALL_MS`). The
 *   second carries diagnostics but NO score, criteria, or verdict, so a host
 *   reading a number off it must tolerate its absence.
 *
 *   Distinct from `onExit`, which means the player walked away with nothing to
 *   judge. A host that moves a difficulty ladder must only ever move it on this
 *   one: counting walk-aways as failures lets a player reach the easiest rung
 *   without playing a note, and an attempt with no musical input in it never
 *   arrives here for exactly that reason.
 * @param {string|null} [props.framing] Why this run is on screen, in the host's
 *   own words ("Play this to start Tetris"). It REPLACES the intent label — a
 *   child should read one reason, not two.
 * @param {string|null} [props.ask] The one sentence describing what to play
 *   ("Play the lit keys in order."). Stands where the exercise title otherwise
 *   does; a practice caller omits it and keeps the title.
 * @param {object|null} [props.askTuple] The resolved authored presentation.
 * When present it is the single source for the stage and hint policy; direct
 * legacy mounts retain the tier-derived tuple below.
 * @param {0|1|2|3|null} [props.tier] The rung's presentation band, which decides
 *   the STAGE — not how the attempt is graded. Omit it and the run derives one
 *   (see `deriveRunTier`): every caller that predates tiers keeps the screen it
 *   had, apart from `ordering:'any'` material, which now gets lit keys.
 * @param {object|null} [props.drillProjection] A projection of `programId`
 *   supplied by the host, handed to `DrillProgress` in place of the one it
 *   would otherwise fetch. The game gate passes one because its drill is scoped
 *   to a single study day and the learning endpoint's projection is not.
 * @param {((reason:'no-access'|'instance-not-found'|'unrunnable')=>void)} [props.onUnavailable]
 *   This run has settled into a terminal state it cannot leave under its own
 *   power. All three render a `PianoEmpty`, so a host without a recovery callback could strand a
 *   player on a dead end. Both callbacks are optional and additive: omit them
 *   and the surface behaves exactly as it did before.
 * @param {'default'|'learn-lab'} [props.surface='default'] Host presentation.
 * @param {'inline'|'docked'} [props.resultPresentation='inline'] Where the
 *   result card sits: in the rail row, or docked over the rail and keyboard
 *   rows (Exercises.scss `.is-docked`), so the score and its verdict marks
 *   stay in view and the run's rows never change when a take ends. 'docked'
 *   is sized from the row variables only the `learn-lab` surface defines
 *   (`--run-rail-row` and friends); on other surfaces it falls back to fixed
 *   heights, so use it with `surface="learn-lab"`.
 * @param {{playing?: boolean, onDone?: Function, onKey?: Function}|null} [props.demonstration] Listen: while set, the
 *   passage is played to the child (useRunDemonstration) with the cursor and the keys following what
 *   sounds and a progress bar in the rail; the keys and pedals start nothing. `playing: false` pauses it.
 *   With `onKey` (the coach's own Listen, LISTEN FIRST 2026-12-02) a key instead ends it: `onKey()` is called
 *   once and that key is the take's first note, played as if at "Play the first note to begin" (no
 *   listen-settle wait; a free take grades it, a cued Learn take counts in from it).
 * @param {(phase: string) => void} [props.onPhase] Told each phase of the run (ready, countdown,
 *   running, paused, resume-countdown, done), so a host's controls can follow the take.
 * @param {'timed'|'always'} [props.scoreCursorPolicy='timed'] Whether a score
 *   passage draws its position cursor only for clocked work or for every run.
 * @param {number|null} [props.incompleteAfterMs] Free practice only: end the take
 *   as incomplete after this long without a newly matched note.
 * @param {'always'|'after-wrong'|'never'} [props.keyboardHintPolicy='always'] Whether
 *   the footer keyboard proactively names the target or reveals it as help.
 * @param {boolean} [props.fullKeyboardHints=false] Light hinted keys at full strength instead of
 *   the reading surfaces' muted half shade (a learner who is still finding the keys).
 * @param {boolean} [props.wrongNoteGhosts=false] Score passages: a wrong note also draws a
 *   translucent notehead on the staff at the pitch played (per-learner, `sheetmusic.learners`).
 * @param {{prompt?: Element|null, rail?: Element|null}|null} [props.slots] A host that draws its own
 *   rails (LearnLab's status line and coach rail, 2026-11-24) hands the run two places to draw into.
 *   `rail`: the step pills (or Listen's progress), the live Right/Wrong count beside them, and the docked
 *   result in their place after a take, so nothing of the run's own is drawn over or under the score.
 *   `prompt`: the count-in, and after a docked result its way on (the host's actions, or "play any key
 *   to …"). With `rail` set the run's own grid is the score alone (and the keyboard, if drawn).
 * @param {boolean} [props.keyboard=true] Whether the footer keyboard is drawn where the stage would draw
 *   one. Learn draws it only for a learner whose keys are lit on every take.
 * @param {'host'|'local'} [props.failurePresentation='host'] Whether an
 *   `onFailed` consumer replaces the result screen or records it while the run
 *   retains its standard feedback and piano-driven retry.
 */
/** The pedals that count as any key: sustain, soft (una corda), sostenuto. */
const PEDAL_CONTROLLERS = Object.freeze([64, 66, 67]);
const NO_TARGETS = new Map();
const NO_KEYS = Object.freeze([]);

export default function ExerciseRun({ instance, score, requirement = null, practiceRequirement = null, intent = 'practice', practiceMode = 'free', programId = null, stepId = null, drillProjection = null, framing = null, bare = false, hideHeading = false, ask = null, askTuple = null, tier = null, traceContext = null, surface = 'default', scoreCursorPolicy = 'timed', scoreLayoutPolicy = 'readable-system', keyboardHintPolicy = 'always', fullKeyboardHints = false, wrongNoteGhosts = false, incompleteAfterMs = null, failurePresentation = 'host', clickGain, exitHint = 'Hold the lowest and highest keys for two seconds to leave.', paused = false, resumeDelayMs = 1000, persistInterrupted = true, persistAssessment = true, startOnReady = false, maxCueRestarts = MAX_CUE_RESTARTS, rhythmOnly = false, hideNotation = false, fingerings = null, leadInLoop = false, armSettleMs = 0, resultLabel = null, resultActions = null, resultPresentation = 'inline', resultContinueLabel = null, onResultContinue = null, onPickStep = null, demonstration = null, onPhase = null, slots = null, keyboard: keyboardDrawn = true, onStarted, onExit, onPassed, onFailed, onHoldEnd, holdCaption = null, onUnavailable }) {
  const logger = useMemo(() => getLogger().child({ component: 'piano-exercise-run' }), []);
  const { currentUser } = usePianoUser();
  const { activeNotes: pianoNotes } = usePianoMidiNotes();
  // The piano's echo of a note a demonstration sent it is not the child (midiEchoLedger.js): taken out HERE, where the
  // run takes its keys, so it never ends a Listen, arms, counts in or is graded. Each note-on is judged once.
  // `takeEcho` (which consumes a send) and `onDrop` (which logs) run DURING RENDER here. What keeps that idempotent
  // across re-renders and StrictMode's double call is the per-note verdict cache: a note already judged is read from
  // it, never judged again. It must stay a ref; held in state or rebuilt per render, one echo would consume sends twice.
  const echoVerdictsRef = useRef(new Map());
  const pressedNotes = useMemo(() => withoutEchoes(pianoNotes, echoVerdictsRef.current, {
    onDrop: (echo) => logger.sampled('piano.learn.echo-dropped', echo, { maxPerMinute: 20, aggregate: true }),
  }), [pianoNotes, logger]);
  // The rhythm rung reads any key as one pitch (see rhythmOnly.js); every other run sees the keys as played.
  const activeNotes = useMemo(() => (rhythmOnly ? rhythmNotes(pressedNotes) : pressedNotes), [rhythmOnly, pressedNotes]);
  const { connected, subscribeRaw } = usePianoMidi();
  const kioskConfig = usePianoKioskConfigOptional()?.config;
  const keyboardConfig = kioskConfig?.keyboard;
  // Off only when a household says so; a kiosk with no config at all engraves
  // the signature, which is the default the model declares.
  const showKeySignature = kioskConfig?.notation?.keySignature !== false;
  /**
   * The run's own set/rep structure, when it has one.
   *
   * Memoized HERE, at the top with the other hooks, rather than beside the
   * chrome that reads it: the render code below sits under early returns, and
   * a hook added down there changes the hook COUNT between renders. Only the
   * walk over the events is memoized — the standing within it moves with the
   * cursor and is computed inline.
   */
  const runSets = useMemo(() => deckSets(instance), [instance]);
  /**
   * RESOLUTION LIVES ABOVE THIS COMPONENT. `AskSession` owns it and hands down
   * a settled `instance`/`score`/`requirement`; this surface presents, grades,
   * persists, and reports, and never asks the network for its own subject.
   *
   * The compatibility seam that let a host pass `instanceId`/`material` and
   * have the run load for itself was created and retired inside one plan
   * (ask-platform SP1, tasks 3-6): every host mounts `AskSession` now, so the
   * seam had no caller left. `undefined` on either source still means "still
   * resolving" and shows the skeleton; `null` means "resolved, and there is
   * none", which together are what `notFound` reads below.
   */
  const [scoreExpectation, setScoreExpectation] = useState(null);
  const [scoreNeed, setScoreNeed] = useState(null);
  // Listen: the passage played to the child inside the run. Its keys start nothing while it lasts.
  const demo = useRunDemonstration({ expectation: scoreExpectation, active: Boolean(demonstration),
    playing: demonstration?.playing !== false, onDone: demonstration?.onDone });
  const demonstratingRef = useRef(false);
  demonstratingRef.current = Boolean(demonstration);
  // A demonstration a key may end (`demonstration.onKey`), and whether a key has just ended it: the keys that
  // ended it are the take's, and its end sets no listen-settle wait.
  const demoOnKeyRef = useRef(null);
  demoOnKeyRef.current = demonstration?.onKey ?? null;
  const keyEndedDemoRef = useRef(false);
  const [runtime, setRuntime] = useState(null);
  const [lastWrong, setLastWrong] = useState(null);
  // Keys a correct press just answered: green while they stay down (drawing only).
  const [answeredKeys, setAnsweredKeys] = useState(NO_KEYS);
  const [clockNow, setClockNow] = useState(() => Date.now());
  const countdownHeldRef = useRef(new Set());
  // Set by a missed cue, cleared when a take comes in on the cue: the count keeps its ready bar.
  const [readyBarForced, setReadyBarForced] = useState(false);
  // THE RAW ONSET LOG of one cued Learn take, independent of the engine:
  // `{ midi, t, phase }` on the attempt's clock (the MIDI timestamp), from the
  // arming key until the result shows, count-in onsets included and flagged by
  // `phase`. It is what a whole-beat shifted entry is named from.
  const onsetLogRef = useRef([]);
  // Wrong keys of THIS take by the note that was owed (`scoreTroubleSpots.js`), reset when a take is installed.
  const wrongTallyRef = useRef({});
  const troubleLoggedRef = useRef(null);
  const onsetLogOpenRef = useRef(true);
  const [entryShift, setEntryShift] = useState(null);
  const [unrunnable, setUnrunnable] = useState(null);
  /**
   * WHAT THE DRILL IS CALLED — the run's title, when there is a drill to name.
   *
   * `DrillProgress` owns the projection this comes from (it may fetch its own),
   * so it is the only thing that can answer; it reports up and this holds the
   * answer for the header. Idempotent on purpose: the reporter re-fires on
   * every projection change, and a header that re-rendered on every note would
   * take the staff down with it.
   */
  const [placard, setPlacard] = useState({ key: null, hand: null });
  const takePlacard = useCallback((key, hand) => {
    setPlacard((prev) => (prev.key === key && prev.hand === hand ? prev : { key: key ?? null, hand: hand ?? null }));
  }, []);
  // The stall clock's reset signal. Bumped by every note-on the run sees, and
  // read as a dependency by the stall effect below — which is the whole of "the
  // clock resets on every note-on", expressed where React can see it rather
  // than as a timestamp inside a ref nothing re-runs on.
  const [noteOnTick, setNoteOnTick] = useState(0);
  const [prePulseStopped, setPrePulseStopped] = useState(false);
  // The beat loop's grid: the epoch ms of its first click, fixed once per run (see `learnPulse`).
  const [pulseAnchor, setPulseAnchor] = useState(null);
  const [pulseNow, setPulseNow] = useState(() => Date.now());
  const [afterStallHint, setAfterStallHint] = useState(false);
  const previousNotesRef = useRef([]);
  // AFTER A LISTEN, a key does not arm the take at once: a child playing along with the demonstration
  // struck the next key 80-100 ms after it ended, which armed a count-in they were not ready for, and both
  // missed the cue (2026-11-25, 11-29). The press must come `armSettleMs` after the end, with every key
  // released since. `{ endedAt, released }` from the moment Listen ends until a key arms; null otherwise.
  const listenSettleRef = useRef(null);
  const listeningNow = Boolean(demonstration);
  const wasListeningRef = useRef(listeningNow);
  useEffect(() => {
    if (wasListeningRef.current && !listeningNow) {
      listenSettleRef.current = keyEndedDemoRef.current ? null : { endedAt: Date.now(), released: previousNotesRef.current.length === 0 };
    }
    if (listeningNow) keyEndedDemoRef.current = false;
    wasListeningRef.current = listeningNow;
  }, [listeningNow]);
  // When the current runtime was installed: a cued Learn take ignores arming presses for `armSettleMs`.
  const installedAtRef = useRef(0);
  // The run takes an arming key (`data-armed`) once its settle window is over: one flag per runtime.
  const [settledRuntime, setSettledRuntime] = useState(null);
  // The last held set actually handed to the engine. The held matcher grades the
  // WHOLE set on every observation, so re-sending an unchanged set after the
  // cursor has moved on would be read as a wrong chord.
  const lastHeldObservedRef = useRef(null);
  const activeNotesRef = useRef(activeNotes);
  activeNotesRef.current = activeNotes;
  const persistedRef = useRef(false);
  // THE HUNT. Counted in a ref because every wrong note folds into it and only
  // a change of RUNG is worth a render; `help` is the only part the screen
  // reads. See stuckLadder.js for what the rungs are and why.
  const huntRef = useRef(NO_HUNT);
  const [huntHelp, setHuntHelp] = useState(null);
  const hintsOffRef = useRef(false);
  hintsOffRef.current = keyboardHintPolicy === 'never';
  const [strayPress, setStrayPress] = useState(null);
  // One durable assessment identity per installed runtime. Hosts that grant a
  // stake after a real pass use this same id; retries get a fresh one, while a
  // repeated host delivery remains idempotent server-side.
  const assessmentIdRef = useRef(null);
  const runtimeRef = useRef(null);
  const lastVisualCursorRef = useRef(null);
  const traceFieldsRef = useRef(null);
  traceFieldsRef.current = {
    assessmentId: assessmentIdRef.current,
    learnerId: typeof currentUser === 'string' ? currentUser : currentUser?.id ?? null,
    hostAttemptId: traceContext?.attemptId ?? null,
    hostSessionId: traceContext?.sessionId ?? null,
    runId: traceContext?.runId ?? null,
    take: traceContext?.take ?? null,
    tempoPercent: traceContext?.tempoPercent ?? null,
    tempoSource: traceContext?.tempoSource ?? null,
    tempoStage: traceContext?.tempoStage ?? null,
    clickLevel: traceContext?.clickLevel ?? null,
    subjectId: instance?.id ?? score?.id ?? null,
    intent,
  };
  const traceEvent = useCallback((event, data = {}) => {
    logger.info(event, { ...traceFieldsRef.current, assessmentId: assessmentIdRef.current, ...data });
  }, [logger]);
  // Per-keypress and per-frame traces. Sampled HERE: the ingest throttle was
  // already dropping ~200K of them a week, after the tablet had built, sent
  // and paid for every one. Same budget ingest allows, plus its aggregate.
  const traceStream = useCallback((event, data = {}) => {
    const fields = { ...traceFieldsRef.current, assessmentId: assessmentIdRef.current, ...data };
    if (typeof logger.sampled === 'function') logger.sampled(event, fields, { maxPerMinute: 20, aggregate: true });
    else logger.info(event, fields);
  }, [logger]);
  const access = resolveExerciseRunAccess(intent, currentUser);
  const { challenge } = access;
  const runRequirement = challenge ? requirement : practiceRequirement;
  const selectedMode = runRequirement?.mode ?? practiceMode;

  /**
   * A NEW subject clears the last one's engraving and its degraded state — a
   * run must never inherit either from the material before it.
   *
   * Adjusted DURING RENDER, and that is ordering rather than style. The stage
   * below can reach a terminal state inside the very commit it is mounted in:
   * `ScorePassage` reports `unrunnable` from its own effect when the engraver
   * cannot read the document, and React runs CHILD effects before the parent's.
   * A reset living in an effect here would therefore erase that answer a moment
   * after it was given, and the child would sit on "Getting the music ready…"
   * with no terminal state, no report to the host, and Leave as the only way
   * out — the exact hang this state exists to prevent. The compatibility path
   * hid that by skipping the reset entirely whenever the run resolved for
   * itself; with resolution gone the reset has to be correct on its own.
   */
  const [subjectSources, setSubjectSources] = useState({ instance, score });
  if (subjectSources.instance !== instance || subjectSources.score !== score) {
    setSubjectSources({ instance, score });
    setScoreExpectation(null);
    setUnrunnable(null);
  }

  /**
   * The engraver's answer, taken ONCE.
   *
   * `ScorePassage` republishes if a re-engrave (a resize, a reflow) changes its
   * geometry, and a run that accepted the second one would rebuild its attempt
   * — resetting the cursor and throwing away every note played so far, under
   * the child's hands, because the tablet rotated. The first answer stands for
   * the life of this material; a NEW material clears it above.
   */
  const takeScoreExpectation = useCallback((expectation) => {
    setScoreExpectation((held) => held ?? (rhythmOnly ? toRhythmExpectation(expectation) : expectation));
  }, [rhythmOnly]);

  /**
   * The passage's OTHER terminal answer: there will be no expectation from this
   * document. Without it a score run has no ending at all — `instance === null`
   * but `score` holds the document, so nothing here reads as "not found", the
   * run never becomes unavailable, and a child sits on "Getting the music
   * ready…" until they give up and press Leave, forfeiting the game they earned
   * and logging it as an abandonment rather than as the outage it was.
   *
   * `unrunnable` is the right terminal state and already exists: the gate reads
   * it as infrastructure and fails open, which is what a child is owed when the
   * music could not be put in front of them.
   */
  const handleScoreUnrunnable = useCallback((reason) => {
    // The document's own id, which IS the source path it was fetched from —
    // read off the score rather than off the material descriptor, because a
    // host that resolved above no longer passes one.
    logger.warn('piano.exercise-score-unrunnable', { id: score?.id ?? null, reason });
    setUnrunnable(reason || 'unrunnable');
  }, [logger, score]);

  /**
   * What this run is OF, for everything that does not care which kind it is:
   * the header, the evidence, the completion log. A bank instance is its own
   * subject; a score stands in for one with the fields those three read.
   */
  const subject = useMemo(() => {
    if (instance) return instance;
    if (!score) return null;
    return { id: score.id, title: titleFromScoreId(score.id), form: 'score', level: null };
  }, [instance, score]);

  const buildAttempt = useCallback(() => {
    if (!access.allowed || (challenge && !requirement)) return null;
    // A score has no attempt until the engraving reports where the notes are.
    // Not an error and not a degraded state: the stage is on screen doing the
    // work, and the run picks this up again the moment it lands.
    if (!instance && !(score && scoreExpectation)) return null;
    const mode = selectedMode;
    const activeRequirement = runRequirement;
    // The requirement wins over the surface's defaults — a gate rung can widen
    // `wrongWindow`, allow extras, or loosen the timing windows without this
    // component knowing which knob it turned. Practice is deliberately left on
    // the defaults, exactly as it already ignores a step's rubric and gates.
    const policy = runAttemptPolicy(activeRequirement, instance ? null : score);
    try {
      if (!instance) {
        // The compiled passage IS the expectation — there is nothing for
        // `prepareExerciseAssessment` to prepare from, and calling it would
        // throw on the events a score does not have. Free walks a cursor
        // through the passage; cued is timed against the score's own tempo map,
        // which the passage compiled from the document.
        return createAssessmentAttempt({
          expectation: scoreExpectation,
          matcher: mode === 'cued' ? 'timed' : 'cursor',
          mode,
          purpose: challenge ? 'challenge' : 'practice',
          requirement: activeRequirement,
          policy,
        });
      }
      const prepared = prepareExerciseAssessment({
        instance, mode, purpose: challenge ? 'challenge' : 'practice', requirement: activeRequirement,
      });
      return createAssessmentAttempt({ ...prepared, policy });
    } catch (error) {
      // A requirement this material cannot satisfy — e.g. a cued rung on a bank
      // instance carrying no tempo, which the engine rejects outright. Without
      // this catch the throw escapes installRuntime's effect and blanks the
      // whole kiosk. Same posture as unresolvable material: log, degrade.
      logger.warn('piano.exercise-attempt-unbuildable', { id: subject?.id ?? null, mode, reason: error?.message ?? String(error) });
      setUnrunnable('attempt-unbuildable');
      return null;
    }
  }, [access.allowed, challenge, instance, logger, runRequirement, score, scoreExpectation, selectedMode, subject]);

  const installRuntime = useCallback(() => {
    const attempt = buildAttempt();
    if (!attempt) return;
    setUnrunnable(null);
    runtimeRef.current?.dispose();
    assessmentIdRef.current = makeId('attempt');
    const next = createAssessmentRuntime({
      attempt,
      createAttempt: buildAttempt,
      now: () => Date.now(),
      tickMs: 50,
      onEvent: (event, state, previous) => {
        if (event.type === 'integrity_error') {
          logger.warn('piano.exercise-input-integrity', { reason: event.reason, assessmentId: assessmentIdRef.current });
          setUnrunnable(event.reason);
        }
        setLastWrong((previous) => nextLastWrong(previous, event));
        const answered = answeredKeysOf(state, event);
        if (answered.length) setAnsweredKeys(answered);
        if (event.type === 'wrong') { const tally = tallyWrongs([event]); for (const [id, count] of Object.entries(tally)) wrongTallyRef.current[id] = (wrongTallyRef.current[id] ?? 0) + count; }
        // Fold this observation into the hunt BEFORE tracing it, so a rung and
        // the observation that earned it carry the same cursor.
        if (!hintsOffRef.current && huntingArmed(state?.matcher)) {
          const hunt = nextHuntState(huntRef.current, { type: event.type, cursor: state?.cursor ?? null });
          huntRef.current = hunt;
          if (hunt.changed) {
            setHuntHelp(hunt.help);
            // The event this whole ladder exists to make answerable. Without it,
            // "is this child stuck?" could only be reconstructed by hand from a
            // pile of `wrong` observations — which is how it was found.
            traceEvent('piano.exercise-hunting', {
              help: hunt.help,
              wrongs: hunt.wrongs,
              cursor: hunt.cursor,
              targets: (state?.expectation?.events ?? [])[hunt.cursor]?.notes?.map((note) => note.midi) ?? null,
            });
          }
        }
        traceStream('piano.exercise-observation', {
          eventType: event.type,
          eventId: event.eventId ?? null,
          midi: event.midi ?? null,
          reason: event.reason ?? null,
          cursorBefore: previous?.cursor ?? null,
          cursorAfter: state?.cursor ?? null,
          statusBefore: previous?.status ?? null,
          statusAfter: state?.status ?? null,
          held: Array.isArray(event.held) ? event.held : null,
          // The judge's own numbers for a timed onset: how far from the beat
          // (signed, ms), which side of it an off-beat claim landed, and which
          // notes a hit, off-beat claim or lapse was about.
          driftMs: Number.isFinite(event.driftMs) ? Math.round(event.driftMs) : null,
          side: event.side ?? null,
          noteIds: event.noteIds ?? (event.noteId ? [event.noteId] : null),
        });
      },
    });
    runtimeRef.current = next;
    installedAtRef.current = Date.now();
    previousNotesRef.current = [...activeNotesRef.current.keys()];
    lastHeldObservedRef.current = null;
    persistedRef.current = false;
    // A retry starts owed nothing: the help a child earned on the last attempt
    // is not still on screen when they begin a fresh one.
    huntRef.current = NO_HUNT;
    setStrayPress(null);
    setHuntHelp(null);
    traceEvent('piano.exercise-runtime-installed', {
      matcher: next.getSnapshot().matcher,
      mode: next.getSnapshot().mode,
      cursor: next.getSnapshot().cursor,
    });
    setLastWrong(null);
    setAnsweredKeys(NO_KEYS);
    countdownHeldRef.current.clear();
    onsetLogRef.current = [];
    wrongTallyRef.current = {};
    troubleLoggedRef.current = null;
    onsetLogOpenRef.current = true;
    setEntryShift(null);
    setClockNow(Date.now());
    // A fresh attempt is a fresh stall clock and a fresh pre-pulse budget:
    // Retry/Again must give a child the same run they were given the first
    // time, not the remainder of the last one's patience.
    setNoteOnTick(0);
    setPrePulseStopped(false);
    setPulseAnchor(null);
    setRuntime(next);
  }, [buildAttempt, traceEvent, traceStream]);

  useEffect(installRuntime, [installRuntime]);
  useEffect(() => {
    if (!runtime) return undefined;
    if (!(armSettleMs > 0)) { setSettledRuntime(runtime); return undefined; }
    const timer = globalThis.setTimeout(() => setSettledRuntime(runtime), Math.max(0, installedAtRef.current + armSettleMs - Date.now()));
    return () => globalThis.clearTimeout(timer);
  }, [runtime, armSettleMs]);

  const snapshot = useSyncExternalStore(
    useCallback((listener) => runtime?.subscribe(listener) || (() => {}), [runtime]),
    useCallback(() => runtime?.getStoreSnapshot() || EMPTY_SNAPSHOT, [runtime]),
    () => EMPTY_SNAPSHOT,
  );
  const pauseStateRef = useRef(false);
  const pauseRuntimeRef = useRef(null);
  useEffect(() => {
    if (pauseRuntimeRef.current !== runtime) {
      pauseRuntimeRef.current = runtime;
      pauseStateRef.current = false;
    }
    if (!runtime || pauseStateRef.current === paused) return;
    pauseStateRef.current = paused;
    if (paused) runtime.pause();
    else runtime.resume({ delayMs: resumeDelayMs, held: activeNotesRef.current });
  }, [paused, resumeDelayMs, runtime]);

  const held = useMemo(() => [...activeNotes.keys()].sort((a, b) => a - b), [activeNotes]);
  const heldKey = held.join(',');
  const clickBpm = Number(runRequirement?.gates?.pace?.target_bpm ?? instance?.tempo?.start_bpm);
  // This fallback sizes the lead-in only. Visual bar accents use the compiled
  // measure map and never infer common time when musical metadata is absent.
  const beatsPerMeasure = useMemo(() => {
    const beats = Number(String(instance?.meter ?? '').split('/')[0]);
    return Number.isInteger(beats) && beats > 0 ? beats : 4;
  }, [instance?.meter]);
  /**
   * Count at most four pulses on the grid the attempt is graded against.
   * The lead-in ends on that selected pulse, so the anchored metronome can
   * continue across the grading boundary without changing phase or rate.
   */
  /**
   * A CUED LEARN PASSAGE: the segment Learn run (`surface="learn-lab"` on score
   * material) in cued mode. Only it gets the armed start, the count-up, the
   * bar-shaped count and the shifted-entry naming; every other caller keeps the
   * behaviour it had.
   */
  const learnCued = surface === 'learn-lab' && Boolean(score) && snapshot.mode === 'cued';
  // A Bronze or Silver run: a coached free step on a score (never timed, never metronome).
  const troubleStepFree = surface === 'learn-lab' && Boolean(score) && snapshot.mode === 'free';
  const countIn = useMemo(() => {
    // The attempt's own tempo map is the tempo the engine GRADES against, and
    // it is not always `clickBpm`: a single-event cued instance carrying no
    // tempo is given the engine's default. Counting a child in at one tempo and
    // marking them against another is the one thing this must not do.
    const graded = Number(snapshot.expectation?.tempoMap?.[0]?.bpm);
    const bpm = graded > 0 ? graded : clickBpm;
    if (!(bpm > 0)) return null;
    const plan = exerciseCountInPlan({
      // The count in bars (ready bar, landing bar, slots) is the Learn passage's; any other cued
      // caller keeps the old count, which ends on the beat before a pickup.
      barShaped: learnCued,
      beatsPerMeasure,
      gradedBpm: bpm,
      onsetQuarters: (snapshot.expectation?.events ?? []).map((event) => event.onsetQuarter),
      // The engraver's bars, so a pickup is counted on the beats before it.
      measures: snapshot.expectation?.measureMap,
      // The passage's first note across both hands: one count for every step of the passage. The
      // attempt recompiles its expectation and drops this field, so it is read from the score's own.
      passageFirstOnsetQuarter: snapshot.expectation?.passageFirstOnsetQuarter ?? scoreExpectation?.passageFirstOnsetQuarter,
      // A missed cue comes back to a count with its ready bar: the child just showed they need it.
      forceReadyBar: readyBarForced,
    });
    return plan ? { ...plan, gradedBpm: bpm } : null;
  }, [beatsPerMeasure, clickBpm, snapshot.expectation, scoreExpectation, readyBarForced, learnCued]);

  const timed = snapshot.matcher === 'timed';
  /**
   * THE RECORD, for every renderer of a timed run. The staff used to judge for
   * itself — green whenever the held key matched the clock cursor's note, and
   * the cursor sits on a note until the next onset — so a child up to a whole
   * beat late saw green while the grader charged them. Renderers now paint only
   * what the judge recorded. Memoized on the snapshot, which changes identity
   * only when the runtime publishes, so the 50 ms clock tick does not rebuild it.
   */
  const verdicts = useMemo(() => assessmentVerdicts(snapshot), [snapshot]);
  const liveTally = useMemo(() => verdictSummary(snapshot), [snapshot]);
  const presentationNow = snapshot.paused && Number.isFinite(snapshot.pausedAt)
    ? snapshot.pausedAt : Math.max(clockNow, Date.now());
  const clockPosition = timed ? timedRunPresentation(snapshot, presentationNow) : null;
  // The matcher may finish early. Its result must not end the musical display
  // before the authored time has elapsed.
  const awaitingTimeline = timed && snapshot.status === 'completed' && !clockPosition.timelineDone;
  // A LATE ENTRY'S LAST NOTES. When the take's first two onsets already sit a
  // whole beat or two late, the result waits (at most two beats after the last
  // target) for the note that would otherwise fall after it, so a shifted take
  // can be named with its last note in the log. Otherwise timing is unchanged.
  const lateEntryWait = learnCued && timed && snapshot.status === 'completed' && !awaitingTimeline && countIn
    ? lateEntryWaitUntil(snapshot, onsetLogRef.current, { beatMs: countIn.periodMs }) : null;
  const awaitingEntry = lateEntryWait != null && presentationNow < lateEntryWait;
  const timeline = awaitingTimeline || awaitingEntry ? { ...clockPosition, phase: 'running' } : clockPosition;
  const resultReady = !awaitingTimeline && !awaitingEntry;
  const resuming = snapshot.status === 'running'
    && Number(snapshot.resumingUntil) > Math.max(clockNow, Date.now());
  useEffect(() => {
    if (snapshot.paused || ((!timed || (snapshot.status !== 'running' && !awaitingTimeline && !awaitingEntry)) && !resuming)) return undefined;
    setClockNow(Date.now());
    const timer = globalThis.setInterval(() => setClockNow(Date.now()), 50);
    return () => globalThis.clearInterval(timer);
  }, [runtime, timed, snapshot.status, snapshot.paused, awaitingTimeline, awaitingEntry, resuming]);
  const countingDown = timeline?.phase === 'countdown';
  const feedbackNotes = timed
    ? timeline.phase !== 'running' ? NO_FEEDBACK_NOTES
      : new Map([...activeNotes].filter(([midi]) => !countdownHeldRef.current.has(midi)))
    : activeNotes;

  const persist = useCallback(async (result, status = result?.status || 'completed', { keepalive = false } = {}) => {
    if (persistedRef.current || !subject) return;
    persistedRef.current = true;
    if (!persistAssessment) return; // The coached host owns the ordered assessment + progress outbox.
    const terminalResult = { ...(result || {}), status };
    const body = buildPianoAttemptEvidence({
      result: terminalResult,
      attemptId: assessmentIdRef.current || (assessmentIdRef.current = makeId('attempt')),
      ...(challenge
        ? { challengeId: makeId('exercise-challenge') }
        : { activityId: `exercise:${subject.id}:${selectedMode}` }),
      kind: subject.form ?? 'exercise',
      purpose: challenge ? 'challenge' : 'practice',
      prompt: { exercise_id: subject.id, label: subject.title, mode: selectedMode, level: subject.level?.[selectedMode] ?? null },
      context: { surface: 'exercises', matcher: runtimeRef.current?.getSnapshot().matcher ?? null, program_id: programId, step_id: stepId },
      gradingPolicyVersion: result?.rubric?.id ?? 'exercise-interrupted-v2',
      providerVersion: 'exercise-runtime-v5-onsets',
    });
    // WHOSE ATTEMPT THIS WAS. Every other event on this surface goes through
    // `traceEvent` and carries the learner; these two were plain `logger.info`
    // and carried none — so the two events that hold the SCORE and the verdict
    // were the only ones that could not be attributed to a child. Asked "how is
    // this learner doing", the log store could answer which notes they got
    // wrong and not one thing about how they did.
    const who = { learnerId: traceFieldsRef.current.learnerId };
    if (!access.persistent) {
      logger.info('piano.exercise-assessment', { ...who, ...pianoAssessmentTelemetry(body, { outcome: 'skipped-guest' }) });
      return;
    }
    const response = await pianoAttemptClient.record(currentUser, body, { keepalive });
    const outcome = pianoPersistenceOutcome(response);
    const log = pianoAssessmentTelemetry(body, {
      outcome, status: response.status, error: response.error, durationMs: response.durationMs,
    });
    if (outcome === 'saved') logger.info('piano.exercise-assessment', { ...who, ...log });
    else logger.warn('piano.exercise-assessment', { ...who, ...log });
  }, [access.persistent, challenge, currentUser, logger, programId, selectedMode, stepId, subject, persistAssessment]);

  // THE RESOLVE HOLD. A resolved attempt keeps its staff up for RESOLVE_HOLD_MS
  // before the host hears `onPassed`/`onFailed`; input is ignored meanwhile (a
  // key still down must not start the next attempt) and the exit gesture is
  // untouched. Unmounting cancels the pending callback.
  const onPassedRef = useRef(onPassed);
  const onFailedRef = useRef(onFailed);
  const onHoldEndRef = useRef(onHoldEnd);
  onHoldEndRef.current = onHoldEnd;
  onPassedRef.current = onPassed;
  onFailedRef.current = onFailed;
  const [resolveHold, setResolveHold] = useState(null);
  // A passed free take with trouble spots keeps its staff up with the badges until a piano key or TROUBLE_HOLD_MS.
  const [troubleHold, setTroubleHold] = useState(null);
  const troubleEndRef = useRef(null);
  const troubleBaselineRef = useRef(new Set());
  // The hold has fired and the host has been told (and has recorded the take).
  // A local result card's key waits for this; see RESULT_ARM_MS.
  const [resolveFired, setResolveFired] = useState(false);
  const resolveHeldRef = useRef(false);
  const resolveTimersRef = useRef([]);
  const cancelResolveHold = useCallback(() => {
    resolveTimersRef.current.forEach((timer) => globalThis.clearTimeout(timer));
    resolveTimersRef.current = [];
    resolveHeldRef.current = false;
    troubleEndRef.current = null;
    setTroubleHold(null);
    setResolveHold(null);
    setResolveFired(false);
  }, []);
  const holdResolve = useCallback((outcome, fire, active) => {
    if (!active) return;
    resolveHeldRef.current = true;
    setResolveHold({ outcome, settled: false });
    logger.info('piano.exercise-resolve-held', { ...traceFieldsRef.current, outcome, holdMs: RESOLVE_HOLD_MS });
    resolveTimersRef.current = [
      globalThis.setTimeout(() => setResolveHold((hold) => (hold ? { ...hold, settled: true } : hold)), RESOLVE_PULSE_MS),
      globalThis.setTimeout(() => { resolveHeldRef.current = false; fire(); setResolveFired(true); }, RESOLVE_HOLD_MS),
    ];
  }, [logger]);
  useEffect(() => () => {
    resolveTimersRef.current.forEach((timer) => globalThis.clearTimeout(timer));
  }, []);
  const holdTrouble = useCallback((flagged, fire) => {
    resolveHeldRef.current = true;
    troubleBaselineRef.current = new Set([...activeNotesRef.current].map(([midi, note]) => `${midi}:${note?.timestamp ?? ''}`));
    setResolveHold({ outcome: 'passed', settled: true });
    setTroubleHold({ flagged });
    logger.info('piano.exercise-resolve-held', { ...traceFieldsRef.current, outcome: 'passed', holdMs: TROUBLE_HOLD_MS, trouble: true });
    troubleEndRef.current = (endedBy) => {
      if (!troubleEndRef.current) return;
      troubleEndRef.current = null;
      resolveTimersRef.current.forEach((timer) => globalThis.clearTimeout(timer));
      resolveTimersRef.current = [];
      resolveHeldRef.current = false;
      setTroubleHold(null);
      logger.info('piano.learn.trouble-spots.hold', { ...traceFieldsRef.current, flagged, endedBy });
      fire();
      setResolveFired(true);
    };
    resolveTimersRef.current = [globalThis.setTimeout(() => troubleEndRef.current?.('timer'), TROUBLE_HOLD_MS)];
  }, [logger]);

  useEffect(() => {
    if (!snapshot.result || !resultReady || persistedRef.current) return;
    // installRuntime's effect is declared earlier than this one, so a commit
    // that both replaces the runtime AND re-runs this effect (its deps —
    // `requirement`, `persist` — change on every host-driven advance, even to
    // the SAME material) runs installRuntime first. That resets persistedRef
    // to false and repoints `runtimeRef`/`assessmentIdRef` at the NEW attempt
    // before this effect body executes — but `snapshot` here is still the OLD
    // runtime's just-completed result, captured before the swap. Persisting
    // it now would report a second, unplayed "completion" of the same result
    // under the NEW attempt's id, and spend the guard that attempt needed for
    // its own real one — leaving a genuinely-played run with nowhere to go.
    // Bail out whenever the runtime has already moved on from this snapshot.
    if (runtimeRef.current?.getStoreSnapshot?.() !== snapshot) return;
    // A JUDGED attempt: completed, or stalled after real input. An `aborted`
    // one is persisted below and reported nowhere — there is nothing in it to
    // judge, and a host counting failures must not count a walk-away.
    const judged = JUDGED_STATUSES.has(snapshot.result.status);
    const passed = judged && runPassed(snapshot.result, { challenge, passScore: runRequirement?.passScore });
    // THE SHIFTED ENTRY. A failed cued Learn take is tested against the
    // expectation shifted by whole beats (performance/entryShift.js); a steady
    // take one beat late is named rather than reported as "timing". The log
    // closes here: the result is what it is judged at. Pass/fail and every
    // score stay the engine's.
    onsetLogOpenRef.current = false;
    const shiftTested = judged && learnCued && timed && !passed && Boolean(countIn);
    const onsetLog = onsetLogRef.current;
    const shift = shiftTested ? detectEntryShift(snapshot, onsetLog, {
      beatMs: countIn.periodMs,
      from: Math.min(onsetLog[0]?.t ?? Infinity, snapshot.startedAt ?? Infinity),
      to: Date.now(),
    }) : null;
    const entryShiftBeats = shiftTested ? shift?.beats ?? 0 : null;
    if (shiftTested) {
      setEntryShift(shift);
      // The take as played, for reading a timing failure from the log alone:
      // each onset as [midi, ms from the first count-in click, phase].
      traceEvent('piano.exercise-onset-log', {
        id: subject?.id ?? null, entryShiftBeats, reason: shift ? entryShiftReason(shift.beats) : null,
        matched: shift?.matched ?? null, possible: shift?.possible ?? null, unshiftedShare: shift?.unshiftedShare ?? null,
        beatMs: Math.round(countIn.periodMs), leadInMs: snapshot.leadInMs ?? 0,
        onsets: onsetLog.slice(0, 64).map((onset) => [onset.midi, Math.round(onset.t - snapshot.startedAt), onset.phase]),
      });
    }
    // Tested: `entryShift` rides on the result, `{ beats: 0 }` when none was
    // named. Untested (passed, untimed, outside Learn): absent. Consumers read
    // absent as null ("not tested") and 0 as "tested, none".
    const entryShiftEvidence = !shiftTested ? {}
      : { entryShift: shift ? { beats: shift.beats, matched: shift.matched, possible: shift.possible } : { beats: 0 } };
    persist({ ...snapshot.result, ...entryShiftEvidence });
    if (!judged) return;
    // `traceEvent`, not a bare `logger.info`: this is the event that says how a
    // run ENDED, and without the trace fields it said so about nobody. See the
    // note in `persist`.
    traceEvent('piano.exercise-complete', {
      id: subject?.id ?? null, purpose: challenge ? 'challenge' : 'practice', matcher: snapshot.matcher,
      status: snapshot.result.status,
      // Both are absent on a stalled attempt, which is finalized without a
      // verdict at all. `null` says "this run produced none" — a hardcoded
      // `false` would say "the engine judged it and said no".
      score: snapshot.result.score ?? null,
      // `verdict.passed` is the engine's record and stays in the evidence
      // untouched — but on a requirement carrying only a passScore it is always
      // true, so it would tell a false story on its own. `passed` is what the
      // child was shown.
      engine_verdict: snapshot.result.verdict?.passed ?? null,
      passed,
    });
    if (snapshot.matcher === 'timed') {
      // How the run went against the click, in one line: the numbers behind
      // the result copy, and the window the first beat was judged with.
      const summary = timedRunSummary(snapshot.result, snapshot);
      const first = (snapshot.expectation?.events ?? []).findIndex((event) => event.notes.length);
      traceEvent('piano.exercise-timing-summary', {
        id: subject?.id ?? null,
        kind: summary.kind,
        late: summary.late,
        early: summary.early,
        offbeat: summary.offbeat,
        medianDriftMs: Number.isFinite(summary.medianDriftMs) ? Math.round(summary.medianDriftMs) : null,
        // The first beat's window, as judged — already widened for a slowed run.
        windowMs: first >= 0 ? Math.round(timedWindowMs(snapshot, first)) : null,
        placement: roundScore(snapshot.result.criteria?.placement),
        tempoPercent: snapshot.policy?.tempoPercent ?? 100,
        // A whole-beat shifted entry on a failed cued Learn take: +1 one beat
        // late, −1 one beat early, 0 none found; null when not tested.
        entryShiftBeats,
      });
    }
    // A judged attempt that did not clear its bar. `onPassed` stays
    // automatic for every host;
    // a failure is reported to the host so it can offer its own ways forward —
    // and so a host counting failures counts only attempts that actually
    // happened. Reported AFTER the resolve hold, so the last note's verdict is
    // on screen first.
    if (!passed) {
      const result = { ...snapshot.result, assessmentId: assessmentIdRef.current, ...entryShiftEvidence };
      holdResolve('failed', () => onFailedRef.current?.(result), Boolean(onFailedRef.current));
    }
  }, [challenge, traceEvent, persist, resultReady, runRequirement, snapshot, subject, holdResolve, learnCued, timed, countIn]);

  // Completion belongs to the host whenever it supplied a callback. Every
  // host advances automatically; this piano surface has no pointer controls.
  const passTakenRef = useRef(false);
  const onResultContinueRef = useRef(onResultContinue);
  onResultContinueRef.current = onResultContinue;
  const judgedResult = resultReady && JUDGED_STATUSES.has(snapshot.result?.status) ? snapshot.result : null;
  const resultPassed = runPassed(judgedResult, { challenge, passScore: runRequirement?.passScore });
  const hostOwnsResult = resultPassed
    ? Boolean(onPassed)
    : Boolean(onFailed) && failurePresentation !== 'local';
  const localRetry = Boolean(judgedResult && !hostOwnsResult);
  // A local result card whose take the host is still to be told about (the
  // failure hold above). Until the hold fires, and for RESULT_ARM_MS after,
  // the card takes no key: see RESULT_ARM_MS. A run with no `onFailed` has no
  // hold and keeps its immediate piano retry.
  const resultHoldBacked = localRetry && !resultPassed && Boolean(onFailed);
  const resultSettled = !resultHoldBacked || resolveFired;
  const [resultArmedRaw, setResultArmed] = useState(false);
  const resultArmed = !resultHoldBacked || (resolveFired && resultArmedRaw);
  useEffect(() => {
    if (!resultHoldBacked || !resolveFired) { setResultArmed(false); return undefined; }
    const timer = globalThis.setTimeout(() => {
      setResultArmed(true);
      logger.info('piano.exercise-result-armed', { ...traceFieldsRef.current, armMs: RESULT_ARM_MS, hostAction: Boolean(onResultContinueRef.current) });
    }, RESULT_ARM_MS);
    return () => globalThis.clearTimeout(timer);
  }, [resultHoldBacked, resolveFired, logger]);
  useEffect(() => {
    passTakenRef.current = false;
    cancelResolveHold();
  }, [runtime, cancelResolveHold]);
  useEffect(() => {
    if (!judgedResult || !resultPassed || !onPassed || passTakenRef.current) return;
    passTakenRef.current = true;
    const firePass = (meta) => {
      logger.info('piano.exercise-pass-taken', { ...traceFieldsRef.current, via: 'automatic', ...(meta ? { held: true } : {}) });
      const passed = { ...judgedResult, assessmentId: assessmentIdRef.current };
      // Hosts that know nothing of the hold are called exactly as before: one argument.
      if (meta) onPassedRef.current?.(passed, meta); else onPassedRef.current?.(passed);
    };
    const flagged = troubleStepFree
      ? troubleSpots(wrongTallyRef.current, askEventsOf(instance, snapshot).map((event) => event.id)).flagged.length : 0;
    // RECORD FIRST: a pass with trouble spots is reported the moment it resolves, so nothing that happens to the take
    // during the hold (a tap, a remount, leaving) can lose it. The hold only delays the NEXT take (`onHoldEnd`).
    // Only a host that handles the hold (it passed `onHoldEnd`) gets the pass first; any other keeps its old order.
    if (flagged > 0 && onHoldEndRef.current) { firePass({ held: true }); holdTrouble(flagged, () => onHoldEndRef.current()); }
    else if (flagged > 0) holdTrouble(flagged, () => firePass());
    else holdResolve('passed', () => firePass(), true);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- decided once, when the take passes
  }, [judgedResult, resultPassed, onPassed, logger, holdResolve, holdTrouble]);
  // Any piano key struck during the trouble hold ends it. It was struck while input was held, so it is never a note
  // of the next take: that key is already down (the next run's baseline) when the host installs it.
  useEffect(() => {
    if (!troubleHold) return;
    for (const [midi, note] of activeNotes) {
      if (!troubleBaselineRef.current.has(`${midi}:${note?.timestamp ?? ''}`)) { troubleEndRef.current?.('key'); return; }
    }
  }, [activeNotes, troubleHold]);
  // A host that offers a next step (a slower tempo, one hand, fewer bars)
  // gets the key press for it, so the child never has to reach for the
  // glass to take the help the result card recommends. A pedal does the same.
  const continueFromPiano = (via = 'piano') => {
    const hostAction = onResultContinueRef.current;
    logger.info('piano.exercise-retry', { ...traceFieldsRef.current, via, action: hostAction ? 'host' : 'repeat' });
    if (hostAction) hostAction();
    else installRuntime();
  };
  const { exitHeld } = usePianoExitGesture({
    activeNotes, keyboard: keyboardConfig, onExit, enabled: Boolean(onExit) || localRetry,
    continueEnabled: localRetry && resultArmed, resetKey: runtime,
    onContinue: () => continueFromPiano('piano'),
  });

  /**
   * The stall: a free challenge that was started, took real notes, and stopped.
   *
   * Every condition is load-bearing (see `FREE_STALL_MS`): `challenge` because
   * practice has no ladder and nothing to report a failure to; `free` because a
   * cued ask already fails on its own; `running` because a prepared attempt has
   * no input in it and a finished one has an answer already; and `musicalInput`
   * because an attempt a child never played is an abandonment, not a failure.
   *
   * `noteOnTick` is the reset — a new note restarts this effect, and with it
   * the timer. The runtime is re-read inside the callback rather than closed
   * over: twenty seconds is long enough for the attempt underneath to have
   * finished, been retried, or been replaced.
   */
  const stallable = !snapshot.paused && challenge && snapshot.mode === 'free'
    && snapshot.status === 'running' && snapshot.musicalInput === true;
  const hintPolicy = askTuple?.hints ?? 'none';
  const hintable = stallable && hintPolicy === 'after-stall';
  useEffect(() => {
    setAfterStallHint(false);
  }, [hintPolicy, subject]);
  useEffect(() => {
    if (!hintable) return undefined;
    // A new note is fresh work on the ask. Hide a previously revealed answer
    // and begin its quiet interval again, matching the stall clock's reset.
    setAfterStallHint(false);
    const timer = globalThis.setTimeout(() => setAfterStallHint(true), HINT_REVEAL_MS);
    return () => globalThis.clearTimeout(timer);
  }, [hintable, noteOnTick]);
  useEffect(() => {
    if (!stallable) return undefined;
    const timer = globalThis.setTimeout(() => {
      const active = runtimeRef.current;
      const state = active?.getSnapshot();
      if (!state || state.status !== 'running' || !state.musicalInput) return;
      logger.info('piano.exercise-stalled', {
        id: subject?.id ?? null,
        matcher: state.matcher,
        stallMs: FREE_STALL_MS,
        matched_notes: Object.keys(state.hits).length,
      });
      // The runtime's own terminal path, taken as it stands: it finalizes with
      // `status: 'timeout'` and no verdict, which is what makes `runPassed`
      // answer false without this component asserting anything about it.
      active.timeout();
    }, FREE_STALL_MS);
    return () => globalThis.clearTimeout(timer);
  }, [logger, noteOnTick, stallable, subject]);

  // The Silver check's stall. Only a newly matched note restarts it, so pressing
  // wrong keys cannot keep a take alive.
  const matchedNotes = Object.keys(snapshot.hits ?? {}).length;
  const incompleteArmed = Boolean(incompleteAfterMs) && !challenge && snapshot.mode === 'free' && !snapshot.paused
    && snapshot.status === 'running' && snapshot.musicalInput === true;
  useEffect(() => {
    if (!incompleteArmed) return undefined;
    const timer = globalThis.setTimeout(() => {
      logger.info('piano.exercise-stalled', { id: subject?.id ?? null, matcher: 'cursor', stallMs: incompleteAfterMs, matched_notes: matchedNotes, ending: 'incomplete' });
      runtimeRef.current?.finishIncomplete();
    }, incompleteAfterMs);
    return () => globalThis.clearTimeout(timer);
  }, [incompleteAfterMs, incompleteArmed, logger, matchedNotes, subject]);
  // A child who never finds the first note still gets an answer and a way forward.
  const unarmedStray = Boolean(incompleteAfterMs) && !challenge && snapshot.status === 'prepared' && !snapshot.paused ? strayPress : null;
  useEffect(() => {
    if (!unarmedStray) return undefined;
    const timer = globalThis.setTimeout(() => runtimeRef.current?.finishUnstarted(unarmedStray), incompleteAfterMs);
    return () => globalThis.clearTimeout(timer);
  }, [incompleteAfterMs, unarmedStray]);

  /**
   * The three states this run cannot leave on its own. Reported through an
   * effect rather than from render so the host is told once, after the state
   * has settled, and never mid-render.
   *
   * `no-access` is WITHHELD until the user has settled. `currentUser` starts
   * `null` and hydrates asynchronously (`PianoUserContext`, which retries its
   * roster fetch on a 2s/5s/15s/30s backoff — precisely during the backend
   * restarts this reporting exists for), and `resolveExerciseRunAccess` denies a
   * challenge to a falsy user. Reporting on the first commit would tell a host
   * "this player is not allowed" about a player who simply has not arrived yet.
   * `null` means not hydrated; `'guest'` means hydrated and not permitted, and
   * only that second one is a real answer.
   */
  // Both halves are set together by the load, so "settled with nothing" is the
  // single condition — `instance === null` alone would report a resolved SCORE
  // as a missing exercise, and the gate would fail open on a passage that had
  // just arrived intact.
  const notFound = instance === null && score === null;
  const unavailableReason = !access.allowed ? (currentUser ? 'no-access' : null)
    : notFound ? 'instance-not-found'
      : unrunnable ? 'unrunnable' : null;
  const reportedUnavailableRef = useRef(null);
  useEffect(() => {
    if (!unavailableReason || reportedUnavailableRef.current === unavailableReason) return;
    reportedUnavailableRef.current = unavailableReason;
    if (unavailableReason === 'unrunnable') onUnavailable?.(unavailableReason, unrunnable);
    else onUnavailable?.(unavailableReason);
  }, [onUnavailable, unavailableReason, unrunnable]);

  /**
   * A `tier` this surface cannot use — `'2'`, `2.5`, `4`, `-1` — falls back to
   * derivation, which is the right behaviour and the wrong silence: the caller
   * that will pass this is a config-driven host reading an authored level, and
   * a tier that never arrives looks exactly like a tier that was never set.
   * Said once per value, from an effect, so a re-render is not a second report.
   */
  const tierUsable = Number.isInteger(tier) && tier >= 0 && tier <= 3;
  useEffect(() => {
    if (tier == null || tierUsable) return;
    logger.warn('piano.exercise-tier-invalid', { tier, type: typeof tier });
  }, [logger, tier, tierUsable]);


  /**
   * WHAT THE CLICKS ACTUALLY MEAN for this ask.
   *
   * The bank writes its scales in eighths, so a quarter-pulse count-in's
   * "play at that speed" promise was false — see `askPace` for the run this
   * cost. Derived from the compiled expectation
   * rather than from the instance's note values: the expectation is what the
   * engine grades against, and a sentence about the speed has to be a sentence
   * about the grid the child is actually being measured on.
   */
  const cuedPace = useMemo(() => {
    const events = snapshot.expectation?.events;
    if (!Array.isArray(events) || !countIn) return null;
    // How many score quarters sit between two selected count-in clicks.
    const clickQuarters = countIn.periodMs * countIn.gradedBpm / 60000;
    return askPace(events.map((event) => event.onsetQuarter), clickQuarters);
  }, [snapshot.expectation, countIn]);

  const countdownElapsedMs = timeline
    ? (snapshot.leadInMs ?? 0) - timeline.countdownRemainingMs + timeline.elapsedMs
    : 0;
  const countdown = countIn ? countdownPresentation({
    clicks: countIn.clicks, elapsedMs: countdownElapsedMs, leadInMs: countIn.leadInMs,
  }) : null;
  // Null during the pre-roll (the first anchored click has not sounded yet).
  const countInBeat = countingDown && countdownElapsedMs >= 0 ? countdown?.remaining ?? null : null;
  // A cued Learn passage counts UP with the clicks instead (countUpPresentation):
  // 1..N with the clicks (1 at once when the press is the first click), the
  // last carrying "next click: play". Nothing on the first beat.
  const countUp = learnCued && countIn
    ? countingDown ? countUpPresentation({ clicks: countIn.clicks, elapsedMs: countdownElapsedMs, leadInMs: countIn.leadInMs, periodMs: countIn.periodMs, slots: countIn.slots }) : null
    : null;

  // Resolved once per config: see the anchored click below.
  const clickLead = useMemo(() => resolveClickLead(kioskConfig, audioContext()), [kioskConfig]);

  /**
   * A cued ask arms on ANY key — the child is saying "I am here", not playing
   * yet — and then hears at most four clicks before the first graded beat.
   * The runtime is `running` for the whole lead-in (only the target times are
   * shifted), which is exactly why the metronome below needs no special case:
   * its clicks and the first played beat are one uninterrupted grid.
   */
  const startCountIn = useCallback(({ gapMs = 0, reason = 'arming-key', armedAt = null, downbeatAt = null } = {}) => {
    if (!runtime) return;
    // No usable tempo to count at — start anyway. A key that does nothing is a
    // dead surface, and a child cannot tell that apart from a broken piano.
    // THE FIRST CLICK MUST STILL BE SCHEDULABLE. Clicks are anchored to
    // `startedAt` and played `leadMs` early; anchored at the key press itself,
    // the first click would already be in the past and be skipped, and a child
    // counting "one" would hear the count begin on "two". So the grading clock
    // starts a pre-roll later: the lead plus room for the scheduler's tick.
    // A press on the piano is the first click itself (`downbeatAt`): no pre-roll,
    // and the scheduler skips that already-past beat rather than sound it late.
    const downbeat = Number.isFinite(downbeatAt);
    const prerollMs = downbeat ? 0 : Math.max(gapMs, Math.max(0, clickLead.leadMs) + CLICK_PREROLL_MS);
    // An aligned count ends on the beat before the first note, so the grader's
    // clock starts there too; any other count still covers the whole first bar.
    const originQuarter = countIn && (learnCued ? countIn.entry !== 'unaligned' : countIn.entry === 'aligned')
      ? Math.max(0, Number(runtime.getSnapshot()?.expectation?.events?.[0]?.onsetQuarter) || 0) : 0;
    runtime.start({ time: downbeat ? downbeatAt : Date.now() + prerollMs, leadInMs: countIn?.leadInMs ?? 0, ...(originQuarter ? { originQuarter } : {}), clock: 'date-now' });
    countdownHeldRef.current = new Set(activeNotesRef.current.keys());
    setClockNow(Date.now());
    traceEvent('piano.exercise-countdown-started', {
      ...timedRunPresentation(runtime.getSnapshot(), Date.now()),
      pulseCount: countIn?.clicks ?? 0, pulseBpm: countIn?.pulseBpm ?? null,
      leadInMs: countIn?.leadInMs ?? 0, prerollMs, downbeat, entry: countIn?.entry ?? null,
      bars: countIn?.bars ?? null, readyBar: countIn?.readyBar ?? null, slots: countIn?.slots?.length ?? null,
      armedAt, waitedMs: Number.isFinite(armedAt) ? Date.now() - armedAt : null,
      ignored: [...activeNotesRef.current.keys()], reason,
    });
  }, [clickLead, countIn, learnCued, runtime, traceEvent]);

  /**
   * `startOnReady` (no live caller today) starts the count-in as soon as the
   * run is ready, with no arming key — and so with no armed state either, even
   * on a Learn passage: there is no key press for the first click to hide under.
   */
  useEffect(() => {
    if (startOnReady && runtime && snapshot.status === 'prepared' && snapshot.mode === 'cued' && !snapshot.paused) startCountIn();
  }, [startOnReady, runtime, snapshot.status, snapshot.mode, snapshot.paused, startCountIn]);

  /**
   * A PEDAL IS "ANY KEY" (sustain, soft or sostenuto: CC 64/66/67 pressed down) everywhere the drill
   * already takes any key: the start of a cued Learn take (the press is beat one) and the result card's continue. It is
   * never a note: the CC never reaches `activeNotes`, so it cannot be graded. Rising edge only, so a
   * held or half pedal acts once. Nothing while listening.
   */
  const pedalLevelsRef = useRef({});
  const onPedalRef = useRef(null);
  // Every press is logged with what the drill did with it, so a pedal that "does nothing"
  // on the real piano can be told apart from one that never arrived (2026-11-24).
  onPedalRef.current = (controller, value) => {
    const said = (acted, ignored = null) => traceEvent('piano.exercise-pedal', { controller, value, acted, ignored });
    if (demonstratingRef.current) { said(null, 'listening'); return; }
    if (localRetry && resultArmed) { said('continue'); continueFromPiano('pedal'); return; }
    if (!learnCued || !runtime) { said(null, 'not-cued'); return; }
    if (cueHoldRef.current) { said(null, 'not-prepared'); return; }
    const state = runtime.getSnapshot();
    if (state.paused) { said(null, 'paused'); return; }
    if (state.status !== 'prepared') {
      // Running is the count-in ('counting') or the take after it ('playing').
      const running = state.status === 'running' && timedRunPresentation(state, Date.now()).phase === 'countdown' ? 'counting' : 'playing';
      said(null, state.status === 'running' ? running : 'not-prepared');
      return;
    }
    const at = Date.now();
    said('start');
    traceEvent('piano.exercise-armed', { at, held: [], onsets: [], pedal: controller, downbeat: true });
    startCountIn({ reason: 'pedal', downbeatAt: at });
  };
  useEffect(() => subscribeRaw?.(({ data } = {}) => {
    if (!data || data.length < 3 || (data[0] & 0xf0) !== 0xb0 || !PEDAL_CONTROLLERS.includes(data[1])) return;
    const previous = pedalLevelsRef.current[data[1]] ?? 0;
    pedalLevelsRef.current[data[1]] = data[2];
    if (isRisingEdge(previous, data[2])) onPedalRef.current?.(data[1], data[2]);
  }) ?? undefined, [subscribeRaw]);

  /**
   * THE MISSED CUE. When the first note's window has closed with nothing played in it, the
   * take is thrown back to the count (a new runtime, nothing recorded, no credit or failure)
   * and the count starts again after a short pause. Capped, so a child who cannot find the
   * cue is not looped forever: the cap hands the take back to the ordinary result.
   */
  const cueRestartsRef = useRef(0);
  // True from a missed cue until its count starts: a late child's next note must not arm a count under their playing.
  const cueHoldRef = useRef(false);
  const [cueRestart, setCueRestart] = useState(null);
  useEffect(() => {
    if (!learnCued || !countIn || !runtime || snapshot.status !== 'running' || snapshot.paused) return undefined;
    const dueAt = missedCueDueAt(snapshot);
    if (dueAt == null) return undefined;
    const check = () => {
      const current = runtime.getSnapshot();
      if (current.status !== 'running' || current.paused) return;
      const missed = missedCue(current, onsetLogRef.current, Date.now());
      if (!missed) { cueRestartsRef.current = 0; setReadyBarForced(false); return; }
      if (cueRestartsRef.current >= maxCueRestarts) {
        logger.info('piano.exercise-cue-restart-capped', { ...traceFieldsRef.current, restarts: cueRestartsRef.current });
        return;
      }
      cueRestartsRef.current += 1;
      setReadyBarForced(true);
      logger.info('piano.exercise-cue-missed', { ...traceFieldsRef.current, attempt: cueRestartsRef.current,
        offsetMs: missed.firstOnsetOffsetMs, windowMs: Math.round(missed.windowMs), beatMs: Math.round(countIn.periodMs) });
      cueHoldRef.current = true;
      setCueRestart({ n: cueRestartsRef.current });
      installRuntime();
    };
    // A note struck at the very end of the window reaches the onset log a render later: read it after a margin.
    const timer = globalThis.setTimeout(check, Math.max(0, dueAt - Date.now()) + CUE_LOG_MARGIN_MS);
    return () => globalThis.clearTimeout(timer);
  // The take's identity is its start; `snapshot` republishes on every note.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [learnCued, countIn, runtime, snapshot.status, snapshot.paused, snapshot.startedAt, installRuntime, logger, maxCueRestarts]);
  useEffect(() => {
    if (!cueRestart || !runtime || snapshot.status !== 'prepared' || snapshot.paused) return undefined;
    const timer = globalThis.setTimeout(() => {
      // A child who armed the start themselves in the meantime has begun it.
      cueHoldRef.current = false;
      if (runtime.getSnapshot().status !== 'prepared') { setCueRestart(null); return; }
      setCueRestart(null);
      startCountIn({ gapMs: Math.min(countIn?.periodMs ?? START_GAP_MAX_MS, START_GAP_MAX_MS), reason: 'missed-cue' });
    }, CUE_RESTART_PAUSE_MS);
    return () => globalThis.clearTimeout(timer);
  }, [cueRestart, runtime, snapshot.status, snapshot.paused, countIn, startCountIn]);

  // Tell the host once per take that the child has begun it (the arming note
  // or key), so a host can tell a take that was opened from one that was played.
  const onStartedRef = useRef(onStarted);
  onStartedRef.current = onStarted;
  const startedRuntimeRef = useRef(null);
  useEffect(() => {
    if (!runtime || snapshot.status === 'prepared' || startedRuntimeRef.current === runtime) return;
    startedRuntimeRef.current = runtime;
    onStartedRef.current?.();
  }, [runtime, snapshot.status]);

  /**
   * The notes that can arm a free ask: the pitches of the event the cursor is
   * sitting on. For a single-note ask that is "the first expected note". For a
   * CHORD — the `held` matcher's `ordering: any` material — it is any member,
   * because material whose own contract is "any order" must not then demand one
   * particular finger first; a child reaching the chord from the top would be
   * left pressing keys at a run that never starts.
   */
  const armingPitches = useMemo(() => {
    const events = snapshot.expectation?.events ?? [];
    const current = events[snapshot.cursor ?? 0];
    return new Set((current?.notes ?? []).map((note) => note.midi));
  }, [snapshot]);

  /**
   * The pre-pulse, and its end. Metronome practice promises a pulse to settle
   * into, and the first note is what STARTS the run — so the grid has to be
   * audible before it, or the click only ever arrives after the moment it was
   * meant to guide. But a kiosk nobody armed is a room being clicked at, so the
   * pulse gets a budget: `PRE_PULSE_LIMIT_MS` and then silence.
   *
   * The timer only exists while the pre-pulse does, so arming (which makes
   * `prePulse` false) and unmounting both clear it through the same cleanup.
   */
  // A cued Learn take marked `leadInLoop` (the first timed step of a passage, 2026-11-23) opens on the same
  // free-running beat loop until a key arms its count-in: the retired "Settle into a beat" step, as a lead-in.
  const leadIn = leadInLoop && snapshot.mode === 'cued';
  const prePulse = snapshot.status === 'prepared' && (snapshot.mode === 'metronome' || leadIn);
  useEffect(() => {
    if (!prePulse || prePulseStopped) return undefined;
    const timer = globalThis.setTimeout(() => setPrePulseStopped(true), PRE_PULSE_LIMIT_MS);
    return () => globalThis.clearTimeout(timer);
  }, [prePulse, prePulseStopped]);

  /**
   * THE CLICK IS ON THE GRADING CLOCK. A cued run's clicks are anchored to the
   * attempt's own `startedAt` (the first count-in click) and played `leadMs`
   * early, so the beat the child HEARS — out of the piano, over Bluetooth — is
   * the beat they are graded on. Unanchored, the grid started whenever this
   * effect ran plus 80 ms and then reached the ear ~0.2-0.3 s later still: a
   * child playing exactly on the click was graded one eighth late.
   */
  const clickAnchorMs = snapshot.mode === 'cued' && Number.isFinite(snapshot.startedAt) ? snapshot.startedAt : undefined;
  useEffect(() => {
    if (clickAnchorMs === undefined) return;
    logClickAnchored(clickLead, { anchorMs: clickAnchorMs, assessmentId: assessmentIdRef.current ?? null });
  }, [clickAnchorMs, clickLead]);

  /**
   * THE BEAT LOOP ("Settle into a beat", a click-guided Learn passage). The click runs on its own and the
   * band above the score steps a marker through the bars' beats, beat 1 accented, so the pulse can be SEEN
   * before anything is asked of the child. Nothing waits for them: the first note starts the take whenever
   * they like, and the loop keeps going under it. Both the click and the marker read one anchor, fixed
   * the moment the run is ready, so what is lit is what is heard.
   */
  const learnPulse = surface === 'learn-lab' && Boolean(score) && (snapshot.mode === 'metronome' || (leadIn && prePulse));
  const pulseLive = learnPulse && !snapshot.paused && ((prePulse && !prePulseStopped) || snapshot.status === 'running');
  useEffect(() => {
    if (!learnPulse || !runtime || pulseAnchor != null || !(prePulse && !prePulseStopped)) return;
    setPulseAnchor(Date.now() + BEAT_LOOP_LEAD_MS);
  }, [learnPulse, runtime, pulseAnchor, prePulse, prePulseStopped]);
  useEffect(() => {
    if (!pulseLive) return undefined;
    const timer = globalThis.setInterval(() => setPulseNow(Date.now()), 60);
    return () => globalThis.clearInterval(timer);
  }, [pulseLive]);
  const pulsePeriodMs = countIn?.pulseBpm > 0 ? 60000 / countIn.pulseBpm : clickBpm > 0 ? 60000 / clickBpm : null;
  const beatLoop = pulseLive && pulseAnchor != null ? beatLoopPosition({ anchorMs: pulseAnchor, nowMs: pulseNow, periodMs: pulsePeriodMs, beats: beatsPerMeasure }) : null;

  useMetronomeClick({
    anchorMs: learnPulse ? pulseAnchor ?? undefined : clickAnchorMs,
    // The beat loop accents the meter's 1; a cued Learn count accents the 1 of each bar it counts.
    beatsPerBar: learnPulse ? beatsPerMeasure : (learnCued && countIn?.clicksPerBar > 0 ? countIn.clicksPerBar : undefined),
    gain: clickGain,
    leadMs: clickLead.leadMs,
    // The click keeps going while a late entry's last note is awaited: the child
    // is still playing to it.
    enabled: !snapshot.paused && (!learnPulse || pulseAnchor != null) && (((snapshot.status === 'running' || awaitingTimeline || awaitingEntry) && ['metronome', 'cued'].includes(snapshot.mode))
      || (prePulse && !prePulseStopped)),
    // The tempo the attempt is GRADED at, which is not always `clickBpm`: a
    // cued rung carries no `gates.pace`, so a tempo-less single-event instance
    // (graded at the engine's default) would leave this NaN — the hook then
    // creates no scheduler at all and the count-in counts in silence.
    // The running click keeps the count-in's grid: the child was counted in one
    // click per note and the music must not silently revert to quarters on the
    // downbeat. `timeline.bpm` is the score's quarter tempo, scaled here by the
    // same pulse the count-in used.
    bpm: timeline?.phase === 'running'
      ? (countIn?.gradedBpm > 0 ? timeline.bpm * (countIn.pulseBpm / countIn.gradedBpm) : timeline.bpm)
      : countIn?.pulseBpm ?? clickBpm,
  });
  useEffect(() => {
    if (!runtime) return;
    const previousHeld = previousNotesRef.current;
    const onsets = held.filter((midi) => !previousHeld.includes(midi));
    const releases = previousHeld.filter((midi) => !held.includes(midi));
    previousNotesRef.current = held;
    // A demonstration note held back under a key that ended the coach's Listen is released when that key comes up.
    if (releases.length) demo.releaseKept(releases);
    // Listening: the child's keys are not a take and start nothing, unless a key may end this demonstration
    // (the coach's own Listen): then the first key ends it and plays on as the take's first note.
    if (demonstratingRef.current) {
      if (!demoOnKeyRef.current || (!keyEndedDemoRef.current && !onsets.length)) return;
      if (!keyEndedDemoRef.current) {
        keyEndedDemoRef.current = true;
        listenSettleRef.current = null;
        // The demonstration's own notes are released one by one; no all-notes-off over the child's key.
        demo.releaseForKey(held);
        demoOnKeyRef.current();
      }
    }
    const time = Date.now();
    const afterListen = listenSettleRef.current;
    if (afterListen && !afterListen.released && held.length === 0) afterListen.released = true;
    traceStream('piano.exercise-midi-state', {
      heldBefore: previousHeld,
      heldAfter: held,
      onsets,
      releases,
      assessmentCursor: runtime.getSnapshot().cursor,
      status: runtime.getSnapshot().status,
      time,
    });
    for (const midi of releases) countdownHeldRef.current.delete(midi);
    // The raw onset log of a cued Learn take (see `onsetLogRef`): every onset,
    // whatever the engine makes of it, at its own MIDI time.
    if (learnCued && onsetLogOpenRef.current && onsets.length) {
      const logState = runtime.getSnapshot();
      const logPhase = logState.status === 'prepared' ? 'armed'
        : logState.status !== 'running' ? 'after'
          : timedRunPresentation(logState, time).phase === 'countdown' ? 'countdown' : 'running';
      for (const midi of onsets) {
        const stamped = activeNotes.get(midi)?.timestamp;
        onsetLogRef.current.push({ midi, t: Number.isFinite(stamped) ? stamped : time, phase: logPhase });
      }
    }
    if (exitHeld) return;
    // Resolve hold: the attempt is decided; a key still down is not an answer.
    if (resolveHeldRef.current) return;
    const currentState = runtime.getSnapshot();
    const timedInput = currentState.matcher === 'timed' && currentState.status === 'running';
    /**
     * A TIMED ONSET IS JUDGED AT THE NOTE'S OWN TIME — the MIDI event's
     * timestamp, carried on `activeNotes` — never at the moment this effect got
     * round to running, which is a render (and a bridge hop) later. Untimed
     * runs keep the effect's clock: nothing there is measured against a beat.
     */
    const onsetTime = (midi) => {
      const stamped = activeNotes.get(midi)?.timestamp;
      return timedInput && Number.isFinite(stamped) ? stamped : time;
    };
    let graded = onsets;
    const inputClock = currentState.matcher === 'timed' ? timedRunPresentation(currentState, time) : null;
    if (timedInput) {
      // Count-in or not is decided per note, by the note's own time: a key
      // struck before the first beat's window opens is the child getting
      // ready, and is never graded; one struck inside it is the first note,
      // however early the effect saw it.
      const opensAt = firstWindowOpensAt(currentState);
      const gestures = onsets.filter((midi) => !(onsetTime(midi) >= opensAt));
      graded = onsets.filter((midi) => !gestures.includes(midi));
      if (inputClock?.phase === 'countdown') {
        for (const midi of held) if (!graded.includes(midi)) countdownHeldRef.current.add(midi);
      } else {
        for (const midi of gestures) countdownHeldRef.current.add(midi);
      }
      if (gestures.length) traceEvent('piano.exercise-input-ignored', {
        ...inputClock, displayedCursor: -1, ignored: gestures, reason: 'countdown', held,
      });
      if (!graded.length && (inputClock?.phase === 'countdown' || gestures.length)) return;
    } else if (inputClock?.phase === 'countdown') {
      for (const midi of held) countdownHeldRef.current.add(midi);
      if (onsets.length) traceEvent('piano.exercise-input-ignored', {
        ...inputClock, displayedCursor: -1, ignored: onsets, reason: 'countdown', held,
      });
      return;
    }
    if (snapshot.paused) return;
    // Every note-on the run sees resets the stall clock — including the one
    // that arms it, which is the note the clock should be measured from.
    if (onsets.length) setNoteOnTick((tick) => tick + 1);
    if (snapshot.status === 'prepared') {
      if (!onsets.length) return;
      if (afterListen) {
        const sinceListenMs = time - afterListen.endedAt;
        if (sinceListenMs < Math.max(0, armSettleMs) || !afterListen.released) {
          traceEvent('piano.exercise-input-ignored', { displayedCursor: -1, ignored: onsets, reason: 'listen-settle', held,
            sinceListenMs, keysReleased: afterListen.released });
          return;
        }
        listenSettleRef.current = null;
      }
      if (snapshot.mode === 'cued') {
        if (!learnCued) { startCountIn(); return; }
        if (cueHoldRef.current) return;
        if (armSettleMs > 0 && time - installedAtRef.current < armSettleMs) {
          traceEvent('piano.exercise-input-ignored', { displayedCursor: -1, ignored: onsets, reason: 'settle', held, sinceInstallMs: time - installedAtRef.current });
          return;
        }
        // The press is beat one: the count starts at the note-on's own MIDI time (the stamp on
        // `activeNotes`), not at this effect's render a bridge hop later. `onsetTime` keeps the effect's
        // clock while the run is only prepared, so the stamp is read here; one from the future or more
        // than PRESS_STAMP_MAX_AGE_MS old is not trusted, and the press is then the time the run saw it.
        const pressTimes = onsets.map((midi) => activeNotes.get(midi)?.timestamp)
          .filter((stamp) => Number.isFinite(stamp) && stamp <= time && time - stamp <= PRESS_STAMP_MAX_AGE_MS);
        const downbeatAt = pressTimes.length ? Math.min(...pressTimes) : time;
        traceEvent('piano.exercise-armed', { at: downbeatAt, held, onsets, downbeat: true });
        startCountIn({ reason: 'arming-key', downbeatAt });
        return;
      }
      // A note this ask did not want is a child finding their hands, not a
      // wrong answer: it starts nothing and is never counted against them.
      const arming = onsets.find((midi) => armingPitches.has(midi));
      if (arming === undefined) {
        if (incompleteAfterMs) setStrayPress((first) => first ?? { midi: onsets[0], time });
        return;
      }
      // Start FIRST, observe second, so the note that armed the run is also its
      // first graded note — a free ask asks for eight notes, not nine.
      runtime.start({ leadInMs: 0, clock: 'date-now' });
      // The arming note is played AT the start instant, and must be timed from
      // the runtime's own clock reading: a `Date.now()` sampled a millisecond
      // earlier is `before_start` to the engine, which silently drops the note.
      const armedAt = runtime.getSnapshot().startedAt ?? time;
      if (snapshot.matcher === 'held' || snapshot.policy?.requireConcurrentOnset === true) {
        // Only the chord's own members are handed over at the boundary. A key
        // already down from before — inert while the run was ready — would
        // otherwise be graded as an extra the moment the child reaches the
        // chord: a wrong note, a latch, and a chord that cannot complete until
        // they lift a finger nothing told them about. The attempt begins from
        // the intentional reach. Once running, the matcher's normal rules
        // apply to the whole held set, extras included.
        lastHeldObservedRef.current = snapshot.matcher === 'held' ? heldKey : heldSignatureOf(activeNotesRef.current);
        runtime.observe(armingHeldObservation(activeNotesRef.current, armingPitches, armedAt));
      } else {
        // EVERY new onset in this commit, not only the one that armed.
        //
        // Two keys struck together arrive in a single MIDI commit, and
        // `previousNotesRef` above has already consumed both — so a companion
        // note dropped here is not observed now and can never become an onset
        // again while it is held. On two-hand material (Hanon: every event is a
        // left/right pair) that is a cursor that never leaves event zero, at a
        // run whose first ask the child played correctly.
        //
        // The arming note goes first, so the note that started the run is still
        // the run's first graded note — the same order guarantee as before.
        const ordered = [arming, ...onsets.filter((midi) => midi !== arming)];
        for (const midi of ordered) runtime.observe({ midi, time: armedAt, clock: 'date-now' });
      }
      return;
    }
    if (snapshot.status !== 'running') return;
    if (snapshot.matcher === 'held' || (snapshot.matcher === 'cursor' && snapshot.policy?.requireConcurrentOnset === true)) {
      const observedHeld = snapshot.matcher === 'held' ? heldKey : heldSignatureOf(activeNotes);
      if (lastHeldObservedRef.current === observedHeld) return;
      lastHeldObservedRef.current = observedHeld;
      runtime.observe({ held: activeNotes, time, clock: 'date-now' });
      return;
    }
    for (const midi of graded) runtime.observe({ midi, time: onsetTime(midi), clock: 'date-now' });
  }, [activeNotes, armingPitches, exitHeld, held, heldKey, learnCued, runtime, snapshot.cursor, snapshot.matcher, snapshot.mode, snapshot.status, startCountIn, traceEvent, traceStream, armSettleMs]);

  useEffect(() => () => {
    // NOTHING TO TEAR DOWN IS NOT A TEARDOWN. This cleanup re-runs whenever
    // `persist` changes identity, which happens before a runtime is ever
    // installed — and it filed a `runtime-disposed` every time, carrying no
    // cursor and no status because there was no runtime to read them from. In
    // the field that was two thirds of the event: one learner's 34 installed
    // runtimes produced 66 disposals, so any count of how many runs a child
    // abandoned was reading mostly phantoms.
    if (!runtimeRef.current) return;
    const active = runtimeRef.current.getSnapshot();
    if (active?.result && !persistedRef.current) {
      // A completed assessment can be waiting for the musical timeline. Exit
      // preserves that evidence without treating exit as a passed game gate.
      persist(active.result, active.status, { keepalive: true });
    } else if (persistInterrupted && active?.status === 'running' && active.musicalInput && !persistedRef.current) {
      const interrupted = runtimeRef.current.abort();
      persist(interrupted.result, 'aborted', { keepalive: true });
    }
    traceEvent('piano.exercise-runtime-disposed', {
      cursor: active?.cursor ?? null,
      status: active?.status ?? null,
    });
    runtimeRef.current?.dispose();
  }, [persist]);

  // The tier, the presentation and the stage are decided here, ABOVE the early
  // returns below, because the rep completion hold is a hook and must run on
  // every render. Everything they read (props, `selectedMode`, `tierUsable`)
  // exists by this point; nothing below changes them.
  const runTier = tierUsable ? tier : deriveRunTier(instance, selectedMode);
  const presentation = askTuple ?? askTupleFor({ tier: runTier }, null).tuple;
  const stage = score ? 'score' : deriveStage(presentation, instance);

  // THE REP COMPLETION HOLD (owner, 2026-10-09). The keys window used to jump
  // to the next rep in the same render that judged the last note, so that note
  // never painted done. Display-only: the judge's cursor is untouched. The
  // cursor fed in is the one `visualCursor` uses for an untimed run, computed
  // here because `visualCursor` itself lives below the early returns.
  const repHoldEvents = instance ? instance.events : (snapshot.expectation?.events ?? []);
  const repHoldCursor = visualCursorFor(
    repHoldEvents,
    Math.min(runtime ? assessmentProgress(snapshot).eventIndex : 0, repHoldEvents.length),
    snapshot.status,
  ).index;
  const repHold = useRepCompletionHold({
    instance,
    cursorIndex: repHoldCursor,
    enabled: !timed && Boolean(instance) && stage === 'keys',
    logger,
    traceFields: traceFieldsRef.current,
  });

  // PianoEmpty's prop is `message` — `title`/`hint` are silently dropped, which
  // is why these states used to render a bare "Nothing here yet."
  // The end of a Bronze or Silver run (free coached steps only): where the take took wrong keys, once per take.
  const troubleJudged = resultReady && JUDGED_STATUSES.has(snapshot.result?.status);
  useEffect(() => {
    if (!troubleJudged || !troubleStepFree || troubleLoggedRef.current === assessmentIdRef.current) return;
    troubleLoggedRef.current = assessmentIdRef.current;
    const spots = troubleSpots(wrongTallyRef.current, askEvents.map((event) => event.id));
    logger.info('piano.learn.trouble-spots', { ...traceFieldsRef.current, passageId: subject?.id ?? null, notes: askEvents.length, flagged: spots.flagged.length,
      worst: spots.flagged.reduce((most, spot) => Math.max(most, spot.count), 0) });
  // eslint-disable-next-line react-hooks/exhaustive-deps -- once per judged free take
  }, [troubleJudged, troubleStepFree]);
  if (!access.allowed) return <PianoEmpty message="Choose a player. Challenges need a saved piano profile so the result can be recorded." />;
  // Both degraded states must be checked BEFORE the skeleton. `runtime` stays
  // null whenever there is no attempt to build, so a `!runtime` test placed
  // first swallows them and spins on a skeleton forever.
  const progress = runtime ? assessmentProgress(snapshot) : { eventIndex: 0 };
  const askEvents = askEventsOf(instance, snapshot);
  const eventIndex = Math.min(progress.eventIndex, askEvents.length);
  const visualCursor = timed
    ? { index: timeline.phase === 'countdown' || timeline.phase === 'prepared' ? -1 : timeline.expectedCursor, reason: 'clock' }
    : visualCursorFor(askEvents, eventIndex, snapshot.status);
  const windowOpen = timed && timeline?.phase === 'running'
    ? timedWindowOpen(snapshot, visualCursor.index, Math.max(clockNow, Date.now()))
    : undefined;
  const visualCursorSignature = `${assessmentIdRef.current ?? 'none'}:${eventIndex}:${visualCursor.index}:${visualCursor.reason}:${heldKey}:${snapshot.status}:${timeline?.phase}:${timeline?.beat}:${countInBeat}`;
  useEffect(() => {
    if (lastVisualCursorRef.current === visualCursorSignature) return;
    lastVisualCursorRef.current = visualCursorSignature;
    traceStream('piano.exercise-visual-cursor', {
      ...timeline,
      time: Date.now(),
      countInBeat,
      phase: timeline?.phase ?? snapshot.status,
      assessmentCursor: eventIndex,
      displayedCursor: visualCursor.index,
      reason: visualCursor.reason,
      held,
      status: snapshot.status,
    });
  }, [eventIndex, held, snapshot.status, traceEvent, traceStream, visualCursor.index, visualCursor.reason, visualCursorSignature, countInBeat]);

  const runPhase = snapshot.paused ? 'paused'
    : resuming ? 'resume-countdown'
      : snapshot.status === 'prepared' ? 'ready'
        : resultReady && JUDGED_STATUSES.has(snapshot.status) ? 'done'
          : countingDown ? 'countdown' : 'running';
  // The host also hears a missed cue's hold before its count restarts ('cue-restart'): the run reads
  // ready meanwhile, but keys are ignored, so a host must not say "press a key".
  const hostPhase = runPhase === 'ready' && cueRestart ? 'cue-restart' : runPhase;
  const onPhaseRef = useRef(onPhase); onPhaseRef.current = onPhase;
  useEffect(() => { onPhaseRef.current?.(hostPhase); }, [hostPhase]);

  if (notFound) return <PianoEmpty message="Exercise not found. It may have been renamed." />;
  if (unrunnable) return <PianoEmpty message="Cannot start this one. It is missing something the challenge needs — try another." />;
  if (instance === undefined || score === undefined || (challenge && !requirement)) return <SkeletonStage />;
  /**
   * A score is the ONE case that renders before its runtime exists — and it has
   * to, because the runtime is built from what the stage below produces. A
   * skeleton here would never lift: the engraver would never mount, so no
   * expectation would ever arrive, so no attempt would ever be built.
   */
  if (!runtime && !score) return <SkeletonStage />;

  // A judged attempt is over and has something to say, whether it finished or
  // stalled. Leaving a stalled one out would leave the child on the running
  // status line — a run that has ended, still saying "follow the highlighted
  // notes" at a piano nothing is listening to.
  const result = resultReady && JUDGED_STATUSES.has(snapshot.result?.status) ? snapshot.result : null;
  const phase = runPhase;
  const resumeRemaining = resuming
    ? Math.max(1, Math.ceil((snapshot.resumingUntil - Math.max(clockNow, Date.now())) / Math.max(1, resumeDelayMs / 2)))
    : null;
  const beatPulse = timed && phase === 'running' && timeline?.phase === 'running' && !timeline.timelineDone
    ? timeline.beat : null;
  const beatInMeasure = beatPulse == null ? null : timeline.beatInMeasure;
  // PLAY belongs to the first anchored running beat, so delayed ticks cannot
  // leave the countdown on screen or introduce a late start instruction.
  const playHandoff = beatPulse === 1 && countdown?.play;
  const expected = askEvents.flatMap((event) => event.notes.map((note) => note.midi));
  // Two consumers, two different things. ExerciseNotation's `wrong` prop is a
  // FLAG (it only ever colours the cursor note), so it gets a boolean — passing
  // the object would "work" by truthiness and rot the moment either side
  // changes. The keyboard footer wants the pitch itself.
  const isWrong = !countingDown && lastWrong !== null;
  const passed = runPassed(result, { challenge, passScore: runRequirement?.passScore });
  // A timed run that failed on TIMING says so, in the child's terms. Anything
  // else (a missing or wrong note) keeps the copy below.
  // A named whole-beat shifted entry (cued Learn passages) says which way the
  // start was off and what to do about it, instead of the generic timing line.
  const timingCopy = timed && result && !passed
    ? (entryShift ? entryShiftSentence(entryShift.beats) : null) ?? timingSentence(timedRunSummary(result, snapshot), expected.length)
    : null;
  // A host handling failures normally owns the next screen. A recording-only
  // host explicitly keeps this panel and the run's piano-driven retry.
  const hostOwnsFailure = Boolean(onFailed) && failurePresentation !== 'local' && !passed;
  const currentEvent = askEvents[Math.min(visualCursor.index, askEvents.length - 1)] || askEvents[0];
  // The keyboard's hint (keyboardHintSets): the still-missing owed keys lit, the held
  // owed keys green, and the wrong key red only while it is held. The staff's red
  // (ScorePassage below) stays on `lastWrong`: "find this one" until it is played.
  const keyboardHint = keyboardHintSets({
    notes: currentEvent?.notes ?? [],
    policy: keyboardHintPolicy,
    lastWrong: countingDown ? null : lastWrong,
    held: [...feedbackNotes.keys()],
    hitMidis: hitMidisOf(snapshot, currentEvent),
    fullHints: fullKeyboardHints,
  });
  const targetNotes = new Map(keyboardHint.target.map((midi) => [midi, { velocity: 1 }]));
  // Green: held owed keys while the hint shows, and a key a correct press answered while it is
  // still down. Never on a take with hints off (the Silver check).
  const correctKeys = keyboardHintPolicy === 'never' || countingDown ? [] : [
    ...keyboardHint.correct,
    ...answeredKeys.filter((midi) => feedbackNotes.has(midi) && !keyboardHint.target.includes(midi)),
  ];
  const correctNotes = correctKeys.length ? new Set(correctKeys) : null;
  const wrongNotes = keyboardHint.wrong.length ? new Set(keyboardHint.wrong) : null;
  const heldWrongMidi = keyboardHint.wrong[0] ?? null;

  /**
   * The rung decides what the screen is. A `tier` prop is the host's own
   * answer; anything else derives one. The tier is a PRESENTATION band only —
   * `passed`, the evidence, and every callback above are computed from the
   * requirement and do not know it exists.
   */
  // A score's stage is the engraved passage at every tier. The tier still
  // decides the READOUT (words or a percentage) — it just cannot decide the
  // stage, because there is only one way to draw real sheet music.
  //
  // The stage is now read off the SCHEMA rather than off the tier number
  // directly (ask-platform SP1, task 5b): `runTier` becomes the tuple
  // `askTupleFor` would build for a level asserting that tier and no material
  // (`stageForTier`'s own routing never read `source`, so a spec-less tuple
  // answers identically), and `deriveStage` reads the tuple's `notationStyle`/
  // `prompt` plus `instance.ordering` exactly as `stageForTier` read `tier`/
  // `instance.ordering` — the 16-cell table in `askSchema.test.js` is the proof
  // the two agree on every cell. `runTier` itself is unmoved: it still exists
  // to fill `data-tier`/`is-tier-N` below, which `Exercises.scss` keys real
  // layout off, and to gate `askStaff` two lines down.
  // `runTier`, `presentation` and `stage` are computed above the early returns
  // (the rep completion hold needs `stage`, and a hook cannot sit below them).
  // Tier 1's reinforcement staff is offered, not forced: an ask that no single
  // clef holds, or that spans more than an octave, is still a complete ask on
  // lit keys, and a staff it cannot draw legibly helps nobody.
  // A deck whose rep is a whole shape shows the rep being played, not all of
  // them: the staff is judged on what is drawn, so three different arpeggios
  // side by side never cost a child the staff they each fit on alone.
  const keysWindow = repHold ? repHold.window : deckWindow(instance, visualCursor.index);
  const askStaff = !score && runTier >= 1 && staffFitsAsk(keysWindow.events);
  // The bank splits a key across `key` (the root) and an axis (the quality);
  // `instanceKeySignature` re-joins them, so a minor instance is not spelled
  // with the sharps of its relative major.
  const accidental = accidentalForKey(instanceKeySignature(instance));
  /**
   * THE TOP RUNG OF THE STUCK LADDER, IN WORDS.
   *
   * Named in the spelling the ask is already using (`accidental`), and WITHOUT
   * its octave: "D", not "D4". The octave is not the thing a child who has
   * pressed six wrong keys is missing — the lit key already says which D — and
   * a four-year-old reads "D4" as two facts, one of them noise.
   *
   * It goes in the status line rather than anywhere near the keyboard on
   * purpose: that row is a fixed height that is already on screen saying
   * something less useful, so the help costs no layout and moves nothing under
   * the child's hands at the moment they are struggling.
   */
  const huntNames = huntHelp === 'reveal'
    ? (currentEvent?.notes ?? []).map((note) => getNoteName(note.midi, accidental).replace(/-?\d+$/, ''))
    : [];
  const huntLabels = huntKeyLabels({ help: huntHelp, notes: currentEvent?.notes ?? [], target: keyboardHint.target, accidental });
  const huntSentence = huntNames.length
    ? `Look for ${huntNames.length > 1 ? `${huntNames.slice(0, -1).join(', ')} and ${huntNames.at(-1)}` : huntNames[0]} — the key that is lit up.`
    : null;
  // The signature the staff stands after its clef. Same key the spelling reads,
  // so a D major scale is spelled in sharps AND shows the two it is in.
  const keySignature = showKeySignature ? instanceKeySignature(instance) : null;
  const allStaffNotes = eventsToStaffNotes(instance?.events);
  // A FLASHCARD DECK SHOWS ONE CARD. The single-note stage draws the event at
  // the cursor and nothing else, so a nine-card drill is nine big notes in a
  // row in TIME rather than nine small ones in a row in SPACE. For a deck of
  // length one — every single-note ask that existed before reps — the window is
  // the whole deck and this is exactly what it drew before.
  const deckIndex = Math.min(Math.max(visualCursor.index, 0), Math.max(allStaffNotes.length - 1, 0));
  const staffNotes = stage === 'single-note' ? allStaffNotes.slice(deckIndex, deckIndex + 1) : allStaffNotes;
  const staffCursor = stage === 'single-note' ? 0 : visualCursor.index;
  const staffViewBox = sequenceStaffViewBox(staffNotes.length, { keySignature });
  // The staff's verdicts are keyed by index into the notes it is HANDED, which
  // for a one-card stage is the card at `deckIndex`, not the whole deck.
  const staffVerdicts = verdicts && stage === 'single-note' ? windowOfVerdicts(verdicts, deckIndex, 1) : verdicts;
  const cued = selectedMode === 'cued';
  // Only the ordered stages carry a keyboard footer: KeysAsk brings its own
  // keyboard as its primary surface, and two pianos on one screen is a puzzle.
  // An empty `expected` is the score stage before its engraving has landed —
  // `Math.min()` of nothing is Infinity, and a keyboard drawn from that is a
  // blank strip where the piano should be.
  // A flashcard deck carries one too, when its level asked for it: a child
  // being taught to READ needs both halves of the mapping on screen — the note
  // on the staff and the key it means — and the ghost the staff draws under a
  // wrong key only teaches the staff half.
  const keyboardFooter = (['sequence', 'notation', 'score'].includes(stage)
    || (stage === 'single-note' && presentation?.secondary === 'keyboard-strip'))
    && expected.length > 0 && keyboardDrawn;

  /**
   * The drill chrome, when this run is one set of a multi-set program.
   *
   * The re-read signal lives inside DrillProgress, keyed on `phase`: the
   * projection only moves when a rep banks, and this component cannot own that
   * effect because the code here sits below an early return — a hook added at
   * this point changes the hook COUNT between renders, which is what "rendered
   * fewer hooks than expected" means and how it took out 114 tests at once.
   * A redone rep drains its ring without help, since `noteProgress` returns to
   * zero with the cursor.
   */
  const noteProgress = askEvents.length
    ? Math.min(Math.max(eventIndex, 0), askEvents.length) / askEvents.length
    : 0;
  const hintVisible = hintPolicy === 'always' || afterStallHint;
  /**
   * A DRILL SAYS WHERE YOU ARE; A LONE EXERCISE SAYS WHAT TO DO.
   *
   * Inside a multi-set drill the pills carry the position and the placard
   * carries the subject, and the standing instruction underneath them was
   * telling a child something the staff and the cursor already say — nine times
   * over, once per rep. A lone exercise keeps it, having no pills to read
   * instead.
   *
   * WHICH of the two it is cannot be known here: it depends on a projection
   * that is fetched. So the instruction is handed DOWN as the fallback and
   * `DrillProgress` returns it when it has nothing to draw, rather than the
   * host guessing from `programId && stepId` — a guess that was wrong for every
   * one-step program and left the rail empty and the child unaddressed.
   */
  // A bare run (the game gate) has no standing instruction to fall back to:
  // where there are no pills, there is simply nothing under the music.
  const standingInstruction = bare ? null : (
    <>
      {phase === 'ready' && <div className="piano-exercise-run__ready"><p>{!runtime ? 'Getting the music ready…' : cueRestart ? 'You missed the cue — counting in again.' : snapshot.mode === 'cued' ? countInSentence(countIn?.clicks ?? beatsPerMeasure, cuedPace) : 'Play the first note to begin.'}</p>{!connected && <span>Waiting for the piano…</span>}</div>}
      {phase === 'paused' && <p className="piano-exercise-run__status" role="status">Paused. Your place is saved.</p>}
      {phase === 'resume-countdown' && <p className="piano-exercise-run__status" role="status">Get ready…</p>}
      {['countdown', 'running'].includes(phase) && <p className={`piano-exercise-run__status${isWrong ? ' is-wrong' : ''}`} role="status">{phase === 'countdown' ? 'Listen to the count-in.' : huntSentence ?? (isWrong ? 'That note was not expected — keep going.' : stage === 'recall' ? 'Play the named music from memory.' : hideNotation ? 'Play it from memory.' : snapshot.matcher === 'held' ? 'Play the complete chord.' : 'Follow the highlighted notes.')}{onExit && exitHint && ` ${exitHint}`}</p>}
    </>
  );
  /**
   * THE CHROME, FROM WHICHEVER SOURCE CAN ANSWER.
   *
   * A host-supplied drill wins outright: it knows a standing that spans the
   * whole study day and several launches, which no amount of looking at one
   * instance can reconstruct. A run with no drill behind it falls to what its
   * OWN material says — a flashcard deck is three pitches times three
   * consecutive cards, which is sets and reps by any reading, and was being
   * drawn as a paragraph of instructions because the gate only ever passes
   * program coordinates for `{ kind: 'drill' }`. See ./deckProgress.js.
   *
   * `noteProgress` is the drill's ring filling with the notes of a take. One
   * card is one note, so a deck has nothing partial to show and passes none:
   * its live rep is the breathing socket, and it banks whole.
   */
  const deckProgram = programId && stepId ? null : deckProjection(instance, runSets, visualCursor.index);
  const runProgress = programId && stepId ? (
    <DrillProgress
      programId={programId}
      stepId={stepId}
      userId={currentUser}
      program={drillProjection}
      phase={phase}
      noteProgress={noteProgress}
      fallback={standingInstruction}
      labels={!bare}
      onPlacard={takePlacard}
      onPick={onPickStep}
    />
  ) : deckProgram ? (
    <DrillProgress program={deckProgram} phase={phase} fallback={standingInstruction} labels={!bare} onPlacard={takePlacard} />
  ) : null;
  /**
   * WHETHER PILLS WILL ACTUALLY BE DRAWN — which `runProgress` cannot answer.
   *
   * `runProgress` is a JSX element, truthy whatever `DrillProgress` decides to
   * render, and `DrillProgress` renders its FALLBACK for a one-step program or
   * a projection it could not fetch. Reading its truthiness as "there are
   * pills" is the same mistake that once suppressed the standing instruction
   * and then drew nothing in its place. The honest test is the projection: a
   * deck answered here, or a drill whose host handed one down. A drill left to
   * fetch its own is unknowable at this point and keeps its heading.
   */
  const chromeDrawn = Boolean(deckProgram)
    || (drillProjection?.steps?.length ?? 0) >= 2
    || drillProjection?.displaySingleStep === true;
  /**
   * A percentage belongs to a STAGE, not to a tier.
   *
   * Lit keys are read by children who cannot read a percentage and would not be
   * helped by one if they could — and lit keys are what `ordering:'any'`
   * material gets at EVERY tier, including a tier 2 or 3 an authored level
   * named. Keying this off `runTier` put "83%" under a keyboard on a level
   * whose whole point is that there is nothing to read.
   *
   * A stalled attempt is finalized with no score and no criteria at all, so it
   * has no number to show either; it takes the words, which are the right ones
   * for it ("Some of the notes are still missing").
   */
  // A DECLARED FLASHCARD DECK takes the same exemption, for the same reason one
  // step further on: it is a drill a pre-reader is given to practise finding a
  // note, not a measurement of them. The level says so (`notationStyle:
  // flashcard`); the stage alone cannot, because an adult's one-note ask lands
  // on the same stage and a number is fine there.
  const scoreReadout = stage !== 'keys' && presentation?.notationStyle !== 'flashcard'
    && Number.isFinite(result?.score);

  // The rhythm step's expectation drops ornaments and merges untappable runs (rhythmOnly.js), so its
  // event i is the real passage's `sourceIndex`: the score's cursor and marks are drawn on the real ink.
  // Read off the expectation as this run built it: the attempt's own copy keeps only the fields it grades by.
  const rhythmEvents = rhythmOnly ? scoreExpectation?.events ?? askEvents : askEvents;
  const sourceIndexOf = (index) => (index >= 0 ? rhythmEvents[index]?.sourceIndex ?? index : index);
  // Its taps are all on one pitch, so each verdict is re-keyed onto the X noteheads it stands for (every staff,
  // and any run merged into the tap) at the pitches they are drawn at.
  const scoreVerdicts = verdicts && rhythmOnly ? rhythmScoreVerdicts(verdicts, rhythmEvents) : verdicts;
  // Listen takes the rail's slot: what it is playing is on the score; how far through, here.
  const listenRail = demo.active ? <div className="piano-exercise-run__listen" role="progressbar" aria-label="Listening"
    aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(demo.progress * 100)}>
    <Icon name="listen" /><span className="piano-exercise-run__listen-track"><i style={{ width: `${Math.round(demo.progress * 1000) / 10}%` }} /></span>
  </div> : null;
  const criteriaWanted = runRequirement?.rubric?.criteria ?? practiceRequirement?.rubric?.criteria ?? {};
  // The docked result's meters: what was asked of the take, each as a picture with a fill.
  const meters = result && resultPresentation === 'docked' ? [
    { id: 'completeness', icon: rhythmOnly ? 'hand-right' : 'quarter-note', label: rhythmOnly ? 'Taps' : 'Notes' },
    ...(rhythmOnly ? [] : [{ id: 'cleanliness', icon: 'sparkle', label: 'Clean notes' }]),
    ...(Number.isFinite(result.criteria?.placement) ? [{ id: 'placement', icon: 'metronome', label: 'On the beat' }] : []),
  ].map((meter) => {
    const value = Math.max(0, Math.min(1, Number(result.criteria?.[meter.id]) || 0));
    return { ...meter, value, met: Number.isFinite(criteriaWanted[meter.id]) ? value >= criteriaWanted[meter.id] : value >= 1 };
  }) : [];

  // A host's own rails (`slots`): what this run draws into them instead of its own rows.
  const railSlot = slots?.rail ?? null;
  const promptSlot = slots?.prompt ?? null;
  // The live Right / Wrong count. On a host's rail it is Right and Wrong only, in a slot of its own beside
  // the pills (the early / late / missed story is the score's verdict marks); never on the music.
  const tally = snapshot.musicalInput ? <div className="piano-exercise-run__tally" aria-live="polite" aria-label="Practice score">
    <span className="is-right"><b aria-hidden="true">✓</b> Right <em className="piano-exercise-run__tally-n">{tallyCount(liveTally.right)}</em></span>
    <span className="is-wrong"><b aria-hidden="true">×</b> Wrong <em className="piano-exercise-run__tally-n">{tallyCount(liveTally.wrong)}</em></span>
    {timed && !railSlot && <>
      <span className="is-timing"><b aria-hidden="true"><Icon name="previous" /></b> Early <em className="piano-exercise-run__tally-n">{tallyCount(liveTally.early)}</em></span>
      <span className="is-timing"><b aria-hidden="true"><Icon name="next" /></b> Late <em className="piano-exercise-run__tally-n">{tallyCount(liveTally.late)}</em></span>
      <span className="is-missed"><b aria-hidden="true">○</b> Missed <em className="piano-exercise-run__tally-n">{tallyCount(liveTally.missed)}</em></span>
    </>}
  </div> : null;
  // The count-in: on the stage, or in the host's prompt slot.
  const counts = <>
    {learnPulse && <CountUpOverlay loop active={Boolean(beatLoop)} clicks={beatLoop?.beats} count={beatLoop?.beat} last={false} />}
    {learnCued
      ? <CountUpOverlay active={Boolean(countUp) || Boolean(cueRestart)} clicks={countUp?.clicks ?? countIn?.clicks} count={countUp?.count} last={countUp?.last}
        slots={countIn?.slots} notehead={rhythmOnly ? 'x' : 'note'}
        notice={cueRestart && !countUp ? `You missed the cue — come in on the ${rhythmOnly ? '\u2715' : '\u2669'}` : null} />
      : <CountInOverlay active={(countingDown && countInBeat != null) || playHandoff}
        remaining={countdown?.remaining} progress={countdown?.progress} play={countdown?.play} />}
    <CountInOverlay active={resuming} remaining={resumeRemaining} progress={null} play={false} />
  </>;
  // The trouble spots on the finished staff of a free Learn take: a pass paints them green and red, a miss only the red.
  const troubleView = troubleStepFree && result
    ? { ...troubleSpots(wrongTallyRef.current, askEvents.map((event) => event.id)), passed } : null;
  const dockedShown = phase === 'done' && result && !hostOwnsFailure && resultPresentation === 'docked' && !passed && resultSettled;
  // THE DOCKED RESULT ON A HOST'S RAIL: the rail's middle, in its place, at its size. A verdict mark, one
  // short line and a meter per thing asked; the take's Right / Wrong beside them. Its way on is the host's
  // prompt slot (below), so the rail never holds a button.
  const railResult = dockedShown ? <section className="piano-exercise-run__result is-docked is-developing is-on-rail"
    data-result-armed={localRetry && resultArmed ? 'true' : undefined} role="status" aria-label={resultLabel ?? 'Result'}>
    <span className="piano-exercise-run__verdict" aria-hidden="true"><Icon name="retry" /></span>
    <div className="piano-exercise-run__verdict-body">
      <strong className="piano-exercise-run__verdict-line">{resultLabel ?? 'Have another go'}</strong>
      <ul className="piano-exercise-run__meters" aria-label="How it went">
        {meters.map((meter) => <li key={meter.id} data-met={meter.met || undefined} aria-label={`${meter.label}: ${Math.round(meter.value * 100)}%`}>
          <Icon name={meter.icon} /><span className="piano-exercise-run__meter"><i style={{ width: `${Math.round(meter.value * 100)}%` }} /></span>
        </li>)}
      </ul>
    </div>
    {snapshot.musicalInput && <div className="piano-exercise-run__tally" aria-label="Practice score">
      <span className="is-right"><b aria-hidden="true">✓</b> Right <em className="piano-exercise-run__tally-n">{tallyCount(liveTally.right)}</em></span>
      <span className="is-wrong"><b aria-hidden="true">×</b> Wrong <em className="piano-exercise-run__tally-n">{tallyCount(liveTally.wrong)}</em></span>
    </div>}
  </section> : null;
  // What the prompt slot says after a docked result: the host's buttons, or the piano's way on in words.
  // Held (invisible, its room kept) until the card takes a key.
  // On a touch screen the buttons follow a key and a pedal glyph (shown once a key would act): the piano
  // takes the primary too, and the group's name says so.
  const onwardName = `Play any key or press a pedal to ${resultContinueLabel ?? 'try again'}`;
  const railOnward = dockedShown ? (resultActions
    ? <div className="piano-exercise-run__result-actions" role="group" aria-label={onwardName}>
      <span className="piano-exercise-run__next-keys" data-ready={localRetry && resultArmed ? 'true' : undefined} aria-hidden="true"><Icon name="piano-key" /><Icon name="pedal" /></span>
      {resultActions}
    </div>
    : <p className="piano-exercise-run__next" data-ready={localRetry && resultArmed ? 'true' : undefined} aria-label={onwardName}>Play any key to {resultContinueLabel ?? 'try again'}</p>) : null;

  // The engraved passage's height at the card's width (ScorePassage): the drill fits the score card to
  // it and gives what is left to the keyboard (Exercises.scss, learn-lab with a keyboard).
  return (
    <section className={`piano-exercise-run is-${intent} is-${phase} is-tier-${runTier}${resolveHold ? ` is-resolve-held is-resolve-${resolveHold.outcome}${resolveHold.settled ? ' is-resolve-settled' : ''}` : ''}`} data-tier={runTier} data-stage={stage} data-surface={surface} data-rails={railSlot ? 'host' : undefined} data-keyboard={keyboardFooter ? 'true' : undefined} data-rhythm={rhythmOnly ? 'true' : undefined} data-phase={phase} data-listening={demo.active ? (demonstration?.playing === false ? 'paused' : 'playing') : undefined} data-count-style={learnCued ? 'up' : undefined} data-count-band={learnCued || learnPulse ? 'true' : undefined} data-entry-shift={entryShift ? String(entryShift.beats) : undefined} data-armed={runtime && settledRuntime === runtime ? 'true' : undefined} data-expected-cursor={timeline?.expectedCursor ?? eventIndex} data-displayed-cursor={visualCursor.index} data-hunting={countingDown ? undefined : huntHelp ?? undefined}
      data-beat-pulse={beatPulse ?? undefined} data-downbeat={beatPulse == null || timeline.downbeat == null ? undefined : String(timeline.downbeat)}
      data-score-fit={scoreNeed != null ? 'music' : undefined} style={scoreNeed != null ? { '--score-need': `${scoreNeed}px` } : undefined}>
      <header className="piano-exercise-run__head">
        {/* WHY YOU ARE HERE, AND NOTHING ELSE, WHEN THERE IS CHROME.
            The sentence under the eyebrow is the run's second line of standing
            text, and on a surface that has pills it is either a duplicate (a
            drill's placard already names the key) or a lie (a reading deck's
            ask reads "Play the lit keys in order" — nothing is lit; the child
            is reading a staff). The framing line stays: "Play this to start
            Connect Four" is the one sentence on this screen anybody reads. */}
        {/* A BARE RUN (the game gate) says nothing here at all. The header
            element stays, empty and zero-height, because it is the grid's first
            row: dropping it would slide the stage up into that row. */}
        {/* THE NAME OF THE MATERIAL IS THE TITLE, AND IT IS THE ONLY ONE.
            A drill spent this row on a framing sentence ("Pass this to finish A
            major — both hands") over a section heading ("Modes"), and then said
            the same thing a third time on a placard UNDER the staff — three
            lines of standing text for one fact, with the pills squeezed out of
            the rail's height to make room for the third. The placard is now the
            heading, at the top, where a title goes. A run with no drill behind
            it keeps the eyebrow-and-heading it had: nothing else on that screen
            says why it is there. */}
        {!bare && !hideHeading && (placard.key
          ? <h1 className="piano-exercise-run__placard"><DrillPlacard label={placard.key} hand={placard.hand} /></h1>
          : <div><span>{framing ?? (challenge ? 'Pass challenge' : 'Practice')}</span>{!chromeDrawn && <h1>{ask ?? subject.title}</h1>}</div>)}
        {!hideHeading && <div className="piano-exercise-run__context">
          {/* Each chip only where it means something: a meter is what a cued ask
              is counted in, and nothing at all in a free one. A score carries
              none of them: they are printed on the page the child is reading,
              and a chip repeating them would be the kiosk talking over the music.
              The KEY chip went with the framing line — the staff stands its own
              signature, the placard names the key, and a third copy in the
              corner was the same fact charging rent on the title row. */}
          {!bare && cued && instance?.meter && <span>{instance.meter}</span>}
          {!bare && challenge && requirement.gates?.pace?.target_bpm && <strong>{requirement.gates.pace.target_bpm} BPM</strong>}
        </div>}
      </header>
      {/* Notation and the sequence staff are ink, and ink needs paper on a dark
          screen — they keep the run's paper card. Lit keys are not ink, and a
          keyboard on a cream card would read as a picture of a piano. */}
      <div className={`piano-exercise-run__stage ${stage === 'keys' ? 'piano-exercise-run__ask' : 'piano-exercise-run__score'}`}>
        {!railSlot && tally}
        {stage === 'keys' && (
          <KeysAsk
            events={keysWindow.events}
            cursorIndex={keysWindow.cursorIndex}
            completed={Boolean(repHold)}
            activeNotes={repHold ? new Map() : feedbackNotes}
            wrongMidi={repHold || countingDown ? null : heldWrongMidi}
            {...(verdicts ? {
              verdicts: windowOfVerdicts(verdicts, repHold ? repHold.repOffset : visualCursor.index - keysWindow.cursorIndex, keysWindow.events.length),
              windowOpen,
            } : {})}
            showStaff={askStaff}
            accidental={accidental}
            keyboard={keyboardConfig}
            // No `clef` prop: KeysAsk's own default IS `clefForAsk(events)` on
            // the same events, which is also what `staffFitsAsk` above asked.
            // Computing it a second time here would be a second place for the
            // clef the ask was JUDGED to fit on to drift from the one drawn.
          />
        )}
        {stage === 'recall' && (
          <div className="piano-exercise-run__recall" data-testid="piano-recall-stage">
            <span>From memory</span>
            {/* The ask, at the size of the task.
                A recall stage draws no notation on purpose — being told the
                NAME and finding the notes yourself is the whole exercise — but
                "nothing to read" had been built as "nothing to look at": the
                ask lived only in the header's 1.3rem breadcrumb, so the stage,
                the largest region on the screen, was blank. A child too young
                to read the sentence underneath it got an empty card and no way
                to know what was being asked. On a recall rung the name IS the
                flashcard, so it is drawn like one. */}
            <strong className="piano-exercise-run__recall-ask">{ask ?? subject.title}</strong>
            <p>Play it from memory.</p>
            {hintVisible && (
              <div className="piano-exercise-run__recall-hint" data-testid="piano-recall-hint">
                <KeysAsk events={instance.events} cursorIndex={visualCursor.index} activeNotes={feedbackNotes} wrongMidi={countingDown ? null : heldWrongMidi} keyboard={keyboardConfig} />
              </div>
            )}
          </div>
        )}
        {(stage === 'sequence' || stage === 'single-note') && (
          /* The staff carries its own aspect ratio (it depends on how many
             notes the ask has), so the host's only job is to hand it a width
             that cannot make it taller than the row. `--staff-aspect` is that
             ratio; the sheet caps the width at `aspect × row height`, which is
             what keeps the stretched staff lines and the uniformly-scaled
             notation on top of each other. */
          <div
            className={`piano-exercise-run__sequence${stage === 'single-note' ? ' piano-exercise-run__single-note' : ''}`}
            style={{ '--staff-aspect': staffViewBox.width / staffViewBox.height }}
          >
            {/* No `wrongMidi`: the staff reads hit/miss/ghost straight off
                `activeNotes` in real time (SvgSequenceStaff's own contract),
                never off `lastWrong` — that flag can outlive the key that set
                it, and a ghost that outlives a key-up is exactly the bug the
                rule this component now follows exists to forbid. A timed run
                also hands it `verdicts`, and then it paints only the record. */}
            <SvgSequenceStaff
              notes={staffNotes}
              cursorIndex={staffCursor}
              activeNotes={feedbackNotes}
              clef={clefForInstance(instance)}
              accidental={accidental}
              keySignature={keySignature}
              {...(verdicts ? { verdicts: staffVerdicts, windowOpen } : {})}
            />
          </div>
        )}
        {stage === 'notation' && (
          <ExerciseNotation activeNotes={feedbackNotes} instance={instance} eventIndex={visualCursor.index} wrong={isWrong} complete={phase === 'done' && passed} {...(verdicts ? { verdicts, windowOpen } : {})} />
        )}
        {stage === 'score' && (
          /* The passage is BOTH the stage and the source of the ask: it engraves
             the document, then hands up the expectation the attempt above is
             built from. It is mounted before there is a runtime, deliberately —
             see the guard above. */
          <ScorePassage
            showCursor={scoreCursorPolicy === 'always' || timed || demo.active}
            musicXml={score.musicXml}
            sourceId={score.id}
            measures={score.measures}
            rangeIndices={score.rangeIndices ?? null}
            activeParts={score.activeParts ?? null}
            tempoPercent={score.tempoPercent ?? 100}
            keepWholePassage={scoreLayoutPolicy === 'whole-passage'}
            onExpectation={takeScoreExpectation}
            onNaturalHeight={setScoreNeed}
            onUnrunnable={handleScoreUnrunnable}
            cursorIndex={demo.active ? sourceIndexOf(Math.max(0, demo.index)) : sourceIndexOf(visualCursor.index)}
            wrongMidi={countingDown || demo.active ? null : lastWrong?.midi ?? null}
            wrongNoteGhosts={wrongNoteGhosts}
            troubleSpots={troubleView}
            hideNotation={hideNotation}
            fingerings={rhythmOnly ? null : fingerings}
            {...(verdicts && !demo.active ? { verdicts: scoreVerdicts, windowOpen } : {})}
          />
        )}
        {beatPulse != null && <span key={beatInMeasure == null ? beatPulse : `${timeline.measureIndex}:${beatInMeasure}`} className="piano-exercise-run__beat" aria-hidden="true">
          <span className="piano-exercise-run__beat-marker">{beatInMeasure ?? beatPulse}</span>
        </span>}
        {!promptSlot && counts}
      </div>
      {/* No button: the piano starts the run. A cued ask arms on any key and
          counts at most four pulses; every other ask arms on the note it is asking for. */}
      {/* A run with no attempt yet is a score still engraving. Saying "play the
          first note" there would be a lie a child would act on: nothing is
          listening, and a piano that ignores you is indistinguishable from a
          broken one. */}
      {railSlot && createPortal(railResult ?? <>
        <div className="piano-exercise-run__rail-steps">{listenRail ?? runProgress ?? standingInstruction}</div>
        <div className="piano-exercise-run__rail-tally">{tally}</div>
      </>, railSlot)}
      {promptSlot && createPortal(<>{counts}{railOnward}{troubleHold && <p className="piano-exercise-run__next" data-ready="true" role="status">{holdCaption ?? 'Circled notes took extra tries'}</p>}</>, promptSlot)}
      {!railSlot && <div className="piano-exercise-run__rail">
      {/* A DRILL SAYS WHERE YOU ARE, NOT WHAT TO DO. Inside a multi-set program
          the pills carry the position and the placard carries the subject, and
          the standing instruction underneath them ("Play the first note to
          begin", "Follow the highlighted notes") was telling a child something
          the staff and the cursor already say — nine times over, once per rep.
          It is kept for a lone exercise, which has no pills to read instead. */}
      {listenRail ?? runProgress ?? standingInstruction}
      {/* The piano still starts the run; only the sentence about it is gone.
          A disconnected piano is the one thing the pills cannot say, so it
          keeps its own line whatever the surface. */}
      {!bare && chromeDrawn && !connected && <span className="piano-exercise-run__waiting">Waiting for the piano…</span>}
      {/* A docked card waits out the hold and arrives once, with the host's actions;
          its keys wait for RESULT_ARM_MS. Non-modal: it sits inside LearnLab's dialog. */}
      {/* THE DOCKED RESULT IS PICTURES, IN THE RAIL'S OWN SLOT: a verdict mark (never green for a miss), one
          short line, a meter per thing asked (a fill, not a number), the piano's way on (a key or a pedal),
          and the leave gesture as a small mark. It appears once, settled, at the rail's height. */}
      {phase === 'done' && result && !hostOwnsFailure && resultPresentation === 'docked' && !passed && resultSettled && <section className="piano-exercise-run__result is-docked is-developing"
        data-result-armed={localRetry && resultArmed ? 'true' : undefined} role="alertdialog" aria-label={resultLabel ?? 'Result'}>
        <span className="piano-exercise-run__verdict" aria-hidden="true"><Icon name="retry" /></span>
        <div className="piano-exercise-run__verdict-body">
          <strong className="piano-exercise-run__verdict-line">{resultLabel ?? 'Have another go'}</strong>
          <ul className="piano-exercise-run__meters" aria-label="How it went">
            {meters.map((meter) => <li key={meter.id} data-met={meter.met || undefined} aria-label={`${meter.label}: ${Math.round(meter.value * 100)}%`}>
              <Icon name={meter.icon} /><span className="piano-exercise-run__meter"><i style={{ width: `${Math.round(meter.value * 100)}%` }} /></span>
            </li>)}
          </ul>
        </div>
        <div className="piano-exercise-run__onward" data-ready={localRetry && resultArmed ? 'true' : undefined}
          aria-label={`Play any key or press a pedal to ${resultContinueLabel ?? 'try again'}`}>
          <Icon name="piano-key" /><Icon name="pedal" />
          {onExit && exitHint && <span className="piano-exercise-run__leave" aria-label={exitHint.replace(/\.$/, '')}><Icon name="keys-ends" /></span>}
        </div>
        <div className="piano-exercise-run__result-actions">{resultActions}</div>
      </section>}
      {phase === 'done' && result && !hostOwnsFailure && resultPresentation !== 'docked' && <section className={`piano-exercise-run__result${passed ? ' is-passed' : ' is-developing'}${resultPresentation === 'docked' ? ' is-docked' : ''}`} data-result-armed={localRetry && resultArmed ? 'true' : undefined} {...(resultPresentation === 'docked' ? { role: 'alertdialog', 'aria-label': resultLabel ?? 'Result' } : {})}>
        <div><span>{resultLabel ?? (passed ? 'Passed' : challenge ? 'Keep working' : 'Practice complete')}</span>{scoreReadout && <strong>{Math.round(result.score * 100)}%</strong>}</div>
        {/* A percentage is a reading task of its own, and the tiers below 2 are
            for children who have not been given it yet. They are told the same
            thing in words: what happened, and what to do about it. */}
        {scoreReadout
          ? <>{timingCopy && <p className="piano-exercise-run__result-copy">{timingCopy}</p>}<dl><div><dt>All notes</dt><dd>{Math.round((result.criteria.completeness ?? 0) * 100)}%</dd></div><div><dt>Clean notes</dt><dd>{Math.round((result.criteria.cleanliness ?? 0) * 100)}%</dd></div>{Number.isFinite(result.criteria.placement) && <div><dt>On the beat</dt><dd>{Math.round(result.criteria.placement * 100)}%</dd></div>}</dl></>
          : <p className="piano-exercise-run__result-copy">{passed ? 'You played every note that was asked for.' : timingCopy ?? 'Some of the notes are still missing. Have another go.'}</p>}
        {localRetry && resultArmed && <p className="piano-exercise-run__result-onward">Release the keys, then play any key to {resultContinueLabel ?? 'try again'}.{onExit && exitHint && ` ${exitHint}`}</p>}
        {resultActions && resultSettled && <div className="piano-exercise-run__result-actions">{resultActions}</div>}
      </section>}
      </div>}
      {keyboardFooter && (
        /* The whole board, for the same reason KeysAsk draws it: a strip
           cropped to the ask ± 5 semitones has no black-key groups and no ends,
           so it cannot be read as a keyboard and the highlighted key cannot be
           located on the instrument. `resolveBoardRange` is the one rule for
           what this board physically is. */
        <footer className="piano-exercise-run__keys">
          <PianoKeyboard
            activeNotes={demo.active ? demo.sounding : feedbackNotes} targetNotes={demo.active ? NO_TARGETS : targetNotes} wrongNotes={demo.active ? null : wrongNotes} dimTarget={keyboardHint.dim}
            correctNotes={demo.active ? null : correctNotes}
            keyLabels={demo.active || countingDown ? null : huntLabels}
            pulseTarget={!demo.active && keyboardHint.pulse}
            {...resolveBoardRange(keyboardConfig)}
          />
        </footer>
      )}
    </section>
  );
}
