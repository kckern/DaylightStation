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
 * The media box, in CSS px, on WHOLE DEVICE PIXELS: its size AND where it lands.
 *
 * `availW` is the column's width and `availH` the tallest the picture may be
 * (both CSS px, as the frame measures them); `aspect` is width / height.
 * `left` is the column's left edge and `top` the picture's natural top edge
 * (the stage's top plus its inset), both CSS px from the viewport, as
 * `getBoundingClientRect` reports them. The column itself may start on a
 * fraction (a 33% rail on a 960px root starts it at 316.797, the engine's
 * 1/64 px nearest 316.8), so no width alone can put a CENTRED box on a pixel,
 * and the engine's own centring rounds to its layout unit besides. The box is
 * therefore PLACED, not centred: `offsetX` is its left edge from the column's
 * (CSS px, published as the box's margin while the stage stops centring), at
 * the whole device pixel nearest the centre that keeps it inside the column.
 * Against a column edge that is itself a layout unit, that offset is exact.
 * `dy` moves it upward only, into the hall above it (the stage clips its
 * foot, never its head), when the inset leaves its top on a fraction.
 *
 * The size is the largest that fits, stepped down until both sides are whole
 * device pixels at the exact ratio and a whole-pixel position exists inside
 * the column. A ratio with no such fit within a few pixels keeps the fitted
 * width and rounds the height.
 *
 * Exact at an integer DPR. At a fractional one (1.5) the CSS sizes are not
 * always representable in the engine's layout units (1/64 px), so the box is
 * within a sixty-fourth of a CSS pixel of whole device pixels.
 *
 * null when anything is missing, so the stylesheet's own sizing stands.
 */
export function snapMediaBox({ availW, availH, aspect, dpr, left = 0, top = 0 } = {}) {
  if (!(availW > 0) || !(availH > 0) || !(aspect > 0) || !Number.isFinite(aspect)) return null;
  const scale = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
  const a = (Number.isFinite(left) ? left : 0) * scale;
  const A = availW * scale;
  const maxW = Math.floor(A + EPS);
  const maxH = Math.floor(availH * scale + EPS);
  const fitW = Math.min(maxW, Math.floor(maxH * aspect + EPS));
  if (fitW <= 0) return null;

  const whole = (w) => {
    const h = w / aspect;
    const rh = Math.round(h);
    return Math.abs(h - rh) < EPS * Math.max(1, h) && rh > 0 && rh <= maxH ? rh : null;
  };
  // The whole device pixel nearest the centred position that keeps a box of
  // width w inside the column; null when the column has none for it.
  const place = (w) => {
    const x0 = a + (A - w) / 2;
    const lo = Math.ceil(a - EPS);
    const hi = Math.floor(a + A - w + EPS);
    if (lo > hi) return null;
    return { x0, x: Math.min(hi, Math.max(lo, Math.round(x0))) };
  };
  let found = null;
  for (let w = fitW; w > 0 && w > fitW - SEARCH; w -= 1) {
    const h = whole(w);
    if (h == null) continue;
    const at = place(w);
    if (at) { found = { w, h, ...at }; break; }
  }
  if (!found) {
    for (let w = fitW; w > 0 && w > fitW - SEARCH; w -= 1) {
      const at = place(w);
      if (at) { found = { w, h: Math.min(maxH, Math.max(1, Math.round(w / aspect))), ...at }; break; }
    }
  }
  if (!found) return null;
  const y0 = (Number.isFinite(top) ? top : 0) * scale;
  const y = Math.floor(y0 + EPS);
  // To 1/1024 px: float noise off, while every layout-unit (1/64) value and
  // every half pixel stays exact.
  const tidy = (v) => { const r = Math.round(v * 1024) / 1024; return r === 0 ? 0 : r; };
  return {
    width: found.w / scale,
    height: found.h / scale,
    offsetX: tidy(found.x / scale - (Number.isFinite(left) ? left : 0)),
    // Not to 1/1024: a fractional inset (67.2) is not dyadic, and must not grow.
    dy: (() => { const v = (Math.min(y, y0) - y0) / scale; return Math.abs(v) < EPS ? 0 : v; })(),
  };
}
