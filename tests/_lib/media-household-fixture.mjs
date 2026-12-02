/**
 * Seeded household backend for the acceptance server (tech doc §2.4–2.9).
 *
 * Mounts the REAL household services — HouseholdMediaMemoryService,
 * MediaSuggestionsService, MediaPicksService, the play ledger, the favourites/removed YAML store,
 * MarkContentWatched and the media router's `/household/*` routes — over a
 * throwaway data directory created per server start (`fs.mkdtemp`) from the
 * committed seed in `tests/_fixtures/media-household-seed/`. The seed holds
 * the same YAML the real datastores read; relative-time tokens in it
 * (`${local:D,M}`, `${iso:D,M}`) are expanded against "now" so spots, plays
 * and the recently-added list are always recent. Writes (favourite, remove /
 * restore, watched) land in the temporary directory only; nothing here reads
 * or writes household data.
 *
 * The catalog is the caller's real gateway, confined to an allowlist: a
 * lookup of any other id answers "not found" (items) or an empty list.
 */
import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import yaml from 'js-yaml';
import { fileURLToPath } from 'node:url';
import { createMediaRouter } from "../../__app_modules/media/media/server/api/media.mjs";
import { errorHandlerMiddleware } from '../../__backend/src/0_system/http/middleware/index.mjs';
import { HouseholdMediaMemoryService } from "../../__app_modules/media/media/server/application/HouseholdMediaMemoryService.mjs";
import { MediaSuggestionsService } from "../../__app_modules/media/media/server/application/MediaSuggestionsService.mjs";
import { MediaPicksService } from "../../__app_modules/media/media/server/application/MediaPicksService.mjs";
import { PlayLedgerRecorder } from "../../__app_modules/media/media/server/application/PlayLedgerRecorder.mjs";
import { LivenessNowPlayingReader } from "../../__app_modules/media/media/server/application/LivenessNowPlayingReader.mjs";
import { LoadOriginHints } from "../../__app_modules/media/media/server/application/LoadOriginHints.mjs";
import { MarkContentWatched } from "../../__capabilities/playback/server/application/usecases/MarkContentWatched.mjs";
import { YamlHouseholdMediaListsDatastore } from "../../__app_modules/media/media/server/adapters/persistence/YamlHouseholdMediaListsDatastore.mjs";
import { YamlMediaProgressMemory } from "../../__capabilities/playback/server/adapters/persistence/YamlMediaProgressMemory.mjs";
import { YamlPlayLedgerDatastore } from "../../__app_modules/media/media/server/adapters/persistence/YamlPlayLedgerDatastore.mjs";
import { ProgressWriteRuntime } from "../../__backend/src/0_system/scheduling/ProgressWriteRuntime.mjs";
import { PLAY_LEDGER_RETENTION_DAYS } from "../../__app_modules/media/media/server/domain/playLedger.mjs";
import { formatLocalTimestamp } from '../../__backend/src/0_system/utils/time.mjs';

export const DEFAULT_SEED_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '_fixtures', 'media-household-seed');
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const TOKEN = /\$\{(iso|local):(-?\d+),(-?\d+)\}/g;
const quiet = { info() {}, warn() {}, error() {}, debug() {}, child() { return quiet; } };

/** Items the seed (and therefore the catalog allowlist) is built on. */
export const HOUSEHOLD_SEED_IDS = Object.freeze({
  ARRIVAL: 'plex:55854',          // one screen, 26 %, open
  DISCLOSURE: 'plex:697368',      // two screens, two different spots
  FAITH: 'plex:584614',           // finished track; time-of-day candidate
  HOSPITAL: 'plex:266151',        // finished episode -> next is KEEPY
  KEEPY: 'plex:266152',           // the next episode (never played)
  COUNTDOWN: 'plex:665638',       // 200 s / 6 %: open by percent, under 5 min
  RED_COAST: 'plex:665639',       // 170 s / 4 %: NOT unfinished; a favourite item
  ANATOMY: 'plex:703558',         // 310 s / 3.6 %: open by seconds; legacy spot; REMOVED
  MARIO_KART: 'plex:675677',      // the "New" addition
  BLUEY: 'plex:59493',            // favourite collection (show)
  BLUEY_SEASON: 'plex:59494',
});
export const SEED_SCREEN_ID = 'fleet:acceptance-media';
export const SEED_KID_TABLET = 'browser:kidtablet';
export const SEED_OLD_TABLET = 'browser:oldtablet';

const stripSource = (id) => String(id ?? '').replace(/^[a-z]+:/, '');

