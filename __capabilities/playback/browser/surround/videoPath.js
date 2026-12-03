// THE VIDEO'S PATH — what the frame does so the picture stays on the cheap
// compositing path.
//
// On the living-room Shield (Android WebView, a 960x540 CSS root at 2x) a
// full-screen video renders at ~51 fps and the same video inside the surround
// at 23-42 (2026-12-02). A full-screen picture with nothing over it is what the
// WebView can hand to the display as-is. A picture with chrome drawn over its
// edges, clipped, filtered, or standing on a fractional device pixel has to be
// composited by the GPU on every decoded frame, and that is where the frames go.
//
// Always, whatever the theme: the media box is laid out on whole device pixels
// and never clipped, filtered or faded; the parted curtain is hidden; the
// Player's upscale effects are off.
//
// A CLEAR PICTURE goes further: the plate hangs wholly above the picture's top
// edge, the band starts at its bottom edge (the picture gives up the strip the
// band used to borrow, so the band keeps its height), and the theme draws
// nothing on it. That changes a theme's composition, so the THEME opts in
// (`registerSurroundThemeVideoPath`; christmas does), and a definition may
// override either way with `videoOverlap: true | false`. The classical theme
// keeps its owner-tuned straddle and veil until it opts in.
//
// See __docs/reference/player/surround/design.md, "Performance on the Shield".

const themeClear = new Map();

/**
 * A theme says whether its frames keep the picture clear by default. Called by
 * the theme's own entry module (e.g. `surround-christmas.mjs`), beside its sheet.
 */
export function registerSurroundThemeVideoPath(theme, { clear = false } = {}) {
  if (typeof theme === 'string' && theme) themeClear.set(theme, clear === true);
}

/** Test seam: forget every theme's registration. */
export function resetSurroundThemeVideoPaths() {
  themeClear.clear();
}

/**
 * Is the picture kept clear? `videoOverlap: true` says no and `false` says yes,
 * whatever the theme; otherwise the theme's registration decides (default no).
 */
export function videoClear(definition, theme) {
  if (definition?.videoOverlap === true) return false;
  if (definition?.videoOverlap === false) return true;
  return themeClear.get(theme) === true;
}

/**
 * The frame token a clear picture needs, published inline on the frame root so
 * no theme's own straddle can put the plate back on the picture.
 */
export function clearVideoVars() {
  return { '--placard-straddle': '-100%' };
}

/**
 * The strip the band borrows from the picture (`--band-overlap`, a frame token
 * in px), read from the frame root's computed style. A clear picture gives the
 * band that strip back by taking it off the picture, so the band keeps its
 * height. 0 when it cannot be read.
 */
export function bandOverlapPx(root) {
  if (!root || typeof window === 'undefined' || typeof window.getComputedStyle !== 'function') return 0;
  const v = parseFloat(window.getComputedStyle(root).getPropertyValue?.('--band-overlap'));
  return Number.isFinite(v) && v > 0 ? v : 0;
}

const EPS = 1e-6;
/** How far below the fitted width to look for a whole-pixel ratio. */
const SEARCH = 64;

/**
 * The media box, in CSS px, on WHOLE DEVICE PIXELS.
 *
 * `availW` is the column's width and `availH` the tallest the picture may be
 * (both CSS px, as the frame measures them); `aspect` is width / height. The
 * box is the largest that fits, stepped down until both its sides are whole
 * device pixels at the exact ratio, and the gutter either side of the centred
 * box is a whole device pixel too (an even leftover). A ratio with no such fit
 * within a few pixels keeps the fitted width and rounds the height.
 *
 * null when anything is missing, so the stylesheet's own sizing stands.
 */
export function snapMediaBox({ availW, availH, aspect, dpr } = {}) {
  if (!(availW > 0) || !(availH > 0) || !(aspect > 0) || !Number.isFinite(aspect)) return null;
  const scale = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
  const maxW = Math.floor(availW * scale + EPS);
  const maxH = Math.floor(availH * scale + EPS);
  const fitW = Math.min(maxW, Math.floor(maxH * aspect + EPS));
  if (fitW <= 0) return null;

  const whole = (w) => {
    const h = w / aspect;
    const rh = Math.round(h);
    return Math.abs(h - rh) < EPS * Math.max(1, h) && rh > 0 && rh <= maxH ? rh : null;
  };
  const pick = (needEven) => {
    for (let w = fitW; w > 0 && w > fitW - SEARCH; w -= 1) {
      if (needEven && (maxW - w) % 2 !== 0) continue;
      const h = whole(w);
      if (h != null) return { w, h };
    }
    return null;
  };
  const found = pick(true) ?? pick(false)
    ?? { w: fitW, h: Math.min(maxH, Math.max(1, Math.round(fitW / aspect))) };
  return { width: found.w / scale, height: found.h / scale };
}
