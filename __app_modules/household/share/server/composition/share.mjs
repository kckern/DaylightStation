/**
 * The share router: anything shared from the phone, through one intake, to
 * the handler of the app that owns that kind of thing (a video: Media).
 *
 * Reference: __docs/reference/core/share.md
 */
import { YamlQuickInputLedgerStore } from '../../../../../__capabilities/quick-input/server/adapters/index.mjs';
import { quickInputLimits } from '../../../../../__capabilities/quick-input/server/public.mjs';
import { ShareRouter } from '../application/ShareRouter.mjs';
import { ShareGateway } from '../application/ShareGateway.mjs';
import { createShareQuickInputs, SHARE_BOT } from '../application/shareQuickInputs.mjs';
import { createShareRouter } from '../api/share.mjs';
import { sharePolicy, shareIntakePaths, longTargetIds, shareTargetsView, TARGET_ID_PHONE_MAX } from '../domain/sharePolicy.mjs';

/** The exact intake paths app.mjs keeps its CORS and body parsers off. */
export function shareSelfGuardedPaths(configService, householdId = null) {
  return shareIntakePaths(sharePolicy(configService.getHouseholdAppConfig(householdId, 'share')));
}

/**
 * @param {Array} [destinations] - IShareDestination adapters for what nothing can cast, in priority
 *   order (the Journalist now; a Notebook later). Only those named in `share/config.yml` destinations are used.
 */
export function createShare({ configService, householdId = null, dataService, handlers, destinations = [], rootLogger }) {
  const logger = rootLogger.child({ module: 'share' });
  const raw = configService.getHouseholdAppConfig(householdId, 'share') || {};
  const policy = sharePolicy(raw);
  const tooLong = longTargetIds(raw);
  if (tooLong.length) logger.warn('share.targets.too-long-for-phone', { ids: tooLong, max: TARGET_ID_PHONE_MAX });
  const configured = new Map(policy.destinations.map((d) => [d.id, d.label]));
  const gateway = new ShareGateway({
    destinations: destinations.filter((d) => configured.has(d.id)),
    labels: Object.fromEntries(configured), fallback: policy.fallback, logger,
  });
  const router = new ShareRouter({ handlers, gateway, logger });
  const endpoints = createShareQuickInputs({
    router,
    policy,
    ledgerStore: new YamlQuickInputLedgerStore({ dataService, bot: SHARE_BOT, logger }),
    limits: quickInputLimits(raw.quick_input),
    timezone: (username) => configService.getHouseholdTimezone?.(configService.getUserHouseholdId?.(username)),
    deviceConfig: (deviceKey) => configService.getDeviceConfig?.(deviceKey),
    logger,
  });
  logger.info('share.ready', { defaultTarget: policy.defaultTarget, targets: policy.targets.map((t) => t.id), handlers: handlers.map((h) => h.kind), destinations: gateway.ids, fallback: policy.fallback });
  // Each target's household device, so a client that speaks devices offers only screens a share reaches.
  const targets = shareTargetsView(policy, (id) => !!configService.getDeviceConfig?.(id, householdId));
  return { router: createShareRouter({ endpoints, policy, router, targets, logger }), policy };
}
