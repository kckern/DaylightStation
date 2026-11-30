// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { overlayLayout, measureOpening, openingOnScreen, fitPicture, pictureViewport } from './handheldPicture.mjs';

const BEZEL_16_9 = { aspect: 16 / 9, separateX: false, separateY: false };

/** An RGBA image, opaque except for a see-through rect. */
function image(w, h, hole) {
  const data = Buffer.alloc(w * h * 4, 255);
  for (let y = hole.y; y < hole.y + hole.height; y++) for (let x = hole.x; x < hole.x + hole.width; x++) data[(y * w + x) * 4 + 3] = 0;
  return { width: w, height: h, data };
}

describe('overlayLayout', () => {
  it('reads overlay0 aspect, separation and pieces; 16:9 when no aspect is declared, 9:16 for a portrait name', () => {
    const l = overlayLayout([
      'overlays = 2', 'overlay0_name = "landscape"', 'overlay0_aspect_ratio = 2.2222222',
      'overlay0_auto_y_separation = true', 'overlay0_descs = 2',
      'overlay0_desc0 = "top,0.5,0.25,rect,0.5,0.25"', 'overlay0_desc0_overlay = top.png',
      'overlay0_desc1 = "a,0.9,0.5,radial,0.02,0.04"',
    ].join('\n'));
    expect(l.aspect).toBeCloseTo(2.2222222);
    expect(l.separateX).toBe(false);
    expect(l.separateY).toBe(true);
    expect(l.pieces).toEqual([{ image: 'top.png', x0: 0, y0: 0, x1: 1, y1: 0.5 }]);
    expect(overlayLayout('overlay0_overlay = b.png').aspect).toBeCloseTo(16 / 9);
    expect(overlayLayout('overlay0_name = "portrait-mode"').aspect).toBeCloseTo(9 / 16);
  });
});

describe('measureOpening', () => {
  it('finds the see-through run through the middle of the composited pieces', () => {
    const layout = { ...BEZEL_16_9, pieces: [{ image: 'b.png', x0: 0, y0: 0, x1: 1, y1: 1 }] };
    const o = measureOpening(layout, new Map([['b.png', image(32, 18, { x: 8, y: 3, width: 16, height: 12 })]]), 180);
    expect(o).toEqual({ x: 0.25, y: 3 / 18, width: 0.5, height: 12 / 18 });
  });

  it('is null when the middle is covered or a piece is missing', () => {
    const layout = { ...BEZEL_16_9, pieces: [{ image: 'b.png', x0: 0, y0: 0, x1: 1, y1: 1 }] };
    expect(measureOpening(layout, new Map([['b.png', image(4, 4, { x: 0, y: 0, width: 0, height: 0 })]]))).toBeNull();
    expect(measureOpening(layout, new Map())).toBeNull();
  });
});

describe('openingOnScreen (RetroArch 1.22 auto-scale)', () => {
  const opening = { x: 0.25, y: 0.1, width: 0.5, height: 0.8 };

  it('letterboxes a 16:9 bezel on the 16:10 tablet and pillarboxes it on the wide phone', () => {
    // Tablet: the bezel is 1920x1080 at y 60.
    const tablet = openingOnScreen(opening, 1920, 1200, BEZEL_16_9);
    for (const [k, v] of Object.entries({ x: 480, y: 168, width: 960, height: 864 })) expect(tablet[k]).toBeCloseTo(v);
    // S24: the bezel is 1920x1080 at x 210.
    const phone = openingOnScreen(opening, 2340, 1080, BEZEL_16_9);
    expect(phone.x).toBeCloseTo(210 + 480);
    expect(phone.width).toBeCloseTo(960);
    expect(phone.height).toBeCloseTo(864);
  });

  it('with separation, moves the pieces to the screen edges so the opening grows', () => {
    // A 2.22 bezel on the tablet: height scale 0.72; the top edge goes to 0.1*0.72, the bottom to 1-(0.1*0.72).
    const o = openingOnScreen(opening, 1920, 1200, { aspect: 20 / 9, separateX: true, separateY: true });
    expect(o.y).toBeCloseTo(0.1 * 0.72 * 1200);
    expect(o.y + o.height).toBeCloseTo((1 - 0.1 * 0.72) * 1200);
    expect(o.width).toBeCloseTo(960);
  });
});

describe('fitPicture', () => {
  it('puts an LCD at its largest whole multiple when that fills most of the opening', () => {
    expect(fitPicture({ x: 556, y: 175, width: 803, height: 725 }, { system: 'gb', native: { width: 160, height: 144 } }))
      .toEqual({ x: 558, y: 178, width: 800, height: 720 });
    // GBA: 3x fills 83% of 870x580; 3.6x would make the dot grid uneven.
    expect(fitPicture({ x: 525, y: 276, width: 870, height: 580 }, { system: 'gba', native: { width: 240, height: 160 } }))
      .toEqual({ x: 600, y: 326, width: 720, height: 480 });
  });

  it('falls back to the LCD aspect when no whole multiple fills enough', () => {
    expect(fitPicture({ x: 0, y: 0, width: 300, height: 300 }, { system: 'gb', native: { width: 160, height: 144 } }))
      .toEqual({ x: 0, y: 15, width: 300, height: 270 });
  });

  it('fills a TV opening at 4:3, let out by up to a tenth', () => {
    // Close to 4:3 (1.375): filled whole.
    expect(fitPicture({ x: 242, y: 78, width: 1436, height: 1044 }, { system: 'nes' })).toEqual({ x: 242, y: 78, width: 1436, height: 1044 });
    // Nearly square (Genesis on the tablet): 4:3 less a tenth, 1.2.
    expect(fitPicture({ x: 348, y: 34, width: 1224, height: 1131 }, { system: 'genesis' })).toEqual({ x: 348, y: 90, width: 1224, height: 1020 });
  });
});

describe('pictureViewport', () => {
  it('gives RetroArch offsets from the centred position', () => {
    const v = pictureViewport({
      opening: { x: 556 / 1920, y: 115 / 1080, width: 803 / 1920, height: 725 / 1080 }, layout: BEZEL_16_9,
      system: 'gb', native: { width: 160, height: 144 }, screenW: 1920, screenH: 1200,
    });
    expect(v).toEqual({ custom_viewport_x: -2, custom_viewport_y: -62, custom_viewport_width: 800, custom_viewport_height: 720 });
  });
});
