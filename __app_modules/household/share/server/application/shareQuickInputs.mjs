/**
 * Share quick inputs — the phone sends a share as a quick input of kind text
 * (the shared text itself), through the same queue, receipts and allowance as
 * a typed note. One intake per target screen, over one ledger, so a share
 * counts once however it is retried.
 *
 *   POST /api/v1/share/text              -> the default target
 *   POST /api/v1/share/to/<target>/text  -> that target
 *
 * Device binding: `quick_input: { share: [<username>] }` on the phone's entry
 * in the household devices file.
 *
 * Reference: __docs/reference/core/share.md
 */
import { PHONE_TARGET } from '../domain/sharePolicy.mjs';
import {
  QuickInputIntake, QuickInputLedger, QuickInputEndpoint, boundUsers, deviceKeyOf,
} from '../../../../../__capabilities/quick-input/server/public.mjs';

export const SHARE_BOT = 'share';

/** The intake's kind handler for one target: route the text, answer with what was started. */
export function shareTextHandler({ router, target, destinationIds = new Set() }) {
  return {
    process: async (input) => {
      const text = input.body.toString('utf8');
      // A destination in config with no adapter behind it (not wired here): try again later, not a refusal.
      if (destinationIds.has(target) && !router.gateway?.has(target)) return { unavailable: true };
      // The phone's device key: a declined link falls back to the Journal only where the Journal admits the phone.
      const deviceKey = deviceKeyOf(input.deviceId);
      const result = await router.route({ text, target, username: input.username, capturedAt: input.capturedAt, inputId: input.inputId, features: input.clientFeatures ?? [], deviceKey });
      if (!result.routed) {
        // A destination that cannot take it now (not set up, its allowance used) may be tried again.
        if (result.reason === 'daily_limit') return { dailyLimit: { limit: 'inputs', retryAfterSeconds: result.retryAfterSeconds ?? 3600 } };
        if (result.reason === 'unavailable') return { unavailable: true };
        // Nothing here can cast it: a plain, specific answer an old phone build can show.
        // A declined link (a book not on loan) that could not go to the Journal answers the same: the intake's
        // `nothing` answer carries only `failure`, so its `declined` reason is not in the reply (it is logged).
        if (result.reason === 'not_castable') return { nothing: 'unusable_input', failure: 'not-castable' };
        return { nothing: 'unusable_input' };
      }
      // A declined link saved to the Journal answers `{ kind: 'journal', ok: true, declined }`, as a send to the
      // journal does: the phone reads it as "Saved to Journal".
      // An acknowledgement, not only a summary: the ledger keeps it, so a retry of the
      // same input (a duplicate) answers with the same job and the phone can follow it.
      return { state: {}, acknowledgement: { share: result.summary } };
    },
  };
}

/**
 * @param {Object} deps
 * @param {ShareRouter} deps.router
 * @param {{ defaultTarget: string, targets: Array<{ id: string }> }} deps.policy
 * @param {Object|null} deps.ledgerStore
 * @param {(deviceKey: string) => Object|null|undefined} deps.deviceConfig
 * @returns {{ default: QuickInputEndpoint, byTarget: Map<string, QuickInputEndpoint>,
 *   remember: (username: string, inputId: string, share: object) => void }}
 *   `remember` writes a retry's new summary back to the input's ledger record, so a
 *   duplicate send of the same input answers with the job it follows now
 */
export function createShareQuickInputs({
  router, policy, ledgerStore, limits = {}, timezone, deviceConfig, clock = Date.now, logger = {},
}) {
  const ledger = ledgerStore ? new QuickInputLedger({ store: ledgerStore, limits, timezone, clock }) : null;
  const deviceUsers = (deviceKey) => boundUsers(deviceConfig?.(deviceKey), SHARE_BOT, 'text');
  const destinationIds = new Set((policy.destinations ?? []).map((d) => d.id));
  // A destination's intake keeps its own ledger kind: an input id refused on a screen
  // (`not-castable`) can still be sent on to the journal, in either order.
  const kindOf = (target) => (destinationIds.has(target) ? `text-${target}` : 'text');
  const endpointFor = (target) => new QuickInputEndpoint({
    intake: ledger
      ? new QuickInputIntake({ bot: SHARE_BOT, kind: kindOf(target), ledger, clock, logger, handler: shareTextHandler({ router, target, destinationIds }) })
      : null,
    // The share binding admits the phone; a destination may bind devices more narrowly (the Journal
    // needs the phone bound for the Journalist too), and both must hold.
    deviceUsers: destinationIds.has(target)
      ? (deviceKey) => deviceUsers(deviceKey).filter((user) => !router.gateway?.has(target) || router.gateway.allows(target, deviceKey, user) !== false)
      : deviceUsers,
    // A share has no chat to reply in: the user is its own conversation.
    resolveConversationId: (username) => username,
    logger,
  });
  const byTarget = new Map([...policy.targets.map((t) => t.id), PHONE_TARGET, ...(policy.destinations ?? []).map((d) => d.id)].map((id) => [id, endpointFor(id)]));
  const remember = (username, inputId, share) => {
    if (!ledger || !username || !inputId || !ledger.record(username, 'text', inputId)) return;
    ledger.mark(username, 'text', inputId, { acknowledgement: { share } });
  };
  return { default: byTarget.get(policy.defaultTarget), byTarget, remember };
}
