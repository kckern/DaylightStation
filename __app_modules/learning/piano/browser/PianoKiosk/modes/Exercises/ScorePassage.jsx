import { badgeLabel } from './scoreTroubleSpots.js';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import getLogger from '../../../../../../../frontend/src/lib/logging/Logger.js';
import { MusicXmlRenderer } from "../../../../../../../__capabilities/music-notation/browser/renderers/MusicXmlRenderer.jsx";
import { parseMusicXml } from "../../../../../../../__capabilities/music-notation/browser/parseMusicXml.js";
import NoteHighlightLayer from '../SheetMusic/NoteHighlightLayer.jsx';
import FingeringLayer, { stemReach } from '../SheetMusic/FingeringLayer.jsx';
import { compileScoreExpectation } from '../../../performance/assessmentAttempt.js';
import { excerptMusicXml, selectMusicXmlParts, firstSoundingOnsetQuarter } from './scorePassageXml.js';
import { scaleScoreTempoMap, scaledScoreBpm } from './scoreTempo.js';
import { naturalPassageHeight, resolvePassageLayout, systemForStep } from './passageLayout.js';
import { paintWrongGhost } from './scoreWrongGhost.js';

let _logger;
function logger() {
  if (!_logger) _logger = getLogger().child({ component: 'piano-score-passage' });
  return _logger;
}

/**
 * The engraving's true extent, in its own units: every note, word and bracket.
 * The stage frames this rather than the engraver's page (`passageLayout.js`).
 * Unmeasurable (no layout engine, nothing drawn yet) is `null`, and the page is used.
 */
function measureInk(container) {
  try {
    const box = container?.querySelector('.musicxml-renderer__svg svg')?.getBBox?.();
    return box && box.width > 0 && box.height > 0 ? { x: box.x, y: box.y, width: box.width, height: box.height } : null;
  } catch { return null; }
}

export function fitPassageLayout({ layout, scale, minScale, maxSystems }) {
  const systems = new Set((layout?.staves ?? []).map((staff) => staff.system).filter(Number.isInteger));
  const count = systems.size || 1;
  if (count <= maxSystems) return { accepted: true, nextScale: null };
  if (scale <= minScale) return { accepted: false, nextScale: null };
  const candidate = Math.max(minScale, Math.round(scale * (maxSystems / count) * 100) / 100);
  return { accepted: false, nextScale: candidate < scale ? candidate : null };
}

/**
 * Pick a single forced break that balances bar count. A system wrap is the
 * horizontal reset between adjacent measure boxes; their vertical bounds are
 * ink extents and legitimately vary between measures on the same system.
 */
export function balancedSystemBreak(measureBounds = []) {
  const bounds = measureBounds.filter((bound) => bound
    && Number.isFinite(bound.left) && Number.isFinite(bound.right) && Number.isFinite(bound.top)
    && bound.right > bound.left);
  if (bounds.length !== measureBounds.length || bounds.length < 3) return null;
  const currentBreak = firstHorizontalWrap(bounds);
  if (currentBreak < 0) return null;
  const minPerSystem = bounds.length >= 4 ? 2 : 1;
  const best = Math.min(bounds.length - minPerSystem, Math.max(minPerSystem, Math.ceil(bounds.length / 2)));
  return best === currentBreak ? null : best;
}

// Pure geometry is exported for regression coverage alongside the component.
// eslint-disable-next-line react-refresh/only-export-components
export function systemBreakMatches(measureBounds = [], breakBefore) {
  if (!Number.isInteger(breakBefore) || breakBefore <= 0 || breakBefore >= measureBounds.length) return false;
  if (measureBounds.some((bound) => !Number.isFinite(bound?.left))) return false;
  const wraps = measureBounds.flatMap((bound, index) => (
    index > 0 && bound.left < measureBounds[index - 1].left - 1 ? [index] : []
  ));
  const mirroredBreak = measureBounds.length - breakBefore;
  return wraps.length === 1 && (wraps[0] === breakBefore || wraps[0] === mirroredBreak);
}

function firstHorizontalWrap(bounds) {
  return bounds.findIndex((bound, index) => index > 0 && bound.left < bounds[index - 1].left - 1);
}

