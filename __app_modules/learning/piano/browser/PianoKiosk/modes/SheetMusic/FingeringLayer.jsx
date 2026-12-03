// FingeringLayer.jsx — piano fingerings from the score's Learn file, drawn over
// the engraving.
//
// The numbers live in the Learn file (`fingerings.measures`), never in the score:
// the score's sha keys every child's progress, so it is never rewritten. The
// server sends them only while they match the score as it is now.
//
// A measure's fingers for one hand are listed in onset order, chord notes low to
// high, so they pair with the engraved notes of that hand's staff (0 = rh, the
// top staff; 1 = lh) one for one. When the counts differ the pairing would put
// numbers on the wrong notes, so that hand-measure draws nothing and says so
// once (`piano.score.fingering-mismatch`).
//
// Right-hand numbers sit on one row above the measure's right-hand notes, left-hand
// numbers on one row below its left-hand notes. A step's box is the notehead only,
// so the row is set past the far end of each note's engraved stem (VexFlow draws
// it as a sibling `<id>-stem` group), which is where the beams hang: the numbers
// clear the beams instead of landing between stem and head. In a chord the top
// note's number is the top number, as printed fingerings read.
//
// One <svg> in the layout's pixel space, like LearnInkLayer: solid fill with a
// paper-coloured outline so a number stays legible where it crosses a line.
import { useEffect, useMemo, useRef } from 'react';
import getLogger from '../../../../../../../frontend/src/lib/logging/Logger.js';

let _logger;
function logger() {
  if (!_logger) _logger = getLogger().child({ component: 'piano-fingering-layer' });
  return _logger;
}

const HANDS = [['rh', 0], ['lh', 1]];

/**
 * How far a note's stem reaches past its head, in layout pixels: `{ up, down }`,
 * both >= 0. Read from the engraved SVG; zero when there is no element or stem.
 */
export function stemReach(note) {
  const el = note?.el;
  if (!el?.id || typeof el.getBoundingClientRect !== 'function') return { up: 0, down: 0 };
  const svg = el.ownerSVGElement || el.closest?.('svg');
  let stem = null;
  try { stem = svg?.querySelector?.(`#${CSS.escape(el.id)}-stem`) ?? null; } catch { stem = null; }
  if (!stem) return { up: 0, down: 0 };
  const head = el.getBoundingClientRect();
  const r = stem.getBoundingClientRect();
  if (!r.height) return { up: 0, down: 0 };
  return { up: Math.max(0, head.top - r.top), down: Math.max(0, r.bottom - head.bottom) };
}

/**
 * The numbers to draw, plus the hand-measures whose counts did not match.
 * @param {Array<{measure:number, notes:Array<{midi,staff,x,top,bottom}>}>} steps - in onset order
 * @param {Object<string,{rh?:Array<number|null>, lh?:Array<number|null>}>} fingerings
 * @param {number} [size] - the number's font size in layout pixels
 * @param {(note) => {up:number, down:number}} [reach] - how far each note's stem reaches
 * @returns {Array<{key,measure,hand,midi,finger,x,y}> & {mismatches?: Array}}
 */
export function fingeringMarks(steps, fingerings, size = 16, reach = () => ({ up: 0, down: 0 })) {
  const marks = [];
  const mismatches = [];
  // No steps yet means no engraving yet: nothing to pair, nothing to report.
  if (!fingerings || typeof fingerings !== 'object' || !Array.isArray(steps) || !steps.length) return Object.assign(marks, { mismatches });
  const gap = Math.round(size * 0.3);
  const line = Math.round(size * 0.95);
  for (const [key, hands] of Object.entries(fingerings)) {
    const measure = Number(key);
    if (!Number.isInteger(measure) || !hands) continue;
    const measureSteps = steps.filter((s) => s?.measure === measure);
    for (const [hand, staff] of HANDS) {
      const fingers = hands[hand];
      if (!Array.isArray(fingers) || !fingers.length) continue;
      // Each step's notes on this staff, low to high; a repeat walks the same
      // engraved notes again, so a note already seen is the same note.
      const seen = new Set();
      const chords = [];
      for (const step of measureSteps) {
        const chord = (step.notes || [])
          .filter((n) => n.staff === staff)
          .filter((n) => {
            const id = `${n.midi}|${n.x}`;
            if (seen.has(id)) return false;
            seen.add(id);
            return true;
          })
          .sort((a, b) => a.midi - b.midi);
        if (chord.length) chords.push(chord);
      }
      const count = chords.reduce((sum, c) => sum + c.length, 0);
      if (count !== fingers.length) {
        mismatches.push({ measure, hand, notes: count, fingers: fingers.length });
        continue;
      }
      // One row per hand-measure, past the furthest head or stem tip.
      const notes = chords.flat();
      const rowTop = Math.min(...notes.map((n) => n.top - reach(n).up)) - gap;
      const rowBottom = Math.max(...notes.map((n) => n.bottom + reach(n).down)) + gap + size * 0.75;
      let at = 0;
      for (const chord of chords) {
        const k = chord.length;
        chord.forEach((note, j) => {
          const finger = fingers[at + j];
          if (finger == null) return;
          // Text y is the baseline. Above: the lowest note's number nearest the
          // staff. Below: the highest note's number nearest the staff.
          const y = hand === 'rh' ? rowTop - j * line : rowBottom + (k - 1 - j) * line;
          marks.push({ key: `${measure}-${hand}-${at + j}`, measure, hand, midi: note.midi, finger, x: note.x, y: Math.round(y) });
        });
        at += k;
      }
    }
  }
  return Object.assign(marks, { mismatches });
}

/**
 * @param {Object} p
 * @param {Array} p.steps - the layout's cursor steps (osmdRender buildSteps)
 * @param {Object|null} p.fingerings - the Learn file's `fingerings.measures`, as the server sent them
 * @param {number} [p.lineSpacing] - the engraving's staff-line spacing in layout pixels
 * @param {string|null} [p.viewBox] - the engraved SVG's camera, when it has one (a Learn drill's
 *   ScorePassage fits the engraving to its stage with a viewBox): the layer takes the same one,
 *   `xMidYMid meet`, so its layout-pixel numbers land on the notes the camera shows.
 * @param {(note) => {up:number, down:number}} [p.reach] - each note's stem reach in layout pixels
 *   (default: read from the SVG on screen, which is layout pixels when the engraving is unscaled)
 */
export default function FingeringLayer({ steps, fingerings, lineSpacing = 10, viewBox = null, reach = stemReach }) {
  const size = Math.max(14, Math.round(lineSpacing * 1.7));
  // Stems are read from the engraved SVG, which is laid out by the time the
  // layout's steps exist (they are measured from it).
  const marks = useMemo(() => fingeringMarks(steps, fingerings, size, reach), [steps, fingerings, size, reach]);
  const logged = useRef(new Set());
  useEffect(() => {
    for (const m of marks.mismatches) {
      const id = `${m.measure}|${m.hand}|${m.notes}|${m.fingers}`;
      if (logged.current.has(id)) continue;
      logged.current.add(id);
      logger().warn('piano.score.fingering-mismatch', m);
    }
  }, [marks]);

  if (!marks.length) return null;
  return (
    <svg className="piano-fingering" aria-hidden="true" style={{ '--fingering-size': `${size}px` }}
      {...(viewBox ? { viewBox, preserveAspectRatio: 'xMidYMid meet' } : {})}>
      {marks.map((m) => (
        <text key={m.key} className={`piano-fingering__number is-${m.hand}`} x={m.x} y={m.y} textAnchor="middle">
          {m.finger}
        </text>
      ))}
    </svg>
  );
}
