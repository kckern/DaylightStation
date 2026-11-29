import express from 'express';
import { createAdminContentRouter } from "../../../../../../__capabilities/content-catalog/server/api/admin/content.mjs";
import { createAdminConfigRouter } from './config.mjs';
import { createAdminImagesRouter } from './images.mjs';
import { createEventBusRouter } from './eventbus.mjs';
import { createAdminMediaRouter } from "../../../../../../__app_modules/media/media/server/api/admin/media.mjs";
import { createAdminSchedulerRouter } from './scheduler.mjs';
import { createAdminHouseholdRouter } from './household.mjs';
import { createAdminIntegrationsRouter } from './integrations.mjs';
import { createAdminAppsRouter } from './apps.mjs';
import { createAdminArtRouter } from "../../../../../../__app_modules/media/art/server/api/admin/art.mjs";
import { createAdminSheetMusicRouter } from "../../../../../../__app_modules/learning/piano/server/api/admin/sheetMusic.mjs";
import { createAdminNotificationsRouter } from './notifications.mjs';
import { createAdminStateGatesRouter } from "../../../../../../__capabilities/state-gates/server/api/admin/state-gates.mjs";
import { createAdminDeviceRemoteRouter } from './device-remote.mjs';

/**
 * Combined Admin Router
 *
 * Mounts all admin sub-routers:
 *   /content/*   - List/folder management
 *   /config/*    - Generic YAML config file CRUD
 *   /scheduler/* - Cron job management
 *   /household/* - Household config, members, and devices
 *   /integrations/* - Integration status and health checks
 *   /oauth/*     - OAuth reconnect flows (optional, injected)
 *   /images/*    - Image uploads
 *   /media/*     - Media operations (freshvideo metadata)
 *   /ws/*        - EventBus/WebSocket management
 *   /sheet-music/* - Piano sheet music library + Learn files (optional, injected)
 *   /economy/*   - Household economy Admin: settings drafts + history, corrections,
 *                  journal, why, rollout (optional, injected prebuilt router)
 *
 * All five admin app-services are constructed at the composition root (app.mjs,
 * which may import #apps freely) and injected here. This router and its
 * sub-routers never import #apps — they only forward the injected services.
 *
 * @param {Object} config
 * @param {Object} config.householdContext - Default household policy for content lists
 * @param {Object} [config.adminMediaService] - AdminMediaService instance (optional)
 * @param {Object} [config.eventBus] - WebSocketEventBus instance (optional)
 * @param {Object} config.householdAdminService - Injected HouseholdAdminService
 * @param {Object} [config.deviceRemoteAdministrationService] - Registered-device administration use cases
 * @param {Object} config.yamlConfigFileService - Injected YamlConfigFileService
 * @param {Object} config.appsConfigService - Injected AppsConfigService
 * @param {Object} config.schedulerAdminService - Injected SchedulerAdminService
 * @param {Object} config.integrationsQueryService - Injected IntegrationsQueryService
 * @param {Object} config.adminArtService - Injected AdminArtService
 * @param {Object} [config.sheetMusicAdminService] - Injected piano SheetMusicAdminService (optional)
 * @param {express.Router} [config.economyAdminRouter] - Prebuilt economy Admin router (optional)
 * @param {express.Router} [config.oauthRouter] - Prebuilt OAuth reconnect router (optional)
 * @param {Object} [config.logger=console] - Logger instance
 * @returns {express.Router}
 */
