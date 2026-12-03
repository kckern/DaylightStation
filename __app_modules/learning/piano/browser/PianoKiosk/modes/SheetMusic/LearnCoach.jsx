import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { coachFeedback, coachTaskKey, entryShiftBeats, isGoldWork, isMemoryTask, passageProgress, silverBarTake, wantsListenFirst } from '../../../../../../../shared/music/learnCoach.mjs';
import { currentStep, passageAccess, resolveSkipMode } from '../../../../../../../shared/music/learnSkipping.mjs';
import getLogger from '../../../../../../../frontend/src/lib/logging/Logger.js';
import { roundScore } from '../../../performance/timedVerdicts.js';
import useLearnCoach from './useLearnCoach.js';
import usePieceGemOffer from './usePieceGemOffer.js';
import LearnLab from './LearnLab.jsx';
import useLearnDrillFullscreen from './useLearnDrillFullscreen.js';
import { tempoTrackStops } from './tempoStages.js';
import { measureRangeLabel } from './resolveLearnPlan.js';
import PassagePath from './PassagePath.jsx';
import PassageBoard from './PassageBoard.jsx';
import PassageCoin, { PassageTurn } from './PassageCoin.jsx';
import LevelLadder from './LevelLadder.jsx';
import useCardSwipe from '../../desk/useCardSwipe.js';
import { createPortal } from 'react-dom';
import { playPassageChime } from './passageChime.js';
import GateCeremony, { hostVerdictAt as verdictAt } from '../Games/GateCeremony.jsx';
import Icon from '../../../ui/icons/Icon.jsx';
import { railModel, unitNames } from './passageRail.js';
import { useKeyboardOnly, useKeyStrip } from './office/KeyboardOnlyContext.js';
import './LearnCoach.scss';

const EMPTY = {};
const EMPTY_LIST = Object.freeze([]);
/** What a step is called under its pills: a set label, not a sentence. */
const SET_NAMES = Object.freeze({ right: 'Right hand', left: 'Left hand', together: 'Together', notes: 'Notes', nearly: 'Almost on your own', silver: 'On your own',
  rhythm: 'Rhythm', pulse: 'Beat', mastery: '100%' });
// A timed step's speed is the plan's (`timed-<percent>`, `timed-<percent>-rh|lh`), never a fixed list: the ladder
// is configured (`sheetmusic.learn.goldTempos`) and lifted to a bpm floor.
const TIMED = /^timed-(\d+)(?:-(rh|lh))?$/;
const setName = (task) => {
  if (SET_NAMES[task.skill]) return SET_NAMES[task.skill];
  const timed = TIMED.exec(task.skill ?? '');
  if (timed) return `${timed[2] === 'rh' ? 'Right ' : timed[2] === 'lh' ? 'Left ' : ''}${timed[1]}%`;
  return task.label;
};
/**
 * What stands over a set's pills. A picture where one says it, so the row reads
 * without words: the hands, then the coin they earn; each timed step the metronome
 * with its speed (one hand at the first speed shows that hand), then the gold coin.
 * A step with no picture keeps its words.
 */
const SET_ICONS = Object.freeze({
  // Both hands are always drawn, in their places; the one that rests is unlit.
  right: <><Icon name="hand-left" className="is-resting" /><Icon name="hand-right" /></>, left: <><Icon name="hand-left" /><Icon name="hand-right" className="is-resting" /></>,
  together: <><Icon name="hand-left" /><Icon name="hand-right" /></>, notes: <Icon name="quarter-note" />,
  // "Almost on your own" (95%, notes shown) is the hands together once more, closer to the check.
  nearly: <><Icon name="hand-left" /><Icon name="hand-right" /></>,
  silver: <PassageCoin state="silver" />, pulse: <Icon name="metronome" />, mastery: <PassageCoin state="gold" />,
});
/**
 * A one-hand step's reps are drawn as that hand on the rail (2026-12-03); a step for both hands keeps the
 * circle. The hand comes from the step's skill: `right`/`left`, a timed rung for one hand, a hand warm-up.
 */
const HAND_PILLS = Object.freeze({ rh: <Icon name="hand-right" />, lh: <Icon name="hand-left" /> });
const handOfSkill = (skill) => (skill === 'right' ? 'rh' : skill === 'left' ? 'lh' : TIMED.exec(skill ?? '')?.[2] ?? null);
const iconOf = (skill) => {
  if (SET_ICONS[skill]) return SET_ICONS[skill];
  const timed = TIMED.exec(skill ?? '');
  if (!timed) return null;
  const [, percent, hand] = timed;
  if (hand === 'rh') return <><Icon name="hand-left" className="is-resting" /><Icon name="hand-right" /><b>{percent}%</b></>;
  if (hand === 'lh') return <><Icon name="hand-left" /><Icon name="hand-right" className="is-resting" /><b>{percent}%</b></>;
  return <><Icon name="metronome" /><b>{percent}%</b></>;
};
/** A passage's coin holds the curtain for about two seconds; a finished piece, for more than three. */
export const PASSAGE_CEREMONY_MS = 5000;
export const PIECE_CEREMONY_MS = 7600;
/** Every passage of a finished piece on the curtain, sized so any piece fits in the stage. */
const pieceMarkSize = (count) => (count <= 8 ? '6rem' : count <= 12 ? '4.6rem' : count <= 24 ? '4rem' : count <= 48 ? '3rem' : '2rem');
// A join has no label of its own: it is named by the bars it spans.
const barsOf = (passage) => passage?.barLabel ?? passage?.label ?? (Number.isInteger(passage?.inMeasure) ? `Bars ${passage.inMeasure + 1}–${passage.outMeasure + 1}` : '');
const lower = (label) => label.charAt(0).toLowerCase() + label.slice(1);
/** A recovery step's button label and onward-line sentence, from one place. A
 * slower step without a known tempo says so without a number. */
// eslint-disable-next-line react-refresh/only-export-components -- pure wording is exported for focused contract tests
export function recoveryWording(recovery, names = EMPTY, measures = EMPTY_LIST) {
  // Bars by their printed numbers (a printed bar 0 is the pickup), lower-cased for the button's verb.
  const bars = () => lower(measureRangeLabel(measures, recovery.range.start, recovery.range.end));
  // A step down to the half of a join the misses sat in, named as the path names it ("Play C–D").
  if (recovery.reason === 'smaller-join') {
    const name = names[recovery.stepDown] ?? bars();
    return { button: `Play ${name}`, sentence: `play ${name}` };
  }
  if (recovery.reason === 'slower-beat') {
    const percent = Number(recovery.tempoPercent);
    return Number.isFinite(percent) && recovery.tempoPercent != null
      ? { button: `Try a little slower · ${percent}%`, sentence: `try a little slower (${percent}%)` }
      : { button: 'Try a little slower', sentence: 'try a little slower' };
  }
  if (recovery.reason === 'rhythm') return { button: 'Tap the rhythm', sentence: 'tap the rhythm' };
  if (recovery.reason === 'no-beat') return { button: 'Play it without the beat', sentence: 'play it without the beat' };
  const button = recovery.reason === 'one-hand' ? `Practice the ${recovery.parts?.[0] === 'lh' ? 'left' : 'right'} hand`
    : `Practice ${bars()}`;
  return { button, sentence: lower(button) };
}
/** The plan step a task belongs to: itself, or the step a recovery drill came from. */
const rootOf = (task) => { let at = task; while (at?.parent) at = at.parent; return at; };
/**
 * Gold work, or a drill under it (the no-beat step is free play under a timed step): the child stays in the Gold lane, so a
 * passed drill returns to its Gold step rather than to a review or Silver step recommended meanwhile.
 */
