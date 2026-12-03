import { useMemo, useState, useRef, useEffect, useLayoutEffect, useCallback } from 'react';
import { useSearchParams } from 'react-router-dom';
import sha256 from 'crypto-js/sha256.js';
import { parseMusicXml } from "../../../../../../../__capabilities/music-notation/browser/parseMusicXml.js";
import { MusicXmlRenderer } from "../../../../../../../__capabilities/music-notation/browser/renderers/MusicXmlRenderer.jsx";
import LiveKeyboard from '../../LiveKeyboard.jsx';
import { usePianoKioskConfig } from '../../PianoConfig.jsx';
import { usePianoPreferences } from '../../usePianoPreferences.js';
import { usePianoMidi } from '../../PianoMidiContext.jsx';
import { usePianoPlayback } from '../../usePianoPlayback.js';
import { usePianoBreadcrumb } from '../../PianoBreadcrumbContext.jsx';
import useReloadGuard from '../../useReloadGuard.js';
import { buildTempoMap, buildStepTimeline, scaleTimeline } from "../../../../../../../__capabilities/music-notation/browser/scoreTimeline.js";
import { useScoreTransport } from '../../score/useScoreTransport.js';
import { partsOf, buildPlayTimeline } from './playParts.js';
import { staffLabels, defaultActiveParts, expectedMidisAtStep } from './activeParts.js';
import { rangeSteps, clampStepToRange, sectionToRange, homeStep } from './focusRange.js';
import useLearnAssessmentProjection from './useLearnAssessmentProjection.js';
import useMetronomeClick from './useMetronomeClick.js';
import { resolveClickLead, logClickAnchored } from './clickLead.js';
import { audioContext } from './click.js';
import useCountIn, { epochOfPerf } from './useCountIn.js';
import { countInPlan, polishCountIn } from './countIn.js';
import useScoreTelemetry from './useScoreTelemetry.js';
import useScoreEvaluator from './useScoreEvaluator.js';
import usePracticeRecord, { compatibleLearnPassages } from './usePracticeRecord.js';
import { bucketOf } from './practiceKey.js';
import { pickLearnRange } from './learnRange.js';
import { resolveSheetMusicConfig } from './sheetMusicConfig.js';
import { partIdForStaff } from '../../../performance/partIdentity.js';
import { projectLearnPassage } from './learnRoadmap.js';
import { CustomLearnSession } from './LearnRoadmap.jsx';
import LearnLab from './LearnLab.jsx';
import LearnCoach from './LearnCoach.jsx';
import { useKeyboardOnly } from './office/KeyboardOnlyContext.js';
import useLearnCoach from './useLearnCoach.js';
import { usePianoUser } from '../../PianoUserContext.jsx';
import { createCoachPlan } from '../../../../../../../shared/music/learnCoach.mjs';
import LearnPassageLayer from './LearnPassageLayer.jsx';
import { segmentNavigationState } from './LearnSegmentRail.jsx';
import PassagePath from './PassagePath.jsx';
import PassageBoard from './PassageBoard.jsx';
import ScorePager from './ScorePager.jsx';
import useSystemPaging, { useScoreViewport } from './useSystemPaging.js';
import { SIZE_STEPS } from './ViewSheet.jsx';
import { railModel, letterOf } from './passageRail.js';
import usePieceGemOffer from './usePieceGemOffer.js';
import LearnLaunchpad from './LearnLaunchpad.jsx';
import { buildRungLaunch, creditEligibleRung, learnLaunchpadProjection } from './learnLaunch.js';
import ScorePassage from '../Exercises/ScorePassage.jsx';
import { learnUserLayer, resolveLearnPlan } from './resolveLearnPlan.js';
import { buildEngravedMeasureRects, measureAtPosition, passageNumberPlacements, passageNumberHeadroom, PASSAGE_NUMBER_HALO } from './focusRangeGeometry.js';
import { completeBarSelection, moveBarEdge, validBarRange } from './learnBarSelection.js';
import {
  compileScoreExpectation,
  createAssessmentAttempt,
  createAssessmentRuntime,
} from '../../../performance/assessmentSession.js';
import { buildPianoAttemptEvidence, pianoAssessmentTelemetry, pianoPersistenceOutcome } from '../../../performance/attemptEvidence.js';
import { tierOf, runScore, displayScore } from './polishTiers.js';
import { loadScoreSettings, saveScoreSettings } from './scoreSettings.js';
import { isRisingEdge } from './pedalEdge.js';
import { midiToRecord } from './midiTap.js';
import { record, intern, KIND, startRecorder, stopRecorder } from '../../../../../../../frontend/src/lib/logging/inputRecorder.js';
import { coalesce } from '../../../../../../../frontend/src/lib/logging/gestureCoalescer.js';
import { inputTelemetryEnabled, makeInputSender } from '../../../../../../../frontend/src/lib/logging/inputTelemetryGate.js';
import { keyLabel } from './keyLabel.js';
import ScoreTransportBar from './ScoreTransportBar.jsx';
import ModeSheet from './ModeSheet.jsx';
import { MODES } from './practiceModes.js';
import NoteHighlightLayer from './NoteHighlightLayer.jsx';
import MeasureGradeLayer from './MeasureGradeLayer.jsx';
import StaffDimLayer from './StaffDimLayer.jsx';
import RunSummary from './RunSummary.jsx';
import CountInOverlay from './CountInOverlay.jsx';
import LearnComplete from './LearnComplete.jsx';
import FocusRangeLayer from './FocusRangeLayer.jsx';
import RangeHandleLayer from './RangeHandleLayer.jsx';
import LearnInkLayer from './LearnInkLayer.jsx';
import FingeringLayer from './FingeringLayer.jsx';
import LiveInputLayer from './LiveInputLayer.jsx';
import { soundingFifths } from "../../../../../../../__capabilities/music-notation/browser/model/spellMidi.js";
import SelectBanner from './SelectBanner.jsx';
import StuckPrompt from './StuckPrompt.jsx';
import { nearestEvent } from './nearestEvent.js';
import { measureAtPoint } from './measureAtPoint.js';
import { titleFromScoreId } from './scoreTitle.js';
import { resolveLearnerAssist } from './learnerAssist.js';
import { findWorstAssessmentSpan, tallyAssessmentGrades } from './assessmentProjections.js';

/**
 * A tie's held heads, in the shape the score compiler reads: each is folded into the note that
 * struck it (held to the tie's end, `tied`), so striking it again is never charged as wrong.
 */
const tieHeads = (ties) => (ties || []).map((tie) => ({
  midi: tie.midi, staff: tie.staff, tie: tie.tie, onsetQuarter: tie.onsetQuarter ?? 0,
  durationQuarters: tie.durationQuarters ?? 0, measureIndex: tie.measure,
}));

// One source of truth for the transport's tick rate: the telemetry's stall rule
// is expressed as a MULTIPLE of it, so the two can never drift apart (audit H1).
const TRANSPORT_TICK_MS = 100;

// How long an armed loop endpoint survives with no progress before it expires
// (audit H4b): an arm gates the seek branch of onScoreClick, so a forgotten one
// silently disables tap-to-seek.
const SELECT_IDLE_MS = 15000;
/** How long a one-tap Listen request may wait for Listen mode, the engraving and a stopped transport. */
const LISTEN_PLAY_WAIT_MS = 3000;

// How long Learn's cursor may sit on one both-hands step before the hands split is
// offered on the score (audit H3).
const STUCK_PROMPT_MS = 5000;

// How long a wrong-note wet-ink mark lives (wave-3 D): long enough to be READ
// against the note that was expected. The hit flash and the machine rows'
// neutral trace are retired (Task 4, live input viz) — the held-note live layer
// draws both cases now, for as long as the key stays down, not on a timer.
const INK_TTL = { wrong: 900 };

function legacyLearnProgress(passage, ladder, measures, history) {
  const rungs = {};
  for (const rung of ladder) {
    if (!rung.legacySeed) continue;
    const bucket = rung.legacySeed;
    const learned = measures
      .slice(passage.inMeasure, passage.outMeasure + 1)
      .every((measure) => (history?.[String(measure.index)]?.[bucket]?.passes ?? 0) >= 2);
    if (learned) rungs[rung.id] = { attempts: 0, passCount: rung.sets * rung.reps };
  }
  return { rungs };
}

// How long a landed note wears the match colour when the cursor advances out from
// under it. Long enough to register as a flash, short enough not to trail behind
// a fast passage and read as the note still being held.
const MATCH_FLASH_MS = 280;

// Class the engraved notehead wears for the moment after you play it correctly.
// Green is a NOW signal about an EVENT — "that was right" — so it is applied at
// the instant the note is judged and removed on a timer, never derived from which
// keys happen to be down. Held state cannot make this claim honestly: the cursor
// advances in the same task as the press, and a key still down when a note
// repeats would be read as correctly playing the next one.
const MATCH_CLASS = 'piano-note-match';

// The cursor band's one colour, in every mode. A cool slate: present enough to
// track at a glance, uncommitted enough that it never reads as a verdict.
const CURSOR_BAND = '#5b6472';

// Consecutive wrongs on ONE step before Learn reveals the keyboard hint (wave-3 D).
// The reveal is STUCK SUPPORT, not punishment: spoiling the keys on the first
// fumble hands the answer over the instant the reading gets hard, which is the
// exact moment reading is being trained. Three says "you are actually stuck".
const REVEAL_WRONG_STREAK = 3;

// Fixed near-black ink for lit noteheads (wave-2 A): every mode's cursor band
// keeps its own accent colour, but the noteheads themselves always light this
// same near-black so the sheet doesn't take on a per-mode tint. Struck (green
// HIT glow) and pending markers are unaffected — they're separate CSS classes.
export const NOTE_INK = '#23262b';

