import { createCatalogProxyServices } from "../../../../__capabilities/content-catalog/server/composition/proxy-services.mjs";
import { createContentQueryRouter } from '../../../../__capabilities/content-catalog/server/composition/api-context.mjs';
import { createPlaybackQueueRouter } from '../../../../__capabilities/playback/server/composition/content-api.mjs';
import { createLocalMediaRouter } from '../../../../__app_modules/media/media/server/composition/content-api.mjs';
import { createContentQueryContext, createContentBrowseOperations, createLegacyContentOperations, createTextApi } from '../../../../__capabilities/content-catalog/server/composition/api-context.mjs';
import { createPlaybackSurroundContext, createPlaybackProgressOperations, createPlaybackReadOperations } from '../../../../__capabilities/playback/server/composition/content-api.mjs';
import { createMediaResourceOperations, createMediaBrowseState } from '../../../../__app_modules/media/media/server/composition/content-api.mjs';
// __backend/src/5_composition/modules/contentApi.mjs
// Composition wiring for  API router(s). Extracted from bootstrap.mjs (Task P2.7-E).

import { createListRouter } from "../../../../__capabilities/content-catalog/server/api/list.mjs";

import { createLocalContentRouter } from "../../../../__capabilities/content-catalog/server/api/localContent.mjs";
import { createPlayRouter } from "../../../../__capabilities/playback/server/api/play.mjs";
import { createProxyPassthroughHandlers, createProxyRouter } from "#api/v1/routers/proxy.mjs";
import { createQueriesRouter } from "../../../../__capabilities/content-catalog/server/api/queries.mjs";

import { createSiblingsRouter } from "../../../../__capabilities/content-catalog/server/api/siblings.mjs";
import { createStreamRouter } from "../../../../__app_modules/media/media/server/api/stream.mjs";

import { ContentAlternatesService } from "../../../../__capabilities/content-catalog/server/application/ContentAlternatesService.mjs";

import { checkSchedule } from "../../../../__capabilities/device-dispatch/server/application/scheduleCheck.mjs";

import { YamlUserVideoProgressStore as UserVideoProgressStore } from "../../../../__app_modules/learning/piano/server/adapters/YamlUserVideoProgressStore.mjs";
import { JsonLessonExpectationStore, lessonExpectationDirFor } from "../../../../__app_modules/learning/piano/server/adapters/JsonLessonExpectationStore.mjs";
import { YamlLessonSittingLog } from "../../../../__app_modules/learning/piano/server/adapters/YamlLessonSittingLog.mjs";
import { InMemoryLegitJudgementCache } from "../../../../__app_modules/learning/piano/server/adapters/InMemoryLegitJudgementCache.mjs";
import { createLessonSittingJudge } from "../../../../__app_modules/learning/piano/server/composition/lesson-good-faith.mjs";

import { validateSearchQuery } from "../../../../__app_modules/media/media/server/domain/validateMediaSearchQuery.mjs";

import { ContentAccessPolicyService } from "../../../../__app_modules/games/arcade/server/application/ContentAccessPolicyService.mjs";
import { createWatchCompletionRules } from "#shared/contracts/media/watchCompletion.mjs";














/**
 * Create API routers for the content domain
 * @param {Object} config
 * @param {ContentSourceRegistry} config.registry - Content source registry
 * @param {YamlMediaProgressMemory} config.mediaProgressMemory - Media progress memory
 * @param {object} config.menuMemoryRepository - Household menu-memory persistence port
 * @param {string} [config.cacheBasePath] - Base path for image cache
 * @param {string} [config.dataPath] - Base data path for local content
 * @param {import('#system/proxy/ProxyService.mjs').ProxyService} [config.proxyService] - Proxy service for external services
 * @param {import('#apps/content/usecases/ComposePresentationUseCase.mjs').ComposePresentationUseCase} [config.composePresentationUseCase] - Use case for composing presentations
 * @param {Object<string, string>} [config.prefixAliases] - Prefix aliases (e.g., { hymn: 'singalong:hymn' })
 * @param {Object} [config.playbackRiskMemory] - createPlaybackRiskMemory() result (start rungs + outcomes route)
 * @param {Object} [config.logger] - Logger instance
 * @returns {Object} Router configuration
 */
