// Bezel hole (percent of the bezel, from media/emulation/<sys>/<sys>.yml
// presentation.screen) -> RetroArch custom viewport for the screen it runs on.
// One source for every handheld: the server computes it per device screen
// (GET /api/v1/emulator/handheld/presentation/:runner), and the game tablet's
// generator (_extensions/game-tablet/retroarch) re-exports it.
//
// Two facts about RetroArch 1.22 on Android, both measured on the game tablet:
// - A full-screen overlay is stretched to the whole screen; it does not keep the
//   bezel's 16:9 (input_overlay_auto_scale had no effect). So the hole is the rect's
//   percentages of the screen itself.
// - custom_viewport_x / _y are offsets from where a viewport of that size would sit
//   centered on screen, not positions from the top-left corner.

export function holeBox(rect, screenW, screenH) {
  for (const k of ['x', 'y', 'width', 'height']) {
    if (typeof rect?.[k] !== 'number') throw new Error(`bezel rect is missing ${k}`);
  }
  const px = (pct, size) => Math.round((pct / 100) * size);
  return { x: px(rect.x, screenW), y: px(rect.y, screenH), width: px(rect.width, screenW), height: px(rect.height, screenH) };
}

export function viewport(rect, screenW, screenH) {
  const hole = holeBox(rect, screenW, screenH);
  return {
    custom_viewport_x: hole.x - Math.round((screenW - hole.width) / 2),
    custom_viewport_y: hole.y - Math.round((screenH - hole.height) / 2),
    custom_viewport_width: hole.width,
    custom_viewport_height: hole.height,
  };
}
