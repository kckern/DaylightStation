import { describe, it, expect } from 'vitest';
import { posterRequestSize, posterSrc, POSTER_FALLBACK_SIZE } from './posterImage.js';

describe('posterRequestSize', () => {
  it('asks for the 2:3 frame the box draws, at the screen\'s pixel ratio, snapped up to a ladder step', () => {
    // The Shield: a 235x351 CSS box at devicePixelRatio 2 draws 470x702 device px.
    expect(posterRequestSize(235, 351, 2)).toEqual({ w: 480, h: 720 });
    expect(posterRequestSize(150, 225, 1)).toEqual({ w: 160, h: 240 });
  });

  it('fits the frame by height when the box is wider than 2:3, and by width when taller', () => {
    expect(posterRequestSize(600, 300, 1)).toEqual({ w: 240, h: 360 }); // frame 200x300
    expect(posterRequestSize(200, 900, 1)).toEqual({ w: 240, h: 360 }); // frame 200x300
  });

  it('caps the pixel ratio at 2 and the width at the top step', () => {
    expect(posterRequestSize(235, 351, 3)).toEqual({ w: 480, h: 720 });
    expect(posterRequestSize(2000, 3000, 2)).toEqual({ w: 960, h: 1440 });
  });

  it('has no size for a box that has not been laid out', () => {
    expect(posterRequestSize(0, 0, 2)).toBeNull();
    expect(posterRequestSize(NaN, 300, 1)).toBeNull();
  });
});

describe('posterSrc', () => {
  it('names the size on the display route', () => {
    expect(posterSrc('plex:1', { w: 480, h: 720 })).toBe('/api/v1/display/plex:1?w=480&h=720');
  });
  it('falls back to a middling size, never the original', () => {
    expect(posterSrc('plex:1')).toBe(`/api/v1/display/plex:1?w=${POSTER_FALLBACK_SIZE.w}&h=${POSTER_FALLBACK_SIZE.h}`);
  });
  it('has no source without an id', () => {
    expect(posterSrc(null, { w: 1, h: 1 })).toBeNull();
  });
});
