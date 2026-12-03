/**
 * The `christmas` surround theme: evergreen, gilt and cream, with snow in the
 * rail and band. `christmas-still` is the same look without the snow. The
 * frame is neutral; a definition wears this only when it names it.
 * `surround/builtins.js` imports this, so every frame mounted through
 * `SurroundHost` has the stylesheet.
 */
import "./surround/themes/christmas.scss";
import { registerSurroundThemeVideoPath } from "../../../../__capabilities/playback/browser/surround-video-path.mjs";

export const CHRISTMAS_SURROUND_THEME = 'christmas';
export const CHRISTMAS_STILL_SURROUND_THEME = 'christmas-still';

// A CLEAR PICTURE: nothing of the frame's drawn over the video, so the
// living-room Shield can keep the picture off GPU compositing (christmas-hall
// played at 23-42 fps against 51 bare, 2026-12-02). The plate sits on the
// picture's top edge and the band starts at its bottom edge.
registerSurroundThemeVideoPath(CHRISTMAS_SURROUND_THEME, { clear: true });
registerSurroundThemeVideoPath(CHRISTMAS_STILL_SURROUND_THEME, { clear: true });