// A stable empty array for the section-mark prop: a fresh `[]` literal is a new
// identity on every render, which would re-render FocusRangeLayer (and defeat any
// future memoisation of it) on every transport tick just to draw no ticks.
const NO_MARKS = [];
const staffPartId = partIdForStaff;
const attemptId = () => `attempt-${globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`}`;

/**
 * ScorePlayer — interactive engraved score. Four modes:
 *  Learn   — full-hand tracking: the cursor advances only once every active-staff
 *            note of the step is struck; wrong notes flash; struck noteheads light.
 *  Polish  — auto-advances at tempo; the current onset's active-staff
 *            noteheads light up (bouncing ball). It does NOT perform through
 *            the piano — it only lights the notes you should be playing.
 *  Listen  — the kiosk performs the ACTIVE hands through the piano; an inactive
 *            hand is simply muted (one hands model — wave-3 A: no play-along
 *            highlighting, no "your part").
 *  Perform — no awareness; config-defined pedals, a tap, a swipe or the pager turn the page.
 *
 * Chrome lives in a pinned bottom {@link ScoreTransportBar}; the top bar shows the
 * breadcrumb (score title). Per-notehead light-up is drawn by {@link NoteHighlightLayer}
 * over the cursor overlay; logs-only timing telemetry flows through
 * {@link useScoreTelemetry}.
 */
export default function ScorePlayer({ score: scoreMeta }) {
  // Present on the office screen only: no touch, so Learn opens on its own and its buttons become keys.
  const keyOnly = useKeyboardOnly();
  const { subscribe, subscribeRaw, releaseNote, sendNoteAt, sendNoteOffAt, sendPanic } = usePianoMidi();
  const { setPlaying: setGlobalPlaying } = usePianoPlayback();
  const { config } = usePianoKioskConfig();
  const kb = config?.keyboard || { startNote: 21, endNote: 108 };
  // Hand preference (wave-3 E): user → household → 'both'. usePianoPreferences
  // no-ops (empty prefs, loaded immediately) for guests — getPref then always
  // falls through to the household default, which is exactly the desired
  // behavior for a walk-up guest session. `loaded` gates the seeding effect
  // below: the prefs GET is a fresh round-trip on every user switch, and OSMD
  // engraving is pure client-side after mount — a fast score can report notes
  // before prefs resolve, so the seed must wait or it latches the household
  // default before the real per-user choice ever arrives (review fix round 1).
  const { getPref, loaded: prefsLoaded } = usePianoPreferences();

  // Destructure the (individually memoized) telemetry callbacks rather than
  // holding the returned object: the object identity is fresh every render, and
  // the renderer's engrave effect depends on `onReady` — a churning identity
  // would re-fire onLayout/onReady endlessly (infinite re-engrave loop).
  const { logger, startSession, logLoad, recordFire, recordSchedule, flushPlayback, recordFollowHit, flushFollow, logMeasureGrade, logRunSummary, logFocus, logTranspose, logMode } = useScoreTelemetry({ id: scoreMeta.id, tickMs: TRANSPORT_TICK_MS });

  const parsed = useMemo(() => { try { return parseMusicXml(scoreMeta.musicXml); } catch { return null; } }, [scoreMeta.musicXml]);
  const tempo = parsed?.tempo || 90;
  const meta = useMemo(() => ({
    title: scoreMeta.title || parsed?.title || titleFromScoreId(scoreMeta.id),
    composer: parsed?.composer || null,
    tempo,
    key: keyLabel(parsed?.key?.fifths ?? 0, parsed?.key?.mode),
    time: parsed ? `${parsed.timeSig.beats}/${parsed.timeSig.beatType}` : null,
    measures: parsed?.parts?.[0]?.measures?.length || 0,
  }), [scoreMeta.id, scoreMeta.title, parsed, tempo]);

  // ── Practice record (wave-3 C) ────────────────────────────────────────────────
  // Content identity, not shape, separates engraving revisions: different XML
  // documents can have the same measure count and byte length.
  const fingerprint = useMemo(
    () => ({
      version: 2,
      measureCount: meta.measures,
      xmlBytes: scoreMeta.musicXml?.length || 0,
      contentSha256: sha256(scoreMeta.musicXml || '').toString(),
    }),
    [meta.measures, scoreMeta.musicXml],
  );
  const {
    record: practice,
    loaded: practiceLoaded,
    polishAwards,
    persistent: practicePersistent,
    recordCycle,
    recordTierBest,
    recordPolishRun,
    recordLearnRep,
    recordAssessmentAttempt,
    saveCustomRange,
  } = usePracticeRecord({ scoreId: scoreMeta.id, fingerprint });

  // Resolved sheetmusic config (defaults filled). Hoisted above the mode state so
  // the initial mode can come from `defaultMode` — the ladder starts at Listen.
  const smCfg = useMemo(() => resolveSheetMusicConfig(config?.sheetmusic), [config]);
  // How early an anchored click plays to land on the grading clock (Learn's
  // ExerciseRun resolves the same): Polish's count-in and metronome use it too.
  const clickLead = useMemo(() => resolveClickLead(config, audioContext()), [config]);
  // The Polish metronome's grid: `anchorMs` = epoch ms (Date.now() clock) of the
  // transport's position 0, `notBeforeMs` = no click before the run's first beat
  // (the count-in sounds its own). Set when a count-in is planned, so the click
  // is already scheduled for the first graded beat; re-derived from the transport
  // after a seek or a rebuild-resume moves its anchor.
  const [polishClick, setPolishClick] = useState(null);
  const resyncPolishClick = useCallback(() => {
    const anchorPerf = transportRef.current?.getAnchorPerfMs?.();
    if (Number.isFinite(anchorPerf)) setPolishClick({ anchorMs: epochOfPerf(anchorPerf), notBeforeMs: null });
  }, []);
  const [searchParams, setSearchParams] = useSearchParams();
  const VALID_MODES = ['listen', 'learn', 'polish', 'perform'];
  // Per-score practice settings restored device-locally (mode/tempo/hands), so a
  // walk-up user finds the piece the way they left it (Task 2.5). The practice
  // LOOP is excluded on purpose — see scoreSettings.js (audit M1).
  const restored = useMemo(() => loadScoreSettings(scoreMeta.id), [scoreMeta.id]);

  const [layout, setLayout] = useState({ events: [], notes: [], steps: [], measures: [], tempoEntries: [], width: 0, height: 0, flow: null, scale: null, transpose: null });
  const [step, setStep] = useState(0);
  // Remote-play hint (?play=listen|learn|polish|perform), set by a bus-dispatched
  // `piano.launch` (openPianoContent). Read ONCE at mount: a later in-app
  // navigation must not re-trigger it. Overrides the restored per-score mode —
  // the dispatcher asked for a performance, not for where practice left off.
  const autoplayMode = useMemo(() => {
    try {
      const p = new URLSearchParams(window.location.search).get('play');
      return VALID_MODES.includes(p) ? p : null;
    } catch { return null; }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [mode, setMode] = useState(() => {
    // The office screen runs Learn only: the other modes are touch surfaces.
    if (keyOnly) return 'learn';
    if (autoplayMode) return autoplayMode;
    // `?mode=` opens a mode without starting it (the home strip's Polish link).
    const asked = searchParams.get('mode');
    if (asked && VALID_MODES.includes(asked)) return asked;
    // A link to one passage is a link into Learn.
    if (searchParams.get('learnPassage') && VALID_MODES.includes('learn')) return 'learn';
    // With the roadmap on, a score opens on its passages: the rail is the game,
    // and a child who lands in Listen never sees it. Naming `sheetmusic.defaultMode`
    // in the household config keeps the old order (where it was left, then that mode).
    if (config?.sheetmusic?.learn?.roadmap !== false && !VALID_MODES.includes(config?.sheetmusic?.defaultMode)) return 'learn';
    const m = restored.mode;
    return VALID_MODES.includes(m) ? m : (VALID_MODES.includes(smCfg.defaultMode) ? smCfg.defaultMode : 'learn');
  });
  // The mode picker now lives in the header (wave-2 B): the title crumb stays
  // put, and a second crumb — the current mode's icon + label — opens ModeSheet.
  const [modeSheetOpen, setModeSheetOpen] = useState(false);
  const openModeSheet = useCallback(() => setModeSheetOpen(true), []);
  const modeMeta = MODES.find((m) => m.id === mode) || MODES[0];
  usePianoBreadcrumb(useMemo(() => [
    { label: meta.title, image: scoreMeta.splashImage || null },
    { label: modeMeta.label, icon: modeMeta.icon, onClick: openModeSheet },
  ], [meta.title, scoreMeta.splashImage, modeMeta, openModeSheet]));
  // Listen/Learn/Polish practice range (measure INDICES) | null = whole piece.
  // Practice loops are per-session by design — never restored (audit M1).
  const [focus, setFocus] = useState(null);
  const [selectionPhase, setSelectionPhase] = useState(null);
  const [selectionAnchor, setSelectionAnchor] = useState(null);
  const [armedSelectionEdge, setArmedSelectionEdge] = useState(null);
  const [customRunOpen, setCustomRunOpen] = useState(false);
  const [, setCustomResult] = useState(null);
  // Is the loop ON (wave-2: loop is a direct toggle, separate from whether a
  // range exists — audit L2 follow-up)? A defined range keeps showing its tint
  // and its handles even when looping is off (both layers read `focus`, not the
  // gated `range` below); only the wrap/clamp/home-step machinery cares.
  // Defaults FALSE (wave-3 B): a fresh session has no range at all, and the
  // endpoint flow starts loop-off — an endpoint tap plants a range without
  // committing the user to looping it (§F). The Learn landing and Drill-worst
  // set it explicitly, because those hand over a range that IS the exercise.
  // Never restored: it rides the same per-session discipline as `focus` (M1).
  const [loopOn, setLoopOn] = useState(false);
  const loopOnRef = useRef(loopOn); loopOnRef.current = loopOn;
  // Which loop endpoint is armed for the next tap on the score (wave-3 F):
  //   null | 'in' | 'out'. One tap sets one endpoint — there is no half-marked
  //   intermediate state (the retired two-tap flow's `selecting` stage machine).
  const [arming, setArming] = useState(null);
  const [armRejects, setArmRejects] = useState(0);
  // Which endpoint handle is being DRAGGED right now (wave-3 F): null | 'in' |
  // 'out'. Only chrome depends on it — the section ticks a drag would snap to —
  // so it is deliberately not a ref: the ticks have to appear as the drag starts.
  const [draggingEdge, setDraggingEdge] = useState(null);
  const [clickOn, setClickOn] = useState(() => restored.clickOn !== false); // Polish metronome — on unless turned off
  const clickOnRef = useRef(clickOn); clickOnRef.current = clickOn;
  // Learn free-running metronome — explicit opt-in per session, NEVER persisted:
  // a walk-up user must not inherit a ticking room (audit M2).
  const [learnClick, setLearnClick] = useState(false);
  // Listen free-running metronome — session-local, mirrors learnClick: explicit
  // opt-in per session, NEVER persisted (wave-3 G, audit M2 discipline).
  const [listenClick, setListenClick] = useState(false);
  // The score is always engraved down the page and shown as pages of whole
  // systems. The one-line "Across" layout is retired: it could only be read by
  // scrolling, and it cut bars at both edges of the screen.
  const flow = 'wrapped';
  const [viewScale, setScale] = useState(1);
  const [manualSize, setManualSize] = useState(false);
  const [shortScoreFit, setShortScoreFit] = useState(null);
  const [transpose, setTranspose] = useState(0); // Listen key transpose (semitones)
  // The keyboard-only office screen always opens the coached path.
  const roadmapLearn = mode === 'learn' && (Boolean(keyOnly) || config?.sheetmusic?.learn?.roadmap !== false);
  const autoSize = roadmapLearn && !keyOnly && !manualSize && viewScale === 1;
  const fitForScore = autoSize && shortScoreFit && shortScoreFit.musicXml === scoreMeta.musicXml && shortScoreFit.transpose === transpose
    ? shortScoreFit : null;
  const scale = fitForScore?.scale ?? viewScale;
  const [tempoMult, setTempoMult] = useState(() => { // Listen/Polish tempo: 1 = written, 0.5 = half
    const t = Number(restored.tempoMult);
    return Number.isFinite(t) && t >= 0.25 && t <= 2 ? t : 1;
  });
  const [wrong, setWrong] = useState(false);
  const [struck, setStruck] = useState(() => new Set());
  // Keyboard visibility is AUTO per mode (Learn/Polish shown; Perform hidden; Listen
  // shown only when the user plays a part), with a remembered per-mode manual
  // override (audit M2). kbTick just forces a re-render when the override changes.
  const kbOverrideRef = useRef({}); // mode → explicit user choice (true/false)
  const [kbTick, setKbTick] = useState(0);
  const [grades, setGrades] = useState({}); // measure INDEX → grade result (Polish scoring)
  const gradesRef = useRef(grades); gradesRef.current = grades; // latest grades for the run-summary log (onSilentStop closure)
  const [summaryOpen, setSummaryOpen] = useState(false); // Polish run summary panel
  // Immutable snapshot of the run the OPEN summary describes: `{ grades, tier,
  // mixed }`, taken when the panel opens.
  //  · `grades` is the same folded map openRunSummary logged, including grades
  //    produced in the tick that ended the run. Deriving the panel's score from
  //    `grades` state instead would read a render-time snapshot one or two measures
  //    behind, so the headline and the shipped log would disagree (the exact drift
  //    Task 10's fold fixed for the tally).
  //  · `tier`/`mixed` are SNAPSHOT rather than read from their refs at render time,
  //    because starting a new run re-arms both — and the previous run's summary can
  //    still be on screen (Play does not dismiss it). Reading live would silently
  //    re-label a finished run's report as the new run's tier.
  const [summaryRun, setSummaryRun] = useState(null);
  // The server's Polish reward verdict, tagged with the run it judged: the answer
  // arrives after the panel opens, and must never land on a later run's panel.
  const [polishReward, setPolishReward] = useState(null);
  // ── Polish tempo tiers (wave-3 H) ───────────────────────────────────────────
  // The tier is decided by the tempo the run STARTED at and frozen there: a best
  // is only comparable against other runs of the same piece at the same speed.
  const runTierRef = useRef('full');
  // Did the tempo move while a run was active? Then this run belongs to no tier
  // and must not bank a best — live grades keep flowing regardless (the user still
  // gets their feedback; only persistence is withheld).
  const runMixedRef = useRef(false);
  // The tempo the run STARTED at, and whether the metronome sounded for all of
  // it: the Polish reward facts the server judges (gem at 50%, diamond at 90%,
  // metronome on). A start from step 0 arms the metronome fact from the click; a
  // resume can only keep it or clear it (see clickForStart), and a click toggle
  // while a run is in flight or suspended clears it.
  const runTempoRef = useRef(1);
  const runClickRef = useRef(false);
  // A fresh start from the top takes the click as it is; a resume mid-piece keeps
  // the run's fact only if the click is on now too, so turning it on during a pause
  // cannot make a run that began without it count as metronome-on.
  const clickForStart = (startStep) => (startStep === 0 ? clickOnRef.current : runClickRef.current && clickOnRef.current);
  // Is the run in flight still a COMPLETED WHOLE-PIECE run in the making (design
  // §H)? `mixed` only catches a tempo move while the transport is actually running;
  // it does not catch a run that never started at the top, or one whose tempo/hands
  // moved across a gap where `runActive` is false. Those all reach onDone looking
  // exactly like an honest completion — and because a best only ever improves, a
  // single inflated bank is permanent. So eligibility is tracked explicitly:
  //  · ARMED (true) by a start from step 0 — the only genuine whole-piece start.
  //    The assignment is one-way: a start from anywhere else LEAVES it alone rather
  //    than clearing, so resuming a paused run mid-piece at the same tempo/hands
  //    stays eligible (it is still the same whole-piece run — §H).
  //  · CLEARED by every event that makes the run something other than one clean
  //    pass of the whole piece at one tempo on one pair of hands: a tap-seek, a
  //    tempo change while a run is in flight OR suspended (paused mid-run / waiting
  //    on a rebuild), a hands change in Polish, and the end of the run's world (a
  //    mode change, a Restart, a new document).
  // Started-at-0 + reached-the-end (onDone's completion branch) together are what
  // "whole piece" means; nothing in between can jump the cursor forward without
  // going through one of the clears above.
  const runEligibleRef = useRef(false);
  // Is a RUN active? True from the moment playback starts until it is paused,
  // stopped, or finishes. It must go false on every genuine end-of-run, or the
  // evaluator grades measures the cursor merely passes over (the phantom
  // grades e501ff6fd fixed).
  const [runActive, setRunActive] = useState(false);
  // Mirror for handlers that must know whether a run is in flight without taking
  // `runActive` as a dependency (onTempo's void check — wave-3 H).
  const runActiveRef = useRef(runActive); runActiveRef.current = runActive;
  const scrollRef = useRef(null);
  const { width: viewportWidth, height: viewport, contentWidth } = useScoreViewport(scrollRef, layout);
  // The page turner (useSystemPaging, further down) for handlers declared above it.
  const pagingRef = useRef(null);
  const showTopRef = useRef(() => pagingRef.current?.followMeasure(0));
  const maxScaleRef = useRef(Infinity);
  const onScaleStepRef = useRef(null);
  const cursorRef = useRef(null);
  const prevTopRef = useRef(null);
  const wrongTimer = useRef(null);
  const stepRef = useRef(0);
  stepRef.current = step;
  // What CAUSED the next focus change, so score.focus.set is attributable. An
  // armed endpoint tap, a handle drag, the Learn landing and Drill-worst all
  // commit the same event shape; without this the log cannot tell them apart
  // (audit T1). Origins: 'auto' | 'handle-tap' | 'drag' | 'drill' | 'restore'.
  const focusOriginRef = useRef('restore');

  const events = layout.events;
  const steps = layout.steps;
  // Where the cursor stands at each step: the staff, not the ledger notes.
  const cursorStepBoxes = useMemo(() => layout.steps.map((item, index) => ({
    x: layout.events[index]?.x ?? item.x,
    top: layout.events[index]?.top ?? item.top,
    bottom: layout.events[index]?.bottom ?? item.bottom,
  })), [layout.events, layout.steps]);
  // A step's box reaches every notehead it holds, so a passage box or outline
  // drawn from it holds a note on ledger lines far over or under the staff
  // instead of running through it.
  const selectionStepBoxes = useMemo(() => cursorStepBoxes.map((box, index) => {
    const heads = (layout.steps[index]?.notes || []).filter((note) => Number.isFinite(note.top) && Number.isFinite(note.bottom));
    if (!heads.length || !Number.isFinite(box.top) || !Number.isFinite(box.bottom)) return box;
    return { ...box, top: Math.min(box.top, ...heads.map((note) => note.top)), bottom: Math.max(box.bottom, ...heads.map((note) => note.bottom)) };
  }), [cursorStepBoxes, layout.steps]);
  const measureRects = useMemo(() => buildEngravedMeasureRects(
    layout.measures, layout.measureBounds, layout.staffBoxes, layout.steps, selectionStepBoxes,
  ), [layout.measures, layout.measureBounds, layout.staffBoxes, layout.steps, selectionStepBoxes]);
  const current = events[step] || null;
  const onLayout = useCallback((res) => { setLayout({ ...res, musicXml: scoreMeta.musicXml }); }, [scoreMeta.musicXml]);

  // Overlay geometry must match what's on screen: after a zoom/flow/transpose
  // change the sheet repaints immediately but extraction may be deferred
  // (holdExtraction) — until onLayout catches up, cursor/notehead coords belong to
  // the OLD engrave and must not be drawn. A TRANSPOSE counts as much as the other
  // two: it re-engraves in a new KEY, so a resume taken before the new geometry
  // lands performs the old key against the new sheet (audit H2). Null/undefined
  // layout.flow/scale/transpose (pre-first-layout) are treated as fresh. Learn's
  // automatic sizing also requires geometry engraved for the measured width.
  const layoutFresh = (!layout.flow || layout.flow === flow)
    && (layout.scale == null || layout.scale === scale)
    && (layout.transpose == null || layout.transpose === transpose)
    && (!autoSize || !contentWidth || layout.engravingWidth === contentWidth);

  // ── Focus range (practice a section / custom loop) ────────────────────────────
  // Sections come from rehearsal marks (measure NUMBERS); `layout.measures` maps
  // NUMBERS↔INDICES and INDICES↔step spans. A `focus` resolves to a step span
  // [lo, hi]; the Learn assessment projection loops within it and taps/seeks clamp into it.
  // Loop/focus is LEARN-ONLY state (wave-3 §0): Listen is a jukebox and Polish
  // grades whole-piece runs, so neither keeps a range — entering them clears it.
  // The mode check here is belt and braces for that clear.
  const sections = useMemo(() => parsed?.sections || [], [parsed]);
  const range = useMemo(
    () => (focus && loopOn && mode === 'learn' && layout.measures ? rangeSteps(layout.measures, focus) : null),
    [focus, loopOn, mode, layout.measures],
  );
  const rangeRef = useRef(range); rangeRef.current = range; // read latest range inside the transport tick
  const focusRef = useRef(focus); focusRef.current = focus; // read latest focus (measure indices) inside onFollowWrap

  // Learn always means silent wait-for-correct. A focused loop changes the
  // cursor range, never who performs the music; machine demonstration belongs
  // exclusively to Listen.
  const learnGate = mode === 'learn' && !roadmapLearn;
  // The audio plane's one predicate: who actually sends notes to the piano. Every
  // flush/panic guard reads THIS, never a literal mode check (wave-3 §0).
  const sendsAudio = mode === 'listen';
  // Tempo map (mid-piece changes included) drives the Polish transport; the
  // opening tempo also feeds the metadata popover. Falls back to the parsed
  // opening tempo before layout has reported OSMD's tempo entries.
  const tempoMap = useMemo(
    () => buildTempoMap(layout.tempoEntries, parsed?.tempo || 90),
    [layout.tempoEntries, parsed],
  );
  const stepTimeline = useMemo(() => buildStepTimeline(events, tempoMap), [events, tempoMap]);

  // Parts (one per staff). Roles (Listen mode) and active-parts (Learn/Polish
  // on/off) are BOTH keyed to the staff SET (a stable signature), not the parts
  // array identity — otherwise every re-engrave (zoom / flow / resize gives
  // layout.notes a fresh reference) would wipe the user's picks. Persisting
  // staves keep their choice; new staves default (play / on).
  const parts = useMemo(() => partsOf(layout.notes), [layout.notes]);
  const staffSig = parts.map((p) => p.staff).join(',');
  // Grand-staff (2 staves) signal — hoisted above the Learn-cycle callbacks
  // (which read it via bucketOf) so its declaration precedes every use; the
  // Hands control further down reads this same binding.
  const grandStaff = parts.length === 2;
  const partLabels = staffLabels(parts.map((p) => p.staff));
  // Memoized so the memoized transport bar can bail across a step advance (a fresh
  // array each render would defeat React.memo on ScoreViewControls). Keyed to the
  // staff signature + labels, which only change on re-engrave.
  const barParts = useMemo(
    () => parts.map((p, i) => ({ staff: p.staff, label: partLabels[i] })),
    [parts, staffSig], // eslint-disable-line react-hooks/exhaustive-deps
  );

  // Active staves: the single "which hands am I responsible for" model, shared by
  // EVERY mode (wave-3 A — the old Listen-only myStaves claim set is retired).
  // Learn/Polish practice the active staves; Listen performs them through the
  // piano — an inactive staff is simply muted (no play-along highlighting).
  // Restored per score; the effect below preserves any staff present in `prev`
  // (so seeding it restores the choice), and defaults a fresh staff on.
  const [activeParts, setActiveParts] = useState(() => (
    restored.activeParts && typeof restored.activeParts === 'object' ? restored.activeParts : {}
  ));
  useEffect(() => {
    setActiveParts((prev) => {
      const dflt = defaultActiveParts(layout.notes);
      return Object.fromEntries(parts.map((p) => [p.staff, p.staff in prev ? prev[p.staff] : (dflt[p.staff] ?? true)]));
    });
  }, [staffSig]); // eslint-disable-line react-hooks/exhaustive-deps

  // Roles feed Listen's audio timeline (buildPlayTimeline's isAudible checks
  // === 'play'): an active staff plays, an inactive one mutes — the single source
  // for Listen roles (audit J4), now the SAME source Learn/Polish practice from.
  const roles = useMemo(
    () => Object.fromEntries(parts.map((p) => [p.staff, activeParts[p.staff] ? 'play' : 'mute'])),
    [parts, activeParts],
  );

  // Keyboard: auto per mode, with a remembered per-mode manual override (M2). Listen
  // defaults hidden — the kiosk performs, so there is nothing "yours" to play along
  // with — but the View-sheet toggle still overrides. kbTick forces a read of the
  // override ref after a toggle.
  const AUTO_KB = { learn: true, polish: true, perform: false, listen: false };
  const autoKb = AUTO_KB[mode] ?? true;
  const keyboardVisible = kbOverrideRef.current[mode] ?? autoKb;
  void kbTick; // keyboardVisible re-reads the override ref whenever kbTick bumps

  // Listen performs the active staves. Learn and Polish retain silent timelines;
  // an inactive staff is engraved but simply muted — never sent to the piano, and
  // no longer highlighted as "yours" (wave-3 A retires the play-along model).
  // Tempo-scaled by the user's multiplier (faster tempo → shorter durations →
  // factor 1/tempoMult). Polish (and Learn's gate) keep the silent step timeline;
  // Polish is scaled too so its tempo control tracks the same knob.
  const playTimeline = useMemo(
    () => (mode === 'listen'
      ? scaleTimeline(buildPlayTimeline(events, layout.notes, tempoMap, roles), 1 / tempoMult)
      : scaleTimeline(stepTimeline, 1 / tempoMult)),
    [mode, events, layout.notes, tempoMap, roles, stepTimeline, tempoMult],
  );

  const soundingRef = useRef(new Set());
  const silence = useCallback(() => {
    // Nothing the kiosk sent is sounding — don't broadcast a panic that would
    // cut off notes the player is holding on the piano (e.g. switching out of Learn).
    if (!soundingRef.current.size) return;
    soundingRef.current.forEach((n) => { try { releaseNote?.(n); } catch { /* port gone */ } });
    soundingRef.current.clear();
    // BLE one-turn-late bug can swallow a lone terminal note-off — panic (CC123)
    // goes through the flushed path (contract established by the Producer transport).
    sendPanic?.();
  }, [releaseNote, sendPanic]);

  // Scheduled sends already handed to the MIDI service can't be recalled
  // (MIDIOutput.clear() is unreliable on this WebView) — flush twice: now for
  // everything sounding, and once more after the lookahead window for note-ons
  // that dispatch after the first flush. All pending timestamps are <=
  // pause-time + lookahead, so the delayed panic covers the whole tail.
  const flushTimerRef = useRef(null);
  const silenceScheduled = useCallback(() => {
    silence();
    clearTimeout(flushTimerRef.current);
    flushTimerRef.current = setTimeout(() => sendPanic?.(), (transportRef.current?.lookaheadMs ?? 400) + 60);
  }, [silence, sendPanic]);
  // No standalone clearTimeout-on-unmount here: the single unmount teardown below
  // calls silenceScheduled(), and its delayed panic is DESIRED to fire after we're
  // gone (note-ons already dispatched to the MIDI service, up to lookaheadMs in the
  // future, would otherwise drone with no note-off). sendPanic comes from the MIDI
  // context, which outlives this component, so that post-unmount timer is safe.

  // Flush playback telemetry only when a transport run actually produced fires:
  // Polish (silent step timeline, still a run) or anything on the audio plane
  // (Listen only; Learn is always player-driven).
  // `pendingPlaybackRef` tracks whether a run has emitted fires since the last flush,
  // so the unmount flush doesn't double-emit a summary the pause/stop/done path
  // already flushed (and so an already-empty run doesn't emit an empty stats line).
  const pendingPlaybackRef = useRef(false);
  const flushPlaybackNow = useCallback(() => {
    if (mode === 'polish' || sendsAudio) { flushPlayback(mode); pendingPlaybackRef.current = false; }
  }, [mode, sendsAudio, flushPlayback]);

  const transport = useScoreTransport({
    // Polish runs the silent step timeline; Listen runs
    // the note timeline; Learn's gate has no transport at all (the tracker drives).
    timeline: mode === 'polish' || sendsAudio ? playTimeline : [],
    tickMs: TRANSPORT_TICK_MS,
    // Polish grades its last note when the run ends: keep it open for that note's
    // whole match window (useScoreEvaluator: timingToleranceMs × 5).
    tailMs: mode === 'polish' ? (smCfg.scoring?.timingToleranceMs ?? 80) * 5 : 0,
    // AUDIO PLANE — runs up to lookaheadMs ahead; must touch NO React state
    // beyond the sounding ledger (used only for flush bookkeeping). Sends carry
    // the transport's wall timestamp so the MIDI service dispatches on time even
    // if this tick woke late. These do NOT light the keyboard — machine playback
    // was never human input; noteheads still light via `struck` at due time.
    onSchedule: (e, atWall, leadMs) => {
      if (e.type === 'note_on') {
        sendNoteAt?.(e.note, e.velocity ?? 80, atWall);
        soundingRef.current.add(e.note);
      } else {
        sendNoteOffAt?.(e.note, atWall);
        soundingRef.current.delete(e.note);
      }
      pendingPlaybackRef.current = true;
      recordSchedule(e, leadMs);
    },
    // VISUAL PLANE — fires at musical due time; allowed to be late (just a late
    // frame). Advances the cursor and lights struck noteheads; no MIDI here.
    onEvent: (e) => {
      if (e.kind === 'step' || e.type == null) {
        setStep(e.index);
        setStruck(() => new Set()); // new step starts dark; notes light as they sound
        return;
      }
      if (e.type === 'note_on') {
        setStruck((prev) => { const n = new Set(prev); n.add(e.note); return n; }); // bouncing-ball light-up
      }
    },
    // Polish has no note events (silent step timeline), so onSchedule never runs
    // there — mark a run pending here too, so the unmount-flush guard still emits
    // a Polish run's stats when the view is left mid-run.
    // recordFire takes the EFFECTIVE tempo: playTimeline is scaled by
    // 1/tempoMult, so at 0.5x the beat is twice as long and the stall budget
    // (a fraction of a beat) must grow with it. Passing the written bpm made
    // the budget half as tight as the music warranted at 0.5x and 25% too
    // loose at 1.25x — and `stalls` ships at info level in score.playback.stats.
    onFire: (ev, driftMs, gapMs) => { pendingPlaybackRef.current = true; recordFire(ev, driftMs, gapMs, (tempoMap[0]?.bpm || 90) * tempoMult); },
    onDone: () => {
      if (sendsAudio) silenceScheduled();
      flushPlaybackNow();
      // A Polish run that plays to the end must grade its final measure and show
      // the summary — the reward for finishing, not only for giving up (audit H1).
      // The evaluator cannot name the measure the run ended on: the final step's
      // setStep has not committed (and the cursor goes home below), so it still
      // reads the second-to-last one. Derive it here — a completed run ended on
      // the LAST step, whatever measure that step belongs to.
      if (mode === 'polish') {
        const endMeasure = steps[events.length - 1]?.measure;
        // The SAME snapshot feeds the log, the panel, and the tier best (wave-3 H).
        const run = openRunSummaryRef.current?.(finalizeRef.current?.(endMeasure), { completed: runEligibleRef.current });
        // ONLY a completion banks a best. A silent-stop or a manual pause opens the
        // same panel but is not a whole-piece run, so its score is not comparable —
        // and a mid-run tempo change voids even a completion (`mixed`).
        //
        // Reaching here proves only that the run ENDED at the last step; that it also
        // STARTED at the first, at one tempo, on one pair of hands, is what
        // runEligibleRef carries ('partial' — §H). Both halves are required: a best
        // only ever improves, so one inflated bank is permanent.
        //
        // The decision is NAMED, not just taken: from outside, "voided", "not an
        // improvement" and "guest, nothing can persist" are three different things
        // that all look like silence. Order matters — the first true reason wins,
        // most-specific first ('mixed' before 'partial': a tempo change mid-run
        // trips both, and "you changed speed" is the more actionable of the two).
        const bucket = bucketOf(grandStaff, activeParts);
        const prevBest = practice?.polish?.[bucket]?.[run?.tier];
        const reason = run?.base == null ? 'nothing-graded'
          : run.mixed ? 'mixed'
            : !runEligibleRef.current ? 'partial'
              : !practicePersistent ? 'guest'
                : (Number.isFinite(prevBest) && prevBest >= run.score) ? 'not-better'
                  : 'banked';
        // recordTierBest re-checks 'guest' and 'not-better' itself (it is the owner
        // of both rules) — calling only on 'banked' keeps this path from being a
        // second, drifting copy of them.
        if (reason === 'banked') recordTierBest({ bucket, tier: run.tier, score: run.score });
        // Every completed whole-piece run is reported, not only a new best: the
        // server judges it for the piece's Polish gem and diamond.
        if (reason === 'banked' || reason === 'not-better') {
          const polishRun = {
            scoreId: scoreMeta.id,
            tempoMult: runTempoRef.current,
            metronome: runClickRef.current === true,
            completed: true,
            mixed: false,
            parts: parts.map((p) => p.staff),
            activeParts: parts.filter((p) => activeParts[p.staff]).map((p) => p.staff),
            base: run.base,
            // Diamond needs every measure green: no yellow or red among the graded measures.
            allGreen: (() => { const t = tallyAssessmentGrades(run.grades); return t.green > 0 && t.yellow === 0 && t.red === 0; })(),
          };
          Promise.resolve(recordPolishRun?.(polishRun))
            .then((reward) => {
              setPolishReward({ run, reward });
              logger.info('score.polish.reward-shown', {
                tempoPercent: Math.round(polishRun.tempoMult * 100),
                metronome: polishRun.metronome,
                base: run.base,
                reason: reward?.reason ?? null,
                newGem: reward?.newGem === true,
                newDiamond: reward?.newDiamond === true,
              });
            });
        }
        logger.info('score.polish.tier-best', {
          bucket,
          tier: run?.tier ?? null,
          score: run?.score ?? null,
          banked: reason === 'banked',
          reason,
        });
      }
      setRunActive(false); // done WITHOUT a loop = a genuine end of run (see runActive)
      logger.info('score.transport.done', { mode, steps: events.length });
      // The run is OVER — put the cursor back where a run starts (the loop
      // in-point when one is active, else the top). Without this, `step` stays
      // parked on the final step while the transport has already rewound, so the
      // next Play seeks to the end and plays ~1.6s of the last measure. Users hit
      // that fourteen times in one session (audit H2). Mirrors what reset() does.
      const home = homeStep(rangeRef.current);
      setStep(home);
      setStruck(() => new Set());
      if (home === 0) showTopRef.current();
    },
  });
  const transportRef = useRef(null); transportRef.current = transport; // read latest transport inside the tick closure

  // A pause taken purely to rebuild the timeline or re-engrave is not a user
  // decision — remember where we were and resume there once the layout is fresh.
  // Both the Listen part-change (audit H5) and the zoom/flow/transpose pause
  // (audit M3) go through this; without it, choosing a part reads as "this button
  // breaks the song" and a zoom costs the user their place.
  const resumeAfterRef = useRef(null);
  const [resumeTick, setResumeTick] = useState(0);

  // Count-in: one measure of click before a run where the user is expected to play
  // (Polish always; Listen when they've claimed a part — wired in a later task). It
  // must be audible BEFORE the transport is graded (audit J1). onGo seeks to the
  // current cursor and starts playback; a tap on the score cancels it.
  const countIn = useCountIn({
    onGo: (go) => {
      // Play always starts INSIDE an active loop (audit L6) — clamp a cursor
      // left outside the range to its in-point before seeking.
      const startStep = rangeRef.current ? clampStepToRange(stepRef.current, rangeRef.current) : stepRef.current;
      if (startStep !== stepRef.current) setStep(startStep);
      // Freeze the tempo tier HERE, not at countIn.start: onGo is the moment the
      // transport actually anchors, and `tempoMult` at this point is the value the
      // timeline is scaled by — a tempo picked DURING the count-in is the tempo the
      // run is played at, so it belongs to this run's tier, not the previous one's.
      // (Polish always counts in, so for Polish this IS the start path — see the
      // matching capture in toggleRun's play branch for the no-count-in modes.)
      runTierRef.current = tierOf(tempoMult);
      runMixedRef.current = false;
      runTempoRef.current = tempoMult;
      runClickRef.current = clickForStart(startStep);
      // One-way arm (see runEligibleRef): a start from the top makes this a
      // whole-piece run; a start from anywhere else leaves an earlier arm — or an
      // earlier clear — standing, which is what keeps a mid-piece RESUME of the
      // same run eligible and a mid-piece FRESH start ineligible.
      if (startStep === 0) runEligibleRef.current = true;
      transportRef.current?.seek((stepTimeline[startStep]?.t ?? 0) / tempoMult);
      setRunActive(true);
      // Start ON the count's planned last beat (the instant its clicks were heard
      // against), not whenever this timer callback ran.
      transportRef.current?.play(Number.isFinite(go?.atPerfMs) ? { atPerfMs: go.atPerfMs } : undefined);
      // The count-in planned the click grid; a go without a plan derives it here.
      if (!Number.isFinite(go?.atPerfMs)) resyncPolishClick();
      const anchorPerf = transportRef.current?.getAnchorPerfMs?.();
      if (Number.isFinite(anchorPerf)) logClickAnchored(clickLead, { anchorMs: epochOfPerf(anchorPerf), mode, bpm: (tempoMap[0]?.bpm || 90) * tempoMult });
      logger.info('score.countin.go', { step: startStep, mode, tier: runTierRef.current });
    },
  });
  // The run button reads "playing" during the count-in too, so a second tap can
  // abort it (via onScoreClick) and the bar shows ⏸ rather than a dead ▶.
  const running = transport.playing || countIn.active;

  // A move between rows of the Learn matrix (wave-3 §B) is never a play request:
  // stop whatever was running, kill any pending count-in/rebuild-resume, and
  // silence the piano — but NEVER start anything. Used by the loop toggle, a range
  // clear, and the focus-set effect, so all three land in a known-quiet state.
  const stopForMatrixChange = useCallback(() => {
    countIn.cancel();
    resumeAfterRef.current = null;
    // Did this component actually put anything on the audio plane? Only then can
    // note-ons already be dispatched into the lookahead window, and only then may
    // we arm the DELAYED panic. silenceScheduled() is NOT safe on a silent kiosk:
    // silence() self-guards on the sounding ledger, but the delayed sendPanic
    // timer is armed unconditionally — and a stray CC123 in Learn's gate cuts off
    // notes the PLAYER is holding down (the contract silence() states above). A
    // quiet matrix change therefore takes the self-guarding silence() and nothing
    // else. Two ways to be loud: notes on the ledger (every scheduled note_on
    // lands there the moment it is dispatched, lookahead included — so this also
    // covers a range ARMED mid-performance, where the effect that runs the change
    // already sees the post-change `sendsAudio`), or an audio-plane run that was
    // still going when this was called.
    const hadSound = soundingRef.current.size > 0;
    const wasPlaying = !!transportRef.current?.playing;
    if (wasPlaying) transportRef.current.pause();
    setRunActive(false);
    if (hadSound || (sendsAudio && wasPlaying)) silenceScheduled(); else silence();
  }, [countIn, sendsAudio, silence, silenceScheduled]);

  // Metronome click (audit M1/M2/M4; wave-3 G). Three modes, one bar button:
  //  Polish — `clickOn` (persisted) ARMS a reference beat that sounds only while
  //           the transport actually runs (the count-in supplies its own blips).
  //  Learn  — `learnClick` (session-local) IS the metronome: toggling ON starts a
  //           free-running practice beat immediately. Leaving Learn silences it
  //           (enabled goes false → the hook's cleanup stops the scheduler).
  //  Listen — `listenClick` (session-local, mirrors learnClick) is the SAME
  //           free-running beat as Learn's, but only offered when the tempo map
  //           has a single entry — a mid-piece tempo change has no one BPM for a
  //           free-running click to lock to, so the button gates in place.
  // It NEVER gates or advances the cursor. Ticks at the practice tempo.
  const clickAllowed = tempoMap.length === 1;
  const clickActive = mode === 'learn' ? learnClick : mode === 'listen' ? listenClick : clickOn;
  // The hook gets the EXACT product — the Polish transport runs at exactly
  // bpm × tempoMult (playTimeline scales by 1/tempoMult), so rounding here would
  // drift the click against the graded run (63 × 0.5 → 32 vs 31.5 = a full beat
  // every ~64). Round only the bar's readout.
  const clickBpmExact = (tempoMap[0]?.bpm || 90) * tempoMult;
  useMetronomeClick({
    enabled: (mode === 'polish' && clickOn && (transport.playing || (countIn.active && polishClick != null)))
      || (mode === 'learn' && learnClick)
      || (mode === 'listen' && listenClick && clickAllowed),
    bpm: clickBpmExact,
    // Polish's beat is graded: the click sits on the transport's own grid (beat 0 =
    // position 0) and plays early by the output latency, like Learn's. Was free-
    // running from whenever the effect ran, never compensated: ~0.3 s behind the
    // grade on the piano tablet, so following the click failed timing (2026-11-24).
    ...(mode === 'polish' && Number.isFinite(polishClick?.anchorMs) ? { anchorMs: polishClick.anchorMs, leadMs: clickLead.leadMs, notBeforeMs: polishClick.notBeforeMs } : {}),
  });

  const flashWrong = useCallback(() => {
    setWrong(true);
    clearTimeout(wrongTimer.current);
    wrongTimer.current = setTimeout(() => setWrong(false), 280);
  }, []);
  useEffect(() => () => clearTimeout(wrongTimer.current), []);

  useReloadGuard(running);
  useEffect(() => { setGlobalPlaying(running); return () => setGlobalPlaying(false); }, [running, setGlobalPlaying]);

  // Persist practice settings per score (device-local) whenever they change, so the
  // piece reopens the way it was left (Task 2.5). Writes are tiny; cost is trivial.
  useEffect(() => {
    saveScoreSettings(scoreMeta.id, { mode, tempoMult, activeParts, clickOn });
  }, [scoreMeta.id, mode, tempoMult, activeParts, clickOn]);

  // A range references measure indices; drop it if the engraved score has fewer
  // measures than it expects (a re-engrave can shrink the measure list).
  useEffect(() => {
    const n = layout.measures?.length;
    if (!focus || !n) return;
    if (focus.inMeasure > n - 1 || focus.outMeasure > n - 1) setFocus(null);
  }, [layout.measures]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Polish scoring (at-tempo, per-measure grade) ──────────────────────────────
  // The cursor advances on the silent step timeline (no note_on for your parts);
  // MIDI hits are matched against exact onset targets in the same tempo-scaled
  // millisecond domain as the transport. Repetitions and chords remain distinct.
  const resolvedScoringCfg = smCfg.scoring;
  const currentMeasure = layout.steps?.[step]?.measure ?? 0;
  const polishExpectation = useMemo(() => compileScoreExpectation({
    notes: (layout.steps || []).flatMap((scoreStep, index) => (scoreStep.notes || []).map((note) => ({
      ...note,
      onsetQuarter: scoreStep.onsetQuarter ?? events[index]?.onsetQuarter ?? 0,
      measureIndex: scoreStep.measure,
    })).concat(tieHeads(layout.ties))),
    source: { id: scoreMeta.id, revision: fingerprint.contentSha256 },
    tempoMap: tempoMap.map((entry) => ({ ...entry, bpm: entry.bpm * tempoMult })),
    activeParts: parts.filter((part) => activeParts[part.staff]).map((part) => staffPartId(part.staff)),
  }), [layout.steps, layout.ties, events, tempoMap, tempoMult, activeParts, parts, scoreMeta.id, fingerprint.contentSha256]);

  const onMeasureGrade = useCallback((g) => {
    setGrades((prev) => ({ ...prev, [g.measure]: g }));
    logMeasureGrade({
      measure: g.measure,
      grade: g.grade,
      noteScore: g.noteScore,
      timingScore: g.timingScore,
      expectedCount: g.expectedCount,
      matchedCount: g.matchedCount,
      wrongCount: g.wrongCount,
    });
  }, [logMeasureGrade]);
  // Open the run summary + log the aggregate, using the shared tally (so the log
  // and the panel headline can't drift). Used by BOTH the silent-stop and the
  // completion path.
  //
  // RETURNS the run snapshot — `{ grades, tier, mixed, base, score }` — so the
  // completion path scores the run from the exact values this logged (wave-3 H).
  // Recomputing the score there instead would leave the shipped log, the panel and
  // the banked best free to disagree.
  // `completed` carries the caller's whole-piece claim (onDone + runEligibleRef);
  // pause and silent-stop leave it false, and the summary's tier highlight gates
  // on it.
  const openRunSummary = useCallback((extra, { completed = false } = {}) => {
    setSummaryOpen(true);
    // `extra` is the grade — or grades, since finalize can close out two measures
    // at a completion — produced in THIS tick. gradesRef.current is a render-time
    // snapshot and does not include them yet, so a summary opened in the same tick
    // would under-count.
    const fresh = (Array.isArray(extra) ? extra : [extra]).filter(Boolean);
    const all = fresh.length
      ? { ...gradesRef.current, ...Object.fromEntries(fresh.map((g) => [g.measure, g])) }
      : gradesRef.current;
    const tier = runTierRef.current;
    const mixed = runMixedRef.current;
    const base = runScore(all);              // 0-100 mean over the non-rest measures
    const run = { grades: all, tier, mixed, base, completed, score: displayScore(base, tier) };
    setSummaryRun(run);
    const t = tallyAssessmentGrades(all);
    logRunSummary({
      greens: t.green, yellows: t.yellow, reds: t.red, overall: t.overall,
      // The tier outcome ships on EVERY path that opens the panel — completion,
      // silent-stop and manual pause alike. Two of those bank nothing, and a reader
      // who only sees the tally cannot tell a 40% pause from a 95% one.
      score: run.score, tier, mixed,
    });
    return run;
  }, [logRunSummary]);
  // `g` is the measure whose silence tripped the stop, handed over by the
  // evaluator: it was graded in THIS tick, so gradesRef does not have it yet and
  // the summary would report one red fewer than the run actually earned.
  const onSilentStop = useCallback((g) => {
    transport.pause();
    setRunActive(false);
    logger.info('score.polish.silent-stop', {});
    openRunSummary(g);
  }, [transport, logger, openRunSummary]);

  const evaluator = useScoreEvaluator({
    enabled: mode === 'polish' && runActive, // grade only inside a real run (Task 19)
    cfg: resolvedScoringCfg,
    subscribe,
    currentMeasure,
    expectation: polishExpectation,
    positionForNote: transport.getPosition,
    onMeasureGrade,
    onSilentStop,
  });
  // onDone (below, in the transport) fires before this component re-renders, and
  // the transport is defined above the evaluator — read finalize through a ref.
  const finalizeRef = useRef(null); finalizeRef.current = evaluator.finalize;
  const openRunSummaryRef = useRef(openRunSummary); openRunSummaryRef.current = openRunSummary;

  // Clear grades + summary when the score document changes or scoring is turned off.
  useEffect(() => {
    setGrades({}); setSummaryOpen(false); setSummaryRun(null); setLearnDone(false);
    runEligibleRef.current = false; // a new document is a new piece — no run in progress (§H)
  }, [scoreMeta.musicXml]);

  // ── Learn wet ink (wave-3 D) ──────────────────────────────────────────────────
  // A wrong note in Learn's gate leaves a short-lived red mark on the staff at the
  // cursor column, at the PLAYED pitch (so "no" also answers "then what did I
  // play?"). The hit flash and the machine rows' neutral trace this used to draw
  // are retired (Task 4, live input viz) — LiveInputLayer now covers both, live,
  // for as long as the key is held. LearnInkLayer is pure; the lifecycle (append +
  // timed removal) for what remains (wrong only) lives here.
  //
  // These callbacks run from a MIDI subscription, so every score-derived value
  // they read comes from a ref mirror, not the render closure: the subscription is
  // deliberately NOT re-established per re-engrave (a fresh `events` identity
  // arrives on every zoom/flow/transpose), so a closure read would go stale the
  // first time the sheet re-engraved.
  const [inks, setInks] = useState([]);
  const inkSeqRef = useRef(0);
  const inkTimersRef = useRef(new Map());
  const eventsRef = useRef(events); eventsRef.current = events;
  const layoutRef = useRef(layout); layoutRef.current = layout;
  const stepsRef = useRef(steps); stepsRef.current = steps;
  const activePartsRef = useRef(activeParts); activePartsRef.current = activeParts;
  // Drop every pending expiry AND the marks themselves — used on a document
  // change and a mode change, where the geometry the marks were placed against is
  // about to be replaced (or hidden). Without clearing the timers too, a stale
  // expiry would fire against the new document's ink list.
  const clearInks = useCallback(() => {
    inkTimersRef.current.forEach(clearTimeout);
    inkTimersRef.current.clear();
    setInks([]);
  }, []);
  const pushInk = useCallback((midi, kind) => {
    const cur = eventsRef.current?.[stepRef.current];
    const boxes = layoutRef.current?.staffBoxes || [];
    if (!cur || !boxes.length) return; // no cursor column / no geometry — nothing to draw on
    // Which staff does this mark belong to? One active hand answers itself. With
    // both hands active the honest guess is the staff of the NEAREST expected
    // pitch at this step — a fumbled left-hand note inks on the left-hand staff.
    const active = activePartsRef.current || {};
    const activeStaves = Object.keys(active).filter((s) => active[s]).map(Number);
    let staff = activeStaves.length === 1 ? activeStaves[0] : 0;
    if (activeStaves.length > 1) {
      let best = Infinity;
      for (const n of stepsRef.current?.[stepRef.current]?.notes || []) {
        if (!active[n.staff]) continue;
        const d = Math.abs(n.midi - midi);
        if (d < best) { best = d; staff = n.staff; }
      }
    }
    // Which SYSTEM is the cursor on? The cursor box spans the whole grand staff,
    // so its vertical midpoint lands inside one system's band; fall back to the
    // first box carrying this staff (single-system scores, degenerate geometry).
    const mid = (cur.top + cur.bottom) / 2;
    const sys = boxes.find((b) => mid >= b.top - b.lineSpacing * 3 && mid <= b.top + b.lineSpacing * 7)?.system
      ?? boxes.find((b) => b.staff === staff)?.system ?? 0;
    const id = ++inkSeqRef.current;
    setInks((prev) => [...prev, { id, midi, staff, system: sys, x: cur.x, kind }]);
    const t = setTimeout(() => {
      inkTimersRef.current.delete(id);
      setInks((prev) => prev.filter((i) => i.id !== id));
    }, INK_TTL[kind] ?? 600);
    inkTimersRef.current.set(id, t);
  }, []);
  useEffect(() => () => { inkTimersRef.current.forEach(clearTimeout); }, []);
  // 0-based staff id → clef. `parsed.parts[0].clefs` is keyed by the 1-based
  // MusicXML staff NUMBER, while every geometry/activeParts id in this component
  // is 0-based (activeParts.js convention) — shift once here rather than at each
  // read site.
  const inkClefs = useMemo(() => {
    const c = parsed?.parts?.[0]?.clefs || {};
    return Object.fromEntries(Object.entries(c).map(([n, v]) => [Number(n) - 1, v]));
  }, [parsed]);
  // Ink is spelled in the SOUNDING key: on a C-major piece transposed +2, a played
  // D5 must land on the D-major grid the player is hearing, not the written one.
  const inkFifths = useMemo(
    () => soundingFifths(parsed?.key?.fifths ?? 0, transpose),
    [parsed, transpose],
  );

  // ── Learn mode: full-hand tracker (all active-staff notes → advance) ──────────
  // A landed note wears the match colour briefly, on the engraved notehead itself.
  // The live layer cannot cover this case: it reads rendered state, and a
  // step-completing hit advances the cursor before anything paints.
  const flashTimersRef = useRef(new Map());
  const flashMatch = useCallback((el) => {
    if (!el?.classList) return;
    clearTimeout(flashTimersRef.current.get(el));
    el.classList.add(MATCH_CLASS);
    flashTimersRef.current.set(el, setTimeout(() => {
      flashTimersRef.current.delete(el);
      el.classList.remove(MATCH_CLASS);
    }, MATCH_FLASH_MS));
  }, []);
  useEffect(() => () => {
    flashTimersRef.current.forEach((t, el) => { clearTimeout(t); el.classList?.remove(MATCH_CLASS); });
    flashTimersRef.current.clear();
  }, []);
  const lastAdvanceRef = useRef(0);
  const followHitsRef = useRef(0);
  const followWrongsRef = useRef(0);
  // Stamp the reference point when Learn is ENTERED. Left at 0, the first hit
  // computes an interval of 0 and poisons the run's stats (audit M5a): seven of
  // 31 field records were this artifact, and one whole score.follow.stats record
  // inherited it as a fabricated "100% rushing".
  useEffect(() => { if (mode === 'learn') lastAdvanceRef.current = performance.now(); }, [mode]);
  const onFollowHit = useCallback((note) => {
    setStruck((prev) => { const n = new Set(prev); n.add(note); return n; });
    // Flash the note you just landed, HERE rather than from rendered state. A hit
    // that completes the step advances the cursor in this same task, so by the
    // time anything paints the note is no longer the current step's and no live
    // mark can exist for it — in a single-note passage that is every correct note,
    // which left the gate with no affirmation at all. This runs before the
    // advance, while stepRef still points at the note that was actually played.
    flashMatch(stepsRef.current?.[stepRef.current]?.notes?.find((n) => n.midi === note)?.el);
    // A hit means the reading landed — the "is this player stuck?" evidence resets
    // even mid-chord, so three wrongs SPREAD across a chord's right notes never
    // add up to a reveal (only three genuinely consecutive misses do).
    wrongStreakRef.current = 0;
    followHitsRef.current += 1;
    if (!lastAdvanceRef.current) return; // no reference point yet — don't invent one
    recordFollowHit({ step: stepRef.current, note, sinceAdvanceMs: performance.now() - lastAdvanceRef.current });
  }, [flashMatch, recordFollowHit]);
  const onFollowStep = useCallback((next) => {
    setStep(next);
    setStruck(() => new Set());
    lastAdvanceRef.current = performance.now();
  }, []);
  // Learn mode optimizes for READING the score, so the keyboard must not spoil
  // which key to press. The reveal is on a BUDGET (wave-3 D): it arms only after
  // REVEAL_WRONG_STREAK consecutive wrongs on the SAME step, and then only in a dim
  // "half shade" (see targetNotes/dimTarget below). One wrong note now gets the wet
  // ink instead — which shows what was played without giving away what to play.
  // Both the streak and the reveal reset on every step change, so the next note
  // starts un-spoiled and un-penalised.
  const [revealKeys, setRevealKeys] = useState(false);
  const wrongStreakRef = useRef(0);
  useEffect(() => { setRevealKeys(false); wrongStreakRef.current = 0; }, [step]);

  // One canonical, immutable assessment per Learn lap. The runtime owns musical
  // classification and evidence; the projection owns cursor animation and ink.
  const learnRuntimeRef = useRef(null);
  const beginLearnLapRef = useRef(() => {});
  const learnNotes = useMemo(() => {
    const measureByOnset = new Map((layout.steps || []).map((item) => [Number(item.onsetQuarter || 0).toFixed(6), item.measure]));
    return (layout.notes || []).map((note) => ({
      ...note,
      measureIndex: note.measureIndex ?? note.measure ?? measureByOnset.get(Number(note.onsetQuarter || 0).toFixed(6)),
    })).concat(tieHeads(layout.ties));
  }, [layout.notes, layout.steps, layout.ties]);
  const activePartIds = useMemo(
    () => parts.filter((part) => activeParts[part.staff]).map((part) => staffPartId(part.staff)).sort(),
    [parts, activeParts],
  );
  const beginLearnLap = useCallback(() => {
    const previous = learnRuntimeRef.current;
    if (previous?.getSnapshot().status === 'running') previous.abort();
    previous?.dispose();
    if (!learnGate || !learnNotes.length || !activePartIds.length) {
      learnRuntimeRef.current = null;
      return;
    }
    const measureRange = focus && loopOn
      ? { start: focus.inMeasure, end: focus.outMeasure }
      : undefined;
    const firstMeasure = measureRange?.start ?? 0;
    const lastMeasure = measureRange?.end ?? Math.max(0, fingerprint.measureCount - 1);
    const activityId = [
      'sheet-learn', scoreMeta.id,
      fingerprint.contentSha256,
      `m${firstMeasure}-${lastMeasure}`,
      activePartIds.join('+'),
    ].join(':');
    const expectation = compileScoreExpectation({
      notes: learnNotes,
      source: { id: activityId, revision: fingerprint.contentSha256 },
      tempoMap,
      activeParts: activePartIds,
      range: measureRange,
    });
    const bucket = bucketOf(grandStaff, activeParts);
    const runtime = createAssessmentRuntime({
      attempt: createAssessmentAttempt({
        expectation,
        matcher: 'cursor',
        mode: learnClick ? 'metronome' : 'free',
        purpose: 'practice',
        clock: 'score-learn',
        requirement: {
          rubric: { id: 'sheet-learn-practice-v1', version: '1', criteria: { completeness: 1, cleanliness: 1 } },
        },
      }),
      now: () => performance.now(),
      tickMs: 0,
      onTerminal(result, state) {
        if (!result || (result.status !== 'completed' && !state.musicalInput)) return;
        if (result.status === 'completed') {
          const measureIndices = [];
          const wrongMeasures = new Set();
          for (const [spanId, span] of Object.entries(result.spans || {})) {
            const match = /^measure:(\d+)$/.exec(spanId);
            if (!match) continue;
            const index = Number(match[1]);
            measureIndices.push(index);
            if (span.criteria?.completeness !== 1 || span.criteria?.cleanliness !== 1) wrongMeasures.add(index);
          }
          if (measureIndices.length) recordCycle({ measureIndices, wrongMeasures, bucket });
        }
        const evidence = buildPianoAttemptEvidence({
          result,
          attemptId: attemptId(),
          activityId,
          kind: 'score',
          purpose: 'practice',
          prompt: { score_id: scoreMeta.id, measure_range: [firstMeasure, lastMeasure], active_parts: activePartIds },
          context: { surface: 'sheet-music-learn', matcher: 'cursor', mode: learnClick ? 'metronome' : 'free' },
          gradingPolicyVersion: result.rubric?.id || 'sheet-learn-interrupted-v2',
          providerVersion: 'sheet-learn-runtime-v2',
        });
        Promise.resolve(recordAssessmentAttempt?.(evidence, { keepalive: result.status !== 'completed' })).then((saved) => {
          const outcome = pianoPersistenceOutcome(saved);
          const log = pianoAssessmentTelemetry(evidence, {
            outcome,
            status: saved?.status ?? null,
            error: saved?.error ?? null,
            durationMs: saved?.durationMs ?? null,
          });
          if (outcome === 'failed' || outcome === 'rejected') logger.warn('score.learn.assessment', log);
          else logger.info('score.learn.assessment', log);
        });
      },
    });
    learnRuntimeRef.current = runtime;
    runtime.start({ time: performance.now(), clock: 'score-learn' });
  }, [activePartIds, activeParts, fingerprint, focus, grandStaff, learnClick, learnGate, learnNotes, logger, loopOn, recordAssessmentAttempt, recordCycle, scoreMeta.id, tempoMap]);
  beginLearnLapRef.current = beginLearnLap;

  useEffect(() => {
    beginLearnLap();
    return () => {
      const runtime = learnRuntimeRef.current;
      if (runtime?.getSnapshot().status === 'running') runtime.abort();
      runtime?.dispose();
      if (learnRuntimeRef.current === runtime) learnRuntimeRef.current = null;
    };
  }, [beginLearnLap]);

  // Disruptions replace the active immutable lap. Completed span results are the
  // sole authority for frontier attempts and passes; no parallel wrong tally lives
  // in the surface.
  const voidCycle = useCallback(() => {
    beginLearnLapRef.current?.();
  }, []);

  const onFollowWrong = useCallback((midi) => {
    flashWrong();
    pushInk(midi, 'wrong'); // the played pitch, in red, on the staff (wave-3 D)
    followWrongsRef.current += 1;
    // The reveal is on a budget — see REVEAL_WRONG_STREAK. It never disarms until
    // the step changes: once help has been offered, taking it back mid-struggle
    // would be worse than never offering it.
    wrongStreakRef.current += 1;
    if (wrongStreakRef.current >= REVEAL_WRONG_STREAK) setRevealKeys(true);
  }, [flashWrong, pushInk]);
  // End of piece in Learn: show the completion card (audit M5). Follow-timing stats
  // still flush when the user leaves Learn / on unmount, so no flush is needed here.
  const [learnDone, setLearnDone] = useState(false);
  const onFollowComplete = useCallback(() => {
    beginLearnLapRef.current?.();
    setLearnDone(true);
    logger.info('score.learn.complete', {});
  }, [logger]);

  // Fires when the canonical attempt completes the range and the projection wraps
  // from its out-point to its in-point.
  const onFollowWrap = useCallback(() => {
    const f = focusRef.current;
    beginLearnLapRef.current?.();
    if (!f) return;
    logger.info('score.learn.cycle', { in: f.inMeasure, out: f.outMeasure });
    // A whole-piece range earns the completion card here. A partial range only
    // records its cycle: it is a lap of a passage, not the end of the piece.
    // onComplete remains the corresponding path for a run without a range.
    const nMeasures = layoutRef.current?.measures?.length || 0;
    if (nMeasures && f.inMeasure === 0 && f.outMeasure === nMeasures - 1) {
      setLearnDone(true);
      logger.info('score.learn.complete', {});
    }
  }, [logger]);

  useLearnAssessmentProjection({
    // Every Learn configuration is driven by player input. A null range is the
    // whole score; a focused loop wraps inside its authored bounds.
    enabled: learnGate,
    runtimeRef: learnRuntimeRef,
    steps,
    activeParts,
    step,
    subscribe,
    onStep: onFollowStep,
    onHit: onFollowHit,
    onWrong: onFollowWrong,
    onComplete: onFollowComplete,
    onWrap: onFollowWrap,
    range, // wrap advancement within the practice range (null → linear)
  });

  // Flush follow-timing stats when leaving Learn (and on unmount if still in it).
  const flushFollowNow = useCallback(() => {
    if (followHitsRef.current || followWrongsRef.current) {
      flushFollow(followHitsRef.current, followWrongsRef.current);
      followHitsRef.current = 0; followWrongsRef.current = 0;
    }
  }, [flushFollow]);
  const flushFollowRef = useRef(flushFollowNow); flushFollowRef.current = flushFollowNow;
  useEffect(() => () => flushFollowRef.current(), []);

  // Leaving the view mid Polish/Listen run cancels the rAF without an onDone, so
  // the playback summary would never emit. Flush once on unmount if a run is still
  // pending (guarded so it never double-emits with the pause/stop/done flush).
  const flushPlaybackRef = useRef(flushPlaybackNow); flushPlaybackRef.current = flushPlaybackNow;
  useEffect(() => () => { if (pendingPlaybackRef.current) flushPlaybackRef.current(); }, []);

  // (The page follows the cursor further down, beside the page turner.)

  // Resume a rebuild-pause once the engraving matches the current flow/scale.
  // For a part change `layoutFresh` is already true, so this fires on the very
  // next commit (the music barely hiccups); for a zoom/flow change it waits for
  // the re-engrave. Deliberately bypasses toggleRun so no count-in fires — the
  // user never asked to start a run, they asked to change a setting.
  // `resumeTick` is the TRIGGER (a part change moves neither layoutFresh nor
  // stepTimeline, so nothing else would re-run this effect); `layoutFresh` is the
  // GATE. Both are required.
  useEffect(() => {
    const pending = resumeAfterRef.current;
    if (!pending || !layoutFresh || !events.length) return;
    resumeAfterRef.current = null;
    // Same contract toggleRun documents for its resume: pauseForRebuild armed a
    // delayed panic, and it would otherwise fire ~lookahead+60ms INTO the music we
    // are about to restart and cut whatever is sounding. This is now the second
    // resume entry point, so it needs the same cancel.
    clearTimeout(flushTimerRef.current);
    const target = rangeRef.current ? clampStepToRange(pending.step, rangeRef.current) : pending.step;
    setStep(target);
    setStruck(() => new Set());
    transportRef.current?.seek((stepTimeline[target]?.t ?? 0) / tempoMult);
    setRunActive(true);
    transportRef.current?.play();
    if (mode === 'polish') resyncPolishClick();
    logger.info('score.transport.resume', { step: target });
  }, [resumeTick, layoutFresh, events.length, stepTimeline, tempoMult, logger, mode, resyncPolishClick]);

  const { advancePedalCC, backPedalCC } = smCfg.perform;

  // UI-intent + input→paint tap. Records the intent immediately (tagged with the
  // current cursor step) and, on the next frame, the input→paint latency for the
  // same control. intern caches the control name, so repeated calls are cheap.
  const tapIntent = useCallback((name) => {
    const id = intern(name);
    record(KIND.UI_INTENT, id, 0, stepRef.current ?? 0, 0);
    const t0 = performance.now();
    requestAnimationFrame(() => record(KIND.TAP, id, Math.round(performance.now() - t0), 0, 0));
  }, []);

  // Perform's page turn, by pedal or by tap: one whole page of systems.
  const pageBy = useCallback((dir, by = 'pedal') => {
    if (dir === 'back') pagingRef.current?.prev(by); else pagingRef.current?.next(by);
    logger.info('score.perform.pageturn', { dir, by });
    tapIntent('pageturn');
  }, [logger, tapIntent]);

  // Raw-input telemetry: mirror every raw MIDI message into the zero-alloc input
  // recorder ring buffer (notes, sustain, CC), tagged with the current cursor
  // step. Always on — recording is cheap and shipping is gated elsewhere
  // (startRecorder/drain). emitRaw wraps the bytes as { data: <byteArray>, time },
  // so the callback reads evt?.data (NOT a bare byte array).
  useEffect(() => {
    const off = subscribeRaw((evt) => {
      // emitRaw wraps the bytes: listeners receive { data: <byteArray>, time }.
      const r = midiToRecord(evt?.data);
      if (r) record(r.kind, r.a, r.b, stepRef.current ?? 0, 0);
    });
    return off;
  }, [subscribeRaw]);

  // Touch-gesture telemetry: capture pointer gestures over the scroll surface into
  // the recorder ring, coalesced to ≤1 sample/frame (gesture SHAPE, not every
  // event). Listeners are PASSIVE — a non-passive touch listener blocks scroll
  // compositing and would itself cause the jank we're measuring. Always on;
  // shipping is gated in the recorder lifecycle (Task 13).
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return undefined;
    let samples = [];
    let active = false; // true only between pointerdown and its up/cancel
    const onDown = (e) => {
      active = true;
      samples = [];
      record(KIND.TOUCH_START, e.clientX | 0, e.clientY | 0, 0, 0);
    };
    const onMove = (e) => {
      if (!active) return; // ignore hover/stray moves between gestures (hover-capable pointers)
      samples.push({ t: performance.now(), x: e.clientX | 0, y: e.clientY | 0 });
    };
    // Shared flush for BOTH pointerup and pointercancel: a native touch-scroll ends
    // with pointercancel (NOT pointerup), so without this a scroll would record only
    // a TOUCH_START and leak its samples into the next gesture.
    const flush = (e) => {
      if (!active) return;
      active = false;
      // Slot c carries the sample's ORIGINAL time (ms, page-relative). record()
      // stamps its own `t` at replay time, so without this the whole gesture would
      // collapse onto the flush timestamp and lose its time axis.
      for (const s of coalesce(samples, { frameMs: 16 })) record(KIND.TOUCH_MOVE, s.x | 0, s.y | 0, Math.round(s.t), 0);
      samples = [];
      record(KIND.TOUCH_END, e.clientX | 0, e.clientY | 0, 0, 0);
    };
    el.addEventListener('pointerdown', onDown, { passive: true });
    el.addEventListener('pointermove', onMove, { passive: true });
    el.addEventListener('pointerup', flush, { passive: true });
    el.addEventListener('pointercancel', flush, { passive: true });
    return () => {
      el.removeEventListener('pointerdown', onDown);
      el.removeEventListener('pointermove', onMove);
      el.removeEventListener('pointerup', flush);
      el.removeEventListener('pointercancel', flush);
    };
  }, []);

  // ── Input-telemetry recorder lifecycle (config-gated shipping) ────────────────
  // The ring records unconditionally (above); this only controls DRAINING it to the
  // backend. start/stop are shared by the config-gated auto lifecycle and the
  // window.__INPUT_REC__ kill switch, so the manual lever and the config path use
  // the same one-event-per-batch sender.
  const inputSessionRef = useRef(null);
  const startInputRec = useCallback(() => {
    const session = new Date().toISOString();
    inputSessionRef.current = session;
    startRecorder({ session, score: scoreMeta.id, ctx: { user: config?.user?.id }, send: makeInputSender('piano-sheetmusic'), flushMs: 1000 });
  }, [scoreMeta.id, config]);
  const stopInputRec = useCallback(() => { stopRecorder(); inputSessionRef.current = null; }, []);

  // Kill switch: a deploy-free off/on lever, installed regardless of config so the
  // recorder can be started/stopped from the console even when shipping is off.
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    window.__INPUT_REC__ = {
      start: startInputRec,
      stop: stopInputRec,
      status: () => ({ enabled: inputSessionRef.current != null, session: inputSessionRef.current }),
    };
    return () => { if (window.__INPUT_REC__) window.__INPUT_REC__ = undefined; };
  }, [startInputRec, stopInputRec]);

  // Config-gated auto lifecycle: ship input telemetry for this score only when the
  // household config opts in. Re-arms on a score change; stops on unmount/disable.
  useEffect(() => {
    if (!inputTelemetryEnabled(config, 'sheetmusic')) return undefined;
    startInputRec();
    return () => stopInputRec();
  }, [scoreMeta.id, config, startInputRec, stopInputRec]);

  // Perform mode: config-defined pedals turn the page — advancePedalCC forward,
  // backPedalCC back — rising edge ONLY, since continuous/half pedals stream many
  // CC values per physical press. Zero chrome (wave-3 I): there is no on-screen
  // page readout to keep in sync, so this is just the CC subscription.
  useEffect(() => {
    if (mode !== 'perform') return undefined;
    const prev = {}; // controller number → last seen CC value
    const unsub = subscribeRaw(({ data }) => {
      if (!data || data.length < 3) return;
      if ((data[0] & 0xf0) !== 0xb0) return; // control-change only
      const cc = data[1];
      const value = data[2];
      if (cc !== advancePedalCC && cc !== backPedalCC) return;
      const rising = isRisingEdge(prev[cc] ?? 0, value);
      prev[cc] = value;
      if (!rising) return;
      pageBy(cc === backPedalCC ? 'back' : 'fwd');
    });
    return () => { unsub?.(); };
  }, [mode, subscribeRaw, advancePedalCC, backPedalCC, pageBy]);

  // ── Armed loop endpoints (wave-3 F) ───────────────────────────────────────────
  // Arm an edge from the bar's LoopGroup (or, from Task 21, a handle tap): the
  // NEXT tap on the score names the measure for that edge. Arming is a mode, not
  // a wizard — one tap, one endpoint, and the arm expires on its own (below).
  const onArm = useCallback((edge) => {
    setArming(edge);
    setArmRejects(0);
    logger.info('score.loop.arm', { edge });
  }, [logger]);

  // Section boundaries (measure INDICES) an endpoint snaps to. Rehearsal marks are
  // the musician's landmarks: a coarse tap one measure off one almost always means
  // the mark, and an off-by-one loop is a worse outcome than a snap the user can
  // see and re-tap. Both ends of every section count (a section's last measure is
  // as real a boundary as its first).
  const sectionBounds = useMemo(() => {
    const ms = layout.measures || [];
    const set = new Set();
    for (const s of sections) {
      const r = sectionToRange(s, ms);
      if (!r) continue;
      set.add(r.inMeasure);
      set.add(r.outMeasure);
    }
    return [...set];
  }, [sections, layout.measures]);
  // The same landmarks, drawn on the score while an endpoint is up for grabs
  // (armed, or a handle mid-drag): only the section STARTS, because a section's
  // end and the next one's start are the same visual boundary one measure apart —
  // ticking both would double every line and say nothing extra. Snapping still
  // considers both ends (sectionBounds above); this is only what is SHOWN.
  const sectionMarks = useMemo(() => {
    const ms = layout.measures || [];
    return sections.map((s) => sectionToRange(s, ms)?.inMeasure).filter((m) => m != null);
  }, [sections, layout.measures]);
  // Nearest boundary within ONE measure, else the tapped measure unchanged.
  const snapMeasure = useCallback((mi) => {
    let best = mi;
    let bestD = Infinity;
    for (const b of sectionBounds) {
      const d = Math.abs(mi - b);
      if (d <= 1 && d < bestD) { bestD = d; best = b; }
    }
    return best;
  }, [sectionBounds]);

  // Commit one endpoint (§F). With NO range, an endpoint plants a one-measure
  // range with the loop OFF — `focus` stays atomic (there is never a half-marked
  // range) and the user is not committed to looping by a single tap. With a range
  // already set, this REPLACES that edge, swapping the ends if they crossed.
  // A range change is a move between rows of the Learn matrix, so it always stops
  // and quiets down (Task 9) and never auto-plays.
  // Cycle voiding is deliberately NOT done here: the focus effect below owns it
  // (a fresh arm resets, a change against an existing range voids — wave-3 C fix
  // round 1), and doing it in both places would void a fresh arm's honest first
  // pass.
  const commitEndpoint = useCallback((edge, mi, via) => {
    const measure = snapMeasure(mi);
    const f = focusRef.current;
    stopForMatrixChange();
    focusOriginRef.current = via === 'drag' ? 'drag' : 'handle-tap';
    if (!f) {
      setFocus({ kind: 'custom', inMeasure: measure, outMeasure: measure });
      setLoopOn(false);
    } else {
      let inMeasure = edge === 'in' ? measure : f.inMeasure;
      let outMeasure = edge === 'out' ? measure : f.outMeasure;
      if (inMeasure > outMeasure) { const t = inMeasure; inMeasure = outMeasure; outMeasure = t; }
      setFocus({ kind: 'custom', inMeasure, outMeasure });
    }
    logger.info('score.loop.set', { edge, measure, via, snapped: measure !== mi });
  }, [snapMeasure, stopForMatrixChange, logger]);

  // A handle drag in progress. The layer reports `(edge, measureIndex)` as measures
  // are crossed and `(edge, null)` when the gesture ENDS (commit, cancel or miss
  // alike) — so this flag can never latch the section ticks on. The previewed
  // measure itself is not applied: a drag paints its own handle, and writing
  // `focus` per crossed measure would stop the transport dozens of times
  // (commitEndpoint → stopForMatrixChange) during one gesture.
  // A live drag also RELEASES any pending arm. The two gestures answer the same
  // question, so once the finger starts moving a grip the arm has been superseded —
  // and an arm that survived the drag would be the audit-H4b hazard exactly: the
  // banner would still be up after the range committed, and the next tap on the
  // music would set an endpoint instead of seeking.
  const onHandlePreview = useCallback((edge, mi) => {
    if (mi == null) { setDraggingEdge(null); return; }
    setDraggingEdge(edge);
    setArming(null);
  }, []);

  // Tap: Learn/Polish → move the cursor to the nearest note; Perform → turn the page.
  const onScoreClick = useCallback((e) => {
    const el = scrollRef.current;
    const rdr = el?.querySelector('.musicxml-renderer');
    if (!el) return;
    // A tap during the count-in aborts it (a change of mind before the run starts).
    if (countIn.active) { countIn.cancel(); logger.info('score.countin.cancel', { via: 'tap' }); return; }
    setLearnDone(false); // any tap-to-seek re-opens practice — close the completion card
    if (mode === 'perform') {
      // A tap turns the page: the lower half forward, the upper half back. Logged
      // (pageBy), so a silent music-stand session does not read as abandonment (T1).
      const r = el.getBoundingClientRect();
      pageBy(e.clientY < r.top + r.height / 2 ? 'back' : 'fwd', 'tap');
      return;
    }
    if (!rdr || !events.length || (roadmapLearn && !layoutFresh)) return;
    const r = rdr.getBoundingClientRect();
    if (roadmapLearn && (selectionPhase || armedSelectionEdge)) {
      const mi = measureAtPosition(measureRects, e.clientX - r.left, e.clientY - r.top);
      if (mi < 0) return;
      if (armedSelectionEdge) {
        const currentRange = validBarRange(practice?.customRange, layout.measures?.length ?? 0) ? practice.customRange : null;
        if (currentRange) saveCustomRange(moveBarEdge(currentRange, armedSelectionEdge, mi));
        setArmedSelectionEdge(null);
        setCustomResult(null);
      } else if (selectionPhase === 'in') {
        setSelectionAnchor(mi);
        setSelectionPhase('out');
      } else {
        saveCustomRange(completeBarSelection(selectionAnchor ?? mi, mi));
        setSelectionPhase(null);
        setSelectionAnchor(null);
        setCustomResult(null);
      }
      return;
    }
    // An ARMED endpoint (wave-3 F): this tap names the measure for that edge of
    // the loop and sets it — it does not seek. Hit-testing is coarse by design
    // (measureAtPoint): any x inside a system's band resolves to the nearest
    // measure column, so only a DEAD MARGIN is refused. The retired two-tap
    // flow's near-a-note radius (audit L3) is gone with it.
    if (arming) {
      const ms = layout.measures || [];
      const mi = measureAtPoint({
        events,
        // A degenerate engrave can publish steps with no measure model at all;
        // treat the whole piece as one measure so an armed tap on the music is
        // never a dead press (the fallback the retired measureIndexOfStep applied).
        measures: ms.length ? ms : [{ index: 0, firstStep: 0, lastStep: events.length - 1 }],
        x: e.clientX - r.left,
        y: e.clientY - r.top,
        slack: 40 * scale,
      });
      if (mi < 0) { setArmRejects((n) => n + 1); return; } // outside the music — say so, don't swallow it
      setArming(null);
      commitEndpoint(arming, mi, 'tap');
      return;
    }
    const i = nearestEvent(events, e.clientX - r.left, e.clientY - r.top);
    if (i < 0) return;
    // Normal seek. When a practice range is active, clamp the target into it.
    resumeAfterRef.current = null; // a tap-seek supersedes a pending rebuild-resume
    voidCycle(); // a tap-seek breaks any Learn gate cycle in progress (wave-3 C)
    // …and in Polish it breaks the whole-piece claim: a run played from the tail
    // scores only the tail, but reaches onDone looking like a completion (§H). A
    // later Play from step 0 re-arms, so this only costs the run it should cost.
    if (mode === 'polish') runEligibleRef.current = false;
    const target = range ? clampStepToRange(i, range) : i;
    // Tap-to-seek is the primary navigation gesture and emitted nothing, so every
    // `play {step: N}` with an unexplained N was a seek nobody could see (T1).
    logger.info('score.seek.tap', { from: stepRef.current, to: target, mode });
    tapIntent('seek');
    setStep(target);
    setStruck(() => new Set());
    lastAdvanceRef.current = performance.now();
    // Seek jumps idxRef past pending note_offs — flush sounding notes first
    // (whenever the kiosk is on the audio plane) so a skipped-over note doesn't
    // drone on the piano.
    // NOTE: unlike pause→resume, we deliberately do NOT clear the delayed panic
    // here — the transport keeps playing, so the panic still needs to fire to
    // kill pre-seek queued note-ons whose note-offs the jump skipped. Accepted
    // minor limitation: it can also clip a post-seek note once at the +lookahead
    // mark; a one-time clip is preferable to stranding a pre-seek note (drone).
    if (sendsAudio) silenceScheduled();
    // Transport timeline is tempo-scaled (playTimeline uses factor 1/tempoMult);
    // seek positions come from the unscaled stepTimeline, so scale to match.
    transport.seek((stepTimeline[target]?.t ?? 0) / tempoMult);
    if (mode === 'polish' && transport.playing) resyncPolishClick();
    // Listen, stopped: a tap on the music plays from there (2026-11-30). Children tapped the score expecting
    // sound (up to 13 taps before finding Play), and a stray tap left Play starting mid-piece.
    if (mode === 'listen' && !transport.playing) requestListenPlayRef.current?.('score-tap');
  }, [resyncPolishClick, mode, sendsAudio, pageBy, events, transport, stepTimeline, silenceScheduled, tempoMult, arming, commitEndpoint, layout.measures, range, logger, countIn, scale, tapIntent, voidCycle, roadmapLearn, layoutFresh, selectionPhase, selectionAnchor, armedSelectionEdge, measureRects, practice, saveCustomRange]);

  // Single unmount teardown: immediate silence + one delayed panic (see the
  // silenceScheduled note above), so a note-on already dispatched into the
  // lookahead window doesn't drone with no note-off after the view is gone.
  // One effect → order-independent by construction.
  useEffect(() => () => { silenceScheduled(); }, [silenceScheduled]);

  // ── Focus range: selection + custom-loop taps ─────────────────────────────────
  // When a practice range is (re)selected, jump the cursor to its in-point and log.
  // prevFocusRef lags one commit behind `focus` — unlike focusRef/rangeRef (which
  // mirror the CURRENT value during render, for reads inside other callbacks),
  // this one is updated at the end of THIS effect, so reading it at the top always
  // sees the PRIOR focus, never the one that just committed.
  const prevFocusRef = useRef(null);
  useEffect(() => {
    if (prevFocusRef.current) voidCycle(); // an existing range was replaced/cleared
    prevFocusRef.current = focus;
    // The no-focus path is BOTH a bare mount and a cleared range, and must not
    // touch the transport or the piano: this effect runs on mount, so stopping
    // here would have every ScorePlayer open by silencing a kiosk it has not yet
    // played a note through. A range CLEAR still stops its driver — onClearFocus
    // owns that (it calls stopForMatrixChange before clearing).
    if (!focus) return;
    // SETTING a range moves between rows of the Learn matrix — stop and quiet down
    // first, then position the cursor. Nothing below plays: a new range never
    // auto-starts a run.
    stopForMatrixChange();
    const r = layout.measures ? rangeSteps(layout.measures, focus) : null;
    if (!r) return;
    setStep(r[0]);
    setStruck(() => new Set());
    lastAdvanceRef.current = performance.now();
    logFocus({ kind: focus.kind, inMeasure: focus.inMeasure, outMeasure: focus.outMeasure, origin: focusOriginRef.current });
    focusOriginRef.current = 'restore';
    tapIntent('focus');
  }, [focus]); // eslint-disable-line react-hooks/exhaustive-deps

  // Hand preference (wave-3 E): user → household → both, applied once per score
  // when Learn is entered with no persisted hands choice. Clamped to staves
  // that actually carry notes — a preference must never dead-end the gate.
  const seededHandsRef = useRef(false);
  // The exact object just handed to setActiveParts, held until it lands: the
  // auto-range effect below (same source-order pass) still closes over the
  // PRE-seed `activeParts` the instant this effect calls setActiveParts — a
  // plain boolean latch can't tell that apart from "nothing to seed" (both are
  // seededHandsRef.current===true by the time the auto-range effect runs in the
  // same pass). Comparing against this ref's identity can: it stays !== the
  // rendered `activeParts` for exactly one extra pass, then becomes ===.
  const pendingHandSeedRef = useRef(null);
  // Session-scoped "the user already made a manual choice" latch (review fix
  // round 1): set by the manual hand handlers (onHandsChange, onCyclePart)
  // below, in ANY mode — a Listen-mode toggle counts. Without this, a user who
  // picks their hands manually before ever opening Learn gets silently
  // overridden the instant Learn seeds from the resolved preference.
  const userTouchedHandsRef = useRef(false);
  useEffect(() => {
    // !prefsLoaded: the prefs GET is a fresh round-trip per user switch while
    // OSMD engraving is pure client-side after mount, so a fast score can
    // report notes before the real per-user learnHands resolves — wait for it
    // rather than seeding off the household default and latching there (review
    // fix round 1). Not a latch itself: this returns WITHOUT touching
    // seededHandsRef, so the effect simply re-fires once prefsLoaded flips true
    // (getPref's identity changes when prefs load, re-running this effect).
    if (mode !== 'learn' || seededHandsRef.current || !grandStaff || !prefsLoaded) return;
    if (restored.activeParts && typeof restored.activeParts === 'object') { seededHandsRef.current = true; return; }
    if (userTouchedHandsRef.current) { seededHandsRef.current = true; return; } // manual pick this session wins, same as a persisted one
    if (!layout.notes?.length) return;
    seededHandsRef.current = true;
    const pref = getPref('learnHands', smCfg.learn.defaultHands);
    if (pref !== 'rh' && pref !== 'lh') return; // 'both' is already the default
    const staffHasNotes = (s) => layout.notes.some((nte) => nte.staff === s);
    const want = pref === 'rh' ? 0 : 1;
    const target = staffHasNotes(want) ? want : staffHasNotes(want === 0 ? 1 : 0) ? (want === 0 ? 1 : 0) : null;
    if (target == null) return;
    const next = { 0: target === 0, 1: target === 1 };
    pendingHandSeedRef.current = next;
    setActiveParts(next);
  }, [mode, grandStaff, layout.notes, restored.activeParts, getPref, smCfg, prefsLoaded]);
  useEffect(() => {
    seededHandsRef.current = false;
    pendingHandSeedRef.current = null;
    userTouchedHandsRef.current = false;
  }, [scoreMeta.id]);

  // Learn landing (wave-3 B): pick the frontier window when Learn is entered
  // without a range. Runs once per Learn entry — the learnAutoRef arms on entry
  // and disarms after the pick (or when the user sets a range themselves).
  const learnAutoRef = useRef(false);
  useEffect(() => { if (mode === 'learn' && !roadmapLearn && !focus) learnAutoRef.current = true; else learnAutoRef.current = false; }, [mode, roadmapLearn]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (roadmapLearn || !learnAutoRef.current || mode !== 'learn' || focus || !layout.measures?.length || !practiceLoaded) return;
    // Wait for a hand-preference seed requested THIS pass (above) to actually
    // land in `activeParts` — picking now would read the pre-seed value and
    // frontier off the wrong hands' practice history (audit: wave-3 E).
    if (pendingHandSeedRef.current && pendingHandSeedRef.current !== activeParts) return;
    learnAutoRef.current = false;
    const bucket = bucketOf(grandStaff, activeParts);
    const passes = practice?.measures
      ? layout.measures.map((m) => practice.measures[String(m.index)]?.[bucket]?.passes ?? 0)
      : null;
    const picked = pickLearnRange({ sections, measures: layout.measures, steps: layout.steps, activeParts, passesByMeasure: passes });
    focusOriginRef.current = 'auto';
    setFocus({ kind: 'custom', inMeasure: picked.inMeasure, outMeasure: picked.outMeasure });
    setLoopOn(true); // the landing IS the gate state — ready to play
    logger.info('score.learn.auto-range', { ...picked });
  }, [mode, roadmapLearn, focus, layout.measures, layout.steps, practiceLoaded, practice, activeParts, grandStaff, sections, logger]);

  // An arm must not outlive the user's intent. `arming` gates the seek branch of
  // onScoreClick, so a forgotten arm silently disables tap-to-seek — one user
  // armed, played for 30s, tapped to seek and got a 10-measure loop (audit H4b).
  useEffect(() => {
    if (!arming) return undefined;
    const t = setTimeout(() => {
      setArming(null);
      logger.info('score.loop.arm-expire', { edge: arming });
    }, SELECT_IDLE_MS);
    return () => clearTimeout(t);
  }, [arming, logger]);
  const onCancelArm = useCallback(() => setArming(null), []);

  const onClearFocus = useCallback(() => {
    setArming(null);
    stopForMatrixChange(); // clearing the range is a matrix change — stop, don't jump
    setFocus(null);
    logger.info('score.focus.clear', {});
  }, [stopForMatrixChange, logger]);
  // Endpoint labels for the bar's LoopGroup: 1-based measure numbers (indices are
  // 0-based internally), undefined when no range is set so the mark buttons stay
  // icon-only until there is something to show.
  const inLabel = focus ? `m${focus.inMeasure + 1}` : undefined;
  const outLabel = focus ? `m${focus.outMeasure + 1}` : undefined;

  // ── Bar handlers ──────────────────────────────────────────────────────────────
  const onMode = useCallback((id) => {
    if (id === mode) return;
    resumeAfterRef.current = null; // a mode change supersedes a pending rebuild-resume
    countIn.cancel();            // a mode change aborts a pending count-in
    setLearnDone(false);         // the Learn completion card belongs to Learn only
    flushPlaybackNow();          // leaving a Polish/Listen run
    if (mode === 'learn') flushFollowNow();
    const hadSound = soundingRef.current.size > 0;
    const wasPlaying = !!transportRef.current?.playing;
    transport.stop();
    setRunActive(false);         // …and so does the run itself (see runActive)
    // A mode change ends the run outright, so its whole-piece claim dies with it —
    // otherwise an arm taken in Listen/Learn (which also start runs at step 0) would
    // still be standing when Polish is entered mid-piece and played to the end (§H).
    runEligibleRef.current = false;
    // Same guard as stopForMatrixChange: silenceScheduled() arms a delayed CC123
    // unconditionally, and a silent mode switch (e.g. leaving Learn's gate while
    // holding keys) must not cut the PLAYER's notes. Flush only when the kiosk
    // itself was sounding; silence() self-guards on the ledger.
    if (hadSound || (sendsAudio && wasPlaying)) silenceScheduled(); else silence();
    setStruck(() => new Set());
    clearInks();                 // wet ink belongs to the mode it was played in (wave-3 D)
    // Loop/focus is Learn-only state (wave-3 §0): only Learn keeps a range. Listen
    // is a jukebox and Polish grades whole-piece runs, so entering either releases
    // the range AND the loop toggle (the wave-2 "loop follows the ladder" semantics
    // are deliberately reversed). Loop-arming always resets.
    if (id !== 'learn') { setFocus(null); setLoopOn(false); }
    // Listen's free-running click is session-local to the Listen visit itself
    // (mirrors learnClick's never-persisted discipline, wave-3 G): leaving
    // Listen ends that session, so a walk-up back into Listen never inherits a
    // ticking room it didn't start.
    if (mode === 'listen' && id !== 'listen') setListenClick(false);
    setArming(null);              // a mode change abandons a pending endpoint arm
    // Leaving Polish: drop the run summary + grades (they belong to that run).
    setSummaryOpen(false); setGrades({});
    // Learn is a from-the-top (or from-the-loop) exercise: entering it should not
    // strand the user wherever the Listen playhead stopped (audit H3.3) — one
    // field session entered Learn at step 32, mid-piece, with nothing on screen
    // to explain why the cursor was there.
    // NOTE: lastAdvanceRef is deliberately NOT stamped here. The mode effect
    // (`if (mode === 'learn') lastAdvanceRef.current = performance.now()`) runs
    // after this handler's state commits, so its stamp would overwrite one taken
    // here anyway — and a post-commit stamp is the more honest reference point
    // for Learn's pacing telemetry (audit M5a).
    if (id === 'learn') {
      const home = homeStep(rangeRef.current);
      setStep(home);
      if (home === 0) showTopRef.current();
    }
    setMode(id); // keyboard visibility follows the new mode automatically (M2)
    logMode({ mode: id });
    tapIntent('mode');
  }, [mode, flushPlaybackNow, flushFollowNow, transport, silenceScheduled, silence, sendsAudio, logMode, countIn, clearInks, tapIntent]);

  // Listen tempo: clamp to a sane playable range (0.25×–2×). Timeline rescales via
  // the playTimeline memo; the transport reads the new timings on its next tick.
  const onTempo = useCallback((v) => {
    const n = Number(v);
    // A tempo change mid-run voids this run's tier best (wave-3 H): half the piece
    // at 60% and half at 100% is not a score at either speed. Scoped to an ACTIVE
    // run — a tempo picked before Play (or during the count-in, before onGo) is
    // simply the tempo the run will be played at, and must not poison it.
    if (runActiveRef.current) runMixedRef.current = true;
    // `mixed` alone is not enough: `runActive` is FALSE across a manual pause and
    // across a rebuild gap, so a tempo change taken there slips past it and the
    // resume re-captures the tier at the NEW speed — half the piece banked as if
    // it had all been played at the new tempo (§H). A run is "in flight or merely
    // suspended" whenever the transport is running, a rebuild-resume is pending, or
    // grades from this run are already on the board; in all three cases the change
    // costs the run its whole-piece claim. A tempo change with a CLEAN board (or
    // after a completed run, whose next Play re-arms from step 0) costs nothing.
    if (runActiveRef.current || resumeAfterRef.current || Object.keys(gradesRef.current).length > 0) {
      runEligibleRef.current = false;
    }
    setTempoMult(Number.isFinite(n) ? Math.min(2, Math.max(0.25, n)) : 1);
  }, []);

  // A zoom / flow / transpose change re-engraves, and while the transport is running
  // the geometry extraction is DEFERRED (holdExtraction) — so the sheet would repaint
  // in the new key/size while the audio kept playing the stale one and the cursor
  // vanished (audit H2). Pause + flush first so sound and sheet never diverge.
  // Same shape for an audio-plane part/hand change in Listen, which rebuilds the note timeline. Neither
  // is a stop request, so both arm the resume (see the resume effect above).
  const pauseForRebuild = useCallback((reason) => {
    if (!transportRef.current?.playing) return;
    transport.pause();
    // The evaluator must not stay armed across the rebuild gap: the cursor can be
    // moved (tap-seek) while nothing is playing, and an armed evaluator would read
    // that as an end-of-measure. The resume re-arms it (see runActive).
    setRunActive(false);
    // Polish runs a SILENT step timeline — a mid-run view change (zoom/flow/
    // transpose) must not panic a piano the kiosk never played through while
    // the player is holding keys. Only the audio plane needs the delayed flush.
    if (sendsAudio || soundingRef.current.size) silenceScheduled(); else silence();
    flushPlaybackNow();
    resumeAfterRef.current = { step: stepRef.current };
    setResumeTick((t) => t + 1);
    logger.info('score.viewchange.pause', { reason, step: stepRef.current });
  }, [transport, silenceScheduled, silence, sendsAudio, flushPlaybackNow, logger]);

  const pauseForViewChange = useCallback(() => pauseForRebuild('view'), [pauseForRebuild]);

  // Listen key transpose: clamp to ±7 semitones (one fifth either way). The renderer
  // re-engraves in the new key and re-extracts pitches, so both the notation and the
  // performed/highlighted notes move together.
  const onTranspose = useCallback((v) => {
    pauseForViewChange();
    voidCycle(); // a key change breaks a Learn cycle in progress (wave-3 C)
    const n = Math.round(Number(v));
    const clamped = Number.isFinite(n) ? Math.min(7, Math.max(-7, n)) : 0;
    setTranspose(clamped);
    logTranspose({ semitones: clamped });
    tapIntent('transpose');
  }, [logTranspose, pauseForViewChange, tapIntent, voidCycle]);

  // Zoom (Size) — pause a running transport before the re-engrave (H2).
  // Never past the largest size that shows a whole system (maxScale, further down).
  const onScaleStep = useCallback((v) => { pauseForViewChange(); setScale(Math.min(v, maxScaleRef.current)); }, [pauseForViewChange]);
  onScaleStepRef.current = onScaleStep;
  const onManualScale = useCallback((value) => {
    setManualSize(true);
    onScaleStep(value);
  }, [onScaleStep]);

  const reset = useCallback(() => {
    resumeAfterRef.current = null; // Restart supersedes a pending rebuild-resume
    setArming(null);        // Restart means the user is done arming a loop
    countIn.cancel();       // reset aborts a pending count-in
    setLearnDone(false);    // fresh pass — close the completion card
    // Restart abandons the in-progress immutable attempt and returns to the
    // in-point; the replacement attempt starts with fresh evidence.
    beginLearnLapRef.current?.();
    transport.stop();
    setRunActive(false);    // Restart ends the current run (see runActive)
    runEligibleRef.current = false; // …and its whole-piece claim; the next Play re-arms from home (§H)
    if (sendsAudio) silenceScheduled();
    flushPlaybackNow();
    const home = homeStep(rangeRef.current); // loop in-point when a loop is active (audit L5)
    // Restart emitted nothing at all, so the most-pressed control in the mode was
    // only inferable from a statistical artifact in the stats records (audit T1).
    logger.info('score.transport.restart', { from: stepRef.current, to: home, mode });
    tapIntent('restart');
    setStep(home);
    setStruck(() => new Set());
    setGrades({});          // a fresh run clears the previous grades…
    setSummaryOpen(false);  // …and closes any open summary
    setSummaryRun(null);    // …and forgets the run that summary reported
    // The cursor-follow effect turns to the new step; a reset that leaves the
    // step where it was (already at the top) still turns back to the first page.
    if (home === 0) showTopRef.current();
  }, [transport, mode, sendsAudio, silenceScheduled, flushPlaybackNow, countIn, logger, tapIntent]);

  // Run summary Replay: reset the run (clears grades + closes the panel).
  const onReplaySummary = useCallback(() => { reset(); }, [reset]);
  const onCloseSummary = useCallback(() => setSummaryOpen(false), []);

  // Learn completion card actions: another pass (reset, stay in Learn) or move up
  // the ladder to Polish (any practice range carries via J3).
  const onLearnReplay = useCallback(() => { setLearnDone(false); setStep(0); setStruck(() => new Set()); showTopRef.current(); }, []);
  const onLearnPolish = useCallback(() => { setLearnDone(false); onMode('polish'); }, [onMode]);

  // Run summary "Drill worst section": set the practice range to the heaviest
  // trouble span and drop into Learn to work it slowly (audit J6). Switch mode
  // FIRST (learn↔polish keeps focus per J3), then set the range so it survives.
  const onDrillWorst = useCallback(() => {
    const span = findWorstAssessmentSpan(gradesRef.current);
    if (!span) return;
    setSummaryOpen(false);
    onMode('learn');
    focusOriginRef.current = 'drill';
    setFocus({ kind: 'custom', ...span });
    setLoopOn(true); // a freshly-picked range always starts looping (audit L2 follow-up) — drilling the worst section must loop it even if a prior loop was toggled off
    logger.info('score.drill.worst', span);
  }, [onMode, logger]);
  // The Drill button only makes sense when there's a trouble span to drill.
  const drillable = useMemo(() => findWorstAssessmentSpan(grades) != null, [grades]);

  // ── Polish tempo tiers: live readout + summary props (wave-3 H) ──────────────
  // The bar's score prefix. Derived from `grades`, so it moves on a per-MEASURE
  // cadence (not per step) — and it is consumed by the bar SHELL, which already
  // re-renders per step, so the memoized clusters keep bailing out. Reads the
  // RUN's tier (runTierRef, frozen at Play), never the live knob: a mid-run
  // change voids the run (runMixedRef), and its readout then shows the plain
  // base — re-labeling (or ×1.25-ing) a voided run would grade a tier it never
  // ran. tempoMult stays a dependency so the change that flips those refs also
  // recomputes this.
  const scoreLabel = useMemo(() => {
    if (mode !== 'polish') return null;
    const base = runScore(grades);
    if (base == null) return null;
    return `${displayScore(base, runMixedRef.current ? null : runTierRef.current)}%`;
  }, [mode, grades, tempoMult]); // eslint-disable-line react-hooks/exhaustive-deps -- tempo changes mutate run refs before render
  // Which hands bucket the run belongs to — the same key the completion path banks
  // under, so the strip always shows the bests the next completion would beat.
  const polishBucket = bucketOf(grandStaff, activeParts);
  // The panel shows the score the snapshot was built with — the same number the
  // summary log shipped and the completion path banked. Not recomputed here: a
  // second derivation is a second chance to disagree.
  const summaryScore = summaryRun?.score ?? null;

  // Stable toggles for the transport bar. Passing fresh inline arrows here would
  // defeat React.memo on the bar's expensive body (parts/chips/popovers), so the
  // whole bar would reconcile on every cursor-step advance. Functional updaters →
  // empty deps → stable identity → the memoized body bails per step.
  const onToggleKeyboard = useCallback(() => {
    kbOverrideRef.current[mode] = !keyboardVisible; // remember the explicit choice for THIS mode
    setKbTick((t) => t + 1);
  }, [mode, keyboardVisible]);
  const onToggleClick = useCallback(() => {
    if (mode === 'learn') setLearnClick((v) => !v); // free-run, session-local
    else if (mode === 'listen') setListenClick((v) => !v); // free-run, session-local (wave-3 G)
    else {
      // A click toggled while a Polish run is in flight or suspended means the
      // metronome did not sound for the whole run: no gem or diamond for it.
      if (runActiveRef.current || resumeAfterRef.current || Object.keys(gradesRef.current).length > 0) runClickRef.current = false;
      setClickOn((v) => !v); // Polish arm state, persisted
    }
  }, [mode]);
  // Flip looping on/off IN PLACE — the range stays defined (its brackets keep
  // showing) but wrap/clamp/home-step stop treating it as a boundary. In Learn
  // this changes only whether the authored focus wraps, so it
  // stops whatever was running and silences first; turning it ON also parks the
  // cursor on the in-point, because that is where the gated pass begins. Turning
  // it OFF leaves the cursor exactly where it was. Neither direction auto-plays.
  const onToggleLoop = useCallback(() => {
    const next = !loopOnRef.current;
    stopForMatrixChange();
    setLoopOn(next);
    if (next && focus && layout.measures) {
      const r = rangeSteps(layout.measures, focus);
      if (r) { setStep(r[0]); setStruck(() => new Set()); lastAdvanceRef.current = performance.now(); }
    }
    logger.info('score.loop.on', { on: next });
  }, [stopForMatrixChange, focus, layout.measures, logger]);

  const toggleRun = useCallback(() => {
    resumeAfterRef.current = null; // an explicit play/pause supersedes a pending rebuild-resume
    setArming(null); // starting/stopping a run means the user is done arming a loop
    // A second tap during the count-in aborts it (never reaches the transport).
    if (countIn.active) { countIn.cancel(); logger.info('score.countin.cancel', { via: 'toggle' }); return; }
    if (transport.playing) {
      // A paused Polish run is still a run: grade what was played and show the
      // summary. Without this a user who works a passage and stops gets nothing
      // at all — no grade, no summary, no reason to come back (audit: Polish).
      // MUST run before transport.pause(): the evaluator's `enabled` is derived
      // from transport.playing, and finalize early-returns once it goes false.
      if (mode === 'polish') openRunSummaryRef.current?.(finalizeRef.current?.());
      transport.pause();
      setRunActive(false);
      if (sendsAudio) silenceScheduled();
      flushPlaybackNow();
      logger.info('score.transport.pause', { step: stepRef.current });
      tapIntent('transport-pause');
    } else {
      // A quick pause→resume must cancel the pending delayed panic — otherwise it
      // fires ~lookahead+60ms INTO the resumed run and cuts whatever's sounding.
      // (toggleRun is the only resume entry point; reset()/onDone stop the
      // transport first, so their pending panic is harmless.)
      clearTimeout(flushTimerRef.current);
      // Count the user in when they're expected to PLAY: Polish always (the beat is
      // graded — audit J1). Listen never counts in (wave-3 A: the kiosk performs the
      // active hands — it's a jukebox, not a play-along) — onGo starts the transport;
      // Listen always plays immediately.
      const countUserIn = mode === 'polish';
      if (countUserIn) {
        // Log the PLAN, not the meter: at fast tempi the pulse coarsens and the
        // count-in may run extra bars, so the time signature no longer tells a log
        // reader how many clicks were heard or how long the wait was. `bpm` and
        // `tempoMult` come AFTER the spread — the plan has no such keys today, and
        // this keeps it that way if it ever grows them.
        // Polish never holds a loop (`range` is Learn-only), so the cursor IS the
        // start step: a run at step 0 is a run from the top.
        const plan = polishCountIn(countInPlan({ beats: parsed?.timeSig?.beats, bpm: tempoMap[0]?.bpm, tempoMult }), {
          fromTop: stepRef.current === 0, measures: layoutRef.current?.measureMap,
          firstOnsetQuarter: layoutRef.current?.steps?.[0]?.onsetQuarter ?? 0, timeSig: parsed?.timeSig,
        });
        const planned = countIn.start({ ...plan, leadMs: clickLead.leadMs });
        // The run will start at the cursor ON the count's last beat: anchor the click to that now,
        // so its first graded beat is scheduled ahead like every other (none during the count).
        if (Number.isFinite(planned?.goPerf)) {
          const startPos = (stepTimeline[stepRef.current]?.t ?? 0) / tempoMult;
          setPolishClick({ anchorMs: epochOfPerf(planned.goPerf - startPos), notBeforeMs: epochOfPerf(planned.goPerf) });
        }
        logger.info('score.countin.start', { mode, ...plan, bpm: tempoMap[0]?.bpm, tempoMult });
      } else {
        // Play always starts INSIDE an active loop (audit L6) — clamp a cursor
        // left outside the range to its in-point before seeking.
        const startStep = rangeRef.current ? clampStepToRange(stepRef.current, rangeRef.current) : stepRef.current;
        if (startStep !== stepRef.current) setStep(startStep);
        runTierRef.current = tierOf(tempoMult); // the no-count-in start path (wave-3 H)
        runMixedRef.current = false;
        runTempoRef.current = tempoMult;
        runClickRef.current = clickForStart(startStep);
        if (startStep === 0) runEligibleRef.current = true; // one-way arm — see runEligibleRef
        transport.seek((stepTimeline[startStep]?.t ?? 0) / tempoMult);
        setRunActive(true);
        transport.play();
        logger.info('score.transport.play', { step: startStep, mode, bpm: tempoMap[0]?.bpm, tempoMult });
        tapIntent('transport-play');
      }
    }
    // NOTE: reads the live cursor via `stepRef.current` (mirrors `step`), NOT the
    // `step` closure — so `step` is deliberately OUT of the dep array.
  }, [countIn, transport, mode, sendsAudio, silenceScheduled, flushPlaybackNow, logger, stepTimeline, tempoMap, tempoMult, parsed, tapIntent, clickLead]);

  // Remote-play auto-start: once the score is engraved and the transport is
  // ready, press play exactly the way a finger would (same toggleRun, same
  // count-in rules). One-shot — a user pausing afterwards stays paused.
  // ONE TAP TO HEAR IT (2026-11-30). Choosing Listen in the mode sheet, the Learn path's Listen, or a tap on
  // the music while Listen is stopped plays at once, the way a finger on Play would (same toggleRun). The
  // first two play from the top. A request waits for Listen mode, an engraved score and a stopped transport,
  // and lapses after LISTEN_PLAY_WAIT_MS so a late commit never starts music nobody asked for any more.
  const [listenPlay, setListenPlay] = useState(null);
  const requestListenPlay = useCallback((via, { fromTop = false } = {}) => {
    if (fromTop) setStep(0);
    setListenPlay({ via, at: Date.now() });
  }, []);
  const requestListenPlayRef = useRef(requestListenPlay);
  requestListenPlayRef.current = requestListenPlay;
  useEffect(() => {
    if (!listenPlay) return;
    if (mode !== 'listen' || Date.now() - listenPlay.at > LISTEN_PLAY_WAIT_MS) { setListenPlay(null); return; }
    if (!(events.length > 0 && layoutFresh) || running) return;
    setListenPlay(null);
    logger.info('score.listen.play-request', { scoreId: scoreMeta.id, via: listenPlay.via, step: stepRef.current });
    toggleRun();
  }, [listenPlay, mode, events.length, layoutFresh, running, toggleRun, logger, scoreMeta.id]);
  const onModePick = useCallback((id) => {
    const playNow = id === 'listen' && mode !== 'listen';
    onMode(id);
    if (playNow) requestListenPlay('mode-sheet', { fromTop: true });
  }, [mode, onMode, requestListenPlay]);
  const hearPiece = useCallback(() => {
    onMode('listen');
    requestListenPlay('learn-path', { fromTop: true });
  }, [onMode, requestListenPlay]);

  const autoStartedRef = useRef(false);
  useEffect(() => {
    if (!autoplayMode || autoStartedRef.current) return;
    if (!(events.length > 0 && layoutFresh) || running) return;
    autoStartedRef.current = true;
    logger.info('score.autoplay', { play: autoplayMode });
    toggleRun();
  }, [autoplayMode, events.length, layoutFresh, running, toggleRun, logger]);

  // Toggle a staff's active state — the chip fallback for >2 staves. One branch,
  // every mode (wave-3 A): Learn/Polish need ≥1 active staff or the all-notes rule
  // can never be satisfied (the cursor would deadlock); Listen needs ≥1 too, or the
  // kiosk would have nothing left to perform / resume into. Refuse to turn off the
  // last active staff.
  const onCyclePart = useCallback((staff) => {
    const activeCount = parts.reduce((c, p) => c + (activeParts[p.staff] ? 1 : 0), 0);
    if (activeParts[staff] && activeCount <= 1) return; // keep the last staff on
    userTouchedHandsRef.current = true; // a manual pick outranks the hand-preference seed (review fix round 1)
    voidCycle(); // an active-parts change breaks a Learn cycle in progress (wave-3 C)
    // In Polish the hands ARE the bucket a best is banked under (§H): measures
    // graded with both hands must never bank as an rh-only best. The next Play from
    // step 0 re-arms, so a change made between runs costs nothing.
    if (mode === 'polish') runEligibleRef.current = false;
    if (sendsAudio) {
      // Changing the active-part map mid-flight invalidates the NOTE timeline —
      // pause, flush, and silence so a stale schedule doesn't drone, then resume
      // where we were (audit H5: the music dying on the spot read as a broken
      // button). Learn and Polish are silent.
      pauseForRebuild('part');
      silenceScheduled(); // also flush when nothing was playing (a stale schedule may still be queued)
    }
    setActiveParts((a) => ({ ...a, [staff]: !a[staff] }));
    logger.info('score.active-part', { staff, on: !activeParts[staff] });
    tapIntent('active-part');
  }, [mode, sendsAudio, pauseForRebuild, silenceScheduled, logger, activeParts, parts, tapIntent, voidCycle]);

  // Grand-staff (2 staves) fast path: a single segmented control instead of chips.
  // One variant, every mode (wave-3 A) — value + handler map to activeParts alone.
  // Staff 0 = RH, 1 = LH (activeParts.js convention). `grandStaff` itself is
  // hoisted up near `parts` (Learn-cycle bucketOf needs it earlier).
  const handsValue = activeParts[0] && activeParts[1] ? 'both' : activeParts[0] ? 'rh' : 'lh';
  const onHandsChange = useCallback((v) => {
    // Both/RH/LH → which staves are active. Always ≥1 active (never deadlocks).
    userTouchedHandsRef.current = true; // a manual pick outranks the hand-preference seed (review fix round 1)
    setActiveParts({ 0: v !== 'lh', 1: v !== 'rh' });
    voidCycle(); // a hand-toggle change breaks a Learn cycle in progress (wave-3 C)
    if (mode === 'polish') runEligibleRef.current = false; // the hands are the bucket — see onCyclePart (§H)
    if (sendsAudio) {
      // A hand change mid-flight invalidates the NOTE timeline (Listen and Learn's
      // Listen performs it — pause, flush, and silence so
      // a stale schedule doesn't drone, then resume where we were (audit H5: the
      // music dying on the spot read as a broken button).
      pauseForRebuild('part');
      silenceScheduled();
    }
    logger.info('score.hands', { value: v });
    tapIntent('hands');
  }, [mode, sendsAudio, pauseForRebuild, silenceScheduled, logger, tapIntent, voidCycle]);

  // Surface the hands split after the cursor has sat on one multi-note step for a
  // while. Only when a split would actually help: a grand staff, both hands
  // active, and this step genuinely needs both.
  const [stuckOpen, setStuckOpen] = useState(false);
  const stuckDismissedRef = useRef(false);
  useEffect(() => { setStuckOpen(false); }, [step, mode]);
  useEffect(() => {
    if (mode !== 'learn' || stuckDismissedRef.current) return undefined;
    const staves = new Set((steps[step]?.notes || []).filter((n) => activeParts[n.staff]).map((n) => n.staff));
    if (!grandStaff || staves.size < 2) return undefined;
    const t = setTimeout(() => {
      setStuckOpen(true);
      logger.info('score.learn.stuck-prompt', { step, staves: staves.size });
    }, STUCK_PROMPT_MS);
    return () => clearTimeout(t);
  }, [mode, step, steps, activeParts, grandStaff, logger]);

  const onStuckPick = useCallback((v) => {
    setStuckOpen(false);
    onHandsChange(v);
    logger.info('score.learn.stuck-resolved', { value: v });
  }, [onHandsChange, logger]);
  const onStuckDismiss = useCallback(() => {
    setStuckOpen(false);
    stuckDismissedRef.current = true; // asked and answered — don't nag for the rest of the session
    logger.info('score.learn.stuck-dismissed', {});
  }, [logger]);

  // ── Load timing (best-effort) ───────────────────────────────────────────────
  // Measured: fetch ms (from SheetMusic.jsx via score.fetchMs) + open→ready total
  // here. Fires once per document (re-engraves from zoom/flow don't re-log).
  const openTsRef = useRef(performance.now());
  const readySentRef = useRef(false);
  const firstSessionRef = useRef(true);
  // Splash: the sidecar scan covers the stage until the engraving is ready (onReady),
  // so the user sees the score's artwork instead of a blank paper during the ~1-2s engrave.
  const [engraveReady, setEngraveReady] = useState(false);
  // A new score opens in its written key (mirror the other per-score resets).
  useEffect(() => {
    openTsRef.current = performance.now(); readySentRef.current = false; setEngraveReady(false); setTranspose(0);
    // Open a fresh per-run session log for this document (bounds the JSONL file);
    // all subsequent events (load / follow / polish / focus / mode / transpose) land in it.
    // The sessionLog child logger already opened a session file at mount
    // (Logger.js:218), so opening another here would strand the first as a
    // 416-byte orphan — seven of them are in the field log directory (audit L1).
    // Only a SUBSEQUENT document needs a fresh file.
    if (firstSessionRef.current) firstSessionRef.current = false;
    else startSession(scoreMeta.id);
    // A new document resets the practice range (measure indices don't carry over).
    setFocus(null);
    setArming(null);
    clearInks(); // ink marks are pinned to the OLD engraving's geometry (wave-3 D)
  }, [scoreMeta.musicXml]); // eslint-disable-line react-hooks/exhaustive-deps
  const onReady = useCallback(() => {
    setEngraveReady(true); // lift the splash — the sheet is engraved
    if (readySentRef.current) return;
    readySentRef.current = true;
    logLoad({
      fetchMs: Math.round(scoreMeta.fetchMs || 0),
      openToReadyMs: Math.round(performance.now() - openTsRef.current),
    });
  }, [logLoad, scoreMeta.fetchMs]);

  // The band keeps its mode colour; lit NOTEHEADS get a fixed near-black ink
  // (wave-2 A): visibly "current", nothing louder.
  // The cursor band says "you are here" — the same thing in every mode, so it is
  // one neutral slate rather than the mode accent. It used to be green in Learn,
  // which is now the colour of a correctly played note; the band must not compete
  // for that meaning. The mode is already named in the breadcrumb.
  const cursorColor = CURSOR_BAND;

  // Teleport (don't sweep diagonally) when the cursor crosses to a new system.
  const jump = current != null && prevTopRef.current != null && Math.abs(current.top - prevTopRef.current) > 1;
  useEffect(() => { prevTopRef.current = current?.top ?? null; }, [current]);

  // Keyboard target set: Listen → none (the kiosk performs the active hands —
  // wave-3 A retires play-along targets; nothing is "yours"). Polish → the
  // bouncing-ball expected notes (an auto demo, fine to show). Learn → NOTHING
  // until a wrong attempt reveals it (reading-first; see revealKeys). Perform →
  // no keyboard (hidden entirely).
  const targetNotes = mode === 'polish'
    ? expectedMidisAtStep(steps[step], activeParts)
    : mode === 'learn' && revealKeys
      ? expectedMidisAtStep(steps[step], activeParts)
      : null;

  // Lit (green "hit") noteheads. Learn/Listen fill `struck` as notes are struck /
  // sounded (unchanged). Polish has no note_on transport events, so nothing
  // would ever light — instead light every active-staff note at the current onset
  // (the bouncing ball), recomputed as `step` advances. expectedMidisAtStep
  // tolerates an undefined step.
  const litNotes = mode === 'polish'
    ? expectedMidisAtStep(steps[step], activeParts)
    : struck;

  // Per-step cursor boxes (same offset-space as the cursor). Shared geometry for
  // the measure-grade wash (Polish) and the range tint / ticks / drag handles
  // (Learn), so it's computed whenever any of them could draw.
  const showGrades = mode === 'polish';
  // Learn-only (wave-3 F): Polish lost the loop in the state matrix (Task 9), so a
  // range tint there would advertise a control Polish does not have.
  const showFocusLayer = mode === 'learn';
  const stepBoxes = useMemo(
    () => ((showGrades || showFocusLayer) ? events.map((e) => ({ x: e.x, top: e.top, bottom: e.bottom })) : []),
    [showGrades, showFocusLayer, events],
  );

  // Which system is the cursor on? The cursor box spans the whole grand staff, so
  // its vertical midpoint lands inside one system's band. Same rule pushInk uses —
  // the wet ink and the live input must not disagree about where the cursor is.
  const cursorSystem = useMemo(() => {
    const cur = events?.[step];
    const boxes = layout.staffBoxes || [];
    if (!cur || !boxes.length) return 0;
    const mid = (cur.top + cur.bottom) / 2;
    return boxes.find((b) => mid >= b.top - b.lineSpacing * 3 && mid <= b.top + b.lineSpacing * 7)?.system ?? 0;
  }, [events, step, layout.staffBoxes]);

  // Staves the user has deselected — dimmed in every interactive mode (wave-3 A).
  const dimmedStaves = useMemo(
    () => parts.filter((p) => !activeParts[p.staff]).map((p) => p.staff),
    [parts, activeParts],
  );

  // The score's approved Learn file (fetched by NotationScore before this mounts).
  // Its segments apply only to the exact XML they were approved against: a file
  // written for another revision of the score falls back to generated segments.
  const learnFileSegments = scoreMeta.learnFile?.segments;
  const learnFileHasSegments = Array.isArray(learnFileSegments) && learnFileSegments.length > 0;
  const learnFileMatches = learnFileHasSegments && scoreMeta.learnFile.contentSha256 === fingerprint.contentSha256;
  const scoreFile = useMemo(
    () => (learnFileMatches ? { segments: learnFileSegments } : undefined),
    [learnFileMatches, learnFileSegments],
  );
  // The player, for their own Learn layer (`sheetmusic.learners.<id>.testOutFirst`, Stage 6): the coach's profile is the same user.
  const { currentUser: learnUserId } = usePianoUser();
  const learnPlan = useMemo(() => resolveLearnPlan({
    defaults: config?.sheetmusic?.learn,
    category: config?.sheetmusic?.learn?.categories?.[scoreMeta.category],
    scoreFile,
    piece: config?.sheetmusic?.learn?.pieces?.[scoreMeta.id],
    user: learnUserLayer({ user: config?.user?.piano?.learn, learners: config?.sheetmusic?.learners, userId: learnUserId ?? null }),
    userPiece: config?.user?.piano?.learn?.pieces?.[scoreMeta.id],
    score: {
      id: scoreMeta.id, measures: layout.measures, steps: layout.steps, sections,
      tempoMap: layout.tempoEntries, tempo: parsed?.tempo,
    },
  }), [config, learnUserId, layout.measures, layout.steps, layout.tempoEntries, parsed?.tempo, scoreFile, scoreMeta.category, scoreMeta.id, sections]);
  const coachPlan = useMemo(() => createCoachPlan({ scoreId: scoreMeta.id, fingerprint,
    segments: learnPlan.segments, authoredLadder: learnPlan.authoredLadder, tempoMap: learnPlan.tempoMap, certification: learnPlan.certification, goldLadder: learnPlan.goldLadder, freshness: learnPlan.freshness }),
    [scoreMeta.id, fingerprint, learnPlan]);
  const coach = useLearnCoach({ plan: coachPlan, legacy: practice ?? {} });
  // Per-learner drill help (`sheetmusic.learners.<id>`): lit keys, wrong-note ghosts. See learnerAssist.js.
  const learnerAssist = useMemo(() => resolveLearnerAssist(config?.sheetmusic?.learners, coach.profileId), [config?.sheetmusic?.learners, coach.profileId]);
  // Who is playing, for the drill's status line (its avatar).
  const { currentProfile: learnProfile } = usePianoUser();
  const learnPlayer = useMemo(() => ({ id: coach.profileId, name: learnProfile?.id === coach.profileId ? learnProfile?.name ?? null : null }), [coach.profileId, learnProfile]);
  // Passages carry the path's letter (A, B, C…) as their number, so the badge on the score names the same thing the path does.
  const coachedPassages = useMemo(() => {
    let order = 0;
    return coach.projection.segments.map((passage) => ({ ...passage,
      ...(passage.kind === 'join' ? {} : { number: letterOf(order++) }),
      testedOut: passage.mastered, inProgress: passage.skills.some((skill) => skill.ready || skill.successes > 0) }));
  }, [coach.projection.segments]);
  const learnPassages = useMemo(() => {
    const compatible = compatibleLearnPassages(practice?.learn, learnPlan);
    const projected = learnPlan.segments.map((passage) => {
      const ladder = [...passage.ladder, learnPlan.testOut];
      const initial = projectLearnPassage({ passage, ladder });
      const progress = compatible?.[passage.id]
        ?? legacyLearnProgress(passage, initial.rungs, layout.measures, practice?.measures);
      const result = projectLearnPassage({ passage, ladder, progress });
      return { ...result, inProgress: result.rungs.some((rung) => rung.passCount > 0 && rung.state !== 'complete') };
    });
    return segmentNavigationState(projected, learnPlan.navigation);
  }, [layout.measures, learnPlan, practice]);
  const selectedPassageId = searchParams.get('learnPassage');
  const selectedPassage = (roadmapLearn ? coachedPassages : learnPassages).find((passage) => passage.id === selectedPassageId) ?? null;
  const [learnLaunch, setLearnLaunch] = useState(null);
  const [learnResult, setLearnResult] = useState(null);
  const [learnLaunchNonce, setLearnLaunchNonce] = useState(0);
  const [learnLaunchpadView, setLearnLaunchpadView] = useState('home');
  const [learnChoice, setLearnChoice] = useState(null);
  const [learnAchievement, setLearnAchievement] = useState(null);
  const [learnNotice, setLearnNotice] = useState(null);
  const customRange = practiceLoaded && validBarRange(practice?.customRange, layout.measures?.length ?? 0) ? practice.customRange : null;
  const updateLearnSelection = useCallback((passageId, rungId = null) => {
    setSearchParams((current) => {
      const next = new URLSearchParams(current);
      if (passageId) next.set('learnPassage', passageId); else next.delete('learnPassage');
      if (rungId) next.set('learnRung', rungId); else next.delete('learnRung');
      return next;
    }, { replace: true });
  }, [setSearchParams]);
  // On the office screen there is no score view behind the drill: leaving a unit goes back to the piece list.
  const exitKeyboardOnly = keyOnly?.onExit;
  const closeLearnPassage = useCallback(() => {
    if (exitKeyboardOnly) { exitKeyboardOnly('learn-back'); return; }
    updateLearnSelection(null);
  }, [updateLearnSelection, exitKeyboardOnly]);
  // The passage a rail tile or board card points at. It only shows those bars on
  // the score: `learnPassage` in the URL is what opens Learn.
  const [railPassageId, setRailPassageId] = useState(null);
  const [passageBoard, setPassageBoard] = useState(null); // null, or { focusId }
  const openLearnPassage = useCallback((passageId) => {
    // Back on the score, the rail button names the next recommended passage again.
    setRailPassageId(null); setPassageBoard(null);
    setSelectionPhase(null);
    setArmedSelectionEdge(null);
    setLearnLaunch(null); setLearnResult(null); setLearnLaunchpadView('home');
    updateLearnSelection(passageId, null);
  }, [updateLearnSelection]);
  const closeLearnLab = useCallback(() => {
    setLearnLaunch(null); setLearnResult(null);
    if (selectedPassage) updateLearnSelection(selectedPassage.id);
  }, [selectedPassage, updateLearnSelection]);
  const handleLearnUnavailable = useCallback((reason) => {
    const message = reason === 'passage-too-dense'
      ? 'This segment has too much music to fit. Try a shorter segment.'
      : reason === 'parts-empty'
        ? 'This segment has no notes for the selected part.'
        : 'This segment could not be opened. Choose another segment or try again.';
    setLearnNotice(message);
    setLearnLaunch(null);
    setLearnResult(null);
    closeLearnPassage();
  }, [closeLearnPassage]);
  useEffect(() => {
    if (!learnNotice) return undefined;
    const timer = setTimeout(() => setLearnNotice(null), 5000);
    return () => clearTimeout(timer);
  }, [learnNotice]);
  useEffect(() => {
    if (!learnAchievement) return undefined;
    // CSS animation events are absent when the OS requests reduced motion.
    // Keep the animation callback as an early exit, but always clear this
    // transient state independently so it can never become permanent chrome.
    const timer = setTimeout(() => setLearnAchievement(null), 1200);
    return () => clearTimeout(timer);
  }, [learnAchievement]);
  // A finished rung returns the learner to this segment's ladder. The next rung
  // is now available there, but starting another take remains an intentional
  // choice rather than an automatic jump into a new exercise.
  const advanceLearnRung = useCallback(() => closeLearnLab(), [closeLearnLab]);
  const masterLearnSegment = useCallback((segmentId) => {
    setLearnAchievement(segmentId);
  }, []);
  const selectedRange = useMemo(() => selectionPhase === 'in' ? null
    : selectionPhase === 'out' && selectionAnchor != null
      ? { inMeasure: selectionAnchor, outMeasure: selectionAnchor }
      : selectedPassage
      ? { inMeasure: selectedPassage.inMeasure, outMeasure: selectedPassage.outMeasure }
      : customRange, [selectionPhase, selectionAnchor, selectedPassage, customRange]);
  const commitCustomEdge = useCallback((edge, mi) => {
    if (!selectedRange || mi < 0) return;
    saveCustomRange(moveBarEdge(selectedRange, edge, mi));
    updateLearnSelection(null);
    setArmedSelectionEdge(null);
    setCustomResult(null);
  }, [selectedRange, saveCustomRange, updateLearnSelection]);

  useEffect(() => {
    if (learnPlan.configFallback) logger.warn('score.learn.config-fallback', { scoreId: scoreMeta.id });
  }, [logger, scoreMeta.id, learnPlan.configFallback]);

  // Once per score open: the verdict and count change only with the Learn file.
  const learnFileVerdict = !learnFileHasSegments ? null : learnFileMatches ? 'applied' : 'stale';
  const learnFileCount = learnFileHasSegments ? learnFileSegments.length : 0;
  useEffect(() => {
    if (learnFileVerdict === 'applied') {
      logger.info('score.learn.sidecar-applied', { scoreId: scoreMeta.id, segments: learnFileCount });
    } else if (learnFileVerdict === 'stale') {
      logger.warn('score.learn.sidecar-stale', { scoreId: scoreMeta.id });
    }
  }, [logger, scoreMeta.id, learnFileVerdict, learnFileCount]);

  // The poster rides along for the drill's status line (LearnLab), which leads with the piece.
  // The Learn file's fingerings ride with the score into the drill (LearnCoach -> LearnLab -> ExerciseRun -> ScorePassage),
  // where the child practises them; the server sends them only while they match this score.
  const learnScore = useMemo(() => ({ id: scoreMeta.id, title: meta.title, musicXml: scoreMeta.musicXml, splashImage: scoreMeta.splashImage || null, fingerings: scoreMeta.learnFile?.fingerings ?? null }), [meta.title, scoreMeta.id, scoreMeta.musicXml, scoreMeta.splashImage, scoreMeta.learnFile?.fingerings]);
  const learnSegmentMetadata = useMemo(() => Object.fromEntries(
    learnPlan.segments.map((segment) => [segment.id, { fingerprint: segment.fingerprint }]),
  ), [learnPlan.segments]);
  const activeLearnLaunch = learnLaunch;
  const activeLearnRung = activeLearnLaunch?.rung ?? null;
  const optionalCreditRung = activeLearnLaunch?.source === 'recommended'
    ? activeLearnRung : selectedPassage && activeLearnLaunch ? creditEligibleRung(selectedPassage, activeLearnLaunch) : null;
  const learnSessionOpen = Boolean(!roadmapLearn && mode === 'learn' && selectedPassage && activeLearnRung && !learnResult);
  const learnSession = learnSessionOpen ? (
      <LearnLab
        key={`${selectedPassage.id}:${activeLearnRung.id}:${learnLaunchNonce}`}
        player={learnPlayer}
        score={learnScore}
        revision={learnPlan.revision}
        segment={selectedPassage}
        segments={learnSegmentMetadata}
        rung={activeLearnRung}
        creditRung={optionalCreditRung ?? activeLearnRung}
        launchSource={activeLearnLaunch.source}
        creditEligible={Boolean(optionalCreditRung)}
        tempo={{ ...learnPlan.settings.tempo, tempoMap: learnPlan.tempoMap, tempoSource: learnPlan.tempoSource }}
        feedback={learnPlan.settings.feedback}
        onRecord={recordLearnRep}
        onClose={closeLearnLab}
        onChangePractice={(choice) => { setLearnChoice(choice); setLearnLaunchpadView('custom'); setLearnLaunch(null); setLearnResult(null); updateLearnSelection(selectedPassage.id); }}
        onRungPassed={advanceLearnRung}
        onMastered={masterLearnSegment}
        onFinished={(result) => setLearnResult({ ...result, source: activeLearnLaunch.source })}
        onUnavailable={handleLearnUnavailable}
      />
  ) : null;
  const customSession = mode === 'learn' && customRunOpen && customRange ? (
    <CustomLearnSession
      score={learnScore}
      range={customRange}
      measures={layout.measures}
      activeParts={activePartIds}
      assist={learnerAssist}
      onResult={(result) => { setCustomResult(result); setCustomRunOpen(false); }}
      onBack={() => setCustomRunOpen(false)}
    />
  ) : null;

  // The passage numbers stand above the staff, in paper the engraving keeps
  // clear for them (see PASSAGE_NUMBER_ROOM). Without it a number shares the gap
  // with the system above's stems and slurs, and the page cut has nowhere clean
  // to fall. Each number is placed clear of the ink in its own column, and its
  // disc (with the ring of a selected one) is a head of the system under it: a
  // page cut never runs through it or below it, so it shows whole or not at all.
  const passageHeadroom = roadmapLearn ? passageNumberHeadroom() : 0;
  const mapPassages = useMemo(() => coachedPassages.filter((passage) => passage.kind !== 'join'), [coachedPassages]);
  const placePassageNumbers = useCallback((ink) => (roadmapLearn
    ? passageNumberPlacements(mapPassages, { measures: layout.measures, stepBoxes: selectionStepBoxes, cursorBoxes: cursorStepBoxes, measureRects, ink })
    : []), [roadmapLearn, mapPassages, layout.measures, selectionStepBoxes, cursorStepBoxes, measureRects]);
  const passageNumberInk = useCallback((ink) => placePassageNumbers(ink)
    .map(({ top, anchor }) => [Math.max(0, top - PASSAGE_NUMBER_HALO), anchor]), [placePassageNumbers]);
  // Every mode shows the score as pages of whole systems; nothing scrolls.
  const paging = useSystemPaging({
    enabled: true, scrollRef, viewport, layout, measureRects, overlayInk: roadmapLearn ? passageNumberInk : null,
    onTurn: (turn) => logger.info('score.page.turn', { scoreId: scoreMeta.id, mode, ...turn }),
  });
  pagingRef.current = paging;
  const passageNumbers = useMemo(() => placePassageNumbers(paging.ink), [placePassageNumbers, paging.ink]);
  // What the page shows of the engraving: its cut, inside the window. A passage number is drawn whole here or not at all.
  const pageTop = paging.page?.top; const pageBottom = paging.page?.bottom; const pageShift = paging.page?.shift;
  const pageView = useMemo(() => (pageTop == null || !(paging.viewport > 0) ? null
    : { top: Math.max(pageTop, -pageShift), bottom: Math.min(pageBottom, paging.viewport - pageShift) }), [pageTop, pageBottom, pageShift, paging.viewport]);
  // The page follows the cursor (Listen, Polish, the direct-practice Learn). It
  // turns to a cursor that is off the page; while the music runs it also turns
  // AHEAD of it, as the cursor reaches the last system showing, so the next
  // systems are read before they are needed and the cursor never leaves the
  // screen. A page turned by hand stays until the cursor next moves. Skipped
  // while the reported layout is stale (mid re-engrave).
  const cursorMeasure = current ? (layout.steps?.[step]?.measure ?? null) : null;
  const followAhead = running || learnGate;
  const followMeasure = paging.followMeasure;
  useEffect(() => {
    if (mode === 'perform' || roadmapLearn || cursorMeasure == null || !layoutFresh) return;
    followMeasure(cursorMeasure, { ahead: followAhead });
  }, [step, mode, roadmapLearn, cursorMeasure, layoutFresh, followAhead, followMeasure, paging.viewport]);
  const { systemCount } = paging;
  const inkBounds = useMemo(() => {
    if (!autoSize || layout.musicXml !== scoreMeta.musicXml || systemCount !== 1 || !paging.ink.length) return null;
    let left = Infinity;
    let right = -Infinity;
    for (const [, , start, end] of paging.ink) {
      left = Math.min(left, start);
      right = Math.max(right, end);
    }
    // The DOM strips omit zero-height elements such as individual staff lines.
    for (const staff of layout.staffBoxes || []) {
      if (!(staff.right > staff.left)) continue;
      left = Math.min(left, staff.left);
      right = Math.max(right, staff.right);
    }
    return right > left ? { left, right, width: right - left } : null;
  }, [autoSize, layout.musicXml, layout.staffBoxes, scoreMeta.musicXml, systemCount, paging.ink]);
  const rejectShortScoreFit = useCallback((reason) => {
    if (!fitForScore || fitForScore.scale <= 1) return;
    logger.debug('score.learn.size-fit', { scoreId: scoreMeta.id, from: fitForScore.scale, to: 1, reason });
    // Remember the rejected attempt for these dimensions so it cannot loop.
    setShortScoreFit((active) => active === fitForScore
      ? { ...active, scale: 1, justify: false, failed: reason === 'engraving-failed' } : active);
  }, [fitForScore, logger, scoreMeta.id]);
  const onShortScoreFailed = useCallback(({ scale: failedScale, engravingWidth }) => {
    if (failedScale === fitForScore?.scale && engravingWidth === contentWidth) {
      rejectShortScoreFit('engraving-failed');
    }
  }, [fitForScore, contentWidth, rejectShortScoreFit]);
  useLayoutEffect(() => {
    if (!autoSize || selectedPassage || !contentWidth || !viewport) return;
    if (fitForScore && (fitForScore.width !== contentWidth || fitForScore.height !== viewport) && scale > 1) {
      setShortScoreFit(null);
      return;
    }
    if (!layoutFresh || !paging.tallest) return;
    if (fitForScore && fitForScore.width === contentWidth && fitForScore.height === viewport) {
      if (scale > 1 && (!inkBounds || inkBounds.width > viewportWidth || paging.tallest > viewport)) {
        rejectShortScoreFit('engraving-overflow');
      }
      return;
    }
    if (!inkBounds) return;
    // Leave some paper at both edges. Limit by the height including the passage numbers.
    const widthScale = (viewportWidth * 0.92) / inkBounds.width;
    const heightScale = (viewport - 2) / paging.tallest;
    // OSMD scales its page margins with zoom. Limit zoom to leave the justified
    // staff room to grow, and only justify when width is the limiting dimension.
    const target = Math.min(2.25, widthScale, heightScale);
    const justify = widthScale <= heightScale && target >= widthScale * 0.8;
    if (target <= 1.05) return;
    logger.debug('score.learn.size-fit', { scoreId: scoreMeta.id, from: 1, to: target, widthScale, heightScale, justify });
    setShortScoreFit({ musicXml: scoreMeta.musicXml, transpose, width: contentWidth, height: viewport, scale: target, justify });
  }, [autoSize, selectedPassage, layoutFresh, contentWidth, viewportWidth, viewport, paging.tallest, fitForScore, scale, inkBounds, logger, scoreMeta.id, scoreMeta.musicXml, transpose, rejectShortScoreFit]);
  // Translate the entire renderer so its ink and overlays share an origin.
  const pagingStyle = autoSize && layoutFresh && inkBounds && viewportWidth ? {
    ...paging.style,
    '--page-shift-x': `calc(${(viewportWidth - inkBounds.left - inkBounds.right) / 2}px - 0.5rem)`,
  } : paging.style;
  // The largest size at which one whole system still fits the window. Systems
  // grow with the size, so it is read off the engraving on screen. The View
  // sheet offers no size past it, and a size that stops fitting (the keyboard
  // taking the room) steps down to it. Deferred a tick so it composes with a
  // resume that the same engraving has just started.
  const engravedScale = layout.scale ?? scale;
  const maxScale = useMemo(() => {
    if (!(paging.tallest > 0) || !(paging.viewport > 0)) return Infinity;
    const fitting = SIZE_STEPS.map((item) => item.value).filter((value) => (paging.tallest * value) / engravedScale <= paging.viewport);
    return fitting.length ? fitting[fitting.length - 1] : SIZE_STEPS[0].value;
  }, [paging.tallest, paging.viewport, engravedScale]);
  maxScaleRef.current = maxScale;
  useEffect(() => {
    if (!(viewScale > maxScale) || !layoutFresh) return undefined;
    const timer = setTimeout(() => {
      logger.info('score.size.fit', { scoreId: scoreMeta.id, mode, from: viewScale, to: maxScale });
      onScaleStepRef.current(maxScale);
    }, 0);
    return () => clearTimeout(timer);
  }, [viewScale, maxScale, layoutFresh]); // eslint-disable-line react-hooks/exhaustive-deps
  const railVisible = Boolean(roadmapLearn && practiceLoaded && (layout.measures?.length ?? 0) > 0 && !selectedPassage);
  const rail = useMemo(() => railModel({ segments: coachedPassages, projection: coach.projection, selectedId: railPassageId, polish: polishAwards }),
    [coachedPassages, coach.projection, railPassageId, polishAwards]);
  const gemOffered = usePieceGemOffer({ userId: coach.profileId, enabled: Boolean(passageBoard) });
  const selectRailPassage = useCallback((passageId, source) => {
    const passage = coachedPassages.find((item) => item.id === passageId);
    if (!passage) return;
    setRailPassageId(passageId); setPassageBoard(null);
    logger.info('piano.learn.rail.select', { scoreId: scoreMeta.id, passageId, source });
    paging.showMeasures(passage.inMeasure, passage.outMeasure);
  }, [coachedPassages, logger, scoreMeta.id, paging.showMeasures]);
  // The score opens on, and after a drill turns to, the passage the rail's button names.
  const railTargetId = rail.target?.passageId ?? null;
  const pageCount = paging.page?.pages ?? 0;
  useEffect(() => {
    const passage = pageCount && roadmapLearn ? coachedPassages.find((item) => item.id === railTargetId) : null;
    if (passage) paging.showMeasures(passage.inMeasure, passage.outMeasure);
  }, [railTargetId, pageCount, roadmapLearn]); // eslint-disable-line react-hooks/exhaustive-deps
  // A tap on the path's target or next token opens that unit.
  const practiceRailPassage = useCallback((tokenId) => {
    const passageId = typeof tokenId === 'string' ? tokenId : rail.target?.passageId;
    if (!passageId) return;
    const target = passageId === rail.target?.passageId ? rail.target.kind : passageId === rail.nextId ? 'next' : 'selected';
    logger.info('piano.learn.path.open', { scoreId: scoreMeta.id, passageId, target });
    logger.info('piano.learn.rail.practice', { scoreId: scoreMeta.id, passageId, target });
    openLearnPassage(passageId);
  }, [rail.target, rail.nextId, logger, scoreMeta.id, openLearnPassage]);
  const boardIsOpen = Boolean(passageBoard);
  const togglePassageBoard = useCallback((focusId) => {
    // The All button toggles; a tap on a long piece's strip always opens at that unit.
    const next = boardIsOpen && focusId == null ? null : { focusId: focusId ?? null };
    logger.info(next ? 'piano.learn.board.open' : 'piano.learn.board.close', { scoreId: scoreMeta.id, ...(next ? { passageId: next.focusId } : { by: 'all' }) });
    setPassageBoard(next);
  }, [boardIsOpen, logger, scoreMeta.id]);
  const closePassageBoard = useCallback(() => {
    logger.info('piano.learn.board.close', { scoreId: scoreMeta.id, by: 'close' });
    setPassageBoard(null);
  }, [logger, scoreMeta.id]);
  // The office screen has no score view to start from: once the engraving has named the passages and the
  // coach has loaded, it opens on the coach's next step (the path's target), as the play disc would.
  const keyOnlyOpened = useRef(false);
  const keyOnlyReady = Boolean(keyOnly && roadmapLearn && practiceLoaded && coach.loaded !== false && layoutFresh && (layout.measures?.length ?? 0) > 0);
  useEffect(() => {
    if (!keyOnlyReady || selectedPassageId || keyOnlyOpened.current || !railTargetId) return;
    keyOnlyOpened.current = true;
    logger.info('piano.learn.office.open', { scoreId: scoreMeta.id, passageId: railTargetId, target: rail.target?.kind ?? null });
    openLearnPassage(railTargetId);
  }, [keyOnlyReady, selectedPassageId, railTargetId]); // eslint-disable-line react-hooks/exhaustive-deps

  if (roadmapLearn && selectedPassage) return <div className="piano-score-player piano-score-player--learn-launchpad">
    <LearnCoach score={learnScore} title={meta.title} plan={coachPlan} segment={selectedPassage} coach={coach} measures={layout.measures} skipping={learnPlan.skipping} assist={learnerAssist} polish={polishAwards}
      player={learnPlayer}
      tempo={{ ...learnPlan.settings.tempo, tempoSource: learnPlan.tempoSource, measureOnsets: layout.measures.map((measure) => layout.steps[measure.firstStep]?.onsetQuarter) }} feedback={learnPlan.settings.feedback}
      onBack={closeLearnPassage} onPassageChange={openLearnPassage}
      onListen={(task, meta) => logger.info('piano.learn.listen', { scoreId: scoreMeta.id, passageId: task.passageId, parts: task.parts, ...(meta?.auto ? { auto: true } : {}) })} />
  </div>;
  if (learnSession) return <div className="piano-score-player piano-score-player--learn-lab">{learnSession}</div>;
  if (mode === 'learn' && selectedPassage) return <div className="piano-score-player piano-score-player--learn-launchpad">
    <LearnLaunchpad
      segment={selectedPassage}
      preview={<ScorePassage musicXml={learnScore.musicXml} sourceId={learnScore.id} measures={selectedPassage.printedMeasures}
        rangeIndices={{ start: selectedPassage.inMeasure, end: selectedPassage.outMeasure }} activeParts={selectedPassage.playableParts} keepWholePassage />}
      result={learnResult}
      initialView={learnLaunchpadView}
      initialChoice={learnChoice}
      onChoiceChange={(choice) => { setLearnChoice(choice); logger.info('score.learn.chooser-choice', { scoreId: scoreMeta.id, revision: learnPlan.revision, segmentId: selectedPassage.id, ...choice }); }}
      onView={(view) => logger.info('score.learn.chooser', { scoreId: scoreMeta.id, revision: learnPlan.revision, segmentId: selectedPassage.id, view })}
      onBack={closeLearnPassage}
      onLaunch={(launch) => { setLearnResult(null); setLearnLaunchpadView('home'); setLearnLaunch(launch); setLearnLaunchNonce((value) => value + 1); updateLearnSelection(selectedPassage.id, launch.rungId); logger.info('score.learn.launch', { scoreId: scoreMeta.id, revision: learnPlan.revision, source: launch.source, segmentId: launch.segmentId, rungId: launch.rungId, mode: launch.mode, parts: launch.parts, tempoStage: launch.tempoStage ?? null, tempoPercent: launch.tempoPercent, creditEligible: launch.source === 'recommended' }); }}
      onResultAction={(action) => {
        logger.info('score.learn.result-action', { action, source: learnResult?.source ?? null, segmentId: selectedPassage.id });
        if (action === 'repeat') { setLearnResult(null); setLearnLaunchNonce((value) => value + 1); return; }
        if (action === 'next') {
          const next = learnLaunchpadProjection(selectedPassage).recommended;
          setLearnResult(null);
          if (next) { setLearnLaunch(buildRungLaunch(selectedPassage, next, 'recommended')); updateLearnSelection(selectedPassage.id, next.id); setLearnLaunchNonce((value) => value + 1); }
          else setLearnLaunch(null);
          return;
        }
        if (action === 'change') setLearnLaunchpadView('custom');
        setLearnResult(null); setLearnLaunch(null);
        if (action === 'back') closeLearnPassage();
      }}
    />
  </div>;

  return (
    <div className="piano-score-player">
      {/* The office screen never shows the score view: it engraves under this cover (the passages come from
          the engraving) and opens the coach's next step the moment it can. */}
      {keyOnly && <div className="piano-score-player__keyboard-cover" role="status">
        <strong>{meta.title}</strong>
        <span>{keyOnlyReady && !railTargetId ? 'This piece has no passages to practise yet.' : 'Opening your next step…'}</span>
      </div>}
      {learnSession}
      {customSession}
      {roadmapLearn && selectedPassageId && !selectedPassage && layoutFresh && (layout.measures?.length ?? 0) > 0 && <p role="status">That passage is no longer available. Choose a passage to continue.</p>}
      {learnNotice && <div className="piano-score-player__notice" role="status">{learnNotice}</div>}
      {scoreMeta.splashImage && !engraveReady && (
        <div className="piano-score-splash piano-score-splash--overlay" aria-hidden="true">
          <img className="piano-score-splash__img" src={scoreMeta.splashImage} alt="" decoding="async" />
        </div>
      )}
      <div className={`piano-score-player__scroll${paging.page ? ' piano-score-player__scroll--paged' : ''}${paging.turning ? ' piano-score-player__scroll--turning' : ''}`} ref={scrollRef} onClick={onScoreClick} style={pagingStyle} {...paging.handlers}>
        {/* A failed renderer hides its engraving host. Recover into a fresh, measurable host. */}
        <MusicXmlRenderer
          key={fitForScore?.failed ? 'recovery' : 'score'}
          score={parsed}
          musicXml={scoreMeta.musicXml}
          width={autoSize ? contentWidth || undefined : undefined}
          flow={flow}
          scale={scale}
          transpose={transpose}
          systemHeadroom={passageHeadroom}
          stretchLastSystem={fitForScore?.justify}
          onLayout={onLayout}
          onReady={onReady}
          onFailed={fitForScore?.scale > 1 ? onShortScoreFailed : undefined}
          holdExtraction={running}
        >
          {mode !== 'perform' && layoutFresh && (
            /* container is the ELEMENT, not a ref: React commits layout effects
               bottom-up, so an ancestor's ref is not yet attached when a child's
               effect first runs. On the very first render this IS null —
               layoutFresh is true pre-first-layout by design (see its definition
               above) — and that is harmless: nothing is engraved yet either, so
               the layer's effect finds no <svg> and no-ops. onLayout then fires
               after mount, and the setLayout it triggers re-renders with the ref
               attached and a fresh layout identity that re-runs the effect. */
            <StaffDimLayer
              container={scrollRef.current}
              dimmed={dimmedStaves}
              layoutToken={layout}
            />
          )}
          {/* Fingerings from the Learn file (never the score). Mounted before the
              cursor and the marks so those paint above the numbers. */}
          {mode !== 'perform' && layoutFresh && scoreMeta.learnFile?.fingerings && (
            <FingeringLayer
              steps={layout.steps}
              fingerings={scoreMeta.learnFile.fingerings}
              lineSpacing={layout.staffBoxes?.[0]?.lineSpacing}
            />
          )}
          {mode !== 'perform' && !roadmapLearn && current && layoutFresh && (
            <div
              ref={cursorRef}
              className={`piano-score-cursor${wrong ? ' is-wrong' : ''}${jump ? ' is-jump' : ''}`}
              style={{
                transform: `translate3d(${current.x - 9 * scale}px, ${current.top}px, 0)`,
                width: Math.round(18 * scale),
                height: Math.max(40 * scale, current.bottom - current.top),
                '--cursor-color': cursorColor,
              }}
            />
          )}
          {/* Learn only (wave-3 D) — Listen/Polish/Perform have no user-input ink.
              Mounted AFTER the cursor div so the ink paints above the cursor band
              at the same z-index rather than under it. */}
          {mode === 'learn' && !roadmapLearn && layoutFresh && (
            <LearnInkLayer
              inks={inks}
              staffBoxes={layout.staffBoxes}
              clefs={inkClefs}
              keyFifths={inkFifths}
            />
          )}
          {/* The notes being held RIGHT NOW (Task 4) — live in Listen, Learn and
              Polish; absent in Perform, which has no chrome. Mounted AFTER the wet
              ink so live marks paint above it. */}
          {mode !== 'perform' && !roadmapLearn && layoutFresh && (
            <LiveInputLayer
              step={steps?.[step] || null}
              cursorX={events?.[step]?.x ?? 0}
              system={cursorSystem}
              staffBoxes={layout.staffBoxes}
              clefs={inkClefs}
              keyFifths={inkFifths}
              gateActive={learnGate}
              activeParts={activeParts}
            />
          )}
          {showGrades && layoutFresh && (
            <MeasureGradeLayer
              measures={layout.measures}
              stepBoxes={stepBoxes}
              grades={grades}
            />
          )}
          {/* The range's TINT plus the section ticks a commit snaps to. No bracket
              and no `pending` half-state (wave-3 F): the ends are the draggable
              handles below, and the first endpoint commits a real one-measure
              range. Mounted while ARMING even with no range yet — the ticks are
              precisely what a first endpoint lands on. */}
          {!roadmapLearn && showFocusLayer && layoutFresh && (focus || arming) && (
            <FocusRangeLayer
              measures={layout.measures}
              stepBoxes={stepBoxes}
              range={focus ? { inMeasure: focus.inMeasure, outMeasure: focus.outMeasure } : null}
              marks={(arming || draggingEdge) ? sectionMarks : NO_MARKS}
            />
          )}
          {/* The range's two draggable ends. AFTER FocusRangeLayer so the grips sit
              above the tint; the layer root is inert, so only the 48px handles take
              the gesture (and they swallow it, keeping tap-to-seek off them). */}
          {mode === 'learn' && !roadmapLearn && layoutFresh && focus && (
            <RangeHandleLayer
              measures={layout.measures}
              stepBoxes={stepBoxes}
              range={{ inMeasure: focus.inMeasure, outMeasure: focus.outMeasure }}
              onArm={onArm}
              onCommit={commitEndpoint}
              onPreview={onHandlePreview}
              scale={scale}
            />
          )}
          {mode !== 'perform' && !roadmapLearn && layoutFresh && (
            <NoteHighlightLayer
              step={steps[step]}
              activeParts={activeParts}
              struck={litNotes}
              accent={NOTE_INK}
              showPending={mode === 'learn'}
            />
          )}
          {roadmapLearn && layoutFresh && (
            <LearnPassageLayer
              passages={mapPassages}
              numbers={passageNumbers}
              measures={layout.measures}
              stepBoxes={selectionStepBoxes}
              measureRects={measureRects}
              selectedRange={selectedRange}
              selectedId={selectedPassage?.id ?? null}
              focusId={rail.selectedId}
              achievementId={learnAchievement}
              view={pageView}
              onAchievementEnd={() => setLearnAchievement(null)}
              onSelect={openLearnPassage}
            />
          )}
          {roadmapLearn && layoutFresh && customRange && !selectedPassage && !selectionPhase && (
            <RangeHandleLayer
              measures={layout.measures}
              stepBoxes={selectionStepBoxes}
              measureRects={measureRects}
              range={selectedRange}
              labelPrefix="Selection"
              onArm={(edge) => setArmedSelectionEdge(edge)}
              onCommit={commitCustomEdge}
              scale={scale}
            />
          )}
        </MusicXmlRenderer>
        <ScorePager page={paging.page} onPrev={paging.prev} onNext={paging.next} />
        <CountInOverlay active={countIn.active} beat={countIn.beat} />
        <SelectBanner edge={arming} rejects={armRejects} onCancel={onCancelArm} />
        <StuckPrompt open={stuckOpen && mode === 'learn' && !roadmapLearn} onPick={onStuckPick} onDismiss={onStuckDismiss} />
      </div>

      {railVisible && passageBoard && (
        <PassageBoard title={meta.title} model={rail} focusId={passageBoard.focusId} gemOffered={gemOffered} polish={polishAwards}
          review={Boolean(coach.projection.review)}
          onReview={() => { coach.selectTask(coach.projection.review); openLearnPassage(coach.projection.review.passageId); }}
          onSelect={(passageId) => selectRailPassage(passageId, 'board')} onClose={closePassageBoard} />
      )}
      {railVisible && (
        <PassagePath model={rail} boardOpen={Boolean(passageBoard)}
          onSelect={(passageId) => selectRailPassage(passageId, 'rail')} onOpen={practiceRailPassage}
          onOpenBoard={togglePassageBoard} onListen={keyOnly ? null : hearPiece} />
      )}

      {keyboardVisible && !roadmapLearn && (
        <div className="piano-score-player__keys">
          <LiveKeyboard
            targetNotes={targetNotes}
            dimTarget={mode === 'learn'}
            startNote={kb.startNote}
            endNote={kb.endNote}
          />
        </div>
      )}

      <ModeSheet
        open={modeSheetOpen}
        onClose={() => setModeSheetOpen(false)}
        mode={mode}
        onPick={onModePick}
      />

      {!roadmapLearn && <ScoreTransportBar
        mode={mode}
        running={running}
        playLocked={learnGate}
        onToggleRun={toggleRun}
        onReset={reset}
        ready={events.length > 0 && layoutFresh}
        canRestart={running || step > 0 || Object.keys(grades).length > 0}
        step={step}
        total={events.length}
        measure={(layout.steps?.[step]?.measure ?? 0) + 1}
        measureTotal={layout.measures?.length ?? 0}
        scale={viewScale}
        maxScale={maxScale}
        onScale={onManualScale}
        tempoMult={tempoMult}
        onTempo={onTempo}
        transpose={transpose}
        onTranspose={onTranspose}
        parts={barParts}
        activeParts={activeParts}
        onCyclePart={onCyclePart}
        grandStaff={grandStaff}
        handsValue={handsValue}
        onHandsChange={onHandsChange}
        loopActive={!!focus}
        loopEnabled={loopOn}
        arming={arming}
        inLabel={inLabel}
        outLabel={outLabel}
        onArm={onArm}
        onClearFocus={onClearFocus}
        onToggleLoop={onToggleLoop}
        keyboardVisible={keyboardVisible}
        onToggleKeyboard={onToggleKeyboard}
        clickActive={clickActive}
        clickDisabled={mode === 'listen' && !clickAllowed}
        bpm={Math.round(clickBpmExact)}
        baseBpm={Math.round(tempoMap[0]?.bpm || 90)}
        onToggleClick={onToggleClick}
        keyFifths={parsed?.key?.fifths}
        keyMode={parsed?.key?.mode}
        scoreLabel={scoreLabel}
      />}

      {mode === 'polish' && (
        <RunSummary
          open={summaryOpen}
          grades={grades}
          measures={layout.measures}
          onClose={onCloseSummary}
          onReplay={onReplaySummary}
          drillable={drillable}
          onDrill={onDrillWorst}
          runScore={summaryScore}
          tier={summaryRun?.tier || null}
          mixedTempo={!!summaryRun?.mixed}
          completed={!!summaryRun?.completed}
          reward={summaryRun && polishReward?.run === summaryRun ? polishReward.reward : null}
          bucket={polishBucket}
          tierBests={practice?.polish?.[polishBucket] || {}}
        />
      )}

      {mode === 'learn' && (
        <LearnComplete open={learnDone} onReplay={onLearnReplay} onPolish={onLearnPolish} />
      )}
    </div>
  );
}