export function createApiRouters(config) {
  const { viewerForRequest, resourceAliases, registry, sequenceStore = null, mediaProgressMemory, progressSyncService, progressSyncSources, menuMemoryRepository, cacheBasePath, dataPath, mediaBasePath, proxyService, retroarchProxy, composePresentationUseCase, configService, prefixAliases = {}, savedQueryService = null, eventBus = null, lessonGoodFaithGateway = null, presenceLadderNotifier = null, economyService = null, reportPlaybackSession = null, playLedger = null, isKnownSpotDevice = null, libbyStreamService = null, libbyCoverService = null, playbackRiskMemory = null, logger = console } = config;

  const { contentCatalog, contentIdResolver, aliasResolver, contentQueryService, siblingsService } = createContentQueryContext({ prefixAliases, registry, logger, configService, mediaProgressMemory });

  const { surroundStore, surroundEnforceOrder, playResponseService } = createPlaybackSurroundContext({ dataPath, logger, configService, mediaProgressMemory, progressSyncService, progressSyncSources });

  // Per-user video course progress store (piano kiosk). Injected into the play
  // router (write side, via /play/log) and exposed for the piano router (read side).
  // The piano lesson index (which lessons are judged; show/season for preschool
  // mode). Its ratings/targets are not read for credit (2026-11-12).
  const lessonExpectations = configService?.getDataDir
    ? new JsonLessonExpectationStore({ dir: lessonExpectationDirFor(configService.getDataDir()), logger })
    : null;
  // One row per lesson sitting for the teacher console. Only the PIANO store is
  // given expectations + the log; School's material store stays unchanged.
  const lessonSittingLog = configService ? new YamlLessonSittingLog({ configService, logger }) : null;
  // The check-in burst judge's answers (piano router; off unless legit_model).
  const legitJudgements = new InMemoryLegitJudgementCache();
  // The session-level good-faith judge: one scoped gateway call per finished
  // sitting, asked from the play/log path (videos.practice.good_faith_model).
  const sittingJudge = createLessonSittingJudge({ decisionGateway: lessonGoodFaithGateway, configService, logger });
  // presenceLadderNotifier: the optional owner push when a sitting reaches the
  // top presence rung (videos.practice.presence_ladder.notify_top_rung; off).
  const userVideoProgressStore = new UserVideoProgressStore({ configService, logger, lessonExpectations, sittingLog: lessonSittingLog, sittingJudge, presenceNotifier: presenceLadderNotifier });

  const { localMediaAdapter, getLocalMediaResource, getLocalMediaThumbnail, getContentMediaResource } = createMediaResourceOperations({ registry, mediaBasePath, cacheBasePath, dataPath, logger, config });

  const contentAlternatesService = new ContentAlternatesService({ contentCatalog });
  const { menuMemory, browseCatalog } = createMediaBrowseState({ menuMemoryRepository, configService });

  const contentAccessPolicy = new ContentAccessPolicyService({
    loadSourceConfig: (name) => configService?.reloadHouseholdAppConfig?.(null, name) || {},
    checkSchedule,
  });
  // One completion rule per library (household media config `watch_completion`);
  // re-read on every judgement so a config reload takes effect.
  const completionRules = createWatchCompletionRules({
    readConfig: () => configService?.getHouseholdAppConfig?.(null, 'media')?.watch_completion,
    logger,
  });
  const { updateContentProgress, recordPlaybackProgress, markContentWatched } = createPlaybackProgressOperations({ contentCatalog, mediaProgressMemory, progressSyncSources, progressSyncService, reportPlaybackSession, playLedger, isKnownSpotDevice, completionRules, eventBus, userVideoProgressStore, economyService, logger });

  const { contentDiscovery, listBrowse, itemService } = createContentBrowseOperations({ contentCatalog, logger, contentIdResolver, contentQueryService, menuMemory });

  const { playbackReadService } = createPlaybackReadOperations({ contentCatalog, contentIdResolver, contentQueryService, playResponseService, mediaProgressMemory, configService, riskMemory: playbackRiskMemory?.riskMemory ?? null, logger });

  const { proxyLogger, proxyMediaService, mintPlaybackStream, getSubtitleSidecar, compositeHeroService, dynamicStreamService, remoteThumbnailService } = createCatalogProxyServices({ logger, mediaBasePath, registry, proxyService, configService, retroarchProxy });
  const passthroughHandlers = createProxyPassthroughHandlers(proxyService);
  const { legacyLocalContentService } = createLegacyContentOperations({ registry, dataPath, mediaBasePath, mediaProgressMemory, logger });
  // Readalong text for the phone (blocks + timing + anchors): /api/v1/text.
  const { textRouter } = createTextApi({ contentCatalog, configService, dataPath, logger });

  return {
    routers: {
      content: createContentQueryRouter({ cacheBasePath, composePresentationUseCase, contentQueryService, contentAccessPolicy, contentDiscovery, updateContentProgress, contentAlternatesService, validateSearchQuery, logger, aliasResolver }),
      proxy: createProxyRouter({
        proxyMediaService,
        mintPlaybackStream,
        getSubtitleSidecar,
        compositeHeroService,
        remoteThumbnailService,
        dynamicStreamService,
        libbyStreamService,
        libbyCoverService,
        passthroughHandlers,
        logger: proxyLogger,
      }),
      localContent: createLocalContentRouter({ localContentService: legacyLocalContentService }),
      text: textRouter,
      play: createPlayRouter({ recordPlaybackProgress, playbackReadService, logger }),
      // POST /playback/outcomes: what the client quality ladder learned (risk memory).
      ...(playbackRiskMemory?.outcomesRouter ? { playback: playbackRiskMemory.outcomesRouter } : {}),
      list: createListRouter({ browseCatalog, listBrowse, viewerForRequest, resourceAliases, recordMenuSelection: itemService.recordMenuSelection.bind(itemService), logger }),
      siblings: createSiblingsRouter({ siblingsService, contentIdResolver, logger }),
      queue: createPlaybackQueueRouter({ contentIdResolver, contentCatalog, mediaProgressMemory, surroundStore, surroundEnforceOrder, sequenceStore, dataPath, configService, logger }),
      local: createLocalMediaRouter({ localMediaAdapter, getLocalMediaResource, getLocalMediaThumbnail, logger }),
      stream: createStreamRouter({
        getContentMediaResource,
        logger
      }),
      ...(savedQueryService ? { queries: createQueriesRouter({ savedQueryService }) } : {}),
    },
    // Expose services for other routers that need them
    services: {
      contentQueryService,
      contentIdResolver,
      contentCatalog,
      savedQueryService,
      userVideoProgressStore,
      lessonExpectations,
      lessonSittingLog,
      legitJudgements,
      markContentWatched,
      // Read-only: where a direct play would start (the provenance intro asks
      // before play whether a title starts from the top).
      peekPlaybackStart: (compoundId) => playbackReadService.peekStartPosition({ compoundId }),
    }
  };
}
