/**
 * The override a finished run saves (composition/content-filter-jobs.mjs applyResults). A remote
 * worker hands back the override it took at claim time; what the household wrote while it ran lives
 * only in the current file and is kept: review marks, the hand-added parts with their rulings, and a
 * household film's sign-off (ops:docs/superpowers/specs/2026-11-30-content-filter-hand-added-parts-design.md,
 * "Never losing a part"). Pure.
 */
import { isHandPart } from './householdFilm.mjs';

export function mergeRunOverride(worker, current) {
  const { review: _stale, ...rest } = worker || {};
  const out = { ...rest };
  if (current?.review) out.review = current.review;
  if (!current) return out;
  // Hand parts: the current file's set, in place of the worker's (an added part stays, a removed one stays gone).
  const handIds = new Set([...(worker?.addCues || []), ...(current.addCues || [])].filter(isHandPart).map((c) => String(c.id)));
  const addCues = [...(worker?.addCues || []).filter((c) => !isHandPart(c)), ...(current.addCues || []).filter(isHandPart)];
  if (addCues.length) out.addCues = addCues; else delete out.addCues;
  const cueOverrides = { ...(worker?.cueOverrides || {}) };
  for (const id of handIds) {
    if (current.cueOverrides?.[id]) cueOverrides[id] = current.cueOverrides[id]; else delete cueOverrides[id];
  }
  if (Object.keys(cueOverrides).length) out.cueOverrides = cueOverrides; else delete out.cueOverrides;
  if (current.certification) out.certification = current.certification; else delete out.certification;
  return out;
}
