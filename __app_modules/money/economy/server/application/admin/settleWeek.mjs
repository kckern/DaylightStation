/**
 * The corrections' payout port over PayoutService.settle: one person's school
 * week, as the lines it would mint (`dryRun`) or minted. A correction stamps
 * `{ batch, week, actor }` on every minted entry (see PayoutService.settle).
 * Always `fresh`: a grown-up reviewing a correction must see this minute's
 * evidence, not the preview's 60 s cache.
 *
 *   settleWeek({ person, week, dryRun?, correction? })
 *     → { mode, reason, held, lines: [{ ref, currency, amount, kind, ruleId, txnId? }] }
 *   held: the lines settle would not pay yet (pending, indeterminate)
 */
export function payoutSettleWeek(payout) {
  if (typeof payout?.settle !== 'function') throw new Error('payoutSettleWeek needs a PayoutService');
  return async ({ person, week, dryRun = false, correction = null }) => {
    const r = await payout.settle({ learnerId: person, week, fresh: true, dryRun, correction });
    const list = (dryRun || r?.mode === 'dry-run' ? r?.wouldMint : r?.minted) || [];
    return {
      mode: r?.mode ?? null,
      reason: r?.reason ?? null,
      held: Number(r?.held) || 0,
      lines: list.map((l) => ({ ref: l.ref, currency: l.currency, amount: l.amount, kind: l.kind ?? null, ruleId: l.ruleId ?? null, ...(l.txnId ? { txnId: l.txnId } : {}) })),
    };
  };
}
