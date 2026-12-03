import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { titleFromScoreId } from './scoreTitle.js';
import ExerciseRun from '../Exercises/ExerciseRun.jsx';
import RepInterstitial from '../Games/RepInterstitial.jsx';
import { SHEET_MUSIC_DEFAULTS } from './sheetMusicConfig.js';
import LearnTempoTrack from './LearnTempoTrack.jsx';
import LearnClickVolume from './LearnClickVolume.jsx';
import { TEMPO_STAGES, availableTempoStages, nearestTempoStage } from './tempoStages.js';
import { readClickLevel, writeClickLevel } from './clickLevel.js';
import Icon from '../../../ui/icons/Icon.jsx';
import getLogger from '../../../../../../../frontend/src/lib/logging/Logger.js';
import { useRhythmVoice } from './useRhythmVoice.js';
import { toRhythmMusicXml } from '../Exercises/rhythmOnly.js';
import { entryShiftBeats } from '../../../../../../../shared/music/learnCoach.mjs';
import { useKeyboardOnly, useKeyStrip } from './office/KeyboardOnlyContext.js';
import { keyboardHintPolicyFor, wrongNoteGhostsFor } from './learnerAssist.js';
import ProfileAvatar from '../../../../../../../frontend/src/lib/identity/ProfileAvatar.jsx';
import { PosterArt } from '../../desk/PianoHomeDesk.jsx';
import useLearnDrillFullscreen from './useLearnDrillFullscreen.js';
import { createTouchTally, touchDetail } from './learnTouch.js';
import { usePianoMidiOptional } from '../../PianoMidiContext.jsx';

const handCode = (parts) => parts.length > 1 ? 'RL' : parts[0] === 'lh' ? 'L' : parts[0] === 'rh' ? 'R' : null;
const clickStorage = () => {
  try { return globalThis.localStorage; }
  catch { return null; }
};

// eslint-disable-next-line react-refresh/only-export-components -- pure projection is exported for focused contract tests
export function learnDrillProjection(segment, rung) {
  const reps = Math.max(1, rung.reps);
  const sets = Math.max(1, rung.sets);
  const banked = Math.max(0, rung.passCount ?? 0);
  const currentSet = Math.min(sets - 1, Math.floor(banked / reps));
  return {
    id: `learn:${segment.id}:${rung.id}`,
    title: rung.label,
    displaySingleStep: true,
    steps: Array.from({ length: sets }, (_, index) => {
      const passCount = Math.min(reps, Math.max(0, banked - index * reps));
      const passed = passCount >= reps;
      return {
        id: `${rung.id}:set-${index + 1}`,
        title: `Set ${index + 1}`,
        display: { key: `Set ${index + 1}`, hand: handCode(rung.effectiveParts), hand_label: rung.label },
        requirement: { required_passes: reps }, pass_count: passCount, passed,
        state: passed ? 'complete' : index === currentSet ? 'current' : 'locked',
      };
    }),
  };
}

// eslint-disable-next-line react-refresh/only-export-components -- pure adapter is exported for focused contract tests
/** How long the ready hint must be on screen before it counts as said. */
export const READY_HINT_SEEN_MS = 800;

export function learnPracticeRequirement(rung, tempoPercent = rung.tempoPercent, { rhythm = false } = {}) {
  const criteria = { ...(rung.criteria || {}) };
  if (rung.mode === 'free' && criteria.cleanliness == null) criteria.cleanliness = 0.8;
  const policy = {
    ...((rung.effectiveParts?.length ?? 0) > 1 ? { requireConcurrentOnset: true } : {}),
    ...(learningTempoTake(rung, tempoPercent, rhythm) ? { placementFullCreditShare: LEARNING_PLACEMENT_SHARE } : {}),
    // Green means pass on every step but Mastery (Gold keeps the placement bar): assessmentAttempt.js.
    ...(rung.mode === 'cued' && !rung.mastery ? { inWindowPasses: true } : {}),
  };
  return {
    mode: rung.mode,
    rubric: { id: 'sheet-music-learn-passage', version: '2', criteria },
    ...(Object.keys(policy).length ? { policy } : {}),
  };
}

/**
 * A cued take below score tempo (the 50 / 60 / 75% steps, a slower-beat
 * recovery, an authored slower stage) is where a child learns to play with the
 * click, and those takes were grading a steady 190 ms lag at 84 bpm (a quarter
 * of a beat, every note inside its window) as a fail. Full credit there reaches
 * 60% of each note's window instead of 40%; a note outside the window still
 * earns nothing. Score tempo (Gold) and test-out keep the strict curve.
 *
 * The tempo is the one the take is PLAYED at (`tempoPercent`), not the rung's
 * configured one: a rung set per set (`tempoPercents`), a coached task's own
 * tempo, or a stage the child picked all change it.
 * ops:docs/_wip/audits/2026-11-20-sheetmusic-learn-take-ux-audit.md
 */
const LEARNING_PLACEMENT_SHARE = 0.6;
/**
 * A Learn take does not arm on a key in its first 500 ms (ExerciseRun `armSettleMs`): the key that dismissed
 * the last result card is often the song's first note, and the next one armed the new count-in before the
 * run was on screen (Jingle Bells, E E E, 2026-11-29).
 */
