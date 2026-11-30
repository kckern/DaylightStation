// Where a handheld's game picture goes inside RetroArch's bezel overlay, for one screen.
// Pure; the service feeds it the overlay's cfg text and its decoded images.
//
// Three steps, each matching what the device really draws:
// 1. The opening: measured from the overlay's own art (the see-through run along the middle
//    row and column of overlay0, composited the way RetroArch places its pieces), in the
//    overlay's normalized coordinates. The console manifest's `screen` is for the web bezel,
//    which is other art.
// 2. The bezel on the screen, as RetroArch 1.22 lays out an overlay with
//    input_overlay_auto_scale (input_driver.c input_overlay_parse_layout / input_overlay_scale):
//    the overlay keeps its aspect (overlay0_aspect_ratio; 16:9 when not declared, 9:16 when its
//    name says portrait), shrunk on the screen's longer axis about the centre. With
//    overlay0_auto_x_separation / _y_separation, pieces left (above) of the middle are moved to
//    the screen's left (top) edge and the others to the far edge instead, so the opening grows.
// 3. The picture in the opening, centred. An LCD handheld (gb, gbc, gba) at the largest whole
//    multiple of its pixels that fits, when that fills most of the opening: the dot-matrix
//    shader's grid is even only at a whole multiple (at 3.6x its cells are 3 and 4 pixels wide,
//    which shows as moiré); else at its own aspect. A TV console at 4:3, let out by up to a tenth
//    either way to fill the tube (as a set's width and height controls did), so a bezel whose
//    opening is not 4:3 is filled without a visible stretch.

const LCD_SYSTEMS = new Set(['gb', 'gbc', 'gba']);

/** Whether a system's screen is a dot-matrix LCD (sized at whole multiples). */
export function isLcd(system) { return LCD_SYSTEMS.has(system); }
/** An LCD's whole-multiple picture is used when it fills at least this share of the opening. */
const INTEGER_MIN_FILL = 0.8;
/** How far a TV console's 4:3 may be let out to fill its opening. */
const TV_ASPECT = 4 / 3;
const TV_STRETCH = 0.1;
/** At or below this alpha a pixel of the art lets the picture through. */
const SEE_THROUGH_ALPHA = 64;

function cfgValues(text) {
  const out = {};
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z0-9_]+)\s*=\s*"?([^"]*?)"?\s*$/);
    if (m) out[m[1]] = m[2];
  }
  return out;
}

const on = (v) => /^(true|1)$/i.test(String(v ?? '').trim());

/** overlay0's layout facts from an overlay cfg: aspect, separation per axis, and its pieces. */
export function overlayLayout(text) {
  const v = cfgValues(text);
  const declared = Number(v.overlay0_aspect_ratio);
  const portrait = /portrait/i.test(v.overlay0_name ?? '');
  const aspect = Number.isFinite(declared) && declared > 0 ? declared : (portrait ? 9 / 16 : 16 / 9);
  const pieces = [];
  if (v.overlay0_overlay) pieces.push({ image: v.overlay0_overlay, x0: 0, y0: 0, x1: 1, y1: 1 });
  const descs = Number(v.overlay0_descs) || 0;
  for (let i = 0; i < descs; i++) {
    const image = v[`overlay0_desc${i}_overlay`];
    const parts = String(v[`overlay0_desc${i}`] ?? '').split(',').map((s) => s.trim());
    if (!image || parts.length < 6) continue;
    const [cx, cy, rx, ry] = [Number(parts[1]), Number(parts[2]), Number(parts[4]), Number(parts[5])];
    if (![cx, cy, rx, ry].every(Number.isFinite)) continue;
    pieces.push({ image, x0: cx - rx, y0: cy - ry, x1: cx + rx, y1: cy + ry });
  }
  return {
    aspect,
    separateX: on(v.overlay0_auto_x_separation),
    separateY: on(v.overlay0_auto_y_separation),
    pieces,
  };
}

/**
 * The opening of overlay0, in its normalized coordinates (fractions 0..1): the see-through run
 * through the middle along the middle row and the middle column, so rounded corners do not
 * shrink it. `images` maps a piece's file (relative to the overlay cfg) to
 * { width, height, data } (RGBA). Null when the middle is covered or an image is missing.
 */
