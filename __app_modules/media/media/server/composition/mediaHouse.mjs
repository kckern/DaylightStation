// __backend/src/5_composition/modules/mediaHouse.mjs
// Composition for the Media app's household layer: the screen registry,
// routines, how playback started, played earlier and suggestions.
// See __docs/reference/media/media-app-technical.md §2.5–2.9.

import { createMediaHouseRouter } from "../api/mediaHouse.mjs";
import { ScreenRegistryService } from "../application/ScreenRegistryService.mjs";
import { ScreenSignalsReader } from "../application/ScreenSignalsReader.mjs";
import { YamlScreenRegistryDatastore } from "../adapters/persistence/YamlScreenRegistryDatastore.mjs";
import { ConfigMediaScreenCatalog } from '#adapters/devices/ConfigMediaScreenCatalog.mjs';
import { EventBusScreenPresence } from '#adapters/eventbus/EventBusScreenPresence.mjs';
import { EventBusBrowserPlayback } from '#adapters/eventbus/EventBusBrowserPlayback.mjs';
import { BrowserPlaybackTracker } from "../application/BrowserPlaybackTracker.mjs";
import { RoutineCatalogService } from "../application/RoutineCatalogService.mjs";
import { RoutineHistoryService } from "../application/RoutineHistoryService.mjs";
import { RoutineLoadRecorder } from "../application/RoutineLoadRecorder.mjs";
import { LoadOriginHints } from "../application/LoadOriginHints.mjs";
import { RoutineTriggerDedupeService } from '#apps/devices/services/RoutineTriggerDedupeService.mjs';
import { YamlRoutineHistoryDatastore } from "../adapters/persistence/YamlRoutineHistoryDatastore.mjs";
import { YamlRoutineSnapshotDatastore } from "../adapters/persistence/YamlRoutineSnapshotDatastore.mjs";
import { HomeAssistantRoutineFileSource } from "../../../../../__capabilities/home-control/server/adapters/HomeAssistantRoutineFileSource.mjs";
import { currentRequestContext } from '#system/runtime/requestContext.mjs';
import { ScreenPlaybackService } from "../application/ScreenPlaybackService.mjs";
import { MediaSuggestionsService } from "../application/MediaSuggestionsService.mjs";
import { MediaPicksService } from "../application/MediaPicksService.mjs";
import { MediaSurfaceConfigService } from "../application/MediaSurfaceConfigService.mjs";
import { YamlMediaPicksDayDatastore } from "../adapters/persistence/YamlMediaPicksDayDatastore.mjs";

/**
 * Audience ids are named only when they are members of THIS household (the
 * same rule as History's `householdMember` in api-runtime.mjs): a profile that
 * exists with a matching `household_id`, named by `display_name`, else `name`.
 * No other fallback; an unknown person has no name (and is left out).
 */
export function householdPersonName(configService) {
  return (id, householdId) => {
    const profile = configService.getUserProfile?.(id);
    const hid = householdId ?? configService.getDefaultHouseholdId?.() ?? null;
    if (!profile || !hid || profile.household_id !== hid) return null;
    return profile.display_name || profile.name || null;
  };
}

/** The Plex library sections the household's search scopes name (`plex.libraryId=6,12`). */
export function plexLibraryIdsFromScopes(scopes) {
  const ids = new Set();
  const walk = (list) => {
    for (const scope of Array.isArray(list) ? list : []) {
      const params = new URLSearchParams(typeof scope?.params === 'string' ? scope.params : '');
      if (params.get('source') === 'plex') {
        for (const id of String(params.get('plex.libraryId') ?? '').split(',')) if (/^\d+$/.test(id.trim())) ids.add(id.trim());
      }
      walk(scope?.children);
    }
  };
  walk(scopes);
  return [...ids];
}

/**
 * @param {Object} deps
 * @param {Object} deps.configService
 * @param {Object} [deps.eventBus] - browsers' playback_state frames refresh the registry
 * @param {Object} [deps.livenessService] - DeviceLivenessService
 * @param {Object} [deps.playLedger] - PlayLedgerRecorder
 * @param {Object} [deps.progressMemory] - media progress (spot folds on merge/unmerge; needs updateSpots)
 * @param {LoadOriginHints} [deps.originHints] - shared with the PlayLedgerRecorder
 * @param {Object} [deps.householdMediaMemory] - HouseholdMediaMemoryService (display fields, now playing)
 * @param {{getRecentlyAdded?: Function, getUnwatched?: Function}|null} [deps.plexAdapter] - the library picks draw from
 * @param {Function} [deps.nowLocal] - local `YYYY-MM-DD HH:mm:ss` (the date seeds the day's picks)
 * @param {Object} deps.logger
 * @returns {{router, screenRegistry, routineCatalog, routineHistory, originHints,
 *   wrapWakeAndLoad: (wakeAndLoad: {execute: Function}) => {execute: Function}}}
 */
