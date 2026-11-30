// Bezel hole (percent of the bezel, from media/emulation/<sys>/<sys>.yml
// presentation.screen) -> RetroArch custom viewport for the screen it runs on.
// One source for every handheld: the server computes it per device screen
// (GET /api/v1/emulator/handheld/presentation/:runner), and the game tablet's
// generator (_extensions/game-tablet/retroarch) re-exports it.
//
// Two facts about RetroArch 1.22 on Android, both measured on the game tablet:
// - A full-screen overlay that declares overlayN_aspect_ratio, with
//   input_overlay_auto_scale on, keeps that aspect on a screen WIDER than it (measured on
//   the S24, 2340x1080 with a 16:9 bezel: the bezel is 1920 wide and centred, black bars
//   left and right). On a narrower screen (the tablet's 16:10) it is stretched to the
//   whole screen, and so is an overlay that declares no aspect. The hole is the rect's
//   percentages of the box the bezel is drawn in.
// - custom_viewport_x / _y are offsets from where a viewport of that size would sit
//   centered on screen, not positions from the top-left corner.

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
