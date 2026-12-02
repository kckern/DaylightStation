/**
 * Whether a title's EDL meets what the profile asks for before filtering it.
 * A raw VidAngel EDL has no certification (level none). The profile says what it
 * needs with `requiresCertification` (none | machine | parent); default machine.
 * Household nudges (`cueOverrides.<id>.startMs/endMs`) on a refined EDL are
 * counted: a nudge that uncovers a word drops the level (certification.mjs). A household film
 * (started from scratch) is certified from its hand parts (householdFilm.mjs).
 *
 * A subtitles film (subtitleCues.mjs, rough or refined) filters before a parent signs off, as a
 * film started from scratch does once it has hand parts: over-filtering is the safe error. Its
 * `level` stays what certification says (a parent still has to sign it off to be approved); only
 * `ready` counts its cues as playable, up to a profile that asks for `machine`. A profile that asks
 * for a parent waits for one, as it does for every film.
 */
import { isRefinedEdl } from '../../../../../../shared/contracts/content-filter/refinedTimebase.mjs';
import { certify } from '../../domain/content-filter/refine/certification.mjs';
import { isHouseholdFilm, householdCertification } from '../../domain/content-filter/householdFilm.mjs';
import { isSubtitlesFilm } from '../../domain/content-filter/subtitleCues.mjs';

const LEVELS = ['none', 'machine', 'parent'];
const hasNudges = (cueOverrides) => Object.values(cueOverrides || {})
  .some((ov) => Number.isFinite(ov?.startMs) || Number.isFinite(ov?.endMs));

export function readiness(edl, profile, override = null) {
  // A film started from scratch: certified from its hand parts (none until it has one).
  const counted = isHouseholdFilm(edl) ? householdCertification(override).level
    : isRefinedEdl(edl) && hasNudges(override?.cueOverrides)
    ? certify(edl, { at: edl.certification?.machine?.at ?? null, cueOverrides: override.cueOverrides }).level
    : edl?.certification?.level;
  const level = LEVELS.includes(counted) ? counted : 'none';
  const requires = LEVELS.includes(profile?.requiresCertification) ? profile.requiresCertification : 'machine';
  const certified = LEVELS.indexOf(level) >= LEVELS.indexOf(requires);
  const roughPlays = isSubtitlesFilm(edl) && LEVELS.indexOf(requires) <= LEVELS.indexOf('machine');
  return { level, requires, ready: certified || roughPlays };
}
