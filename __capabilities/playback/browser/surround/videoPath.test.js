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
  const device = (box, dpr) => ({ w: box.width * dpr, h: box.height * dpr });

  it('gives the living-room Shield a whole-device-pixel 16:9 box (960x540 @2x, 20% rail, 67px inset, 90px reserve)', () => {
    const box = snapMediaBox({ availW: 768, availH: 383, aspect: 16 / 9, dpr: 2 });
    expect(box).toEqual({ width: 680, height: 382.5 });
    const d = device(box, 2);
    expect(d).toEqual({ w: 1360, h: 765 });
  });

  it('keeps the ratio exact, never exceeds the room, and leaves an even gutter so the centred box lands on a pixel', () => {
    for (const [availW, availH, dpr] of [[768, 383, 2], [1536, 700, 1], [1280, 591.3, 1.5], [960, 1000, 2], [1094.7, 480, 1]]) {
      const box = snapMediaBox({ availW, availH, aspect: 16 / 9, dpr });
      const d = device(box, dpr);
      expect(Math.abs(d.w - Math.round(d.w))).toBeLessThan(1e-6);
      expect(Math.abs(d.h - Math.round(d.h))).toBeLessThan(1e-6);
      expect(Math.round(d.w) * 9).toBe(Math.round(d.h) * 16);
      expect(box.width).toBeLessThanOrEqual(availW);
      expect(box.height).toBeLessThanOrEqual(availH);
      const gutter = Math.floor(availW * dpr + 1e-6) - Math.round(d.w);
      expect(gutter % 2).toBe(0);
      // Never more than a hair smaller than the unsnapped box it replaces.
      const ideal = Math.min(availW, availH * 16 / 9);
      expect(ideal - box.width).toBeLessThan(40 / dpr);
    }
  });

  it('snaps a 4:3 picture the same way', () => {
    const box = snapMediaBox({ availW: 768, availH: 383, aspect: 4 / 3, dpr: 2 });
    const d = device(box, 2);
    expect(Math.round(d.w) * 3).toBe(Math.round(d.h) * 4);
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
    expect(snapMediaBox({ availW: 800, availH: 450, aspect: 16 / 9, dpr: undefined })).toEqual({ width: 800, height: 450 });
  });
});