export function measureOpening(layout, images, samples = 2160) {
  const h = samples;
  const w = Math.round(samples * layout.aspect);
  const pieces = layout.pieces.map((p) => ({ ...p, img: images.get?.(p.image) ?? images[p.image] }));
  if (!pieces.length || pieces.some((p) => !p.img)) return null;
  const opaqueAt = (fx, fy) => pieces.some(({ img, x0, y0, x1, y1 }) => {
    if (fx < x0 || fx >= x1 || fy < y0 || fy >= y1) return false;
    const sx = Math.min(img.width - 1, Math.floor(((fx - x0) / (x1 - x0)) * img.width));
    const sy = Math.min(img.height - 1, Math.floor(((fy - y0) / (y1 - y0)) * img.height));
    return img.data[(sy * img.width + sx) * 4 + 3] > SEE_THROUGH_ALPHA;
  });
  const cx = Math.floor(w / 2), cy = Math.floor(h / 2);
  const at = (x, y) => opaqueAt((x + 0.5) / w, (y + 0.5) / h);
  if (at(cx, cy)) return null;
  let l = cx, r = cx, t = cy, b = cy;
  while (l > 0 && !at(l - 1, cy)) l--;
  while (r < w - 1 && !at(r + 1, cy)) r++;
  while (t > 0 && !at(cx, t - 1)) t--;
  while (b < h - 1 && !at(cx, b + 1)) b++;
  return { x: l / w, y: t / h, width: (r - l + 1) / w, height: (b - t + 1) / h };
}

/** One axis of the bezel on the screen: an edge's fraction of the overlay to a screen pixel. */
function axis(length, scale, separated) {
  return {
    low: (e) => (separated ? e * scale : 0.5 + (e - 0.5) * scale) * length,
    high: (e) => (separated ? 1 - (1 - e) * scale : 0.5 + (e - 0.5) * scale) * length,
  };
}

/** The opening (overlay fractions) in screen pixels, laid out as RetroArch does for this screen. */
export function openingOnScreen(opening, screenW, screenH, layout) {
  const display = screenW / screenH;
  const xScale = display > layout.aspect ? layout.aspect / display : 1;
  const yScale = display > layout.aspect ? 1 : display / layout.aspect;
  const ax = axis(screenW, xScale, layout.separateX);
  const ay = axis(screenH, yScale, layout.separateY);
  const x = ax.low(opening.x), right = ax.high(opening.x + opening.width);
  const y = ay.low(opening.y), bottom = ay.high(opening.y + opening.height);
  return { x, y, width: right - x, height: bottom - y };
}

/** The picture inside an opening (screen pixels), centred; integers. */
export function fitPicture(opening, { system, native }) {
  const lcd = isLcd(system);
  const nw = native?.width, nh = native?.height;
  let width, height;
  if (lcd && nw > 0 && nh > 0) {
    const k = Math.floor(Math.min(opening.width / nw, opening.height / nh));
    const fill = k >= 1 ? Math.max((k * nw) / opening.width, (k * nh) / opening.height) : 0;
    if (fill >= INTEGER_MIN_FILL) { width = k * nw; height = k * nh; }
  }
  if (width === undefined) {
    const own = opening.width / opening.height;
    const aspect = lcd && nw > 0 && nh > 0
      ? nw / nh
      : Math.min(TV_ASPECT * (1 + TV_STRETCH), Math.max(TV_ASPECT * (1 - TV_STRETCH), own));
    width = Math.min(opening.width, opening.height * aspect);
    height = width / aspect;
  }
  // Down to whole pixels, so it stays inside the opening; a hair of float error is not a pixel.
  width = Math.floor(width + 1e-6);
  height = Math.floor(height + 1e-6);
  const x = Math.round(opening.x + (opening.width - width) / 2 + 1e-6);
  const y = Math.round(opening.y + (opening.height - height) / 2 + 1e-6);
  return { x, y, width, height };
}

/** RetroArch's custom viewport for a picture rect: x/y are offsets from the centred position. */
export function customViewport(picture, screenW, screenH) {
  return {
    custom_viewport_x: picture.x - Math.round((screenW - picture.width) / 2),
    custom_viewport_y: picture.y - Math.round((screenH - picture.height) / 2),
    custom_viewport_width: picture.width,
    custom_viewport_height: picture.height,
  };
}

/** The whole chain for one core: opening (overlay fractions) to RetroArch's viewport keys. */
export function pictureViewport({ opening, layout, system, native, screenW, screenH }) {
  const onScreen = openingOnScreen(opening, screenW, screenH, layout);
  return customViewport(fitPicture(onScreen, { system, native }), screenW, screenH);
}