// eslint-disable-next-line react-refresh/only-export-components
export function passageCursorBounds({ noteBounds = [], staffBoxes = [], activeStaffs = [], onsetStaffs = [] }) {
  const notes = noteBounds.filter((box) => [box.left, box.right, box.top, box.bottom].every(Number.isFinite));
  if (!notes.length) return null;
  const noteTop = Math.min(...notes.map((box) => box.top));
  const noteBottom = Math.max(...notes.map((box) => box.bottom));
  const noteCenter = (noteTop + noteBottom) / 2;
  const systemCandidates = staffBoxes.filter((box) => !onsetStaffs.length || onsetStaffs.includes(box.staff));
  const system = systemCandidates.reduce((nearest, box) => {
    const distance = Math.abs(noteCenter - (box.top + (box.lineSpacing * 2)));
    return !nearest || distance < nearest.distance ? { system: box.system, distance } : nearest;
  }, null)?.system;
  const active = staffBoxes.filter((box) => box.system === system && activeStaffs.includes(box.staff));
  const spacing = Math.max(6, ...active.map((box) => box.lineSpacing || 0));
  const staffTop = active.length ? Math.min(...active.map((box) => box.top)) - spacing : noteTop - spacing * 2;
  const staffBottom = active.length ? Math.max(...active.map((box) => box.top + (box.lineSpacing * 4))) + spacing : noteBottom + spacing * 2;
  const left = Math.min(...notes.map((box) => box.left)) - 6;
  const right = Math.max(...notes.map((box) => box.right)) + 6;
  const top = Math.min(staffTop, noteTop - spacing);
  const bottom = Math.max(staffBottom, noteBottom + spacing);
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/**
 * ScorePassage — a few bars of REAL sheet music standing at the gate.
 *
 * The third material kind. `keys` synthesizes its ask and `exercise` reads one
 * out of the bank; a score has neither — the ask is whatever the engraver finds
 * in the document, which is why this component exists at all. It engraves the
 * MusicXML, waits for OSMD to report where every notehead landed, compiles the
 * named measure range into an assessment expectation, and hands that up. The
 * host builds the attempt from it; nothing is graded in here.
 *
 * Three things it deliberately does NOT do, all of them the reason this stayed
 * a stage and not a second ScorePlayer: no transport, no scroll or zoom, no
 * per-measure grades or ink layers. A gate passage is short enough to fit on
 * one screen and is over in seconds.
 *
 * ── Measure numbers are the ones on the PAGE ────────────────────────────────
 * `measures` is authored by a grown-up reading a printed score — `[2, 3]` means
 * the second and third bars, the way anyone would say it. The engraver counts
 * from zero (`step.measure`), and `compileScoreExpectation`'s `range` filters on
 * that same zero-based index, so the conversion happens HERE, once, at the
 * boundary between what a person wrote and what the geometry says. A config
 * naming bar 0 has already been rejected upstream (`gateMaterial`).
 *
 * @param {object} props
 * @param {string} props.musicXml Raw MusicXML document.
 * @param {string} props.sourceId Content id of the score — the expectation's source.
 * @param {[number,number]|null} [props.measures] Printed bar numbers, inclusive.
 *   `null` means the whole score.
 * @param {(expectation:object)=>void} [props.onExpectation] The compiled passage,
 *   published once the engraver has reported geometry. Fires again if a
 *   re-engrave changes the answer; a host that must not restart a running
 *   attempt is responsible for latching the first (`ExerciseRun` does).
 * @param {(reason:string)=>void} [props.onUnrunnable] There will be no expectation
 *   from this document, ever — the ONLY other terminal answer this component can
 *   give. A host waiting on `onExpectation` needs it: without it, a score that
 *   cannot be engraved, a range naming bars the file does not have, and a
 *   passage of nothing but rests all leave a child sitting on "Getting the music
 *   ready…" with no way out but Leave, which costs them the game they earned.
 *   Reasons: `engrave-failed` | `no-engraved-notes` | `passage-empty` |
 *   `expectation-uncompilable`.
 * @param {number} [props.cursorIndex] Which expectation event the run is on.
 * @param {boolean} [props.showCursor] Draw the timed run's yellow cursor around
 *   the current engraved noteheads; negative cursor indices draw nothing.
 * @param {number|null} [props.wrongMidi] A note that was played but not asked
 *   for. The note that WAS asked for flashes — the same thing the ABC stage
 *   says with `exercise-note-wrong`.
 * @param {boolean} [props.wrongNoteGhosts=false] Also draw `wrongMidi` as a translucent
 *   notehead on the staff at the pitch played (scoreWrongGhost.js). Per learner.
 * @param {Map<number, Map<number, object>>|null} [props.verdicts] A timed run's
 *   RECORDED verdicts (`performance/timedVerdicts.js`), keyed by expectation
 *   event index (this passage's own compiled events) and then midi. When
 *   present they are the only colour on the ink: hit green, early/late amber
 *   with a ◂/▸ tick, lapsed/miss grey, and a recorded wrong pitch marks the
 *   notes still owed at its event with `piano-note-wrong` (an engraved score
 *   has no line to draw an unwritten pitch on). `wrongMidi` is then ignored.
 * @param {{flagged:{id:string,count:number}[], clean:string[], passed:boolean}|null} [props.troubleSpots] The end of a
 *   free (Bronze or Silver) run (`scoreTroubleSpots.js`): a flagged note is red with a circled count above its notehead
 *   (one badge per onset event, over the chord's top note); on a passed take the clean notes are green.
 * @param {boolean} [props.hideNotation] The Learn coach's From memory step: the passage is engraved (its expectation is
 *   published as ever) but hidden, with a "From memory" panel in its place. The ExerciseRun `stage === 'recall'` path
 *   cannot serve a score passage: there the ask comes from a bank instance, here from this engraving.
 * @param {boolean} [props.windowOpen] Timed runs: the cursor is lit while the
 *   current event's window is open and dimmed between windows.
 * @param {Object|null} [props.fingerings] The piece's Learn-file fingerings (`fingerings.measures`, keyed by the SCORE's
 *   zero-based measure index, staff 0 = rh, 1 = lh), drawn by the score view's own `FingeringLayer` over this excerpt:
 *   the engraved steps are mapped back to the score's measures and staves first, so a passage starting at bar 9 draws
 *   bar 11's numbers over bar 11. None while the notation is hidden.
 */
export default function ScorePassage({
  musicXml, sourceId, measures = null, onExpectation, onUnrunnable, cursorIndex = 0, wrongMidi = null, showCursor = false,
  verdicts = null, windowOpen = undefined, activeParts: requestedParts = null, rangeIndices = null, tempoPercent = 100,
  keepWholePassage = false, wrongNoteGhosts = false, onNaturalHeight = null, troubleSpots = null, hideNotation = false,
  fingerings = null,
}) {
  const containerRef = useRef(null);
  const judged = verdicts instanceof Map;
  const [layout, setLayout] = useState(null);
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const publishedRef = useRef(null);
  /**
   * The terminal answer already given. Keyed by REASON, not a bare boolean, so a
   * re-render never repeats itself while a genuinely different dead end still
   * gets said. Deliberately not reset per document: the only caller latches the
   * first answer anyway, and a reset keyed on an array prop would fire on every
   * fresh `[2, 3]` literal a parent happened to render.
   */
  const reportedRef = useRef(null);

  const [renderScale, setRenderScale] = useState(1);
  const [systemBreakBefore, setSystemBreakBefore] = useState(null);
  // A two-system passage is engraved once more with its last system justified:
  // the second line then runs the width of the first instead of stopping halfway
  // across blank paper. One system is left alone; it is scaled up to the stage.
  const [stretchLastSystem, setStretchLastSystem] = useState(false);
  const [fitError, setFitError] = useState(null);
  // The engraving a fit error was reached on: the stage's message stands in for that engraving only,
  // so a new excerpt (another passage, a re-balanced break) is still engraved and judged.
  const [unfitXml, setUnfitXml] = useState(null);
  const focusedXmlRef = useRef(null);
  const failFit = useCallback((reason) => { setFitError(reason); setUnfitXml(focusedXmlRef.current); }, []);

  useLayoutEffect(() => {
    const element = containerRef.current;
    if (!element) return undefined;
    const measure = () => setViewport((previous) => {
      const next = { width: element.clientWidth, height: element.clientHeight };
      return Math.abs(next.width - previous.width) < 2 && Math.abs(next.height - previous.height) < 2 ? previous : next;
    });
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const handleLayout = useCallback((result) => {
    const fit = fitPassageLayout({ layout: result, scale: renderScale, minScale: MIN_PASSAGE_SCALE, maxSystems: MAX_PASSAGE_SYSTEMS });
    if (fit.accepted) {
      const balancedBreak = systemBreakBefore == null ? balancedSystemBreak(result.measureBounds ?? []) : null;
      if (balancedBreak != null) {
        setLayout(null);
        setSystemBreakBefore(balancedBreak);
        logger().info('piano.score-passage-balanced', {
          id: sourceId ?? null, measures, breakBefore: balancedBreak, scale: renderScale,
        });
        return;
      }
      if (systemBreakBefore != null && !systemBreakMatches(result.measureBounds ?? [], systemBreakBefore)) {
        logger().warn('piano.score-passage-break-mismatch', {
          id: sourceId ?? null,
          measures,
          breakBefore: systemBreakBefore,
          measureBounds: (result.measureBounds ?? []).map(({ left, right, top, bottom }) => ({ left, right, top, bottom })),
        });
        setLayout(null);
        failFit('passage-layout-unbalanced');
        return;
      }
      const systems = new Set((result?.staves ?? []).map((staff) => staff.system).filter(Number.isInteger)).size;
      if (systems > 1 && !stretchLastSystem) {
        setLayout(null);
        setStretchLastSystem(true);
        return;
      }
      setFitError(null); setLayout({ ...result, ink: measureInk(containerRef.current) }); return;
    }
    setLayout(null);
    if (fit.nextScale != null) setRenderScale(fit.nextScale);
    else failFit('passage-too-dense');
  }, [failFit, measures, renderScale, sourceId, stretchLastSystem, systemBreakBefore]);

  /**
   * The one place a dead end is announced. Every caller of this is a decision to
   * give a child nothing, and this repo has already learned what an unlogged one
   * costs: it becomes indistinguishable from a slow load, which is the shape of
   * a hang nobody goes looking for.
   */
  const reportUnrunnable = useCallback((reason, detail = {}) => {
    if (reportedRef.current === reason) return;
    reportedRef.current = reason;
    logger().warn('piano.score-passage-unrunnable', { id: sourceId ?? null, measures, reason, ...detail });
    onUnrunnable?.(reason);
  }, [measures, onUnrunnable, sourceId]);

  /** The engraver reached its placeholder: no geometry is coming from this file. */
  const handleEngraveFailed = useCallback(
    (info) => reportUnrunnable('engrave-failed', { error: info?.error ?? null }),
    [reportUnrunnable],
  );

  /**
   * The score's own opening tempo, read from the document rather than from the
   * engraver. It is the fallback `compileScoreExpectation` uses when OSMD
   * reports no tempo entries, and a cued attempt is REJECTED outright by
   * `createAssessmentAttempt` unless the compiled tempo map starts at onset
   * zero — so this is what keeps a cued score passage buildable at all.
   */
  const fallbackBpm = useMemo(() => {
    try { return parseMusicXml(musicXml)?.tempo || DEFAULT_BPM; } catch { return DEFAULT_BPM; }
  }, [musicXml]);

  /**
   * Printed bar numbers → the zero-based indices the geometry is stamped with.
   *
   * Whole bars only, and NOT truncated: bar 1.9 is not a bar, and silently
   * reading it as bar 1 would put a child in front of music nobody asked for
   * with nothing on screen to say so. Unreadable means "the whole score", which
   * is always playable.
   */
  const range = useMemo(() => {
    if (rangeIndices && Number.isInteger(rangeIndices.start) && Number.isInteger(rangeIndices.end)
      && rangeIndices.start >= 0 && rangeIndices.end >= rangeIndices.start) return rangeIndices;
    if (!Array.isArray(measures) || measures.length !== 2) return null;
    const [start, end] = measures;
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || end < start) return null;
    return { start: start - 1, end: end - 1 };
  }, [measures, rangeIndices]);

  const excerpt = useMemo(
    () => excerptMusicXml(musicXml, range, { systemBreakBefore }),
    [musicXml, range, systemBreakBefore],
  );
  const focused = useMemo(
    () => (excerpt.musicXml ? selectMusicXmlParts(excerpt.musicXml, requestedParts) : { musicXml: null, originalStaffIndices: [], error: excerpt.error }),
    [excerpt.error, excerpt.musicXml, requestedParts],
  );
  focusedXmlRef.current = focused.musicXml;

  /**
   * Every engraved note, in the shape the score compiler reads: the note as the
   * engraver reported it, plus the onset and measure of the step it sits in.
   * (`el` rides along and is dropped by the compiler's own whitelist — the same
   * thing happens on the Sheet Music surface.)
   */
  const notes = useMemo(() => [
    ...(layout?.steps ?? []).flatMap((step) => (step.notes ?? []).map((note) => ({
      ...note,
      staff: focused.originalStaffIndices?.[note.staff ?? 0] ?? note.staff,
      onsetQuarter: step.onsetQuarter ?? 0,
      measureIndex: excerpt.originalMeasureIndices[step.measure] ?? step.measure,
    }))),
    // A tie's held heads (never a step: nothing to strike). The compiler folds each into the
    // note that struck it, which is then held to the tie's end and marked `tied`.
    ...(layout?.ties ?? []).map((tie) => ({
      midi: tie.midi, tie: tie.tie,
      staff: focused.originalStaffIndices?.[tie.staff ?? 0] ?? tie.staff,
      onsetQuarter: tie.onsetQuarter ?? 0, durationQuarters: tie.durationQuarters ?? 0,
      measureIndex: excerpt.originalMeasureIndices[tie.measure] ?? tie.measure,
    })),
  ], [excerpt.originalMeasureIndices, focused.originalStaffIndices, layout]);

  /**
   * The compile, as a DISCRIMINATED answer rather than an expectation-or-null.
   *
   * `null` conflated four different situations, and one of them — "the engraver
   * has not reported yet" — is the normal case for the first few hundred
   * milliseconds of every run. A host cannot act on a value that means both
   * "wait" and "this will never work", so it waited, and a passage that could
   * never compile hung instead of failing open.
   */
  const compiled = useMemo(() => {
    if (!layout) return { state: 'pending' };
    // The engraving landed and carried no notes at all — an empty document, or
    // one whose every part is rests (the geometry walk does not emit those).
    if (!notes.length) return { state: 'dead', reason: 'no-engraved-notes' };
    try {
      const expectation = compileScoreExpectation({
        notes,
        measureMap: (layout.measureMap ?? []).map((measure) => ({ ...measure,
          index: excerpt.originalMeasureIndices[measure.index] ?? measure.index })),
        source: { id: sourceId },
        tempoMap: scaleScoreTempoMap(layout.tempoEntries?.length ? layout.tempoEntries : excerpt.inheritedTempoMap, tempoPercent),
        fallbackBpm: scaledScoreBpm(fallbackBpm, tempoPercent),
        range: null,
        activeParts: requestedParts,
      });
      // A range that selected nothing playable: bars the document does not have,
      // or a passage of nothing but rests. An expectation of no notes builds an
      // attempt that is COMPLETE before the first note — a gate that opens
      // itself, which is worse than one that declines.
      if (!expectation.events.some((event) => event.notes.length)) {
        return { state: 'dead', reason: 'passage-empty' };
      }
      // The passage's first note across BOTH hands (read before the step picked its hand): the count
      // belongs to the passage, so a hand that enters later rests where the pickup is.
      const passageFirstOnsetQuarter = firstSoundingOnsetQuarter(excerpt.musicXml);
      return { state: 'ready', expectation: Number.isFinite(passageFirstOnsetQuarter) ? { ...expectation, passageFirstOnsetQuarter } : expectation };
    } catch (error) {
      return { state: 'dead', reason: 'expectation-uncompilable', error: error?.message ?? String(error) };
    }
  }, [layout, notes, sourceId, fallbackBpm, requestedParts, excerpt.inheritedTempoMap, excerpt.musicXml, excerpt.originalMeasureIndices, tempoPercent]);

  const expectation = compiled.state === 'ready' ? compiled.expectation : null;
  const systemCount = useMemo(
    () => new Set((layout?.staves ?? []).map((staff) => staff.system).filter(Number.isInteger)).size,
    [layout],
  );

  useLayoutEffect(() => {
    const terminalError = excerpt.error || focused.error || fitError;
    if (terminalError) {
      reportUnrunnable(terminalError);
      return;
    }
    if (compiled.state === 'pending') return;
    if (compiled.state === 'dead') {
      reportUnrunnable(compiled.reason, compiled.error ? { error: compiled.error } : {});
      return;
    }
    if (publishedRef.current === compiled.expectation) return;
    publishedRef.current = compiled.expectation;
    onExpectation?.(compiled.expectation);
  }, [compiled, excerpt.error, fitError, focused.error, onExpectation, reportUnrunnable]);

  /** Engraved noteheads by onset, so a cursor position can find its ink. */
  const elsByOnset = useMemo(() => {
    const byOnset = new Map();
    for (const step of layout?.steps ?? []) {
      const key = onsetKey(step.onsetQuarter ?? 0);
      const bucket = byOnset.get(key) ?? [];
      for (const note of step.notes ?? []) if (note.el) bucket.push(note);
      byOnset.set(key, bucket);
    }
    return byOnset;
  }, [layout]);

  /** A tie's held heads by the onset of the note that struck them: they take its verdict. */
  const tiesByStart = useMemo(() => {
    const byStart = new Map();
    for (const tie of layout?.ties ?? []) {
      if (!tie.el || !Number.isFinite(tie.startOnsetQuarter)) continue;
      const key = onsetKey(tie.startOnsetQuarter);
      byStart.set(key, [...(byStart.get(key) ?? []), tie]);
    }
    return byStart;
  }, [layout]);

  /**
   * The notes under the cursor, found by ONSET rather than by index into the
   * step list. The compiler groups by onset and drops tie continuations, so a
   * step index and an expectation-event index are not the same number on
   * material carrying ties — and a cursor that drifts a note ahead of the ink
   * is worse than no cursor at all.
   */
  const currentStep = useMemo(() => {
    const event = expectation?.events?.[cursorIndex];
    if (!event) return null;
    return { notes: elsByOnset.get(onsetKey(event.onsetQuarter)) ?? [] };
  }, [expectation, cursorIndex, elsByOnset]);
  const cursorSystem = useMemo(() => systemForStep(currentStep, layout?.staffBoxes), [currentStep, layout?.staffBoxes]);
  const presentation = useMemo(
    () => resolvePassageLayout({ layout, viewport, cursorSystem, keepWholePassage }),
    [cursorSystem, keepWholePassage, layout, viewport],
  );
  // How tall the music is at the card's width: the host fits the card to it (ExerciseRun --score-need).
  const naturalHeight = useMemo(() => naturalPassageHeight(layout, viewport.width), [layout, viewport.width]);
  useEffect(() => { onNaturalHeight?.(naturalHeight); }, [naturalHeight, onNaturalHeight]);
  const presentationLogRef = useRef(null);

  /**
   * FINGERINGS (the Learn file's numbers) over the excerpt. The engraved steps carry the EXCERPT's measures and
   * staves; the Learn file names the score's. Each step is mapped back, the way the expectation's notes are above,
   * and the score view's FingeringLayer pairs them as it does there.
   *
   * Placement. The layer is an <svg> over the renderer with the engraving's own camera (its viewBox, `xMidYMid
   * meet`), so the numbers move with the music when the stage fits it. A step's box, though, was measured at
   * engrave time in the renderer box's pixels, not the SVG's own units: here the engraving sits centred in a stage
   * taller than it, so those boxes are shifted from the SVG's units (the score view's SVG sits at its box's corner,
   * where they agree). The shift (and scale) is read off one engraved note: its element's box now, in SVG units,
   * against the box the layout recorded for it.
   *
   * Clearance. The score view clears each note's stem; the drill's engraving also draws tuplet numerals over the
   * beams (the score view's does not), and a finger set at the stem tip landed on a triplet's "3". So here a note's
   * reach is the furthest engraved ink in its column out to 4.5 staff spaces past its own staff (stems, beams, tuplet
   * numerals, slurs; not the next system's staff), read on screen once per camera and scaled back to SVG units.
   */
  const [camera, setCamera] = useState(NO_CAMERA);
  useLayoutEffect(() => {
    if (!fingerings || !layout) return;
    const svg = containerRef.current?.querySelector('.musicxml-renderer__svg svg');
    const viewBox = svg?.getAttribute?.('viewBox') || null;
    const ctm = svg?.getScreenCTM?.();
    const unit = Number.isFinite(ctm?.a) && ctm.a > 0 ? 1 / ctm.a : 1;
    let shift = null;
    if (ctm && typeof svg.createSVGPoint === 'function') {
      const inverse = ctm.inverse();
      const toUser = (x, y) => { const point = svg.createSVGPoint(); point.x = x; point.y = y; return point.matrixTransform(inverse); };
      for (const note of (layout.steps ?? []).flatMap((step) => step.notes ?? [])) {
        const box = note.el?.getBoundingClientRect?.();
        if (!box?.height || !(note.bottom > note.top)) continue;
        const top = toUser(box.left + box.width / 2, box.top);
        const bottom = toUser(box.left + box.width / 2, box.bottom);
        shift = { scale: (bottom.y - top.y) / (note.bottom - note.top), x0: note.x, y0: note.top, x: top.x, y: top.y };
        break;
      }
    }
    // The engraved ink, on screen: everything but our own marks (cursor, verdicts, badges are `piano-*`).
    const ink = ctm ? [...svg.querySelectorAll('path, rect, text, line')]
      .filter((el) => { for (let node = el; node && node !== svg; node = node.parentNode) if (String(node.getAttribute?.('class') ?? '').includes('piano-')) return false; return true; })
      .map((el) => el.getBoundingClientRect())
      .filter((box) => box.width || box.height)
      .map(({ left, right, top, bottom }) => ({ left, right, top, bottom })) : [];
    // Each staff's lines on screen: the clearance stops a few spaces past the note's own staff.
    const staves = ctm ? (layout.staffBoxes ?? []).map((box) => ({ top: ctm.d * box.top + ctm.f,
      bottom: ctm.d * (box.top + 4 * box.lineSpacing) + ctm.f, space: box.lineSpacing * ctm.d })) : [];
    setCamera((previous) => (previous.viewBox === viewBox && previous.unit === unit && previous.ink.length === ink.length
      && previous.staves.length === staves.length && previous.staves.every((staff, i) => staff.top === staves[i].top)
      && JSON.stringify(previous.shift) === JSON.stringify(shift) ? previous : { viewBox, unit, shift, ink, staves }));
  }, [fingerings, layout, presentation, viewport]);
  const fingeringSteps = useMemo(() => {
    if (!fingerings) return null;
    const { shift } = camera;
    const ux = (x) => (shift ? shift.x + (x - shift.x0) * shift.scale : x);
    const uy = (y) => (shift ? shift.y + (y - shift.y0) * shift.scale : y);
    return (layout?.steps ?? []).map((step) => ({
      ...step,
      measure: excerpt.originalMeasureIndices[step.measure] ?? step.measure,
      notes: (step.notes ?? []).map((note) => ({ ...note, staff: focused.originalStaffIndices?.[note.staff ?? 0] ?? note.staff,
        ...(Number.isFinite(note.x) ? { x: ux(note.x) } : {}),
        ...(Number.isFinite(note.top) ? { top: uy(note.top) } : {}),
        ...(Number.isFinite(note.bottom) ? { bottom: uy(note.bottom) } : {}) })),
    }));
  }, [camera, excerpt.originalMeasureIndices, fingerings, focused.originalStaffIndices, layout]);
  const fingeringReach = useCallback((note) => {
    let { up, down } = stemReach(note);
    const head = note?.el?.getBoundingClientRect?.();
    const centre = head ? (head.top + head.bottom) / 2 : null;
    const staff = head?.height ? camera.staves.reduce((nearest, box) => {
      const distance = Math.abs(centre - (box.top + box.bottom) / 2);
      return !nearest || distance < nearest.distance ? { box, distance } : nearest;
    }, null)?.box : null;
    if (staff) {
      const above = staff.top - 4.5 * staff.space;
      const below = staff.bottom + 4.5 * staff.space;
      for (const box of camera.ink) {
        if (box.right < head.left - 2 || box.left > head.right + 2) continue;
        if (box.top < head.top && box.top >= above) up = Math.max(up, head.top - box.top);
        if (box.bottom > head.bottom && box.bottom <= below) down = Math.max(down, box.bottom - head.bottom);
      }
    }
    return { up: up * camera.unit, down: down * camera.unit };
  }, [camera]);
  useLayoutEffect(() => {
    if (!presentation) return;
    const key = `${presentation.mode}:${presentation.activeSystem}:${viewport.width}x${viewport.height}`;
    if (presentationLogRef.current === key) return;
    presentationLogRef.current = key;
    logger().info('piano.score-passage-layout', {
      id: sourceId ?? null, measures, mode: presentation.mode,
      activeSystem: presentation.activeSystem, systemCount: presentation.systemCount,
      compact: presentation.compact, projectedStaffSpacePx: Math.round(presentation.projectedStaffSpacePx * 10) / 10,
      viewportWidth: viewport.width, viewportHeight: viewport.height,
      engravingWidth: layout?.width ?? null, engravingHeight: layout?.height ?? null,
    });
  }, [layout?.height, layout?.width, measures, presentation, sourceId, viewport.height, viewport.width]);

  // Timed passages need a visible clock cursor even before a note is played.
  // Insert behind the engraved ink, in the SVG's own coordinate system, so
  // resizing the score scales the cursor with its note. Onsets (above), not
  // raw step indices, keep tied notes and selected measure ranges aligned.
  useLayoutEffect(() => {
    if (!showCursor) return undefined;
    const notes = currentStep?.notes ?? [];
    const svg = notes.find((note) => note.el?.ownerSVGElement)?.el?.ownerSVGElement;
    let rectangle = null;
    if (svg) {
      const matrix = svg?.getScreenCTM?.();
      if (matrix) {
        const inverse = matrix.inverse();
        const point = svg.createSVGPoint();
        const noteBounds = notes.flatMap(({ el }) => {
          const bounds = el?.getBoundingClientRect?.();
          if (!bounds?.width || !bounds?.height) return [];
          point.x = bounds.left; point.y = bounds.top;
          const start = point.matrixTransform(inverse);
          point.x = bounds.right; point.y = bounds.bottom;
          const end = point.matrixTransform(inverse);
          return [{ left: start.x, right: end.x, top: start.y, bottom: end.y }];
        });
        const cursor = passageCursorBounds({
          noteBounds,
          staffBoxes: layout?.staffBoxes ?? [],
          activeStaffs: [...new Set((layout?.steps ?? []).flatMap((step) => (step.notes ?? []).map((note) => note.staff ?? 0)))],
          onsetStaffs: [...new Set(notes.map((note) => note.staff ?? 0))],
        });
        if (cursor) {
          rectangle = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
          rectangle.setAttribute('class', `piano-score-passage__cursor${windowOpen === true ? ' is-window-open' : windowOpen === false ? ' is-window-closed' : ''}`);
          Object.entries(cursor).forEach(([name, value]) => rectangle.setAttribute(name, value));
          rectangle.setAttribute('rx', 4);
          rectangle.setAttribute('aria-hidden', 'true');
          svg.insertBefore(rectangle, svg.firstChild);
        }
      }
    }
    return () => rectangle?.remove();
  }, [currentStep, layout?.staffBoxes, layout?.steps, showCursor, windowOpen]);

  // Part selection happened in the MusicXML itself; every remaining staff is active.
  const activeParts = useMemo(() => {
    const parts = {};
    for (const step of layout?.steps ?? []) for (const note of step.notes ?? []) {
      const staff = note.staff ?? 0;
      parts[staff] = true;
    }
    return parts;
  }, [layout]);

  /** The wrong flash, on the note that was owed. Same pattern as the lit layer. */
  useLayoutEffect(() => {
    if (judged || wrongMidi == null) return undefined;
    const flashed = [];
    for (const note of currentStep?.notes ?? []) {
      if (!note.el) continue;
      note.el.classList.add(WRONG);
      flashed.push(note.el);
    }
    return () => { for (const el of flashed) el.classList.remove(WRONG); };
  }, [currentStep, judged, wrongMidi]);

  /**
   * The played pitch, drawn on the staff (wrongNoteGhosts). Its clef and key come
   * from the passage as engraved: part selection renumbers the staves, so the
   * focused document, not the source, says which clef staff 0 wears.
   */
  const ghostContext = useMemo(() => {
    if (!wrongNoteGhosts || !focused.musicXml) return null;
    try {
      const parsed = parseMusicXml(focused.musicXml);
      const clefs = parsed?.parts?.[0]?.clefs ?? {};
      return { fifths: parsed?.key?.fifths ?? 0, clefOf: (staff) => clefs[staff + 1]?.sign ?? (staff >= 1 ? 'F' : 'G') };
    } catch {
      return { fifths: 0, clefOf: (staff) => (staff >= 1 ? 'F' : 'G') };
    }
  }, [focused.musicXml, wrongNoteGhosts]);
  useLayoutEffect(() => {
    // Judged runs too: the drill's takes record verdicts, and the live `wrongMidi`
    // still says what was just played (the verdict marks only flag the owed note).
    if (!ghostContext || wrongMidi == null) return undefined;
    const owed = (currentStep?.notes ?? []).filter((note) => note.el);
    if (!owed.length || owed.some((note) => note.midi === wrongMidi)) return undefined;
    // The nearest owed pitch anchors it: a fumbled left-hand note lands on the left-hand staff.
    const anchor = owed.reduce((best, note) => (Math.abs(note.midi - wrongMidi) < Math.abs(best.midi - wrongMidi) ? note : best));
    const chordMidis = owed.filter((note) => note.el === anchor.el).map((note) => note.midi);
    const ghost = paintWrongGhost(anchor, wrongMidi, { fifths: ghostContext.fifths, clef: ghostContext.clefOf(anchor.staff ?? 0), chordMidis });
    if (ghost) logger().debug('piano.score-passage.wrong-ghost', { id: sourceId ?? null, owed: anchor.midi, played: wrongMidi });
    return () => ghost?.remove();
  }, [currentStep, ghostContext, sourceId, wrongMidi]);

  /**
   * The RECORD, painted onto the engraved notes of a timed run. Found by
   * onset, like the cursor, so ties and measure ranges stay aligned with the
   * expectation's event index.
   */
  useLayoutEffect(() => {
    if (!judged || !expectation) return undefined;
    const classed = [];
    const ticks = [];
    verdicts.forEach((byMidi, index) => {
      const event = expectation.events[index];
      if (!event) return;
      // A held head is judged with the note that struck it (owner, 2026-11-24): same verdict, same mark.
      const notes = [...(elsByOnset.get(onsetKey(event.onsetQuarter)) ?? []), ...(tiesByStart.get(onsetKey(event.onsetQuarter)) ?? [])];
      const wrong = [...byMidi.values()].some((verdict) => verdict.state === 'wrong');
      // Every head of a chord is one engraved group (one `el`), so the chord gets ONE verdict: the worst
      // of its notes. Painted note by note, a chord with one note right and one still owed after a wrong
      // key carried green and × together, and green won (2026-11-28, a left-hand take).
      const byEl = new Map();
      for (const note of notes) {
        if (!note.el) continue;
        const verdict = byMidi.get(note.midi);
        const kind = (verdict && VERDICT_KIND[verdict.state]) || (wrong ? 'wrong' : null);
        if (!kind) continue;
        const held = byEl.get(note.el);
        if (!held || VERDICT_SEVERITY[kind] > VERDICT_SEVERITY[held.kind]) byEl.set(note.el, { kind, state: verdict?.state ?? 'owed' });
      }
      for (const [el, { kind, state }] of byEl) {
        const name = kind === 'wrong' ? WRONG : `piano-note-verdict-${kind}`;
        el.classList.add(name);
        el.setAttribute('data-verdict', state);
        classed.push([el, name]);
        const mark = verdictMark(el, kind);
        if (mark) ticks.push(mark);
      }
    });
    return () => {
      for (const [el, name] of classed) { el.classList.remove(name); el.removeAttribute('data-verdict'); }
      for (const tick of ticks) tick.remove();
    };
  }, [elsByOnset, expectation, judged, tiesByStart, verdicts]);

  /**
   * The trouble spots of a finished free run: a note that took wrong keys is red and carries a circled count (where
   * and how many, never which pitches); on a passed take the rest are green. Marks are this take's only.
   */
  useLayoutEffect(() => {
    if (!troubleSpots || !expectation) return undefined;
    const counts = new Map((troubleSpots.flagged ?? []).map((spot) => [spot.id, spot.count]));
    const clean = new Set(troubleSpots.passed ? troubleSpots.clean ?? [] : []);
    const classed = []; const badges = [];
    expectation.events.forEach((event) => {
      const notes = [...(elsByOnset.get(onsetKey(event.onsetQuarter)) ?? []), ...(tiesByStart.get(onsetKey(event.onsetQuarter)) ?? [])].filter((note) => note.el);
      const count = counts.get(event.id);
      if (count) {
        for (const note of notes) { note.el.classList.add(WRONG); note.el.setAttribute('data-trouble', String(count)); classed.push([note.el, WRONG, true]); }
        const badge = troubleBadge(notes.map((note) => note.el), count, layout?.staffBoxes ?? []);
        if (badge) badges.push(badge);
      } else if (clean.has(event.id)) {
        for (const note of notes) { note.el.classList.add('piano-note-verdict-hit'); classed.push([note.el, 'piano-note-verdict-hit', false]); }
      }
    });
    return () => {
      for (const [el, name, flagged] of classed) { el.classList.remove(name); if (flagged) el.removeAttribute('data-trouble'); }
      for (const badge of badges) badge.remove();
    };
  }, [elsByOnset, expectation, layout?.staffBoxes, tiesByStart, troubleSpots]);

  // Shown only at its final size: an accepted layout, fitted to the stage. A layout the
  // fitter cannot place (no staff boxes) is shown as engraved rather than never.
  const engravingReady = Boolean(layout) && (presentation != null || !(layout.staffBoxes?.length));
  return (
    <div ref={containerRef} className="piano-score-passage" data-engraving-ready={engravingReady || undefined} data-system-count={systemCount || undefined} data-layout-mode={presentation?.mode} data-layout-compact={presentation?.compact || undefined} data-cursor-enabled={String(showCursor)} data-hide-notation={hideNotation ? 'true' : undefined}>
      {fitError && unfitXml === focused.musicXml ? (
        // A passage the stage cannot hold: said plainly where the music would be, not blank paper.
        <div className="musicxml-renderer musicxml-renderer--placeholder" role="status">
          <p>{UNFIT_MESSAGE[fitError] ?? UNFIT_MESSAGE['passage-too-dense']}</p>
        </div>
      ) : focused.musicXml ? (
        <MusicXmlRenderer key={`${systemBreakBefore ?? 'auto'}:${renderScale}:${stretchLastSystem}`} musicXml={focused.musicXml} scale={renderScale} newSystemFromXML stretchLastSystem={stretchLastSystem} fillContainer presentationViewBox={presentation?.viewBox} onLayout={handleLayout} onFailed={handleEngraveFailed}>
          <NoteHighlightLayer step={currentStep} activeParts={activeParts} />
          {fingeringSteps && !hideNotation && engravingReady && (
            <FingeringLayer steps={fingeringSteps} fingerings={fingerings} lineSpacing={layout?.staffBoxes?.[0]?.lineSpacing}
              viewBox={camera.viewBox} reach={fingeringReach} />
          )}
        </MusicXmlRenderer>
      ) : (
        <div className="musicxml-renderer musicxml-renderer--placeholder" role="status">
          <p>Could not read this score.</p>
        </div>
      )}
      {/* FROM MEMORY (Learn, Stage 6): engraved for the take's expectation, drawn out of sight (Exercises.scss). */}
      {hideNotation && <div className="piano-score-passage__memory" role="status"><strong>From memory</strong><p>Play it without the music.</p></div>}
      {!hideNotation && presentation?.mode === 'system' && presentation.systemCount > 1 && <div className="piano-score-passage__map" aria-live="polite">Line {presentation.activeSystem + 1} of {presentation.systemCount}</div>}
    </div>
  );
}

/** What the stage says when a passage cannot be fitted (the host also hears `onUnrunnable`). */
const UNFIT_MESSAGE = Object.freeze({
  'passage-too-dense': 'These bars are too many to show at once.',
  'passage-layout-unbalanced': 'These bars could not be laid out to fit.',
});
/** The tempo a score that names none is counted at — the Sheet Music surface's own. */
const DEFAULT_BPM = 90;
const MAX_PASSAGE_SYSTEMS = 2;
const MIN_PASSAGE_SCALE = 0.65;
/** A recorded verdict state → the class suffix painted on its engraved note. */
const VERDICT_KIND = Object.freeze({ hit: 'hit', early: 'early', late: 'late', lapsed: 'unplayed', miss: 'unplayed' });
// Which verdict a chord (one engraved group) shows when its notes disagree: the one most in need of fixing.
const VERDICT_SEVERITY = Object.freeze({ hit: 0, early: 1, late: 1, unplayed: 2, wrong: 3 });
// A right note is green and needs nothing more (owner, 2026-11-24): only a note to fix carries a mark —
// early ◂ / late ▸ say which way, missed ○ / wrong × say which red.
const VERDICT_MARK = Object.freeze({ early: '\u25C2', late: '\u25B8', unplayed: '\u25CB', wrong: '\u00D7' });

/**
 * A verdict mark (◂ ▸ ○ ×; a hit has none) beside an engraved note, in its SVG's own
 * coordinates (the same screen-to-user mapping the cursor uses). Returns the
 * inserted element, or null where there is no geometry (happy-dom, a detached
 * note).
 *
 * `el` is the engraver's whole stavenote group: noteheads, stem and flag. The
 * mark is placed off the NOTEHEADS, on the side away from the stem. Placed
 * under the group's box, a stem-down note's mark sat under the stem tip,
 * three and a half spaces below the note it judged and past the bottom of a
 * low note's stave, where the passage's ink-fitted viewBox cut it off.
 */
function verdictMark(el, side) {
  if (!VERDICT_MARK[side]) return null;
  const svg = el?.ownerSVGElement;
  const matrix = svg?.getScreenCTM?.();
  if (!matrix) return null;
  const { bounds, stemDown } = verdictAnchor(el);
  if (!bounds) return null;
  const point = svg.createSVGPoint();
  point.x = bounds.left + bounds.width / 2; point.y = stemDown ? bounds.top : bounds.bottom;
  const at = point.matrixTransform(matrix.inverse());
  const text = document.createElementNS('http://www.w3.org/2000/svg', 'text');
  text.setAttribute('class', `piano-score-passage__drift piano-score-passage__drift--${side}`);
  text.setAttribute('x', at.x);
  text.setAttribute('y', stemDown ? at.y - 3 : at.y + 12);
  text.setAttribute('text-anchor', 'middle');
  text.setAttribute('font-size', 12);
  text.setAttribute('aria-hidden', 'true');
  text.textContent = VERDICT_MARK[side];
  svg.appendChild(text);
  return text;
}

/**
 * Where a verdict mark hangs: the union of the group's noteheads (falling back
 * to the whole group when the engraver drew none we can find), and whether its
 * stem points down, so the mark goes above the heads instead of onto the stem.
 */
export function verdictAnchor(el) {
  const rect = (node) => { const box = node?.getBoundingClientRect?.(); return box && box.width && box.height ? box : null; };
  const heads = [...(el?.querySelectorAll?.('.vf-notehead') ?? [])].map(rect).filter(Boolean);
  const whole = rect(el);
  const bounds = heads.length ? heads.reduce((acc, box) => ({
    left: Math.min(acc.left, box.left), right: Math.max(acc.right, box.right),
    top: Math.min(acc.top, box.top), bottom: Math.max(acc.bottom, box.bottom),
  }), { left: Infinity, right: -Infinity, top: Infinity, bottom: -Infinity }) : whole;
  if (!bounds) return { bounds: null, stemDown: false };
  const sized = { ...bounds, width: bounds.right - bounds.left, height: bounds.bottom - bounds.top };
  const stem = rect(el?.querySelector?.('.vf-stem'));
  const stemDown = Boolean(heads.length && stem && (stem.top + stem.bottom) / 2 > (sized.top + sized.bottom) / 2);
  return { bounds: sized, stemDown };
}

/**
 * The circled count over a flagged onset: one badge per event, centred on the chord's top note, above the higher of
 * the staff's top line and the group's own top (a ledger line, a stem), so it never lands on ink. In the SVG's own
 * coordinates, like `verdictMark`; null where there is no geometry (happy-dom).
 */
export function troubleBadge(els, count, staffBoxes = []) {
  const svg = els.find((el) => el?.ownerSVGElement)?.ownerSVGElement;
  const matrix = svg?.getScreenCTM?.();
  if (!matrix) return null;
  const inverse = matrix.inverse();
  const toUser = (x, y) => { const point = svg.createSVGPoint(); point.x = x; point.y = y; return point.matrixTransform(inverse); };
  const anchors = els.map((el) => ({ el, ...verdictAnchor(el) })).filter((anchor) => anchor.bounds);
  if (!anchors.length) return null;
  const top = anchors.reduce((best, anchor) => (anchor.bounds.top < best.bounds.top ? anchor : best));
  const head = toUser(top.bounds.left + top.bounds.width / 2, top.bounds.top);
  const groupTop = Math.min(...els.map((el) => { const box = el.getBoundingClientRect?.(); return box && box.height ? toUser(box.left, box.top).y : head.y; }));
  const centre = toUser(0, (top.bounds.top + top.bounds.bottom) / 2).y;
  const staff = staffBoxes.reduce((nearest, box) => {
    const distance = Math.abs(centre - (box.top + (box.lineSpacing * 2)));
    return !nearest || distance < nearest.distance ? { box, distance } : nearest;
  }, null)?.box;
  const radius = 7;
  const cy = Math.min(head.y, groupTop, staff ? staff.top : head.y) - radius - 3;
  const group = document.createElementNS('http://www.w3.org/2000/svg', 'g');
  group.setAttribute('class', 'piano-score-passage__trouble');
  group.setAttribute('data-count', String(count));
  group.setAttribute('aria-hidden', 'true');
  const circle = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
  circle.setAttribute('cx', head.x); circle.setAttribute('cy', cy); circle.setAttribute('r', radius);
  const text = document.createElementNS('http://www.w3.org/2000/svg', 'text');
  text.setAttribute('x', head.x); text.setAttribute('y', cy + 3.5); text.setAttribute('text-anchor', 'middle'); text.setAttribute('font-size', 10);
  text.textContent = badgeLabel(count);
  group.append(circle, text);
  svg.appendChild(group);
  return group;
}

/** No camera read yet: layout pixels as they are. */
const NO_CAMERA = Object.freeze({ viewBox: null, unit: 1, shift: null, ink: [], staves: [] });

/** The owed note, when something else was played. */
const WRONG = 'piano-note-wrong';
/** Onsets are floats; compare them the way the score compiler groups them. */
const onsetKey = (onsetQuarter) => (Number(onsetQuarter) || 0).toFixed(6);
