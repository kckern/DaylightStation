/**
 * What is next on a child's day, for a result card (2026-11-30).
 *
 * Read from the status board's paint cache (`status/boardCache.js`), which the
 * board writes every time it settles, so the card costs no server call. The
 * cache is a picture taken before this sitting began, so the work that just
 * finished is still drawn pending there: the caller names its agenda unit
 * (`excludeUnitIds`) and it is skipped.
 *
 * Answers one of:
 *   { state: 'next', label }   the first required disc still owed, in board order
 *   { state: 'all-done' }      today's picture holds nothing more that is owed
 *   null                       no picture of today for this child: say nothing
 *                              rather than guess ("Back to my day" is the honest button)
 */
import { readBoardCache } from "../status/boardCache.js";
import { localStudyDay } from "../selfService/useScanCeremony.js";

export function nextAgendaItem(learnerId, { excludeUnitIds = [], now = Date.now(), cache } = {}) {
  const picture = cache === undefined ? readBoardCache() : cache;
  if (!learnerId || !picture || picture.studyDay !== localStudyDay(now)) return null;
  const summary = picture.learners?.[learnerId]?.summary;
  if (!summary || !Array.isArray(summary.segments)) return null;
  const skip = new Set(excludeUnitIds.filter(Boolean));
  const owed = summary.segments.find((segment) => !segment.supplemental && !segment.elective
    && segment.state !== 'passed' && !skip.has(segment.unitId) && segment.label);
  return owed ? { state: 'next', label: owed.label } : { state: 'all-done' };
}

/** The result card's one primary button. */
export function nextActionLabel(next) {
  return next?.state === 'next' ? `Next: ${next.label}` : 'Back to my day';
}