/** Expand `${iso:D,M}` / `${local:D,M}` (D days ago, M minutes offset) in a text. */
export function expandSeedTokens(text, nowMs) {
  return String(text).replace(TOKEN, (_all, kind, days, minutes) => {
    const at = new Date(nowMs - Number(days) * DAY + Number(minutes) * MINUTE);
    return kind === 'iso' ? at.toISOString() : formatLocalTimestamp(at);
  });
}

const readSeedYaml = (file, nowMs) => yaml.load(expandSeedTokens(fs.readFileSync(file, 'utf8'), nowMs));

function copyTree(from, to, nowMs) {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const source = path.join(from, entry.name);
    const target = path.join(to, entry.name);
    if (entry.isDirectory()) copyTree(source, target, nowMs);
    else fs.writeFileSync(target, expandSeedTokens(fs.readFileSync(source, 'utf8'), nowMs));
  }
}

/**
 * Materialize the seed into `dataDir`: the data tree (progress, lists), the
 * play ledger day files, and the in-memory states (registry, routines, new).
 * `empty`: a household that has played nothing (no progress, lists, plays or new additions).
 * @returns {{registry: Object, routines: Object[], recentAdditions: Object[]}}
 */
export function materializeSeed({ seedDir = DEFAULT_SEED_DIR, dataDir, nowMs = Date.now(), empty = false }) {
  const ledgerRoot = path.join(dataDir, 'household', 'history', 'media-plays');
  fs.mkdirSync(ledgerRoot, { recursive: true });
  if (!empty) copyTree(path.join(seedDir, 'tree'), dataDir, nowMs);
  const rows = empty ? [] : (readSeedYaml(path.join(seedDir, 'plays.yml'), nowMs) || []);
  const byDay = new Map();
  for (const row of rows) {
    const day = String(row.localTime).slice(0, 10);
    byDay.set(day, [...(byDay.get(day) || []), row]);
  }
  for (const [day, dayRows] of byDay) {
    fs.writeFileSync(path.join(ledgerRoot, `${day}.yml`), yaml.dump(dayRows.sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt))));
  }
  return {
    registry: readSeedYaml(path.join(seedDir, 'state', 'registry.yml'), nowMs),
    routines: readSeedYaml(path.join(seedDir, 'state', 'routines.yml'), nowMs),
    recentAdditions: empty ? [] : readSeedYaml(path.join(seedDir, 'state', 'recent-additions.yml'), nowMs),
  };
}

/**
 * The real catalog gateway, confined to the allowlist. Items outside it are
 * "not found"; lists only for the show/season the next-episode climb reads.
 */
export function createAllowlistedCatalog(gateway, { itemIds, listIds }) {
  const items = new Set([...itemIds].map(stripSource));
  const lists = new Set([...listIds].map(stripSource));
  return {
    resolveSource: (source, localId) => gateway.resolveSource(source, localId),
    progressNamespace: (resolution, ref) => gateway.progressNamespace(resolution, ref),
    getItem: async (resolution, ref) => (items.has(stripSource(ref)) ? gateway.getItem(resolution, ref) : null),
    getList: async (resolution, ref) => (lists.has(stripSource(ref)) ? gateway.getList(resolution, ref) : []),
  };
}

/** Default allowlist: the seed's items, plus the Bluey show/season for the climb. */
export function seedAllowlist(extraItemIds = []) {
  const ids = Object.values(HOUSEHOLD_SEED_IDS);
  return { itemIds: [...ids, ...extraItemIds], listIds: [HOUSEHOLD_SEED_IDS.BLUEY, HOUSEHOLD_SEED_IDS.BLUEY_SEASON] };
}

/**
 * @param {Object} deps
 * @param {Object} deps.catalog - a content catalog gateway (real, or a stub in unit tests)
 * @param {Object} [deps.livenessService] - DeviceLivenessService, for "now on"
 * @param {string} [deps.seedDir]
 * @param {() => number} [deps.nowMs]
 */
