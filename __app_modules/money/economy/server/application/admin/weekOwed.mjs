/**
 * The corrections' `weekOwed` port over the earnings preview: what the earn
 * rules say a person is owed for a school week, `{ silver, gems }`.
 *
 * Read `fresh` (past the preview's 60 s cache), like the payout's dry run
 * (settleWeek), so both read the same evidence. `null` for a person the
 * preview does not know (EntityNotFoundError: off the school roster): the
 * Admin shows such a row but never compares it. Any other failure throws.
 */
export function earningsWeekOwed(preview) {
  if (typeof preview?.preview !== 'function') throw new Error('earningsWeekOwed needs the earnings preview');
  return async (person, week) => {
    try {
      const p = await preview.preview({ learnerId: person, week, fresh: true });
      return { silver: p?.totals?.silver ?? 0, gems: p?.totals?.gems ?? 0 };
    } catch (error) {
      if (error?.name === 'EntityNotFoundError') return null;
      throw error;
    }
  };
}
