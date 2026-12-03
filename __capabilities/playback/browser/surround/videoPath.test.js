// @vitest-environment daylight-dom
// THE VIDEO'S PATH (videoPath.js): what the frame does so the picture can stay
// on the cheap compositing path on the living-room Shield. See
// __docs/reference/player/surround/design.md, "Performance on the Shield".
import { describe, it, expect, afterEach, vi } from 'vitest';
import {
  videoClear, clearVideoVars, snapMediaBox, bandOverlapPx,
  registerSurroundThemeVideoPath, resetSurroundThemeVideoPaths,
} from './videoPath.js';

describe('videoClear', () => {
  afterEach(() => resetSurroundThemeVideoPaths());

  it('leaves a theme that has not opted in exactly as it was', () => {
    expect(videoClear(null, 'classical')).toBe(false);
    expect(videoClear({}, 'neutral')).toBe(false);
  });

  it('keeps the picture clear for a theme that opts in', () => {
    registerSurroundThemeVideoPath('christmas-still', { clear: true });
    expect(videoClear({}, 'christmas-still')).toBe(true);
    expect(videoClear({}, 'classical')).toBe(false);
  });

  it('lets a definition override the theme either way, and only with a real boolean', () => {
    registerSurroundThemeVideoPath('christmas', { clear: true });
    expect(videoClear({ videoOverlap: true }, 'christmas')).toBe(false);
    expect(videoClear({ videoOverlap: false }, 'classical')).toBe(true);
    expect(videoClear({ videoOverlap: 'yes' }, 'christmas')).toBe(true);
    expect(videoClear({ videoOverlap: 'yes' }, 'classical')).toBe(false);
  });
});

describe('clearVideoVars', () => {
  it('hangs the plate wholly above the picture', () => {
    expect(clearVideoVars()).toEqual({ '--placard-straddle': '-100%' });
  });
});

describe('bandOverlapPx', () => {
  afterEach(() => vi.restoreAllMocks());

  it('reads the frame\'s overlap token back in px', () => {
    vi.spyOn(window, 'getComputedStyle').mockReturnValue({ getPropertyValue: (n) => (n === '--band-overlap' ? ' 10px' : '') });
    expect(bandOverlapPx(document.createElement('div'))).toBe(10);
  });

  it('is 0 when there is nothing to read', () => {
    expect(bandOverlapPx(null)).toBe(0);
    vi.spyOn(window, 'getComputedStyle').mockReturnValue({ getPropertyValue: () => '' });
    expect(bandOverlapPx(document.createElement('div'))).toBe(0);
  });
});

describe('snapMediaBox', () => {
  const EPSILON = 1e-6;
  const isWhole = (v) => Math.abs(v - Math.round(v)) < EPSILON;

  it('gives the living-room Shield a whole-device-pixel 16:9 box ON a whole device pixel (960x540 @2x, the authored 33% left rail)', () => {
    // The column starts at 316.8 CSS and is 643.2 wide (in the engine's 1/64
    // px, 316.796875 and 643.203125); the picture's top is at 67.
    const box = snapMediaBox({ availW: 643.203125, availH: 383, aspect: 16 / 9, dpr: 2, left: 316.796875, top: 67 });
    expect(box.width).toBe(640);
    expect(box.height).toBe(360);
    // Centred: 318.4 CSS = 636.8 device. Placed at 637: 318.5 CSS.
    expect(box.offsetX).toBe(1.703125);
    expect(box.dy).toBe(0);
    expect((316.796875 + box.offsetX) * 2).toBe(637);
  });

  it('keeps the ratio exact, never leaves the column, and lands every edge on a device pixel at every fleet size', () => {
    // [root width, root height, dpr, rail fraction]: Shield, office, garage, 4:3-ish, odd widths.
    const cases = [[960, 540, 2, 0.33], [1280, 720, 1, 0.33], [1920, 1080, 1, 0.33], [960, 540, 2, 0.2],
      [1280, 800, 1, 0.33], [1094.7, 600, 1, 0.25], [1920, 1080, 2, 0.33], [1280, 720, 2, 0.33]];
    const unit = (v) => Math.round(v * 64) / 64;
    for (const [rootW, rootH, dpr, rail] of cases) {
      const left = unit(rootW * rail);
      const availW = unit(rootW - left);
      const availH = rootH - 67 - 90 - 10;
      const box = snapMediaBox({ availW, availH, aspect: 16 / 9, dpr, left, top: 67 });
      const x = left + box.offsetX;
      expect(isWhole(box.width * dpr)).toBe(true);
      expect(isWhole(box.height * dpr)).toBe(true);
      expect(Math.round(box.width * dpr) * 9).toBe(Math.round(box.height * dpr) * 16);
      expect(isWhole(x * dpr)).toBe(true);
      expect(isWhole((67 + box.dy) * dpr)).toBe(true);
      expect(x).toBeGreaterThanOrEqual(left - EPSILON);
      expect(x + box.width).toBeLessThanOrEqual(left + availW + EPSILON);
      expect(box.height).toBeLessThanOrEqual(availH);
      // Never more than a hair smaller than the unsnapped box it replaces.
      const ideal = Math.min(availW, availH * 16 / 9);
      expect(ideal - box.width).toBeLessThan(40 / dpr);
    }
  });

  it('moves the picture up, never down, off a fractional top (the stage clips its foot)', () => {
    const box = snapMediaBox({ availW: 768, availH: 383, aspect: 16 / 9, dpr: 2, left: 0, top: 67.2 });
    expect(box.dy).toBeCloseTo(-0.2, 9);
  });

  it('is exact at a fractional DPR only to the engine\'s layout unit', () => {
    const box = snapMediaBox({ availW: 853.33, availH: 400, aspect: 16 / 9, dpr: 1.5, left: 0, top: 67.333 });
    expect(isWhole(box.width * 1.5)).toBe(true);
    expect(isWhole(box.height * 1.5)).toBe(true);
  });

  it('snaps a 4:3 picture the same way', () => {
    const box = snapMediaBox({ availW: 768, availH: 383, aspect: 4 / 3, dpr: 2 });
    expect(Math.round(box.width * 2) * 3).toBe(Math.round(box.height * 2) * 4);
    expect(box.height).toBeLessThanOrEqual(383);
  });

  it('falls back to a rounded height for a ratio with no whole-pixel fit nearby', () => {
    const box = snapMediaBox({ availW: 500, availH: 400, aspect: Math.PI / 2, dpr: 1 });
    expect(Number.isInteger(box.width)).toBe(true);
    expect(Number.isInteger(box.height)).toBe(true);
    expect(box.height).toBeLessThanOrEqual(400);
  });

  it('answers null for anything it cannot measure', () => {
    expect(snapMediaBox({ availW: 0, availH: 300, aspect: 16 / 9, dpr: 2 })).toBeNull();
    expect(snapMediaBox({ availW: 800, availH: -5, aspect: 16 / 9, dpr: 2 })).toBeNull();
    expect(snapMediaBox({ availW: 800, availH: 450, aspect: null, dpr: 2 })).toBeNull();
    expect(snapMediaBox({ availW: 800, availH: 450, aspect: 16 / 9, dpr: undefined })).toEqual({ width: 800, height: 450, offsetX: 0, dy: 0 });
  });
});