export function createMediaHouseholdFixture({ catalog, livenessService = null, seedDir = DEFAULT_SEED_DIR, nowMs = () => Date.now(), logger = quiet }) {
  if (!catalog) throw new TypeError('createMediaHouseholdFixture requires catalog');
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'daylight-media-household-'));
  const configService = { getHouseholdPath: (sub) => path.join(dataDir, 'household', sub) };
  const originHints = new LoadOriginHints();
  const progress = new YamlMediaProgressMemory({ basePath: path.join(dataDir, 'household', 'history', 'media_memory') });
  const nowLocal = () => formatLocalTimestamp(new Date(nowMs()));
  const playLedger = new PlayLedgerRecorder({
    store: new YamlPlayLedgerDatastore({
      root: path.join(dataDir, 'household', 'history', 'media-plays'),
      retentionDays: PLAY_LEDGER_RETENTION_DAYS,
      today: () => nowLocal().slice(0, 10),
      logger,
    }),
    originHints,
    logger,
  });
  const markContentWatched = new MarkContentWatched({
    contentCatalog: catalog, mediaProgressMemory: progress, nowTimestamp: nowLocal, logger,
  });
  // What is playing on a screen right now (the real reader over device liveness).
  // Journeys share one server, so what a PREVIOUS journey left playing on the
  // virtual receiver is ignored after a reset: only state heard from since then counts.
  let resetAt = 0;
  const liveReader = livenessService?.knownDeviceIds && livenessService?.getLastSnapshot
    ? new LivenessNowPlayingReader({ livenessService }) : null;
  const nowPlaying = liveReader ? {
    list: async (...args) => (await liveReader.list(...args))
      .filter((row) => (Date.parse(livenessService.getLastSnapshot(row.screenId)?.lastSeenAt) || 0) >= resetAt),
  } : null;
  const memory = new HouseholdMediaMemoryService({
    progressMemory: progress,
    listsStore: new YamlHouseholdMediaListsDatastore({ configService }),
    contentCatalog: catalog,
    markContentWatched,
    nowPlaying,
    nowTimestamp: nowLocal,
    runtime: new ProgressWriteRuntime(),
    playLedger,
    logger,
  });
  let seeded = null;
  // The screen registry is built after this fixture (it needs our progress
  // memory for spot folds); bound late for callers that ask for it.
  let boundScreens = null;
  const suggestions = new MediaSuggestionsService({ memory, playLedger, logger });
  memory.onListChanged?.(({ householdId }) => (householdId == null ? suggestions.invalidateAll() : suggestions.invalidate(householdId)));
  // Something for now: the seeded recently-added list is the only library
  // source (the real catalog cannot be confined to the allowed titles).
  const picks = new MediaPicksService({
    memory, playLedger, nowLocal, logger,
    library: { recentlyAdded: async () => (seeded?.recentAdditions || []).map((item) => ({ ...item })) },
  });
  memory.onListChanged?.(({ reason, id, watched }) => { if (reason === 'watched') picks.noteWatched(id, watched !== false).catch(() => {}); });

  const router = createMediaRouter({
    mediaQueueService: {},
    mediaSurfaceConfig: { get: () => ({}) },
    mediaQueueEvents: { changed() {} },
    createMediaQueue: (props) => props,
    householdMediaMemory: memory,
    logger,
  });
  const app = express();
  app.use(express.json());
  app.use(router);
  app.use(errorHandlerMiddleware({ logger: quiet }));

  function seed({ empty = false } = {}) {
    // Build the new tree beside the live one and swap by rename: a request
    // never reads a half-copied tree (a rename cannot replace a non-empty
    // directory, so the old tree moves aside first; both renames are atomic).
    const nextDir = `${dataDir}.next`;
    const oldDir = `${dataDir}.old`;
    fs.rmSync(nextDir, { recursive: true, force: true });
    fs.rmSync(oldDir, { recursive: true, force: true });
    const nextSeeded = materializeSeed({ seedDir, dataDir: nextDir, nowMs: nowMs(), empty });
    if (fs.existsSync(dataDir)) fs.renameSync(dataDir, oldDir);
    fs.renameSync(nextDir, dataDir);
    fs.rmSync(oldDir, { recursive: true, force: true });
    resetAt = Date.now();
    seeded = nextSeeded;
    suggestions.invalidateAll();
    picks.invalidateAll();
    return seeded;
  }
  seed();

  const HOUSEHOLD_PATH = /^\/api\/v1\/media\/(household|suggestions|picks)(\/|\?|$)/;
  return {
    dataDir,
    memory,
    playLedger,
    suggestions,
    picks,
    progress,
    originHints,
    app,
    /** The seeded registry-only screens, routine snapshot and recently-added list. */
    get seeded() { return seeded; },
    bindScreens(screens) { boundScreens = screens; },
    /** Put the household back to its seeded state (a journey that mutated it); `{ empty: true }` = nothing played yet. */
    reset: seed,
    /** Served by the house fixture's router: suggestions. Here: household routes. */
    handles: (p) => /^\/api\/v1\/media\/household(\/|$)/.test(p),
    handlesSuggestions: (p) => HOUSEHOLD_PATH.test(p),
    async serve(req, res) {
      req.url = req.url.replace(/^\/api\/v1\/media/, '') || '/';
      await new Promise((resolve) => {
        res.once('finish', resolve);
        app(req, res, () => { res.statusCode = 404; res.end(); });
      });
    },
    cleanup() { for (const dir of [dataDir, `${dataDir}.next`, `${dataDir}.old`]) fs.rmSync(dir, { recursive: true, force: true }); },
  };
}
