/**
 * Hand-added parts and films started from scratch (ops:docs/superpowers/specs/2026-11-30-content-filter-hand-added-parts-design.md).
 *
 * A hand part is an `override.addCues` entry with `source: household`, on this copy's clock (local
 * seconds, `precision: ms`). A film started from scratch has an EDL with `source: household` and no
 * cues: there is no refined list, so its certification is computed from its hand parts and its parent
 * sign-off is stored in the override (`override.certification.parent`). One hand part or more is
 * machine-certified (owner ruling 1: it filters like a refined film); none is `none`.
 */
import { certify } from './refine/certification.mjs';

export const HAND_SOURCE = 'household';
/** Hand part ids: `hand-<base36 ms timestamp>`. */
export const HAND_ID = /^hand-[a-z0-9]+$/;

export const isHouseholdFilm = (edl) => edl?.source === HAND_SOURCE;
export const isHandPart = (cue) => cue?.source === HAND_SOURCE;
export const handPartsOf = (override) => (override?.addCues || []).filter(isHandPart);

/** A household film's certification, from its hand parts and the sign-off stored in its override. */
export function householdCertification(override, { at = null } = {}) {
  const parts = handPartsOf(override);
  if (!parts.length) return { level: 'none', blocking: [] };
  const parent = override?.certification?.parent || undefined;
  return certify({ cues: parts, certification: parent ? { parent } : undefined }, { at, cueOverrides: override?.cueOverrides || {} });
}
