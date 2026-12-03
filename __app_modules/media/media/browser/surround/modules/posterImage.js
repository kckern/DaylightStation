// A concert poster asked for at the size it is drawn. `/api/v1/display/<id>`
// redirects to the Plex proxy, which resizes (Plex's own transcoder, cached on
// its side) when handed `?w=&h=`; without them it serves the ORIGINAL, from
// 341x512 to 1336x1920 in this library. The living-room Shield draws the rail's
// poster about 470x700 device px over a playing video, and an original that
// size or larger is a big texture to decode, keep and scale on a weak mobile
// GPU. Widths snap to a short ladder so a fluid rail asks for a handful of
// sizes, all warm in Plex's cache.

export const POSTER_WIDTH_STEPS = [160, 240, 320, 480, 640, 960];
/** Before the rail is laid out (and in a test DOM): middling, never the original. */
export const POSTER_FALLBACK_SIZE = Object.freeze({ w: 480, h: 720 });
/** The clip band's "next, from" thumbnail: 4.4rem tall, 2x at most. */
export const POSTER_THUMB_SIZE = Object.freeze({ w: 160, h: 240 });

/**
 * The 2:3 frame a box of `boxW` x `boxH` CSS px draws (it fills the height
 * and is limited by the width), in device px (ratio capped at 2), snapped up
 * to a ladder step.
 * @returns {{w: number, h: number} | null} null for a box not yet laid out
 */
export function posterRequestSize(boxW, boxH, dpr = 1) {
  if (!(boxW > 0) || !(boxH > 0)) return null;
  const ratio = Math.min(2, Math.max(1, Number.isFinite(dpr) ? dpr : 1));
  const frameW = Math.min(boxW, (boxH * 2) / 3) * ratio;
  const w = POSTER_WIDTH_STEPS.find((step) => step >= frameW - 0.5) ?? POSTER_WIDTH_STEPS[POSTER_WIDTH_STEPS.length - 1];
  return { w, h: Math.round(w * 1.5) };
}

/** The display route for a poster at a size (the fallback size when none). */
export function posterSrc(contentId, size = null) {
  if (!contentId) return null;
  const { w, h } = size || POSTER_FALLBACK_SIZE;
  return `/api/v1/display/${contentId}?w=${w}&h=${h}`;
}

// The size the rail last asked for, so the clip band can warm the NEXT
// concert's rail poster at exactly the URL the rail will request.
let railSize = null;
export function rememberRailPosterSize(size) { if (size) railSize = size; }
export function railPosterSize() { return railSize; }