const LEARN_ARM_SETTLE_MS = 500;
function learningTempoTake(rung, tempoPercent, rhythm = false) {
  if (rung.mode !== 'cued') return false;
  // The pitch-free rhythm step is a warm-up at any tempo, score tempo included: tapping eighths at 120 bpm
  // gave a ±100 ms window with full credit only inside ±40 ms, and a child tapped it 40 times (2026-11-24).
  if (rhythm) return true;
  if (rung.mastery === true || rung.completion === 'tested-out' || rung.id === 'mastery' || rung.id === 'test-out') return false;
  const percent = Number(tempoPercent);
  return tempoPercent != null && Number.isFinite(percent) && percent < 100;
}

export default function LearnLab({ score, revision, segment, segments = {}, rung, creditRung = rung, tempo = {}, feedback = SHEET_MUSIC_DEFAULTS.learn.feedback, launchSource = 'recommended', creditEligible = true, startOnReady = false, coachingTask = null, readyHint = null, onReadyHintShown = null, onHoldEnd = null, holdCaption = null, assist = null, drill = null, card = null, ceremony = null, onCardDone, notice = null, extraControls = null, resultLabel = null, resultActions = null, resultContinueLabel = null, onResultContinue = null, onPickStep = null, onListen = null, autoListen = false, tempoChoice = null, player = null, railStart = null, railEnd = null, onStarted, onOutcome, onRecord, onClose, onChangePractice, onRungPassed, onMastered, onFinished, onUnavailable, maxCueRestarts }) {
  const logger = useMemo(() => getLogger().child({ component: 'piano-learn-lab' }), []);
  const reactRunId = useId();
  const runIdRef = useRef(`learn-${reactRunId.replace(/[^a-z0-9_-]/gi, '')}`);
  const outcomeReported = useRef(false);
  const reportOutcome = (result, meta) => { if (!outcomeReported.current) { outcomeReported.current = true; onOutcome?.(result, meta); } };
  const [take, setTake] = useState(0);
  const [success, setSuccess] = useState(null);
  const [repCard, setRepCard] = useState(null);
  const [runPassCount, setRunPassCount] = useState(rung.passCount ?? 0);
  const [paused, setPaused] = useState(false);
  const returnTimerRef = useRef(null);
  const masteryTempo = rung.mastery === true || rung.completion === 'tested-out';
  const setIndex = Math.min(rung.sets - 1, Math.floor(runPassCount / Math.max(1, rung.reps)));
  const configuredPercent = masteryTempo ? 100 : (rung.tempoPercents?.[setIndex] ?? rung.tempoPercent ?? 100);
  const [selectedPercent, setSelectedPercent] = useState(configuredPercent);
  // What the run is doing (ExerciseRun `onPhase`), so the header offers only what makes sense now.
  const [runPhase, setRunPhase] = useState('ready');
  // Listen: null, or the demonstration 'playing' / 'paused' inside the drill.
  const [listening, setListening] = useState(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  // 'cue-restart': a missed cue's hold before the count starts again. Keys are ignored then, so the
  // prompt is not shown, and the take is still under way (Pause, no settings).
  const takeUnderWay = ['countdown', 'running', 'resume-countdown', 'cue-restart'].includes(runPhase);
  // A take (or Listen) removes the settings, sheet and all; a sheet removed that way never says it closed.
  useEffect(() => { if (takeUnderWay || listening) setSheetOpen(false); }, [takeUnderWay, listening]);
  const [clickLevel, setClickLevel] = useState(() => readClickLevel(clickStorage()));
  const selectClickLevel = (level) => {
    setClickLevel(level);
    writeClickLevel(clickStorage(), level.id);
  };
  useEffect(() => { setSelectedPercent(configuredPercent); }, [configuredPercent]);
  const stages = useMemo(() => availableTempoStages({
    minimumPercent: tempo.minimumPercent, maximumPercent: tempo.maximumPercent,
  }), [tempo.minimumPercent, tempo.maximumPercent]);
  const stage = masteryTempo ? TEMPO_STAGES[TEMPO_STAGES.length - 1] : nearestTempoStage(selectedPercent, stages);
  // A coached step's tempo is its own unless the child chose another on the header's track (the coach
  // keeps the choice, `tempoChoice`); a take is always played, graded and recorded at the tempo chosen.
  const tempoPercent = coachingTask ? (tempoChoice?.value ?? coachingTask.tempoPercent ?? 100) : ['cued', 'metronome'].includes(rung.mode) ? stage.percent : selectedPercent;
  const configuredStagePercent = masteryTempo ? 100 : nearestTempoStage(configuredPercent, stages).percent;
  // A take at or above the stage it was set credits it (a pass at a faster tempo counts for every rung at or below it).
  const takeCreditEligible = creditEligible && tempoPercent >= configuredStagePercent;
  const preferencesRef = useRef({ tempoStage: stage.id, tempoPercent, clickLevel: clickLevel.id });
  useEffect(() => {
    const previous = preferencesRef.current;
    const context = { scoreId: score.id, passageId: segment.id, rungId: rung.id };
    if (previous.tempoStage !== stage.id || previous.tempoPercent !== tempoPercent) {
      logger.info('piano.learn-tempo-stage-changed', { ...context,
        previousTempoStage: previous.tempoStage, previousTempoPercent: previous.tempoPercent,
        tempoStage: stage.id, tempoPercent });
    }
    if (previous.clickLevel !== clickLevel.id) {
      logger.info('piano.learn-click-level-changed', { ...context,
        previousClickLevel: previous.clickLevel, clickLevel: clickLevel.id, clickGain: clickLevel.gain });
    }
    preferencesRef.current = { tempoStage: stage.id, tempoPercent, clickLevel: clickLevel.id };
  }, [clickLevel, logger, rung.id, score.id, segment.id, stage.id, tempoPercent]);
  const runRung = useMemo(() => ({ ...rung, passCount: runPassCount }), [rung, runPassCount]);
  // A coached passage brings its own sets: one per Silver or Gold step.
  const ownProjection = useMemo(() => learnDrillProjection(segment, runRung), [segment, runRung]);
  const projection = drill?.projection ?? ownProjection;
  // The rhythm recovery rung: any key, a percussive voice while it lasts (restored on leaving).
  const rhythm = coachingTask?.rhythm === true;
  // THE FROM MEMORY STEP (Stage 6): the passage engraved out of sight, no lit keys, ghosts or labels; the count-in and click play.
  const fromMemory = coachingTask?.hideNotation === true;
  const requirement = useMemo(() => learnPracticeRequirement(rung, tempoPercent, { rhythm }), [rung, tempoPercent, rhythm]);
  useRhythmVoice(rhythm);
  // Recorded with each take, so placement scores judged on the wider share can
  // be told from those judged on the strict curve. Null when not applied.
  const placementShare = requirement.policy?.placementFullCreditShare ?? null;
  const partsKey = (rung.effectiveParts ?? []).join('\u0000');
  const baseRunScore = useMemo(() => ({
    ...score,
    measures: segment.printedMeasures ?? [null, null],
    rangeIndices: { start: segment.inMeasure, end: segment.outMeasure },
    activeParts: partsKey ? partsKey.split('\u0000') : [],
    tempoPercent,
  // The score's content, not its identity: the poster (`splashImage`, the status line's) can arrive after the
  // drill opened, and a new run score would restart the take under the child's hands.
  }), [score?.id, score?.title, score?.musicXml, segment.printedMeasures, segment.inMeasure, segment.outMeasure, partsKey, tempoPercent]); // eslint-disable-line react-hooks/exhaustive-deps -- see above
  // The rhythm step and rung draw the passage as rhythm only: one line per staff, X noteheads (rhythmOnly.js).
  const runScore = useMemo(() => (coachingTask?.rhythm === true && typeof baseRunScore.musicXml === 'string'
    ? { ...baseRunScore, musicXml: toRhythmMusicXml(baseRunScore.musicXml) } : baseRunScore), [baseRunScore, coachingTask?.rhythm]);
  const stepIndex = setIndex;
  const passageName = coachingTask ? (segment.barLabel ?? segment.label) : segment.label;
  // A take replayed from the piano is a new take, reported in its own right.
  const takeStarted = () => { outcomeReported.current = false; onStarted?.(); };
  useEffect(() => {
    const bpm = Number(tempo.tempoMap?.[0]?.bpm);
    logger.info('piano.learn.launch', {
      runId: runIdRef.current, scoreId: score.id, revision, passageId: segment.id, rungId: rung.id,
      mode: rung.mode, parts: [...(rung.effectiveParts ?? [])], tempoStage: stage.id, tempoPercent,
      effectiveBpm: bpm > 0 ? Math.round(bpm * tempoPercent / 100) : null, launchSource, creditEligible,
    });
  // A mounted lab is one launch. Selection changes restart the current take,
  // but do not manufacture a second launch event.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const returnAfterSuccess = useCallback((callback) => {
    clearTimeout(returnTimerRef.current);
    returnTimerRef.current = setTimeout(callback, feedback.successReturnMs);
  }, [feedback.successReturnMs]);
  useEffect(() => () => clearTimeout(returnTimerRef.current), []);
  useEffect(() => {
    // An open sheet takes its own Escape (TransportSheet); only then is it the drill's.
    const handleKeyDown = (event) => { if (event.key === 'Escape' && !sheetOpen) onClose(); };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [onClose, sheetOpen]);
  const recordResult = useCallback((result) => takeCreditEligible ? onRecord?.({
    revision, passageId: segment.id, rungId: creditRung.id, result,
    requiredPasses: creditRung.required, consecutive: creditRung.consecutive,
    completesPassage: creditRung.completes === 'passage', completion: creditRung.completion,
    segments,
  }) : null, [takeCreditEligible, creditRung, onRecord, revision, segment.id, segments]);
  const settle = useCallback((result, passMeta = {}) => {
    if (coachingTask) { reportOutcome(result, { placementShare, tempoPercent, held: passMeta.held === true }); return; }
    const outcome = recordResult(result);
    logger.info('piano.learn.terminal', {
      runId: runIdRef.current, scoreId: score.id, revision, passageId: segment.id, rungId: rung.id,
      mode: rung.mode, parts: [...(rung.effectiveParts ?? [])], tempoStage: stage.id, tempoPercent,
      status: 'passed', placementShare, creditEligible: takeCreditEligible, creditOutcome: takeCreditEligible ? (outcome ? 'recorded' : 'not-recorded') : 'ineligible',
      right: result?.diagnostics?.matched_notes ?? null, wrong: result?.diagnostics?.wrong_notes ?? null,
      missed: result?.diagnostics?.missed_notes ?? null, early: result?.diagnostics?.early_notes ?? null,
      late: result?.diagnostics?.late_notes ?? null, entryShiftBeats: entryShiftBeats(result),
    });
    const nextPassCount = Math.min(rung.required, runPassCount + 1);
    setRunPassCount(nextPassCount);
    if (launchSource === 'recommended' && outcome?.passage?.complete) {
      onMastered?.(segment.id);
      if (onFinished) onFinished(result);
      else { setSuccess(`${segment.label} mastered`); returnAfterSuccess(onClose); }
    } else if (nextPassCount >= rung.required || outcome?.rungComplete) {
      if (outcome?.passage?.complete) onMastered?.(segment.id);
      if (onFinished) { onFinished(result); return; }
      setSuccess(`${rung.label} complete`);
      returnAfterSuccess(() => onRungPassed?.({ segmentId: segment.id, rungId: rung.id, outcome }));
    } else {
      const completedRep = Math.min(rung.reps, (runPassCount % rung.reps) + 1);
      const setClear = completedRep >= rung.reps;
      setRepCard({
        score: result?.score ?? null,
        setIndex: setIndex + 1,
        setCount: rung.sets,
        repIndex: completedRep,
        repCount: rung.reps,
        setClear,
        next: setClear
          ? { key: `Set ${Math.min(rung.sets, setIndex + 2)}`, hand: handCode(rung.effectiveParts) }
          : null,
      });
      setTake((value) => value + 1);
    }
  }, [coachingTask, onOutcome, placementShare, tempoPercent, launchSource, logger, onClose, onFinished, onMastered, onRungPassed, recordResult, returnAfterSuccess, revision, rung, runPassCount, score.id, segment.id, segment.label, setIndex, stage.id, takeCreditEligible]);
  const scoreBpm = Number(tempo.tempoMap?.[0]?.bpm);
  const effectiveBpm = scoreBpm > 0 ? Math.round(scoreBpm * tempoPercent / 100) : null;
  const controlContext = { runId: runIdRef.current, take, scoreId: score.id, revision, passageId: segment.id, rungId: rung.id,
    mode: rung.mode, parts: [...(rung.effectiveParts ?? [])], tempoStage: stage.id, tempoPercent, effectiveBpm, launchSource, creditEligible: takeCreditEligible };
  const logControl = (action) => logger.info('piano.learn.control', { ...controlContext, action });
  const timedMode = ['cued', 'metronome'].includes(rung.mode);
  const adjustable = !coachingTask && timedMode && tempo.adjustable !== false && !masteryTempo;
  // The track: a coach hands its stops (the plan's own rung tempos); a plain rung offers its stages.
  const track = coachingTask ? (timedMode && tempoChoice ? tempoChoice : null)
    : adjustable ? { stops: stages.map((item) => item.percent), ladder: stages.map((item) => item.percent), earned: [], stepPercent: configuredStagePercent, value: stage.percent,
      onChange: (percent) => { setSelectedPercent(percent); restartTake('tempo-change'); } } : null;
  // Every touch of a take cycle (the take and its result card) is tallied, split by whether the take had
  // reached `done`, and told once: when the next take starts, on abandon, or when the lab unmounts.
  const duringTallyRef = useRef(null);
  const afterTallyRef = useRef(null);
  if (!duringTallyRef.current) { duringTallyRef.current = createTouchTally(); afterTallyRef.current = createTouchTally(); }
  const takeDoneRef = useRef(false);
  const summarisedTakeRef = useRef(null);
  const prevTakeRef = useRef(take);
  const lastNoteAtRef = useRef(null);
  const contextRef = useRef(null);
  contextRef.current = controlContext;
  // Identity-stable `subscribe` (usePianoMidiNotes would re-render per note); absent outside a provider.
  const subscribeNotes = usePianoMidiOptional()?.subscribe;
  useEffect(() => subscribeNotes?.((evt) => { if (evt?.type === 'note_on') lastNoteAtRef.current = performance.now(); }), [subscribeNotes]);
  const summariseTouches = (outcome, endedTake) => {
    if (summarisedTakeRef.current === endedTake) return;
    const duringTake = duringTallyRef.current.summary();
    const afterTake = afterTallyRef.current.summary();
    const total = duringTake.total + afterTake.total;
    // The piano bridge's keep-awake pulse is not a touch of the take: one touched by nothing else tells no summary.
    const pulses = (duringTake.bySource['bridge-pulse'] ?? 0) + (afterTake.bySource['bridge-pulse'] ?? 0);
    if (total - pulses === 0) return;
    summarisedTakeRef.current = endedTake;
    const merge = (key) => { const out = { ...duringTake[key] }; for (const [k, n] of Object.entries(afterTake[key])) out[k] = (out[k] ?? 0) + n; return out; };
    logger.info('piano.learn.touch-summary', { ...contextRef.current, take: endedTake, outcome: takeDoneRef.current ? 'done' : outcome,
      total, bySource: merge('bySource'), byZone: merge('byZone'), duringTake, afterTake });
  };
  useEffect(() => {
    if (prevTakeRef.current !== take) summariseTouches('abandoned', prevTakeRef.current);
    prevTakeRef.current = take;
    duringTallyRef.current.reset(); afterTallyRef.current.reset(); takeDoneRef.current = false; summarisedTakeRef.current = null;
  }, [take]); // eslint-disable-line react-hooks/exhaustive-deps -- fires on a new take only
  const summariseRef = useRef(null);
  summariseRef.current = summariseTouches;
  useEffect(() => () => summariseRef.current?.('abandoned', prevTakeRef.current), []);
  const abandonTake = (reason) => {
    logger.info('piano.learn.take-abandoned', { ...controlContext, reason, creditOutcome: 'none' });
    summariseTouches('abandoned', take);
  };
  const restartTake = (reason) => { abandonTake(reason); if (reason === 'restart') logControl('restart'); setPaused(false); setListening(null); setTake((value) => value + 1); };
  const chooseTempo = (percent) => {
    logger.info('piano.learn.tempo.choose', { ...controlContext, from: tempoPercent, to: percent, step: rung.id, stepPercent: track?.stepPercent ?? null });
    track.onChange(percent);
  };
  // From a finished take, Listen starts from a fresh run (the result's slot becomes the progress bar).
  // On a free step it is also offered DURING a take and while paused (2026-11-30): the first key a child
  // touches starts a free take, which used to hide Listen behind Pause, Start over, Listen. From there it
  // leaves the take uncredited (`take-abandoned` `reason: listen`), as Start over does, and plays.
  // Whether the demonstration playing now is the coach's (LISTEN FIRST): only that one stops for a key.
  const autoPlayingRef = useRef(false);
  const listen = (during = null, { auto = false } = {}) => {
    autoPlayingRef.current = auto;
    logger.info('piano.learn.control', { ...controlContext, action: 'listen', ...(during ? { during } : {}), ...(auto ? { auto: true } : {}) });
    if (during) { abandonTake('listen'); setPaused(false); setTake((value) => value + 1); }
    else if (runPhase === 'done') setTake((value) => value + 1);
    setListening('playing');
    if (auto) onListen?.({ auto: true }); else onListen?.();
  };
  const listenMidTake = rung.mode === 'free' && Boolean(onListen);
  const listenButton = (during = null) => <button type="button" className="piano-learn-lab__action" onClick={() => listen(during)}><Icon name="listen" /><span>Listen</span></button>;
  const stopListening = (reason) => { autoPlayingRef.current = false; logger.info('piano.learn.listen.stop', { ...controlContext, reason }); setListening(null); };
  // A key played while the COACH plays the bars (LISTEN FIRST) stops them and is the take's first note: the child is ready
  // (`reason: 'key'`; the run calls `demonstration.onKey` once, a chord included, and grades or counts in from that key with
  // no listen-settle wait). A Listen the child chose keeps playing under their keys (children play along with it).
  const keyEndsListen = Boolean(listening) && autoPlayingRef.current;
  const changePractice = () => { abandonTake('change-practice'); logControl('change-practice'); onChangePractice?.({ parts: [...(rung.effectiveParts ?? [])], mode: rung.mode, tempoStage: stage.id, tempoPercent }); };
  const closeLab = () => { abandonTake('back'); onClose(); };
  const togglePaused = () => setPaused((value) => { logControl(value ? 'resume' : 'pause'); return !value; });
  const failTake = (result) => {
    if (coachingTask) { reportOutcome(result, { placementShare, tempoPercent }); return; }
    const outcome = recordResult(result);
    logger.info('piano.learn.terminal', { ...controlContext, status: 'failed', placementShare,
      creditOutcome: takeCreditEligible ? (outcome ? 'recorded' : 'not-recorded') : 'ineligible',
      right: result?.diagnostics?.matched_notes ?? null, wrong: result?.diagnostics?.wrong_notes ?? null,
      missed: result?.diagnostics?.missed_notes ?? null, early: result?.diagnostics?.early_notes ?? null,
      late: result?.diagnostics?.late_notes ?? null,
      // A whole-beat shifted entry ExerciseRun tested for: ±k, 0 none, null untested.
      entryShiftBeats: entryShiftBeats(result) });
    if (launchSource !== 'recommended') onFinished?.(result);
  };

  // Keyboard only (the office screen): Listen is a menu choice, there only when this piano can sound notes.
  const keyOnly = useKeyboardOnly();
  // The office menu (the board's lowest + highest keys, held) pauses a take under way: no credit, no
  // failure, the run's own Pause. It pauses from the moment the hold starts counting, so the two seconds
  // of the hold are not graded; a hold let go early, or the menu closed, resumes the same take. Between
  // takes it pauses nothing.
  const menuHold = Boolean(keyOnly?.menuOpen || keyOnly?.menuHolding);
  const menuPausedRef = useRef(false);
  const abandonRef = useRef(null);
  abandonRef.current = () => abandonTake('office-menu');
  useEffect(() => {
    if (menuHold && takeUnderWay && !paused) {
      menuPausedRef.current = true;
      logger.info('piano.learn.control', { ...controlContext, action: 'pause', by: 'office-menu' });
      setPaused(true);
    } else if (!menuHold && menuPausedRef.current) {
      menuPausedRef.current = false;
      logger.info('piano.learn.control', { ...controlContext, action: 'resume', by: 'office-menu' });
      setPaused(false);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps -- acts on the hold and the menu only
  }, [menuHold]);
  // Left from the menu (Pieces, Previous, Next, Come back later) with the take still paused: say so.
  useEffect(() => () => { if (menuPausedRef.current) abandonRef.current?.(); }, []);
  const listenKey = keyOnly?.canListen && onListen && !takeUnderWay && runPhase !== 'paused'
    ? (listening ? { label: 'Stop', onSelect: () => stopListening('stop') } : ['ready', 'done'].includes(runPhase) ? { label: 'Listen', onSelect: () => listen() } : null)
    : null;
  useKeyStrip('lab', { listen: listenKey }, { active: !takeUnderWay && runPhase !== 'paused' });
  // LISTEN FIRST (2026-12-02): a coach that wants the bars heard first (`autoListen`, once a step a sitting) plays them
  // with no touch, once, while the lab is still `ready` for its first take: never mid-take, never after a take of this lab,
  // and not under a rep card or a ceremony (it waits for them to go). Its end hands the drill back `ready`.
  const autoListenSpentRef = useRef(false);
  useEffect(() => {
    if (autoListenSpentRef.current) return;
    // A take begun, or the child's own Listen: the moment has passed.
    if (runPhase !== 'ready' || take !== 0 || listening) { autoListenSpentRef.current = true; return; }
    // The office screen plays the bars only when its piano can sound notes (as its Listen menu choice).
    if (!autoListen || !onListen || (keyOnly && !keyOnly.canListen) || card || ceremony || repCard) return;
    autoListenSpentRef.current = true;
    listen(null, { auto: true });
  }, [autoListen, runPhase, take, listening, card, ceremony, repCard]); // eslint-disable-line react-hooks/exhaustive-deps -- fires once, when ready

  // TWO RAILS (2026-11-24): a status line on top and a coach rail at the bottom; the score has the rest.
  // The run draws its count and its way on into the status line's prompt slot, and its step pills, live
  // count and docked result into the rail's middle zone (ExerciseRun `slots`).
  const [promptEl, setPromptEl] = useState(null);
  const [railEl, setRailEl] = useState(null);
  const runSlots = useMemo(() => ({ prompt: promptEl, rail: railEl }), [promptEl, railEl]);
  // The tablet: the drill takes the kiosk's full screen while it is open, so the app's top bar steps aside
  // and the status line is the only bar. Its toggle is not drawn (the drill hosts none): Back leaves. A
  // coached drill is claimed by its coach for the whole passage (LearnCoach), so a lab remounted for the
  // next take, or the coach's loading moment, never lets the app bar back in between.
  useLearnDrillFullscreen(!coachingTask && !keyOnly);
  const phaseShown = listening ? 'listening' : runPhase;
  const bars = coachingTask ? passageName : segment.barLabel;
  // THE READY HINT is said once a step (LearnCoach `readyHint`), so it is reported said only once the child could read it:
  // up for READY_HINT_SEEN_MS. A key that ends the coach's Listen starts the take before the ready prompt is ever up, and a
  // hint that never showed is offered again on the step's next ready (final review, 2026-12-02).
  const hintUp = Boolean(readyHint) && runPhase === 'ready' && !listening;
  const onReadyHintShownRef = useRef(onReadyHintShown); onReadyHintShownRef.current = onReadyHintShown;
  const hintReported = useRef(false);
  useEffect(() => {
    if (!hintUp || hintReported.current) return undefined;
    const timer = setTimeout(() => { hintReported.current = true; onReadyHintShownRef.current?.(); }, READY_HINT_SEEN_MS);
    return () => clearTimeout(timer);
  }, [hintUp]);
  const pieceTitle = score?.title ? String(score.title) : (score?.id ? titleFromScoreId(score.id) : null);

  // EVERY TOUCH IN A DRILL IS LOGGED (owner, 2026-11-29: "once they're in learning mode it should be spoon-fed,
  // or they choose through the keyboard"). A child reaching up from the piano is the thing to design away, and
  // the result card's buttons logged nothing of their own, so an audit could only infer them. One capture-phase
  // listener names what was touched (`label`), where (`zone`) and what the drill was showing (`phase`), so the
  // log store can list every junction that sends a child to the glass.
  useEffect(() => { if (runPhase === 'done') takeDoneRef.current = true; }, [runPhase]);
  const logTouch = (event) => {
    const target = event.target instanceof Element ? event.target : null;
    const control = target?.closest('button, [role="button"], a, input, [aria-label]');
    const label = (control?.getAttribute('aria-label') || control?.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 60) || null;
    const zone = target?.closest('.piano-exercise-run__result, .piano-exercise-run__result-actions') ? 'result'
      : target?.closest('.piano-learn-lab__prompt') ? 'prompt'
        : target?.closest('.piano-learn-lab__toolbar') ? 'status-line'
          : target?.closest('.piano-learn-lab__rail') ? 'rail'
            : target?.closest('.piano-exercise-run__keys') ? 'keyboard'
              : target?.closest('.piano-exercise-run__score, .piano-exercise-run__stage') ? 'score'
                : target?.closest('.piano-learn-lab__settings') ? 'settings' : 'other';
    const detail = touchDetail(event, { lastNoteAt: lastNoteAtRef.current, now: performance.now() });
    (takeDoneRef.current ? afterTallyRef : duringTallyRef).current.add({ source: detail.source, zone });
    logger.info('piano.learn.touch', { ...controlContext, ...detail, label, zone, control: control ? control.tagName.toLowerCase() : null,
      pointer: event.pointerType || null, phase: phaseShown, resultShown: Boolean(resultLabel) || runPhase === 'done',
      skill: coachingTask?.skill ?? null, depth: coachingTask?.depth ?? null, reason: coachingTask?.reason ?? null });
  };

  return <section className={`piano-learn-lab${coachingTask ? ' piano-learn-lab--coach' : ''}`} role="dialog" aria-modal="true" aria-label={`${passageName} · ${rung.label}`}
    data-input={keyOnly ? 'keyboard-only' : undefined} onPointerDownCapture={logTouch}>
    <header className="piano-learn-lab__toolbar" data-phase={phaseShown}>
      {/* THE STATUS LINE, left to right (owner, 2026-12-02): the piece first (its poster, then title · bars),
          what to do, the prompt slot (how to start; the count; nothing during a take; the way on after one),
          on the tablet the speed, the click volume and Back, and the player's avatar and name at the far right
          (also on the office screen, which has no actions). Every region keeps its width in every state. */}
      <span className="piano-learn-lab__poster"><PosterArt key={score?.splashImage ?? ''} src={score?.splashImage ?? null} title={pieceTitle} compact /></span>
      <div className="piano-learn-lab__heading">
        {/* Which piece: the status line once said only the step and the bars (owner, 2026-11-28: "what is this piece?"). */}
        {pieceTitle && <span className="piano-learn-lab__piece"><span className="piano-learn-lab__piece-name">{pieceTitle}</span></span>}
        {bars && <span className="piano-learn-lab__bars">{bars}</span>}
        <strong className="piano-learn-lab__step">{rung.label}</strong>
      </div>
      <div className="piano-learn-lab__prompt" data-phase={phaseShown}>
        {/* A save problem is said here, in the slot's own room, never by squeezing the heading. */}
        {notice}
        <div className="piano-learn-lab__cue" aria-live="polite">
          {runPhase === 'ready' && !listening && <><strong>{timedMode ? 'Press a key to start' : 'Play the first note to begin'}</strong>{timedMode && <span>or a pedal</span>}
            {/* The coach's one way back a level, said once on a certified unit's first ready (LearnCoach `readyHint`). */}
            {readyHint && <span className="piano-learn-lab__hint">{readyHint}</span>}</>}
          {runPhase === 'paused' && !listening && keyOnly && <strong>Paused</strong>}
        </div>
        <div className="piano-learn-lab__slot" ref={setPromptEl} />
        {/* One button per thing that can be done NOW: before a take, Listen; during one, Pause (and on a free
            step Listen); paused, Resume and Start over (and on a free step Listen); listening, Pause or Play and
            Stop. Listen wears the headphones, never the ▶ of Play and Resume. Keyboard only: none (the host's menu). */}
        {!keyOnly && <div className="piano-learn-lab__run-controls" role="group" aria-label="Practice controls" data-phase={phaseShown}>
          {listening ? <>
            <button type="button" className="piano-learn-lab__action" onClick={() => { logControl(listening === 'playing' ? 'listen-pause' : 'listen-play'); setListening(listening === 'playing' ? 'paused' : 'playing'); }}>
              <Icon name={listening === 'playing' ? 'pause' : 'play'} /><span>{listening === 'playing' ? 'Pause' : 'Play'}</span></button>
            <button type="button" className="piano-learn-lab__action" onClick={() => stopListening('stop')}><Icon name="stop" /><span>Stop</span></button>
          </> : runPhase === 'paused' ? <>
            <button type="button" className="piano-learn-lab__action" onClick={togglePaused}><Icon name="play" /><span>Resume</span></button>
            <button type="button" className="piano-learn-lab__action" onClick={() => restartTake('restart')}><Icon name="restart" /><span>Start over</span></button>
            {listenMidTake && listenButton('paused')}
          </> : takeUnderWay ? <>
            <button type="button" className="piano-learn-lab__action" onClick={togglePaused}><Icon name="pause" /><span>Pause</span></button>
            {listenMidTake && listenButton('take')}
          </> : runPhase === 'ready' ? <>
              {onListen && listenButton()}
              {onChangePractice && <button type="button" className="piano-learn-lab__action" onClick={changePractice}><span>Change practice</span></button>}
              {extraControls}
            </> : runPhase === 'done' && !resultActions ? <>
              {onListen && listenButton()}
              {onChangePractice && <button type="button" className="piano-learn-lab__action" onClick={changePractice}><span>Change practice</span></button>}
              {extraControls}
            </> : runPhase === 'done' ? <>
              {/* Beside the result's own actions: Listen as its mark alone, so the way on keeps the room. */}
              {onListen && <button type="button" className="piano-learn-lab__action" aria-label="Listen" onClick={() => listen()}><Icon name="listen" /></button>}
            </> : null}
        </div>}
      </div>
      {/* The settings slot exists only on a timed step (the speed and the click are a beat's): there it keeps its
          width through the step, its buttons removed during a take; on a free step it is not drawn at all, so an
          empty reserved region never costs the piece its name (2026-12-02). */}
      {!keyOnly && timedMode && <div className="piano-learn-lab__settings">
        {track && !(takeUnderWay || listening) && <LearnTempoTrack stops={track.stops} ladder={track.ladder} earned={track.earned} value={tempoPercent} stepPercent={track.stepPercent}
          scoreBpm={scoreBpm > 0 ? scoreBpm : null} onChange={chooseTempo} onOpenChange={setSheetOpen} />}
        {timedMode && !(takeUnderWay || listening) && <LearnClickVolume level={clickLevel} onChange={selectClickLevel} onOpenChange={setSheetOpen} />}
      </div>}
      {!keyOnly && <button className="piano-learn-lab__back" type="button" onClick={closeLab} aria-label={coachingTask ? 'Back to score' : `Back to ${segment.label}`}>
        <Icon name="back" />
      </button>}
      {player && <span className="piano-learn-lab__player">
        <span className="piano-learn-lab__avatar"><ProfileAvatar id={player.id} name={player.name ?? player.id} size={96} /></span>
        <span className="piano-learn-lab__player-name">{player.name ?? player.id}</span>
      </span>}
    </header>
    <ExerciseRun rhythmOnly={rhythm} {...(maxCueRestarts != null ? { maxCueRestarts } : {})}
      key={`${segment.id}:${rung.id}:${take}:${tempoPercent}`} instance={null} score={runScore} intent="practice"
      practiceMode={rung.mode} practiceRequirement={requirement} programId={projection.id}
      leadInLoop={rung.mode === 'cued' && coachingTask?.leadIn === true && !rhythm} armSettleMs={LEARN_ARM_SETTLE_MS}
      clickGain={clickLevel.gain}
      stepId={drill ? drill.stepId : projection.steps[stepIndex]?.id} drillProjection={projection}
      hideHeading scoreLayoutPolicy="whole-passage"
      framing={`${passageName} · ${rung.label}`}
      hideNotation={fromMemory}
      fingerings={rhythm || fromMemory ? null : score?.fingerings ?? null}
      ask={fromMemory ? 'Play the passage from memory, with the beat.' : rhythm ? 'Tap the rhythm on any key.' : rung.mode === 'free' ? 'Play the passage accurately.' : 'Play the passage with the beat.'}
      traceContext={{ runId: runIdRef.current, take, tempoPercent, tempoStage: stage.id, clickLevel: clickLevel.id, tempoSource: tempo.tempoSource ?? 'inferred', launchSource }} surface="learn-lab"
      exitHint={keyOnly ? 'Hold the lowest and highest keys for the menu.' : undefined}
      paused={paused} resumeDelayMs={effectiveBpm ? Math.round(120000 / effectiveBpm) : 1000} controlKey={take}
      startOnReady={startOnReady}
      persistInterrupted={false} persistAssessment={!coachingTask}
      scoreCursorPolicy="always" keyboardHintPolicy={fromMemory ? 'never' : keyboardHintPolicyFor(assist, { rhythm, check: coachingTask?.assist === 'none', regression: assist?.regression ?? null })}
      fullKeyboardHints={!fromMemory && assist?.keyboardHints === 'always'} wrongNoteGhosts={!fromMemory && wrongNoteGhostsFor(assist, { mode: rung.mode, rhythm, check: coachingTask?.assist === 'none' })}
      incompleteAfterMs={coachingTask?.assist === 'none' && coachingTask.stallSeconds ? coachingTask.stallSeconds * 1000 : null}
      failurePresentation="local" resultPresentation="docked" resultLabel={resultLabel} resultActions={resultActions} resultContinueLabel={resultContinueLabel} onResultContinue={onResultContinue} onPickStep={onPickStep} onStarted={takeStarted} onExit={onClose} onPassed={settle} onHoldEnd={coachingTask ? onHoldEnd ?? undefined : undefined} holdCaption={holdCaption}
      onFailed={failTake} onPhase={setRunPhase} slots={runSlots} keyboard={Boolean(keyOnly) || (!rhythm && assist?.keyboardHints !== 'never')}
      demonstration={listening ? { playing: listening === 'playing', onDone: () => stopListening('end'), ...(keyEndsListen ? { onKey: () => stopListening('key') } : {}) } : null}
      onUnavailable={(reason, detail) => onUnavailable?.(detail || reason)}
    />
    {/* THE COACH RAIL: the passages (the current one ringed) | this passage's steps, or the docked result |
        the level ladder and its word. Three zones of fixed width, one height, in every state. */}
    <footer className="piano-learn-lab__rail">
      <div className="piano-learn-lab__rail-start">{railStart}</div>
      <div className="piano-learn-lab__rail-middle" ref={setRailEl} />
      <div className="piano-learn-lab__rail-end">{railEnd}</div>
    </footer>
    {repCard && !success && <RepInterstitial {...repCard} onDone={() => setRepCard(null)} />}
    {card && <RepInterstitial key={card.id} {...card} onDone={onCardDone} />}
    {ceremony}
    {success && <div className="piano-learn-lab__success" role="status"><strong>{success}</strong><span>Returning to the score…</span></div>}
  </section>;
}
