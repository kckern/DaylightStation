/**
 * Whether a title's EDL meets what the profile asks for before filtering it.
 * A raw VidAngel EDL has no certification (level none). The profile says what it
 * needs with `requiresCertification` (none | machine | parent); default machine.
 * Household nudges (`cueOverrides.<id>.startMs/endMs`) on a refined EDL are
 * counted: a nudge that uncovers a word drops the level (certification.mjs). A household film
 * (started from scratch) is certified from its hand parts (householdFilm.mjs).
 */
import { isRefinedEdl } from '../../../../../../shared/contracts/content-filter/refinedTimebase.mjs';
import { certify } from '../../domain/content-filter/refine/certification.mjs';
import { isHouseholdFilm, householdCertification } from '../../domain/content-filter/householdFilm.mjs';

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
  return { level, requires, ready: LEVELS.indexOf(level) >= LEVELS.indexOf(requires) };
}