// The day's warm-up (R4) is free play but belongs to the Gold lane: it leads into the Gold step, never back to a review.
const inGoldLane = (task) => { for (let at = task; at; at = at.parent) if (isGoldWork(at) || at.reason === 'warm-up') return true; return false; };
/** A warm-up: R4's free play-through before the day's first Gold step, or R5's one take of a hand before rejoining the hands. */
const isWarmUp = (task) => task?.reason === 'warm-up' || task?.reason === 'hands-warm-up';
/** A due review (Stage 4), or a recovery drill under one. */
const isFreshnessReview = (task) => { const root = rootOf(task); return Boolean(root?.review && root.reason === 'freshness'); };
/** What a drill's pass card says comes next: a smaller or growing drill by its bars, otherwise its step. */
// eslint-disable-next-line react-refresh/only-export-components -- pure wording is exported for focused contract tests
export const nextName = (task, segment, measures) => {
  if (!(task.depth > 0) || task.reason === 'one-hand' || task.reason === 'slower-beat' || task.reason === 'no-beat') return setName(rootOf(task));
  if (task.range.start === segment.inMeasure && task.range.end === segment.outMeasure) return setName(rootOf(task));
  return measureRangeLabel(measures, task.range.start, task.range.end);
};
const freshId = () => `coach-${globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`}`;

/**
 * Whether a pass of `task` played at `percent` (a tempo the child chose above the step's) would fill
 * `skill`: the coach's test-out (shared/music/learnCoach.mjs `testedOutBy`) drawn on the strip before
 * the take, so the child sees what going faster is worth.
 */
// eslint-disable-next-line react-refresh/only-export-components -- pure rule is exported for focused contract tests
export function passFills(task, skill, percent) {
  if (!task || skill.track !== 'gold' || skill.passageId !== task.passageId || skill.assist === 'none') return false;
  if (skill.range?.start !== task.range?.start || skill.range?.end !== task.range?.end || !skill.parts.every((part) => task.parts.includes(part))) return false;
  if (task.rhythm && !skill.rhythm) return false;
  if (skill.rhythm) return true;
  if (task.mode === 'metronome' && skill.mode !== 'metronome') return false;
  if (skill.mode === 'metronome') return true;
  return skill.mode === 'cued' && skill.tempoPercent <= percent;
}

/**
 * The tempo track a coached step offers (LearnLab `tempoChoice`): its stops from the plan's own Gold
 * rung tempos for this unit, never a list of numbers here; the step's tempo is the floor, except on the
 * rhythm step, a warm-up that must never wall a child, which goes down to the lowest timed rung. Rungs
 * already earned are filled.
 */
// eslint-disable-next-line react-refresh/only-export-components -- pure projection is exported for focused contract tests
export function coachTempoTrack(passage, task) {
  // The From memory step (Stage 6) is played at score tempo only: it has no track.
  if (!task || isMemoryTask(task) || !['cued', 'metronome'].includes(task.mode) || !Number.isFinite(task.tempoPercent)) return null;
  const gold = (passage?.skills ?? []).filter((skill) => skill.track === 'gold' && skill.mode === 'cued' && Number.isFinite(skill.tempoPercent));
  const timed = gold.filter((skill) => !skill.rhythm);
  const ladder = [...new Set(timed.map((skill) => skill.tempoPercent))].sort((a, b) => a - b);
  const floor = task.rhythm ? Math.min(task.tempoPercent, ladder[0] ?? task.tempoPercent) : task.tempoPercent;
  const same = (skill) => skill.parts.length === task.parts.length && skill.parts.every((part) => task.parts.includes(part));
  const earned = [...new Set((task.rhythm ? gold.filter((skill) => skill.rhythm) : timed.filter(same)).filter((skill) => skill.ready).map((skill) => skill.tempoPercent))];
  return { stops: tempoTrackStops({ ladder, stepPercent: task.tempoPercent, floor }), ladder, earned, stepPercent: task.tempoPercent };
}

/** A cued Gold pass at least this clean is offered the next stop of its tempo track (Stage 6, Task 17). */
export const AUTO_STEP_CLEAN = 0.9;
/**
 * THE NEXT-RUNG OFFER (Stage 6, Task 17; the Melodics "Auto BPM" idea, as an OFFER, never an automatic jump): after a PASSING
 * take of a plan Gold step at its own tempo with cleanliness at least AUTO_STEP_CLEAN, `{ percent }` is the next stop of the
 * step's tempo track (`coachTempoTrack`, the plan's own rungs, never a list here). Taking it is the chosen-tempo path, so the
 * coach's test-out rules apply unchanged. Null for the rhythm step, the no-beat step, the warm-up, a review, a free or beat
 * task, a recovery drill, a take already at a chosen tempo, and the top rung. The caller passes passed takes only.
 */
// eslint-disable-next-line react-refresh/only-export-components -- pure rule is exported for focused contract tests
export function nextRungOffer({ task, result, passage }) {
  if (!task || isMemoryTask(task) || task.mode !== 'cued' || !isGoldWork(task) || task.rhythm || task.reason || task.review || task.parent || (task.depth ?? 0) > 0) return null;
  if (Number.isFinite(task.stepTempoPercent) || !Number.isFinite(task.tempoPercent)) return null;
  const cleanliness = result?.criteria?.cleanliness;
  if (!(Number.isFinite(cleanliness) && cleanliness >= AUTO_STEP_CLEAN)) return null;
  const next = coachTempoTrack(passage, task)?.stops.find((stop) => stop > task.tempoPercent);
  return Number.isFinite(next) ? { percent: next } : null;
}

/** A step the child cannot start yet: its picture, dimmed, under a small lock. */
const lockedIcon = (icon) => <span className="piano-learn-coach__locked">{icon}<Icon name="lock" className="piano-learn-coach__lock" /></span>;

/**
 * A unit's steps as the drill surface draws a program, ONE LAP AT A TIME (2026-11-23 night): the lap of
 * the step being played (the Bronze/Silver lap: the hands, together, the check; the Gold lap: rhythm,
 * beat, the timed rungs, score tempo). Later-lap steps are not drawn. Every step shown is a set, and the
 * clean takes it needs are its reps. `access` (by step key, from the skipping policy) marks the steps
 * that cannot be started; `showLocks` draws a lock on them, which a `strict` ladder does not need.
 * The steps have no head of their own (2026-11-24, two rails): the coin beside them on the coach rail
 * is the unit's, and the level word is the ladder's.
 */
// eslint-disable-next-line react-refresh/only-export-components -- pure projection is exported for focused contract tests
export function passageDrill(passage, task, { access = EMPTY, showLocks = false, preview = null } = {}) {
  const current = rootOf(task)?.key ?? null;
  const lap = rootOf(task)?.track === 'gold' ? 'gold' : 'silver';
  const steps = (passage?.skills ?? []).filter((skill) => (skill.track === 'gold' ? 'gold' : 'silver') === lap).map((skill) => {
    // A step with no fixed count is earned by two good takes out of the last three.
    const reps = Math.max(1, skill.required ?? 2);
    const banked = skill.ready ? reps : Math.min(reps - 1, skill.successes ?? 0);
    const locked = access[skill.key] === 'locked' && skill.key !== current;
    // A one-part unit's "Almost on your own" follows its notes step, so it keeps the notes picture, not two hands.
    const icon = iconOf(skill.skill === 'nearly' && (skill.parts?.length ?? 0) < 2 ? 'notes' : skill.skill);
    return { id: skill.key, title: locked ? `${skill.label} (locked)` : skill.label,
      display: { key: setName(skill), hand: null, hand_label: null, icon: locked && showLocks ? lockedIcon(icon ?? <b>{setName(skill)}</b>) : icon,
        pill: HAND_PILLS[handOfSkill(skill.skill)] ?? null },
      requirement: { required_passes: reps }, pass_count: banked, passed: Boolean(skill.ready),
      state: skill.ready ? 'complete' : skill.key === current ? 'current' : 'locked', ...(locked ? { locked: true } : {}),
      ...(!skill.ready && preview != null && passFills(task, skill, preview) ? { preview: true } : {}) };
  });
  // A warm-up is no plan step: R4's (one free play-through before the day's first Gold step) leads the Gold lap's sets, R5's
  // (one take of a hand before rejoining the hands) the Silver lap's.
  if (isWarmUp(task)) steps.unshift({ id: task.key, title: task.label, display: { key: task.label, hand: null, hand_label: null, icon: null,
    pill: task.reason === 'hands-warm-up' && (task.parts?.length ?? 0) === 1 ? HAND_PILLS[task.parts[0]] ?? null : null },
    requirement: { required_passes: 1 }, pass_count: 0, passed: false, state: 'current' });
  return { projection: { id: `learn:${passage?.id}`, title: barsOf(passage), displaySingleStep: true, steps },
    stepId: steps.some((step) => step.id === current) ? current : null };
}

/**
 * Where a replayed Silver starts on a unit that already has it: the hands-together step (the music as a
 * whole), else the first Silver step, never the Silver check itself (that is the certifying take) and never
 * a step the skipping policy locks.
 */
// eslint-disable-next-line react-refresh/only-export-components -- pure helper exported for focused contract tests
export function silverReplayStart(projected, access = EMPTY) {
  const steps = (projected?.skills ?? []).filter((skill) => !isGoldWork(skill) && (skill.depth ?? 0) === 0
    && skill.assist !== 'none' && access[skill.key] !== 'locked');
  return steps.find((skill) => skill.skill === 'together') ?? steps[0] ?? null;
}

// The key makes profile/passage transitions dispose the old lab and its resolve hold.
export default function LearnCoach(props) {
  // LISTEN FIRST: the steps whose bars were played to each child this sitting (`profile:taskKey`, while Learn is open, across passages).
  const autoListened = useRef(null);
  if (!autoListened.current) autoListened.current = new Set();
  if (!props.coach) return <OwnedCoach {...props} />;
  const coach = props.coach;
  return <CoachSession key={`${coach.profileId}:${props.plan.fingerprint}:${props.segment.id}`} autoListened={autoListened.current} {...props} coach={coach} />;
}

function OwnedCoach(props) {
  const coach = useLearnCoach({ plan: props.plan, legacy: props.legacy ?? EMPTY });
  return <LearnCoach {...props} coach={coach} />;
}

/**
 * Glue between the coach and the drill surface. It chooses the step, hands the
 * passage to LearnLab as a drill of sets and reps, records each take, and puts
 * the passage rail and board under it. It draws no practice screen of its own.
 */
// The coach's listen-first flag is the kiosk's, never saved with a selection or a take.
const withoutListenFirst = (task) => { if (!task || !('listenFirst' in task)) return task; const { listenFirst: _drop, ...rest } = task; return rest; };

function CoachSession({ score, title, plan, segment, coach, measures = EMPTY_LIST, skipping = null, assist = null, polish = null, tempo = EMPTY, feedback, player = null, onBack, onPassageChange, onListen, autoListened }) {
  const logger = useMemo(() => getLogger().child({ component: 'piano-learn-coach' }), []);
  // The score's measures (printed numbers), for naming a drill on part of the passage. Read through a
  // ref by the take's material, which is keyed on the task and must not rebuild on a re-layout.
  const measuresRef = useRef(measures); measuresRef.current = measures;
  const [selected, setSelected] = useState(null);
  const [lane, setLane] = useState(null); // 'gold' once the child is working on Gold here
  // A passed take with trouble spots is recorded at once, and its finished staff is held on screen (ExerciseRun); the next
  // take waits until the hold ends (a key, the timer) or the child chooses something else.
  const [holding, setHolding] = useState(false);
  const recordedTakes = useRef(new Set());
  const holdingRef = useRef(false); holdingRef.current = holding;
  // What the child sees while a held take waits, when the coach's answer differs from the run's (a "close" Silver take), and the
  // next take of the same step that follows the hold in that case.
  const [holdWords, setHoldWords] = useState(null);
  const afterHold = useRef(null);
  const endHold = () => { setHolding(false); setHoldWords(null); const go = afterHold.current; afterHold.current = null; go?.(); };
  // The key of the Silver step a child is practising again on a unit that already has Silver (2026-12-01:
  // once a piece had Silver the coach offered only Gold, and a child who wanted Silver could not play it).
  const [replayKey, setReplayKey] = useState(null);
  const [run, setRun] = useState(null); // the task of a take that has begun
  const [result, setResult] = useState(null); // the last finished take, until the next one begins
  const [moment, setMoment] = useState(null); // the pass being celebrated
  const [runNumber, setRunNumber] = useState(0);
  const [board, setBoard] = useState(null); // null, or { focusId }
  // A tempo the child chose on the header's track for one step ({ key, percent }); any other step plays at its own.
  const [choice, setChoice] = useState(null);
  // Misses in a row at a chosen tempo, and on the rhythm step, by step key: two of either changes what is offered.
  const [misses, setMisses] = useState({});
  // The next-rung offer (Task 17) after a clean pass: { id, key, from, to }, drawn while that step's next take waits.
  const [offer, setOffer] = useState(null);
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);

  const projected = coach.projection.segments.find((item) => item.id === segment.id);
  // Which steps the child may start: the household's skipping policy for this child and piece.
  const skipMode = resolveSkipMode({ skipping, userId: coach.profileId, scoreId: plan.scoreId, authored: Boolean(projected?.authoredLadder) });
  const access = useMemo(() => passageAccess(projected, skipMode), [projected, skipMode]);
  // A saved resume on a step the mode now locks (chosen under a looser mode) is not resumed.
  const allowed = (wanted) => (wanted && access[rootOf(wanted).key] !== 'locked' ? wanted : null);
  const recommended = allowed(coach.projection.recommended?.passageId === segment.id ? coach.projection.recommended : null);
  const certification = projected?.certification ?? {};
  const goldDrill = allowed(coach.projection.goldResume?.passageId === segment.id ? coach.projection.goldResume : null);
  // While Gold is held (the piece got Silver today) the coach names no Gold step; a child in the Gold lane (who chose "Back to
  // Gold", or whose check just opened Gold) plays the unit's Gold step with the hold set aside (`goldOnChoice`: warm-up first
  // if not played today, a skipped rhythm step left out), never the first undone step.
  const goldNext = coach.projection.gold?.[segment.id] ?? (lane === 'gold' ? coach.projection.goldOnChoice?.[segment.id] : null) ?? null;
  const silverTask = projected?.skills.find((skill) => skill.assist === 'none') ?? null;
  // Silver played again: the unit is certified, so the coach would hand over Gold. The child's own choice holds the Silver lap.
  const replayStart = certification.silver ? silverReplayStart(projected, access) : null;
  // On the day the piece got Silver its Gold steps wait for tomorrow (`goldOpensOn`): a certified unit opens on its Silver
  // practice (where "Practice Silver" starts) until the child chooses Gold ("Back to Gold", or a Gold set picked on the strip).
  const goldHeldToday = Boolean(coach.projection.goldOpensOn) && Boolean(certification.silver) && lane !== 'gold';
  const replayTask = certification.silver ? (replayKey ? projected?.skills.find((skill) => skill.key === replayKey) ?? null : goldHeldToday ? replayStart : null) : null;
  // The coach's pick, unless it is Gold work (the Gold lap's walk names the unit; its steps come from `goldNext`/`goldDrill`).
  // A unit opened off the lap's recommendation still plays its hands warm-up first when one is due (R5).
  const silverNext = (recommended && !isGoldWork(recommended) ? recommended : null) ?? coach.projection.handsWarmUp?.[segment.id]
    ?? projected?.skills.find((task) => task.track === 'silver' && !task.ready);
  // The day's warm-up (R4) comes before any Gold resume, a drill left from another day included.
  const goldFirst = goldNext?.reason === 'warm-up' ? goldNext : goldDrill ?? goldNext;
  // THE REVIEW QUEUE (Stage 4): this unit's due review comes before its own lap, recommended and never forced: a child who
  // chose Gold here ("Go for Gold", a Gold set on the strip) keeps that choice, and the review stays queued.
  const dueReviews = coach.projection.dueReviews ?? EMPTY_LIST;
  const thisReview = dueReviews.find((item) => item.passageId === segment.id) ?? null;
  // Only a Silver replay the child chose beats the review; the replay a held Gold day opens on comes after it, and after the
  // coach's own recommended non-Gold step here (a held unit's clean check): that check is how Gold opens (2026-12-01).
  const recommendedHere = recommended && !isGoldWork(recommended) ? recommended : null;
  const next = (replayKey ? replayTask : null) ?? (lane === 'gold' ? goldFirst : null) ?? thisReview ?? recommendedHere ?? replayTask ?? silverNext ?? goldFirst
    ?? projected?.skills.find((task) => !task.ready)
    ?? (coach.projection.review?.passageId === segment.id ? coach.projection.review : null) ?? segment.tasks?.at(-1) ?? null;
  const task = run ?? selected ?? next;
  const taskRef = useRef(task); taskRef.current = task;
  // LISTEN FIRST: judged for the step being played, however it was opened (the recommendation, the rail, Previous / Next).
  // Never on a unit that holds the step's certificate (a held check, a Practice Bronze replay) or a review.
  const listenFirst = Boolean(task) && wantsListenFirst(coach.state?.evidence, task, projected);
  // HINT FADE (Stage 5): the first take of a no-beat step-back today lights the key before any mistake; later takes of it
  // ease back to after-wrong. Today's takes of its key are in the coach's evidence (the household day when the coach knows it).
  const regression = task?.reason !== 'no-beat' ? null
    : (coach.state?.evidence ?? EMPTY_LIST).some((item) => item.task?.key === task.key && (!coach.dayKey || item.dayKey === coach.dayKey)) ? 'later' : 'first';
  const takeAssist = useMemo(() => (regression ? { ...assist, regression } : assist), [assist, regression]);
  const piece = coach.projection.piece;
  const loaded = coach.loaded !== false;

  // Save acknowledgements change the projection, never the material of a live take.
  const material = useMemo(() => {
    const wanted = taskRef.current;
    if (!wanted) return null;
    const canonical = plan.segments.find((item) => item.id === wanted.passageId) ?? segment;
    // A drill on part of the passage is named by the bars it covers.
    const whole = wanted.range.start === segment.inMeasure && wanted.range.end === segment.outMeasure;
    const barLabel = whole ? segment.barLabel : measureRangeLabel(measuresRef.current, wanted.range.start, wanted.range.end);
    return { segment: { ...canonical, barLabel, inMeasure: wanted.range.start, outMeasure: wanted.range.end },
      // A step down is named as the path names its half ("Play C–D").
      rung: { id: wanted.skill, label: wanted.stepDown && unitNames(plan.segments)[wanted.stepDown] ? `Play ${unitNames(plan.segments)[wanted.stepDown]}` : wanted.label, effectiveParts: wanted.parts, mode: wanted.mode,
        tempoPercent: wanted.tempoPercent, criteria: wanted.criteria, sets: 1, reps: 1, required: 1, passCount: 0 } };
  // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the task's identity, not the projection's fresh objects
  }, [plan, segment.barLabel, segment.inMeasure, segment.outMeasure, task?.key, runNumber]);

  // FRESHNESS (Stage 3, drawn only): once per passage open (this session is keyed on the passage), as soon as the unit has a
  // certificate to be fresh about, so the rollout spread of due days can be read in the log store.
  const freshness = coach.projection?.freshness?.[segment.id] ?? null;
  const freshnessLogged = useRef(false);
  useEffect(() => {
    if (freshnessLogged.current || !freshness) return;
    freshnessLogged.current = true;
    logger.sampled('piano.learn.freshness', { scoreId: score.id, passageId: segment.id, level: freshness.level, lapses: freshness.lapses ?? 0, dueDay: freshness.dueDay, due: freshness.due }, { maxPerMinute: 20 });
  }, [logger, score.id, segment.id, freshness]);

  useEffect(() => {
    logger.info('piano.learn.coach.step', { scoreId: score.id, passageId: segment.id, skill: task?.skill ?? null,
      mode: task?.mode ?? null, depth: task?.depth ?? 0, reason: task?.reason ?? null });
  }, [logger, score.id, segment.id, task?.key, task?.skill, task?.mode, task?.depth, task?.reason]);

  const begin = (wanted) => {
    setHolding(false); setHoldWords(null); afterHold.current = null;
    setSelected(wanted ?? null); setRun(null); setResult(null); setMoment(null); setOffer(null);
    if (wanted) {
      setLane(inGoldLane(wanted) ? 'gold' : null);
      // A review shares its step's key, but playing it again is the review, not Silver practice. A held check is the coach's
      // own task ("Back to the check"), not a replay: pinning it would hold `next` on the check after it opens Gold.
      if (isGoldWork(wanted) || wanted.review || wanted.reason === 'silver-bar') setReplayKey(null);
      else if (certification.silver && projected?.skills.some((skill) => skill.key === wanted.key)) setReplayKey(wanted.key);
    }
    setRunNumber((number) => number + 1);
  };
  // The steps whose ladder hint ("or tap Bronze to practise it again") has been on screen this sitting: said once a step.
  // Marked when the lab reports it was actually up (LearnLab `onReadyHintShown`), not when a take began: a key that ends
  // the coach's Listen starts the take before the ready prompt is ever shown.
  const hintSaid = useRef(new Set());
  const started = () => {
    const playing = taskRef.current;
    if (!playing) return;
    // LISTEN FIRST is for before the step's first take: a retake or the next rep (a fresh lab, the same key) never listens first.
    autoListened?.add(`${coach.profileId}:${playing.key}`);
    setRun(playing); setResult(null); setOffer(null);
    // A new take began under a held pass (Listen, a restart): the hold is over, and its pending advance is stale.
    if (holdingRef.current) { setHolding(false); setHoldWords(null); setMoment(null); }
    afterHold.current = null;
    coach.selectTask(withoutListenFirst(playing));
  };
  const finish = (raw, { placementShare = null, tempoPercent: playedTempo = null, held = false } = {}) => {
    // A take is recorded once, even when the drill is closing as it arrives; the screen is only touched while mounted.
    const step = taskRef.current;
    if (!step) return;
    // A take at a tempo the child chose is recorded at that tempo, with the step's own beside it: a pass
    // tests out the unit's Gold steps up to it, a miss changes nothing (learnCoach.mjs `chosenTempo`).
    const chosen = step.mode !== 'free' && Number.isFinite(playedTempo) && playedTempo !== step.tempoPercent;
    const played = chosen ? (({ key: _old, ...rest }) => { const task = { ...rest, tempoPercent: playedTempo, stepTempoPercent: step.tempoPercent };
      return { ...task, key: coachTaskKey(task) }; })(step) : step;
    // Recorded once per take: a take that names its assessment is never recorded twice (and never logged twice).
    const incomingId = raw.assessmentId;
    if (incomingId && recordedTakes.current.has(incomingId)) return;
    raw = { ...raw, assessmentId: incomingId ?? freshId() };
    // Bars named as printed: a score with a pickup numbers it 0 (the owner's "Bar 25" on a bars 21–24 passage).
    // A Silver check is judged against its unit's bar as it stood before this take (certification.silver bars).
    const silverBar = played.assist === 'none' && !played.review ? projected?.silverBar ?? null : null;
    // A review check is judged on the same bar its refresh reads (M3), without moving the bar or logging a bar take.
    const reviewBar = played.assist === 'none' && played.review ? projected?.silverBar ?? null : null;
    const message = coachFeedback(raw, played, { barLabel: (start, end) => measureRangeLabel(measuresRef.current, start, end), bar: silverBar ?? reviewBar });
    // A warm-up (R4 before the day's first Gold step, R5 a hand before rejoining the hands) is done by any take: never a "try again".
    const passed = ['silver', 'passed', 'silver-count', 'silver-allowed', 'gold-open', 'still-sharp'].includes(message.reason) || isWarmUp(played);
    if (silverBar) {
      const taken = silverBarTake(silverBar, raw);
      logger.info('piano.learn.silver-bar', { scoreId: score.id, unit: segment.id, kind: silverBar.kind, cleanliness: roundScore(taken.cleanliness), counted: taken.counted,
        clean: taken.clean, allowed: taken.allowed, met: taken.met, allowanceOpen: taken.allowanceOpen });
    }
    logger.info('piano.learn.coach.take', { scoreId: score.id, passageId: segment.id, skill: played.skill, depth: played.depth ?? 0, reason: message.reason, taskReason: played.reason ?? null, passed,
      // The scores the take was judged on, so a timing failure can be read from the log alone.
      tempoPercent: played.tempoPercent ?? 100,
      // The wider full-credit share a below-score-tempo take is judged with
      // (LearnLab `learnPracticeRequirement`), or null for the strict curve.
      placementShare,
      placement: roundScore(raw.criteria?.placement), completeness: roundScore(raw.criteria?.completeness), cleanliness: roundScore(raw.criteria?.cleanliness),
      // A whole-beat shifted entry the run tested for: ±k, 0 none named, null not tested.
      entryShiftBeats: entryShiftBeats(raw) });
    if (incomingId) recordedTakes.current.add(incomingId);
    if (isMemoryTask(played)) logger.info('piano.learn.coach.memory', { scoreId: score.id, passageId: segment.id, passed,
      completeness: roundScore(raw.criteria?.completeness), cleanliness: roundScore(raw.criteria?.cleanliness), placement: roundScore(raw.criteria?.placement) });
    coach.record(withoutListenFirst(played), raw);
    if (!live.current) return;
    // A check that opens Gold ("Gold is open") puts the child in the Gold lane. A take outside the Gold lane keeps the lane the
    // child chose (begin sets it), so later takes never drop a child who is going for Gold back onto held-day Silver practice.
    setLane((was) => (inGoldLane(played) || message.reason === 'gold-open' ? 'gold' : was));
    // Two misses in a row at a chosen tempo go back to the step's own; two on the rhythm step offer the skip.
    const missed = (misses[step.key] ?? 0) + 1;
    setMisses((counts) => ({ ...counts, [step.key]: passed ? 0 : missed }));
    const backTo = chosen && !passed && missed >= 2 && playedTempo > step.tempoPercent ? step.tempoPercent : null;
    if (backTo != null) { setChoice(null); setMisses((counts) => ({ ...counts, [step.key]: 0 }));
      logger.info('piano.learn.tempo.snap-back', { scoreId: score.id, passageId: segment.id, skill: step.skill, from: playedTempo, to: backTo }); }
    if (passed) setChoice(null);
    // A clean pass of a Gold step at its own tempo offers the next stop of its track (never a chosen-tempo take).
    const rung = passed && !chosen ? nextRungOffer({ task: played, result: raw, passage: projected }) : null;
    setOffer(rung ? { id: raw.assessmentId, key: step.key, from: step.tempoPercent, to: rung.percent } : null);
    if (passed) { if (held) setHolding(true); setMoment({ id: raw.assessmentId, task: played, step, raw, was: { silver: Boolean(certification.silver), gold: Boolean(certification.gold), flower: Boolean(projected?.flower) } }); setResult(null); }
    // A From memory miss (Stage 6) never re-runs on its own: its card offers only Back.
    else if (raw.verdict?.passed === true && !isMemoryTask(played)) {
      // The run took this take as a pass (a "close" Silver take included) and showed no result card, so a "try again" card
      // set now has no screen to stand on: the office kiosk sat on the finished take (2026-11-29). The next take of the
      // same step follows instead, the way a pass that does not certify moves on. A held take (its badges on screen)
      // waits for the hold to end, and the coach's words stand in the status slot meanwhile.
      logger.warn('piano.learn.coach.verdict-disagrees', { scoreId: score.id, passageId: segment.id, skill: played.skill, reason: message.reason,
        placement: roundScore(raw.criteria?.placement), tempoPercent: played.tempoPercent ?? 100 });
      const retake = () => { setSelected(step); setRun(null); setResult(null); setRunNumber((number) => number + 1); };
      if (held) { setHolding(true); setHoldWords(message.title); afterHold.current = retake; } else retake();
    } else setResult({ task: step, played, raw, message: backTo != null ? { ...message, title: `Back to ${backTo}%` }
      // A From memory miss costs nothing (the unit keeps its Gold): never the smaller-practice words.
      : isMemoryTask(played) ? { ...message, title: 'Not from memory yet', detail: 'Your Gold stays. Try it another day.' } : message, missed });
  };

  // What the pass amounts to, read from the projection the take has just changed.
  const celebrated = moment ? (!moment.was.gold && certification.gold ? 'gold' : !moment.was.silver && certification.silver ? 'silver' : null) : null;
  const followingId = coach.projection.recommended?.passageId;
  const nextPassage = followingId && followingId !== segment.id ? coach.projection.segments.find((item) => item.id === followingId) : null;
  // A passage's first certificate is Bronze; a join's is Silver, and the final join (or the one passage of a
  // one-passage piece) is the piece played through. Gold is still every passage.
  const isJoin = segment.kind === 'join';
  const coinOf = (level) => (level === 'silver' && isJoin ? 'joined' : level);
  const pieceDone = celebrated === 'gold' ? piece.polishReady === true
    : celebrated === 'silver' && piece.pieceSilver === true && (isJoin ? segment.final === true : piece.total === 1);
  // After a Gold won off the lap (before the piece is played through) the child goes on to the coach's next unit.
  const leaveFor = celebrated === 'silver' ? (pieceDone ? null : nextPassage) : celebrated === 'gold' ? (pieceDone ? null : nextPassage) : null;
  // A pass that does not certify moves straight on, the way a drill's next rep
  // arrives under its card. A Silver or Gold stays on the finished take.
  useEffect(() => {
    if (!moment || celebrated || moment.advanced || holding) return;
    setMoment({ ...moment, advanced: true });
    // A chosen step stays chosen until its set is clear, so its next rep follows.
    const played = moment.step ?? moment.task;
    const cleared = (played.depth ?? 0) > 0 || isWarmUp(played) || isMemoryTask(played) || projected?.skills.find((skill) => skill.key === played.key)?.ready === true;
    setSelected(cleared ? null : played); setRun(null); setRunNumber((number) => number + 1);
  }, [moment, celebrated, projected, holding]);
  const momentDone = () => {
    if (!live.current) return;
    const finished = celebrated;
    // An un-advanced pass is still held (its rep card cannot be dismissed yet): keep it for the advance.
    if (!finished && holdingRef.current) return;
    setMoment(null);
    if (!finished) return;
    logger.info('piano.learn.coach.certified', { scoreId: score.id, passageId: segment.id, level: finished, piece: Boolean(pieceDone), next: leaveFor?.id ?? null });
    if (leaveFor && onPassageChange) onPassageChange(leaveFor.id);
    else onBack?.();
  };
  // The same path and board as the score view: every passage of the piece, this unit selected. While a
  // join's Silver lands, the path keeps the Silver drawing so the coin turns where the child earned it.
  const holdLap = celebrated === 'silver' && isJoin ? 'silver' : null;
  // A step down (a join missed twice in one half): the half being practised, from the task or a drill under it.
  const stepDown = (() => { for (let at = task; at; at = at.parent) if (at.stepDown) return at.stepDown; return null; })();
  const rail = useMemo(() => railModel({ segments: coach.projection.segments, projection: coach.projection, selectedId: segment.id, polish, lap: holdLap, stepDown, freshness: coach.projection.freshness }),
    [coach.projection, segment.id, polish, holdLap, stepDown]);
  const chosenPercent = choice && task && choice.key === task.key ? choice.percent : null;
  const drill = useMemo(() => passageDrill(projected, task, { access, showLocks: skipMode !== 'strict',
    preview: chosenPercent != null && chosenPercent > task?.tempoPercent ? chosenPercent : null }),
  [projected, task, access, skipMode, chosenPercent]);
  const track = useMemo(() => coachTempoTrack(projected, task), [projected, task]);
  const tempoChoice = track ? { ...track, value: chosenPercent ?? task.tempoPercent,
    onChange: (percent) => { logger.info('piano.learn.tempo.choose', { scoreId: score.id, passageId: segment.id, skill: task.skill, from: chosenPercent ?? task.tempoPercent, to: percent, step: task.tempoPercent });
      setChoice(percent === task.tempoPercent ? null : { key: task.key, percent }); } } : null;
  const card = useMemo(() => {
    // A held pass shows its rep card (and takes its advance) when the hold ends, never under the held staff.
    if (!moment || holding) return null;
    const { task: played, raw, id } = moment;
    if (celebrated) return null;
    // A pass at a chosen tempo says what it earned: everything up to it (a slower rhythm pass, the rhythm).
    if (Number.isFinite(played.stepTempoPercent)) return { id, score: raw.score ?? null,
      copy: { eyebrow: barsOf(segment), headline: `Passed at ${played.tempoPercent}%`,
        line: played.tempoPercent > played.stepTempoPercent ? `Everything up to ${played.tempoPercent}% done` : 'Rhythm done' } };
    const upNextTask = task && task.key !== played.key ? task : null;
    // A From memory pass (Stage 6) says so, with no coin: it is optional and certifies nothing.
    if (isMemoryTask(played)) return { id, score: raw.score ?? null, copy: { eyebrow: barsOf(segment), headline: 'From memory!', line: 'You played it without the music' } };
    // A passed review (Stage 4) is fresh again: said in words, with no coin and no ceremony.
    if (isFreshnessReview(played) && (played.depth ?? 0) === 0) return { id, score: raw.score ?? null,
      copy: { eyebrow: barsOf(segment), headline: 'Still sharp!', line: upNextTask ? `Next: ${nextName(upNextTask, segment, measures)}` : 'Fresh again' } };
    const steps = drill.projection.steps;
    const index = steps.findIndex((step) => step.id === rootOf(played).key);
    // A warm-up is its own one-take set and gone once played: its card names what follows, not the set.
    const step = (played.depth ?? 0) === 0 && !isWarmUp(played) ? steps[index] : null;
    const upNext = task && task.key !== played.key ? task : null;
    if (!step) return { id, score: raw.score ?? null,
      copy: { eyebrow: barsOf(segment), headline: isWarmUp(played) ? 'Warmed up' : Number.isFinite(raw.score) ? `${Math.round(raw.score * 100)}%` : 'Passed', line: upNext ? `Next: ${nextName(upNext, segment, measures)}` : 'Again' } };
    const repCount = step.requirement.required_passes;
    return { id, score: raw.score ?? null, setIndex: index + 1, setCount: steps.length, repIndex: Math.max(1, step.pass_count), repCount,
      setClear: step.passed, next: { key: step.passed && upNext ? setName(rootOf(upNext)) : step.display.key, hand: null } };
  }, [moment, celebrated, segment, drill, task, holding]);

  // Silver and Gold are the drill's big moment: its curtain closes on the take,
  // the passage's icon turns into the coin on it, and it parts onto what is next.
  // The take that finishes the piece puts every passage on the curtain.
  const ceremonyMs = pieceDone ? PIECE_CEREMONY_MS : PASSAGE_CEREMONY_MS;
  const celebrating = celebrated ? moment.id : null;
  useEffect(() => {
    if (!celebrating) return undefined;
    const timer = setTimeout(() => {
      const sounded = playPassageChime({ level: celebrated, piece: Boolean(pieceDone) });
      logger.info('piano.learn.celebrate', { scoreId: score.id, scope: pieceDone ? 'piece' : 'passage', level: celebrated, passages: [segment.id], sounded });
    }, verdictAt(ceremonyMs));
    return () => clearTimeout(timer);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- one chime per celebrated take
  }, [celebrating]);
  const ceremony = (() => {
    if (!celebrating) return null;
    const metal = celebrated === 'gold' ? 'Gold' : isJoin ? 'Silver' : 'Bronze';
    const turnDelay = { '--turn-delay': `${verdictAt(ceremonyMs)}ms` };
    if (pieceDone) {
      const passages = coach.projection.segments;
      const columns = Math.ceil(passages.length / Math.ceil(passages.length / 12));
      const stagger = Math.min(45, 900 / passages.length);
      const word = celebrated === 'gold' ? 'All Gold!' : 'Piece Silver!';
      return <GateCeremony key={celebrating} durationMs={ceremonyMs} word={word} announce={celebrated === 'gold' ? 'Your whole piece is Gold!' : 'You played the whole piece!'}
        mark={<span className="piano-learn-coach__piece-mark" style={{ gridTemplateColumns: `repeat(${columns}, auto)`, fontSize: pieceMarkSize(passages.length) }}>
          {passages.filter((item) => item.kind !== 'join').map((item, index) => <span key={item.id} style={{ '--turn-delay': `${Math.round(verdictAt(ceremonyMs) + index * stagger)}ms` }}>
            <PassageTurn from={celebrated === 'gold' ? 'silver' : 'silver'} to={celebrated === 'gold' ? 'gold' : 'joined'} /></span>)}
        </span>}
        behind={celebrated === 'silver' ? { mark: <PassageCoin state="gold" />, eyebrow: 'Next', label: 'Go for Gold' }
          : { mark: <PassageCoin state="gold" />, eyebrow: 'All Gold', label: title ?? barsOf(segment) }}
        onDone={momentDone} />;
    }
    return <GateCeremony key={celebrating} durationMs={ceremonyMs} word={`${metal}!`} announce={`${barsOf(segment)}. ${metal}!${leaveFor ? ` Next: ${lower(barsOf(leaveFor))}.` : ''}`}
      mark={<span style={turnDelay}><PassageTurn from={celebrated === 'gold' ? 'silver' : isJoin ? 'todo' : moment.was.flower ? 'learning' : 'todo'} to={coinOf(celebrated)} /></span>}
      behind={leaveFor ? { mark: <PassageCoin state={leaveFor.kind === 'join' && passageProgress(leaveFor).state === 'silver' ? 'joined' : passageProgress(leaveFor).state} />, eyebrow: 'Next', label: leaveFor.kind === 'join' ? `Play ${lower(barsOf(leaveFor))} together` : barsOf(leaveFor) }
        : { mark: <PassageCoin state={coinOf(celebrated)} />, eyebrow: barsOf(segment), label: metal }}
      onDone={momentDone} />;
  })();

  // After a miss the drill's own result panel offers the smaller practice and the way out.
  const recovery = result && !isMemoryTask(result.task) && next && next.depth > 0 && next.key !== result.task.key ? next : null;
  // One wording per recovery: the button, and the sentence the onward line
  // finishes ("play any key to try a little slower (75%)").
  const recoveryWords = recovery ? recoveryWording(recovery, rail.names, measures) : null;
  const recoveryAction = recoveryWords?.button ?? null;
  const canSetAside = coach.projection.canSetAside?.[segment.id] === true;
  const comeBackLater = () => {
    const target = coach.projection.afterSetAside?.[segment.id];
    logger.info('piano.learn.coach.set-aside', { scoreId: score.id, passageId: segment.id, next: target ?? null });
    coach.setAside(silverTask ?? task);
    setHolding(false); setHoldWords(null); afterHold.current = null;
    if (target && onPassageChange) onPassageChange(target); else onBack?.();
  };
  // A short word on the status line's fixed slot; the name says it whole.
  const laterButton = canSetAside ? <button type="button" className="piano-learn-lab__action" aria-label="Come back to this later" onClick={comeBackLater}><span>Later</span></button> : null;
  // The rhythm step never walls a child: after any miss the result card offers to skip it (it earns nothing,
  // and the lap moves on). Not in the header: an always-visible exit invites skipping before trying (2026-11-24).
  const rhythmStep = task?.rhythm === true && (task.depth ?? 0) === 0;
  const skipRhythm = () => {
    logger.info('piano.learn.rhythm.skip', { userId: coach.profileId, scoreId: score.id, passageId: segment.id, misses: misses[task.key] ?? 0 });
    coach.skipRhythm?.(task);
    setSelected(null); setRun(null); setResult(null); setMoment(null); setChoice(null); setLane('gold'); setRunNumber((number) => number + 1);
  };
  // THE WAY BACK A LEVEL (was "Silver again", then "Practice Silver"; 2026-12-02): on a unit that holds its first certificate, the
  // coach's task (Gold work, or the held clean check, `reason: 'silver-bar'`) offers the unit's earlier practice ("Practice Bronze"
  // on a passage, "Practice Silver" on a join), and that replay offers the way forward again ("Back to Gold", or "Back to the
  // check" while the unit waits on its bar). A warm-up is neither. Hidden while the result card offers the coach's own "Without
  // the beat" step-back (R1): that name belongs to it alone. The same two moves are the ladder's swipe and its coins.
  const reviewing = Boolean(task && isFreshnessReview(task) && (task.depth ?? 0) === 0 && !isGoldWork(task));
  const firstWord = isJoin ? 'Silver' : 'Bronze';
  const firstLevel = isJoin ? 'silver' : 'bronze';
  const checkTask = projected?.silverGated ? projected.skills.find((skill) => skill.reason === 'silver-bar') ?? null : null;
  const atCoachTask = Boolean(certification.silver && task && !isWarmUp(task) && (isGoldWork(task) || task.reason === 'silver-bar'));
  const replaying = Boolean(certification.silver && replayTask && task && !atCoachTask && !isWarmUp(task) && rootOf(task).key === replayTask.key);
  // Where forward goes: the held check while the unit waits on its bar, else its Gold step (the Gold lane, as "Back to Gold" always did).
  const goldTarget = goldDrill ?? coach.projection.gold?.[segment.id] ?? coach.projection.goldOnChoice?.[segment.id] ?? null;
  const backMove = replayStart && atCoachTask && recovery?.reason !== 'no-beat'
    ? { label: `Practice ${firstWord}`, to: replayStart, go: () => { logger.info('piano.learn.coach.silver-again', { scoreId: score.id, passageId: segment.id, on: true, skill: replayStart.skill });
      begin(replayStart); } } : null;
  const forwardMove = !replaying ? null : checkTask
    ? { label: 'Back to the check', to: checkTask, go: () => { logger.info('piano.learn.coach.silver-again', { scoreId: score.id, passageId: segment.id, on: false, to: 'check' });
      begin(checkTask); } }
    : { label: 'Back to Gold', to: goldTarget, go: () => { logger.info('piano.learn.coach.silver-again', { scoreId: score.id, passageId: segment.id, on: false });
      setReplayKey(null); setLane('gold'); begin(null); setLane('gold'); } };
  const silverToggle = !certification.silver ? null
    // On a review of a unit whose Gold lap is open, the child may go to Gold instead; the review stays queued.
    : reviewing && goldFirst && !run ? { label: 'Go for Gold', go: () => { logger.info('piano.learn.review.to-gold', { scoreId: score.id, passageId: segment.id });
      setReplayKey(null); begin(null); setLane('gold'); } }
    : forwardMove ?? backMove;
  // The ladder's swipe and coin taps (owner, 2026-12-02): finger right = back to the earlier practice, finger left = forward to the
  // coach's task; at either end nothing moves and the log says so. Never during a take, on the result card, or in a ceremony.
  const ladderMoves = Boolean(certification.silver && task && !isWarmUp(task) && !run && !result && !moment);
  const moveLadder = (direction, via) => {
    const move = direction === 'back' ? backMove : forwardMove;
    logger.info('piano.learn.ladder.swipe', { scoreId: score.id, passageId: segment.id, direction, via, from: task?.skill ?? null, to: move ? move.to?.skill ?? null : null, atEnd: !move });
    move?.go();
  };
  const silverButton = silverToggle ? <button type="button" className="piano-learn-lab__action" aria-label={silverToggle.label} onClick={silverToggle.go}><span>{silverToggle.label}</span></button> : null;
  // A due review is skippable after one try (owner, 2026-12-01): only on the result card of a take of it (or of a drill under it)
  // played here today. The skip leaves it for today; nothing is earned or lost.
  const reviewTried = Boolean(result && isFreshnessReview(result.task) && result.message?.reason !== 'no-input');
  const skipReview = () => {
    const review = rootOf(result.task);
    logger.info('piano.learn.review.skip', { userId: coach.profileId, scoreId: score.id, passageId: segment.id, depth: result.task.depth ?? 0 });
    coach.skipReview?.(review);
    setSelected(null); setRun(null); setResult(null); setMoment(null); setChoice(null); setLane(null); setRunNumber((number) => number + 1);
  };
  // FROM MEMORY (Stage 6): a Gold unit's optional step, one touch button on its drill; touch only (the office menu is full,
  // officeMenu.js C4..C5). A miss offers only Back: no smaller step, no retry loop, nothing counted.
  const memoryTask = certification.gold ? coach.projection.memory?.[segment.id] ?? null : null;
  const memoryMissed = Boolean(result && isMemoryTask(result.task));
  const leaveMemory = () => { logger.info('piano.learn.coach.memory.back', { scoreId: score.id, passageId: segment.id }); begin(null); };
  const openMemory = () => { logger.info('piano.learn.coach.memory.open', { scoreId: score.id, passageId: segment.id }); begin(memoryTask); };
  const memoryButton = memoryTask && task && !isMemoryTask(task) && !run ? <button type="button" className="piano-learn-lab__action" aria-label="From memory" onClick={openMemory}><span>From memory</span></button> : null;
  const resultActions = memoryMissed ? <button type="button" className="is-primary" onClick={leaveMemory}>Back</button> : result ? <>
    {recovery && <button type="button" className="is-primary" onClick={() => begin(recovery)}>{recoveryAction}</button>}
    <button type="button" className={recovery ? '' : 'is-primary'} onClick={() => begin(result.task)}>Try again</button>
    {rhythmStep && result.missed >= 1 && <button type="button" aria-label="Skip rhythm" onClick={skipRhythm}>Skip</button>}
    {reviewTried && <button type="button" aria-label="Skip the quick check" onClick={skipReview}>Skip</button>}
    {silverButton}
    {laterButton}
  </> : null;
  // Any key on the piano takes the primary button, so the help the card
  // recommends (a slower tempo, one hand) never needs a reach to the glass.
  const resultContinue = !result ? null : memoryMissed ? leaveMemory : recovery ? () => begin(recovery) : () => begin(result.task);
  const resultContinueLabel = !result ? null : memoryMissed ? 'go back' : recovery ? recoveryWords.sentence : 'try again';

  const pickStep = useCallback((step) => {
    const wanted = projected?.skills.find((skill) => skill.key === step.id);
    if (!wanted || wanted.key === taskRef.current?.key || access[wanted.key] === 'locked') return;
    logger.info('piano.learn.coach.pick', { scoreId: score.id, passageId: segment.id, skill: wanted.skill });
    // Starting a step the ladder would not hand over next (a done step played again is no skip).
    const from = currentStep(projected);
    if (from && from.key !== wanted.key && !wanted.ready) {
      logger.info('piano.learn.coach.skip', { userId: coach.profileId, scoreId: score.id, passageId: segment.id, from: from.skill, to: wanted.skill, mode: skipMode });
    }
    setHolding(false); setHoldWords(null); afterHold.current = null;
    setSelected(wanted); setRun(null); setResult(null); setMoment(null); setOffer(null); setLane(isGoldWork(wanted) ? 'gold' : null);
    setReplayKey(certification.silver && !isGoldWork(wanted) ? wanted.key : null);
    setRunNumber((number) => number + 1);
  }, [projected, access, skipMode, coach.profileId, logger, score.id, segment.id, certification.silver]);

  // Save state is shown only when it needs a hand.
  const retrySave = async () => {
    await coach.retry().catch(() => {});
    const again = result ?? moment;
    if (again && live.current) coach.record(withoutListenFirst(again.played ?? again.task), again.raw);
  };
  // Takes the server refused for good stay on the device (`coach.recoveryData()`, logged
  // `piano.learn.coach.quarantined` when refused). They are not the child's job: a download on the
  // kiosk goes nowhere a person can use, and the button sat on every drill of the piece, crowding
  // the count-in out of the prompt slot (2026-11-25). Only a save that can still be retried shows.
  const saveNotice = coach.saveStatus === 'error' ? <div className="piano-learn-coach__save" role="status">
    <strong>Progress not saved</strong><button type="button" onClick={retrySave}>Retry saving</button>
  </div> : null;

  const gemOffered = usePieceGemOffer({ userId: coach.profileId, enabled: Boolean(board) });
  const goToPassage = (passageId, source) => {
    setBoard(null);
    if (passageId === segment.id) return;
    logger.info('piano.learn.rail.select', { scoreId: score.id, passageId, source });
    onPassageChange?.(passageId);
  };
  // On the drill screen every token opens its unit: there is no score here to show its bars on.
  const openFromPath = (passageId) => {
    if (passageId !== segment.id) logger.info('piano.learn.path.open', { scoreId: score.id, passageId, from: segment.id });
    goToPassage(passageId, 'learn-rail');
  };
  const toggleBoard = (focusId) => {
    const open = board && focusId == null ? null : { focusId: focusId ?? null };
    logger.info(open ? 'piano.learn.board.open' : 'piano.learn.board.close', { scoreId: score.id, ...(open ? { passageId: open.focusId } : { by: 'all' }) });
    setBoard(open);
  };
  // The path answers the curtain: this unit's token turns as the verdict
  // lands, and a finished piece turns every token in a wave.
  const flips = useMemo(() => (!celebrated ? EMPTY : pieceDone && celebrated === 'gold' ? Object.fromEntries(coach.projection.segments.map((item) => [item.id, celebrated])) : { [segment.id]: celebrated }),
    [celebrated, pieceDone, coach.projection.segments, segment.id]);
  // THE COACH RAIL'S ENDS (LearnLab `railStart` / `railEnd`, 2026-11-24): the piece's passages as coins,
  // this unit ringed (a tap opens one), and the level ladder with its word (a tap opens the board).
  const keyOnly = useKeyboardOnly();
  // THE NEXT-RUNG OFFER (Task 17): while the passed step's next take waits, one touch button sets the track to the next stop.
  // The pass card is a 2.2 s cover that takes no touch (RepInterstitial), so the button stands on the status line under it and
  // stays until a take starts or another step is chosen. Touch only: the office menu has no free key (officeMenu.js is full,
  // C4..C5), so the office screen does not draw it.
  const offerShown = !keyOnly && offer && task && offer.key === task.key && !run && chosenPercent == null ? offer : null;
  useEffect(() => {
    if (offerShown) logger.info('piano.learn.coach.next-rung-offer', { scoreId: score.id, passageId: segment.id, skill: task?.skill ?? null, from: offerShown.from, to: offerShown.to });
  // eslint-disable-next-line react-hooks/exhaustive-deps -- once per offered pass
  }, [offerShown?.id]);
  const takeOffer = () => {
    logger.info('piano.learn.coach.next-rung-taken', { scoreId: score.id, passageId: segment.id, skill: task.skill, from: offerShown.from, to: offerShown.to });
    setChoice({ key: task.key, percent: offerShown.to }); setOffer(null);
  };
  const offerButton = offerShown ? <button type="button" className="piano-learn-lab__action" aria-label={`Try it faster · ${offerShown.to}%`} onClick={takeOffer}>
    <span>Try it faster · {offerShown.to}%</span></button> : null;
  // Another unit of this piece is due a review (Stage 4): one line that recommends it, with a button that opens it. Never forced,
  // and not over a take in progress.
  const queued = !thisReview && dueReviews[0]?.passageId !== segment.id ? dueReviews[0] ?? null : null;
  const queuedBars = queued ? lower(measureRangeLabel(measures, queued.range.start, queued.range.end)) : null;
  // The office screen draws the line without its touch button: its menu's passage picker opens the unit.
  const reviewBanner = queued && !run ? <div className="piano-learn-coach__review" role="status">
    <span>Quick check first: {queuedBars}</span>
    {!keyOnly && <button type="button" aria-label={`Play the quick check, ${queuedBars}`} onClick={() => {
      logger.info('piano.learn.review.open', { scoreId: score.id, passageId: queued.passageId, from: segment.id });
      onPassageChange?.(queued.passageId); }}>Play it</button>}
  </div> : null;
  const notice = saveNotice || reviewBanner ? <>{saveNotice}{reviewBanner}</> : null;
  const coins = <PassagePath variant="rail" model={rail} flips={flips} flipDelayMs={verdictAt(ceremonyMs)} wave={Boolean(pieceDone)} boardOpen={Boolean(board)}
    onSelect={(passageId) => goToPassage(passageId, 'learn-rail')} onOpen={openFromPath} onOpenBoard={toggleBoard} />;
  // While a unit's earlier practice is replayed, the ladder's word is that level (a passage's Bronze, a join's Silver).
  const shownLadder = useMemo(() => (replaying && rail.ladder ? { ...rail.ladder, word: firstWord } : rail.ladder), [replaying, rail.ladder, firstWord]);
  const swipe = useCardSwipe({ enabled: !keyOnly && ladderMoves, onSwipe: (side) => moveLadder(side === 'right' ? 'back' : 'forward', 'swipe') });
  // The unit's first coin goes back from the coach's task; while replaying, it and every rung above it go forward. Rungs are
  // read by this unit's certificates, not by the piece ladder's state (controller ruling, 2026-12-02): the first coin may be
  // the ringed rung of a piece still on its Bronze lap. Every other rung, the word and the count open the board.
  const levelIndex = (level) => rail.ladder?.levels.findIndex((item) => item.level === level) ?? -1;
  const rungLabel = (level) => {
    if (!ladderMoves) return null;
    if (backMove && level === firstLevel) return backMove.label;
    if (forwardMove && levelIndex(level) >= levelIndex(firstLevel) && levelIndex(firstLevel) >= 0) return forwardMove.label;
    return null;
  };
  const onRung = (level) => moveLadder(level === firstLevel && backMove ? 'back' : 'forward', 'tap');
  // SAY IT ONCE, in the prompt slot (no banner, no new page space): the first ready of the coach's task on a certified unit.
  const readyHint = !keyOnly && ladderMoves && backMove && !hintSaid.current.has(task.key) ? `or tap ${firstWord} to practise it again` : null;
  const openBoardKey = (event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); toggleBoard(null); } };
  const ladder = keyOnly ? <LevelLadder ladder={shownLadder} variant="word" />
    // A div, not a button: the unit's coins inside it are buttons of their own. A tap anywhere else on it opens the board.
    : <div role="button" tabIndex={0} ref={swipe.ref} className="piano-learn-coach__ladder" aria-expanded={Boolean(board)} aria-label={`All passages, ${rail.count?.label ?? ''}`.trim()}
      {...swipe.handlers} onClick={() => toggleBoard(null)} onKeyDown={openBoardKey}>
      <LevelLadder ladder={shownLadder} variant="word" back={ladderMoves && Boolean(backMove)} forward={ladderMoves && Boolean(forwardMove)} onRung={onRung} rungLabel={rungLabel} /></div>;
  const map = <>
    {board && <PassageBoard title={title ?? barsOf(segment)} model={rail} focusId={board.focusId ?? segment.id} gemOffered={gemOffered} polish={polish}
      review={Boolean(coach.projection.review)}
      onReview={() => { const review = coach.projection.review; coach.selectTask(review); setBoard(null);
        if (review.passageId === segment.id) begin(review); else onPassageChange?.(review.passageId); }}
      onSelect={(passageId) => goToPassage(passageId, 'learn-board')}
      onClose={() => { logger.info('piano.learn.board.close', { scoreId: score.id, by: 'close' }); setBoard(null); }} />}
  </>;

  // The whole passage holds the tablet's full screen (the app bar steps aside), the loading moment and every
  // take's remount included.
  useLearnDrillFullscreen(!keyOnly);

  // ── Keyboard only (the office screen) ──────────────────────────────────────
  // Every button above is touch; there, each becomes a choice in the host's menu.
  // The tempo track and the click volume keep their defaults, and the step pills
  // are read, not picked: a choice a hand cannot make is not drawn as one.
  const unitOrder = rail.tokens?.length ? rail.tokens.map((token) => token.id) : coach.projection.segments.map((item) => item.id);
  const unitAt = unitOrder.indexOf(segment.id);
  const previousUnit = unitAt > 0 ? unitOrder[unitAt - 1] : null;
  const nextUnit = unitAt >= 0 && unitAt < unitOrder.length - 1 ? unitOrder[unitAt + 1] : null;
  const busy = Boolean(celebrating);
  // Previous and Next in the menu name the passage they open ("Previous · E").
  const letterOfUnit = (id) => rail.tokens?.find((token) => token.id === id)?.letter ?? rail.names?.[id] ?? null;
  const named = (word, id) => (letterOfUnit(id) ? `${word} · ${letterOfUnit(id)}` : word);
  useKeyStrip('coach', {
    previous: previousUnit && !busy ? { label: named('Previous', previousUnit), onSelect: () => goToPassage(previousUnit, 'office-strip') } : null,
    next: nextUnit && !busy ? { label: named('Next', nextUnit), onSelect: () => goToPassage(nextUnit, 'office-strip') } : null,
    retry: result && !busy ? { onSelect: () => begin(result.task) } : null,
    silver: busy || !silverToggle ? null : { label: silverToggle.label, onSelect: silverToggle.go },
    later: busy ? null : reviewTried ? { label: 'Skip check', onSelect: skipReview } : rhythmStep ? (result?.missed >= 1 ? { label: 'Skip rhythm', onSelect: skipRhythm } : null) : canSetAside ? { label: 'Come back later', onSelect: comeBackLater } : null,
  });

  // The office menu draws the whole passage map (the passage picker beside Previous and Next).
  const menuMap = keyOnly?.menuMapTarget ? createPortal(<PassagePath variant="rail" model={rail} />, keyOnly.menuMapTarget) : null;
  const railProps = { railStart: coins, railEnd: ladder };
  if (!task) return <section className="piano-learn-coach"><h2>No playable notes in this passage</h2>{!keyOnly && <button type="button" onClick={onBack}>Back to score</button>}{map}{menuMap}</section>;
  return <div className="piano-learn-coach piano-learn-coach--running" data-save={coach.saveStatus} data-level={certification.gold ? 'gold' : certification.silver ? 'silver' : undefined} data-input={keyOnly ? 'keyboard-only' : undefined}>
    {loaded && material ? <LearnLab key={`${runNumber}:${task.key}`} score={score} revision={plan.fingerprint} segment={material.segment} rung={material.rung}
      coachingTask={task} readyHint={readyHint} onReadyHintShown={() => { if (task?.key) hintSaid.current.add(task.key); }} assist={takeAssist} drill={drill} card={card} ceremony={ceremony} onCardDone={momentDone} notice={notice}
      resultLabel={result?.message.title ?? null} resultActions={keyOnly ? null : resultActions} resultContinueLabel={resultContinueLabel} onResultContinue={resultContinue}
      extraControls={keyOnly || result ? null : <>{offerButton}{memoryButton}{silverButton}{laterButton}</>} tempoChoice={keyOnly ? null : tempoChoice}
      onPickStep={keyOnly ? null : pickStep} onStarted={started} onOutcome={finish} onHoldEnd={endHold} holdCaption={holdWords} player={player} {...railProps}
      onListen={(meta) => { autoListened?.add(`${coach.profileId}:${task.key}`); if (meta?.auto) onListen?.(task, meta); else onListen?.(task); }}
      autoListen={listenFirst && !autoListened?.has(`${coach.profileId}:${task.key}`)}
      tempo={{ ...tempo, tempoMap: plan.tempoMap, adjustable: false }} feedback={feedback}
      onClose={onBack}
      onUnavailable={(reason) => logger.warn('piano.learn.coach.unavailable', { scoreId: score.id, passageId: segment.id, skill: task.skill, reason: String(reason) })} />
      : <div className="piano-learn-coach__loading" role="status" aria-label="Loading your practice">
        <span className="piano-learn-coach__loading-status" />
        <span className="piano-learn-coach__loading-score" />
        <footer className="piano-learn-lab__rail"><div className="piano-learn-lab__rail-start">{coins}</div><div className="piano-learn-lab__rail-middle" /><div className="piano-learn-lab__rail-end">{ladder}</div></footer>
      </div>}
    {map}
    {menuMap}
  </div>;
}
