import { describe, it, expect } from 'vitest';
import { passageNumberPlacements, passageNumberHeadroom, PASSAGE_NUMBER_LIFT, PASSAGE_NUMBER_ROOM } from './focusRangeGeometry.js';

// One system, two bars of two steps. The cursor stands on the staff (200-300);
// the second bar's first note climbs on ledger lines to 150.
const measures = [{ firstStep: 0, lastStep: 1 }, { firstStep: 2, lastStep: 3 }];
const cursorBoxes = [0, 1, 2, 3].map((i) => ({ x: 100 + i * 50, top: 200, bottom: 300 }));
const stepBoxes = cursorBoxes.map((box, i) => (i === 2 ? { ...box, top: 150 } : box));
const measureRects = [{ left: 80, right: 180, system: 0 }, { left: 180, right: 280, system: 0 }];
const geometry = { measures, stepBoxes, cursorBoxes, measureRects };
const passages = [{ id: 'a', inMeasure: 0, outMeasure: 0 }, { id: 'b', inMeasure: 1, outMeasure: 1 }];

describe('passageNumberPlacements', () => {
  it('stands each number a fixed lift over the staff, not over a high note elsewhere on the system', () => {
    const [a] = passageNumberPlacements(passages, geometry);
    expect(a).toMatchObject({ id: 'a', left: 84, anchor: 188 });
    expect(a.top).toBe(188 - PASSAGE_NUMBER_LIFT);
  });

  it('rises over ink in its own column (a slur, a stem) so it never sits on the music', () => {
    // A slur over bar 1 reaching 160, and the system above's stems far higher up (off to one side of the room).
    const ink = [[160, 175, 90, 170, 'slur'], [20, 60, 90, 170, 'system above']];
    const [a, b] = passageNumberPlacements(passages, { ...geometry, ink });
    expect(a.anchor).toBe(160);
    expect(a.top).toBe(160 - PASSAGE_NUMBER_LIFT);
    // Bar 2's column has no ink over it: its number keeps the staff anchor.
    expect(b.anchor).toBe(188);
  });

  it('ignores ink outside the column and strips that carry no x', () => {
    const ink = [[150, 170, 400, 420], [100, 190]];
    expect(passageNumberPlacements(passages, { ...geometry, ink })[0].anchor).toBe(188);
  });

  it("a passage that opens a system ignores the system above's brace and clef reaching into its room", () => {
    // System 2 staff at 500-600; the column also holds system 1's clef (from 200 down to 520).
    const m = [{ firstStep: 0, lastStep: 0 }];
    const boxes = [{ x: 140, top: 500, bottom: 600 }];
    const rects = [{ left: 40, right: 240, system: 1 }];
    const ink = [[200, 520, 30, 90, 'system 1 clef and brace'], [470, 490, 100, 200, 'own slur']];
    const [c] = passageNumberPlacements([{ id: 'c', inMeasure: 0, outMeasure: 0 }], { measures: m, stepBoxes: boxes, cursorBoxes: boxes, measureRects: rects, ink });
    expect(c.anchor).toBe(470);
    expect(c.top).toBe(470 - PASSAGE_NUMBER_LIFT);
  });

  it('stands over the first note, clear of the clef, key and time signature at the system start', () => {
    const m = [{ firstStep: 0, lastStep: 0 }];
    const boxes = [{ x: 160, top: 200, bottom: 300 }];
    const [a] = passageNumberPlacements([{ id: 'a', inMeasure: 0, outMeasure: 0 }], { measures: m, stepBoxes: boxes, measureRects: [{ left: 40, right: 260, system: 0 }] });
    expect(a.left).toBe(140);
  });

  it('never lets two numbers overlap', () => {
    const m = [{ firstStep: 0, lastStep: 0 }, { firstStep: 1, lastStep: 1 }];
    const boxes = [{ x: 100, top: 200, bottom: 300 }, { x: 110, top: 200, bottom: 300 }];
    const rects = [{ left: 80, right: 105, system: 0 }, { left: 105, right: 130, system: 0 }];
    const [a, b] = passageNumberPlacements([{ id: 'a', inMeasure: 0, outMeasure: 0 }, { id: 'b', inMeasure: 1, outMeasure: 1 }], { measures: m, stepBoxes: boxes, measureRects: rects });
    const meet = Math.abs(a.left - b.left) < 40 && Math.abs(a.top - b.top) < 40;
    expect(meet).toBe(false);
  });

  it('asks the engraving for the room plus the band pad', () => {
    expect(passageNumberHeadroom()).toBe(PASSAGE_NUMBER_ROOM + 12);
  });
});
