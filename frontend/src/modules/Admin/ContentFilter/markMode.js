import { timecode } from './ReviewList.jsx';
import { PREVIEW_LEAD_SEC } from '../../../../../__app_modules/media/media/browser/content-filter/preview/previewStore.js';

/**
 * What I and O will do at the playhead (owner, 2026-12-01: "whenever it's playing on a space that is
 * sufficiently distant from the segment in question, the I and the O buttons should basically create
 * new segments … the trouble is not to confuse it with adjusting existing in and out points"):
 * - 'edges'   near the part in hand (within NEAR_PART_SEC of it): they move its in and out points;
 * - 'new'     anywhere else, or with no part in hand: I starts a new part there;
 * - 'pending' a new part's in point is marked: O finishes it, Esc cancels it;
 * - 'none'    near a part with no single edge to move (several parts together, or one that plays);
 *             also with no playhead (the caption then shows nothing: MarkMode.jsx).
 */
// Near covers the arrival lead: stepping to a part parks the film PREVIEW_LEAD_SEC (4 s) before it, and a
// parent who arrives and presses I means that part's in point (coordinator ruling 2026-12-01). One second
// of margin on top. (RowEditor's LOOP_LEAD_SEC is the 1 s edit-loop lead, not the arrival lead.)
export const NEAR_PART_SEC = PREVIEW_LEAD_SEC + 1;

export function markMode({ t, part, adjustable = true, pending = null }) {
  if (pending != null) return 'pending';
  if (t == null || !Number.isFinite(t)) return 'none';
  if (!part) return 'new';
  if (t >= part.in - NEAR_PART_SEC && t <= part.out + NEAR_PART_SEC) return adjustable ? 'edges' : 'none';
  return 'new';
}

/** The words the strip caption shows for a mode (MarkMode.jsx). `index` is the part's place, from 0. */
export function markLabel(mode, { index = null, pending = null } = {}) {
  if (mode === 'edges') return index == null ? 'I/O → this part\'s edges' : `I/O → Part ${index + 1} edges`;
  if (mode === 'new') return 'I/O → new part';
  if (mode === 'pending') return `marking new part from ${timecode(pending)} — O to finish, Esc to cancel`;
  return 'I/O off: several parts together';
}

export default markMode;