export function createAdminRouter(config) {
  const {
    householdContext,
    agendaRouter,
    healthCoachAdminRouter,
    economyAdminRouter,
    peopleRouter,
    resourceAliases,
    adminMediaService,
    eventBusAdministration,
    householdAdminService,
    shutdownDiagnostics,
    yamlConfigFileService,
    appsConfigService,
    schedulerAdminService,
    integrationsQueryService,
    adminNotificationOperations,
    listManagementService,
    adminArtService,
    adminImageService,
    sheetMusicAdminService,
    stateGatesAdministration,
    stateGatesActorFromRequest,
    deviceRemoteAdministrationService,
    oauthRouter,
    logger = console
  } = config;
  const router = express.Router();

  if (agendaRouter) router.use('/content/agendas', agendaRouter);
  if (healthCoachAdminRouter) router.use('/health-coach', healthCoachAdminRouter);
  if (economyAdminRouter) router.use('/economy', economyAdminRouter);
  if (peopleRouter) router.use('/people', peopleRouter);

  // Mount content router
  const contentRouter = createAdminContentRouter({
    householdContext,
    listManagementService,
    resourceAliases,
    logger: logger.child?.({ submodule: 'content' }) || logger
  });
  router.use('/content', contentRouter);

  // Mount config router (security policy + I/O live in the injected YamlConfigFileService)
  const configRouter = createAdminConfigRouter({
    yamlConfigFileService,
    logger: logger.child?.({ submodule: 'config' }) || logger
  });
  router.use('/config', configRouter);

  // Mount scheduler router (jobs.yml I/O + manual-run live in the injected SchedulerAdminService)
  const schedulerRouter = createAdminSchedulerRouter({
    schedulerAdminService,
    logger: logger.child?.({ submodule: 'scheduler' }) || logger
  });
  router.use('/scheduler', schedulerRouter);

  // Device administration is a separate capability from household-config CRUD.
  if (deviceRemoteAdministrationService) {
    router.use('/household/devices/:deviceId/fully-kiosk', createAdminDeviceRemoteRouter({
      service: deviceRemoteAdministrationService,
      logger: logger.child?.({ submodule: 'device-remote' }) || logger,
    }));
  }

  // Mount household router (persistence + rules live in the injected HouseholdAdminService)
  const householdRouter = createAdminHouseholdRouter({
    householdAdminService,
    shutdownDiagnostics,
    logger: logger.child?.({ submodule: 'household' }) || logger
  });
  router.use('/household', householdRouter);

  // Mount integrations router (merge + rules live in the injected IntegrationsQueryService)
  const integrationsRouter = createAdminIntegrationsRouter({
    integrationsQueryService,
    logger: logger.child?.({ submodule: 'integrations' }) || logger
  });
  router.use('/integrations', integrationsRouter);

  // OAuth reconnect (built at the composition root; absent when not configured)
  if (oauthRouter) {
    router.use('/oauth', oauthRouter);
  }

  // Mount apps config router (per-app YAML I/O lives in the injected AppsConfigService)
  const appsRouter = createAdminAppsRouter({
    appsConfigService,
    logger: logger.child?.({ submodule: 'apps' }) || logger
  });
  router.use('/apps', appsRouter);

  // Mount art router (ArtMode library curation).
  const artRouter = createAdminArtRouter({
    artService: adminArtService,
    logger: logger.child?.({ submodule: 'art' }) || logger
  });
  router.use('/art', artRouter);

  // Mount sheet music router (piano library + Learn files; service built in the piano module).
  if (sheetMusicAdminService) {
    router.use('/sheet-music', createAdminSheetMusicRouter({
      service: sheetMusicAdminService,
      logger: logger.child?.({ submodule: 'sheet-music' }) || logger
    }));
  }

  // Mount images router
  const imagesRouter = createAdminImagesRouter({
    imageService: adminImageService,
    logger: logger.child?.({ submodule: 'images' }) || logger
  });
  router.use('/images', imagesRouter);

  // Mount media router (freshvideo metadata, etc.)
  if (adminMediaService) {
    const mediaRouter = createAdminMediaRouter({
      adminMediaService,
      logger: logger.child?.({ submodule: 'media' }) || logger
    });
    router.use('/media', mediaRouter);
  }

  // Mount eventbus router (existing)
  if (eventBusAdministration?.available) {
    const eventBusRouter = createEventBusRouter({
      eventBusAdministration,
      logger: logger.child?.({ submodule: 'eventbus' }) || logger
    });
    router.use('/ws', eventBusRouter);
  }

  // Mount notifications router (household notification governance: quiet hours,
  // cooldowns, and delivery ledger). Config validation + persistence live in the
  // injected NotificationConfigService; ledger reads live in notificationLedgerStore.
  const notificationsRouter = createAdminNotificationsRouter({
    adminNotificationOperations,
    logger: logger.child?.({ submodule: 'notifications' }) || logger,
  });
  router.use('/notifications', notificationsRouter);

  if (stateGatesAdministration && stateGatesActorFromRequest) {
    router.use('/state-gates', createAdminStateGatesRouter({
      operations: stateGatesAdministration,
      actorFromRequest: stateGatesActorFromRequest,
    }));
  }

  logger.info?.('admin.router.mounted', { subroutes: ['/content', '/config', '/scheduler', '/household', '/integrations', '/apps', '/art', ...(sheetMusicAdminService ? ['/sheet-music'] : []), '/images', '/media', '/ws', '/notifications', '/state-gates'] });
  return router;
}

export { createAdminContentRouter } from "../../../../../../__capabilities/content-catalog/server/api/admin/content.mjs";
export { createAdminConfigRouter } from './config.mjs';
export { createAdminImagesRouter } from './images.mjs';
export { createAdminMediaRouter } from "../../../../../../__app_modules/media/media/server/api/admin/media.mjs";
export { createEventBusRouter } from './eventbus.mjs';
export { createAdminSchedulerRouter } from './scheduler.mjs';
export { createAdminHouseholdRouter } from './household.mjs';
export { createAdminIntegrationsRouter } from './integrations.mjs';
export { createAdminAppsRouter } from './apps.mjs';
export { createAdminArtRouter } from "../../../../../../__app_modules/media/art/server/api/admin/art.mjs";
export { createAdminSheetMusicRouter } from "../../../../../../__app_modules/learning/piano/server/api/admin/sheetMusic.mjs";
export { createAdminNotificationsRouter } from './notifications.mjs';
export { createAdminStateGatesRouter } from "../../../../../../__capabilities/state-gates/server/api/admin/state-gates.mjs";
export { createAdminDeviceRemoteRouter } from './device-remote.mjs';
