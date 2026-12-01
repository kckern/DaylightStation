/**
 * `contentfilter snap`: the mute cues Whisper snaps to word boundaries, each at its EXPECTED local
 * time (EDL cues through the sync; srt addCues are already local). A hand-added part (source
 * household) is never snapped: what the parent marked is what is hidden (owner ruling 2, 2026-11-30).
 */
import { isHandPart } from '../../server/domain/content-filter/householdFilm.mjs';

export function snapTargets({ edl, override, stemsFor }) {
  const off = override?.sync?.offsetSec || 0;
  const scale = override?.sync?.scale ?? 1;
  const targets = [];
  for (const c of edl?.cues || []) {
    if ((c.type !== 'mute' && c.effect !== 'mute') || !stemsFor(c.category)) continue;
    targets.push({ kind: 'edl', id: c.id, sec: c.in * scale + off, stems: stemsFor(c.category) });
  }
  for (const c of override?.addCues || []) {
    if (isHandPart(c) || (c.effect !== 'mute' && c.type !== 'mute')) continue;
    const stems = stemsFor(c.category) || (c.label ? [c.label.toLowerCase()] : null);
    if (stems) targets.push({ kind: 'add', id: c.id, sec: c.in, stems });
  }
  return targets;
}