export function createMediaHouseModule({
  configService,
  eventBus = null,
  livenessService = null,
  playLedger = null,
  progressMemory = null,
  originHints = new LoadOriginHints(),
  householdMediaMemory = null,
  plexAdapter = null,
  nowLocal = null,
  logger,
}) {
  const log = (module) => logger.child?.({ module }) ?? logger;

  const screenRegistry = new ScreenRegistryService({
    store: new YamlScreenRegistryDatastore({ configService }),
    configuredScreens: new ConfigMediaScreenCatalog({ configService }),
    signals: new ScreenSignalsReader({ livenessService, playLedger, logger: log('media-screens') }),
    progress: progressMemory,
    logger: log('media-screens'),
  });

  if (eventBus?.onClientMessage) {
    new EventBusScreenPresence({
      eventBus,
      onSeen: ({ id, name, room, playing }) => screenRegistry.announce({ id, name, room, playing }),
      logger: log('media-screens'),
    }).attach();
  }

  // What each browser tab says it is playing and who started it (started-by).
  const browserPlayback = new BrowserPlaybackTracker();
  if (eventBus?.onClientMessage) new EventBusBrowserPlayback({ eventBus, tracker: browserPlayback }).attach();

  // Routines: Home Assistant config read in place when this process can see
  // it (system config media-routines.yml `homeAssistant.configDir`), else the
  // last imported snapshot; plus routines only the history has seen.
  const routinesConfig = configService.getAppConfig?.('media-routines') || {};
  const routineLog = log('media-routines');
  const historyStore = new YamlRoutineHistoryDatastore({ configService });
  const routineCatalog = new RoutineCatalogService({
    liveSources: [new HomeAssistantRoutineFileSource({ ...(routinesConfig.homeAssistant || {}), logger: routineLog })],
    snapshots: new YamlRoutineSnapshotDatastore({ configService }),
    history: historyStore,
    playLedger,
    logger: routineLog,
  });
  screenRegistry.setRoutineCatalog(routineCatalog);
  // Warm it: the load path only ever takes a cache hit (peekMatch).
  routineCatalog.peek();
  const routineHistory = new RoutineHistoryService({
    store: historyStore, catalog: routineCatalog, screens: screenRegistry, playLedger, logger: routineLog,
  });
  const routineDedupe = new RoutineTriggerDedupeService();

  const wrapWakeAndLoad = (wakeAndLoad) => (wakeAndLoad
    ? new RoutineLoadRecorder({
      wakeAndLoad,
      context: currentRequestContext,
      catalog: routineCatalog,
      history: routineHistory,
      hints: originHints,
      dedupe: routineDedupe,
      logger: routineLog,
    })
    : null);

  const screenPlayback = playLedger
    ? new ScreenPlaybackService({
      playLedger, livenessService, memory: householdMediaMemory, screens: screenRegistry, browserPlayback, logger: log('media-screen-playback'),
      personName: householdPersonName(configService),
    })
    : null;

  const suggestions = householdMediaMemory
    ? new MediaSuggestionsService({
      memory: householdMediaMemory,
      playLedger,
      logger: log('media-suggestions'),
    })
    : null;

  // Something for now: the household's own library only. The libraries are
  // the Plex sections its search scopes name (read per build, so a config
  // reload applies the next day's picks).
  const surfaceConfig = new MediaSurfaceConfigService({
    loadAppConfig: (householdId, app) => configService.getHouseholdAppConfig?.(householdId, app) ?? null,
  });
  const picks = householdMediaMemory && nowLocal
    ? new MediaPicksService({
      memory: householdMediaMemory,
      playLedger,
      library: {
        // strict: a Plex failure throws, so the day is not kept and the next read tries again.
        recentlyAdded: typeof plexAdapter?.getRecentlyAdded === 'function'
          ? ({ since, limit }) => plexAdapter.getRecentlyAdded({ since, limit, strict: true })
          : null,
        unwatched: typeof plexAdapter?.getUnwatched === 'function'
          ? ({ limit }) => plexAdapter.getUnwatched({ libraryIds: plexLibraryIdsFromScopes(surfaceConfig.get().searchScopes), limit })
          : null,
      },
      nowLocal,
      // The day's picks survive a restart (household media/picks-today.yml).
      dayStore: typeof configService.getHouseholdPath === 'function' ? new YamlMediaPicksDayDatastore({ configService }) : null,
      logger: log('media-picks'),
    })
    : null;

  // Suggestions cache candidates for 5 min; a removal, restore or watched
  // mark must show at once on every screen (FIND.13a/AC2, FIND.10a/AC6).
  if (suggestions && typeof householdMediaMemory?.onListChanged === 'function') {
    // Process-lifetime subscription: this module has no teardown path, and the
    // memory service lives exactly as long as the process, so the returned
    // unsubscribe is intentionally not kept.
    householdMediaMemory.onListChanged(({ householdId }) => {
      if (householdId == null) suggestions.invalidateAll();
      else suggestions.invalidate(householdId);
    });
  }
  // A watched mark filters the day's picks (never chooses them again);
  // removals and what is playing apply on read.
  if (picks && typeof householdMediaMemory?.onListChanged === 'function') {
    householdMediaMemory.onListChanged(({ reason, id, watched }) => {
      if (reason === 'watched') picks.noteWatched(id, watched !== false).catch(() => {});
    });
  }

  const router = createMediaHouseRouter({
    screenRegistry, routineCatalog, routineHistory, screenPlayback, suggestions, picks,
    householdExists: typeof configService.householdExists === 'function' ? (h) => configService.householdExists(h) : null,
    logger: log('media-house-api'),
  });

  return { router, screenRegistry, routineCatalog, routineHistory, screenPlayback, suggestions, picks, originHints, wrapWakeAndLoad };
}

export default createMediaHouseModule;
