// Bezel hole (percent of the bezel, from media/emulation/<sys>/<sys>.yml
// presentation.screen) -> RetroArch custom viewport, as the game tablet's older generator
// (_extensions/game-tablet/retroarch) computes it. The server no longer uses this: it
// measures each overlay's own opening and lays the bezel out as RetroArch 1.22 does
// (handheldPicture.mjs). This model takes a bezel narrower than the screen's aspect as
// stretched, which RetroArch does only without input_overlay_auto_scale.
//
// custom_viewport_x / _y are offsets from where a viewport of that size would sit
// centered on screen, not positions from the top-left corner.

export function holeBox(rect, screenW, screenH) {
  for (const k of ['x', 'y', 'width', 'height']) {
    if (typeof rect?.[k] !== 'number') throw new Error(`bezel rect is missing ${k}`);
  }
  const px = (pct, size) => Math.round((pct / 100) * size);
  return { x: px(rect.x, screenW), y: px(rect.y, screenH), width: px(rect.width, screenW), height: px(rect.height, screenH) };
}

/** Where the bezel is drawn: centred at its aspect when the screen is wider, else the whole screen. */
export function bezelBox(screenW, screenH, bezelAspect = null) {
  if (typeof bezelAspect === 'number' && bezelAspect > 0 && screenW / screenH > bezelAspect) {
    const width = Math.round(screenH * bezelAspect);
    return { x: Math.round((screenW - width) / 2), y: 0, width, height: screenH };
  }
  return { x: 0, y: 0, width: screenW, height: screenH };
}

export function viewport(rect, screenW, screenH, bezelAspect = null) {
  const box = bezelBox(screenW, screenH, bezelAspect);
  const inBox = holeBox(rect, box.width, box.height);
  const hole = { ...inBox, x: box.x + inBox.x, y: box.y + inBox.y };
  return {
    custom_viewport_x: hole.x - Math.round((screenW - hole.width) / 2),
    custom_viewport_y: hole.y - Math.round((screenH - hole.height) / 2),
    custom_viewport_width: hole.width,
    custom_viewport_height: hole.height,
  };
}
