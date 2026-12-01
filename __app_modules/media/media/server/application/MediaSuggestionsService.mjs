/**
 * MediaSuggestionsService — the start page's suggestions, built server-side
 * (RQ-FIND-16, FIND.7a): Carry on → Favourites (carry on wins a duplicate). Rules:
 * #domains/media/mediaSuggestions.mjs. ("Usually at this time" and "New" were
 * removed 2026-12-01; picks for now are MediaPicksService.)
 *
 * The expensive part (carry on's build: candidates described, ledger scan) is
 * cached per household for `ttlMs` (5 min); ranking it is cheap and runs per
 * request, for the asking screen (its own spots rank a little higher). What
 * changes on a tap is read on every request: favourites, anything playing
 * anywhere right now and anything removed from the household list (left out);
 * then rows are cut to 12 each / 24 in all.
 */
import { assembleSuggestions } from "../domain/mediaSuggestions.mjs";
import { isEphemeralContentId } from "../../../../../__capabilities/playback/server/ephemeral-content.mjs";
const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_TTL_MS = 5 * 60 * 1000;
// A build whose catalog lookups ran out of time is kept only this long, so
// the next request retries rather than serving missing titles for 5 min.
const DEGRADED_TTL_MS = 10_000;
const SCREEN_ID = /^(fleet|browser|screen):[A-Za-z0-9._-]{1,96}$/;
const LEDGER_DAYS = 31;
const CANDIDATES_PER_ROW = 12;

/** Catalog parent ids arrive bare (`123`); suggestions compare qualified ids (`plex:123`). */
function qualify(id, contentId) {
  if (id === undefined || id === null || id === '') return null;
  const value = String(id);
  return value.includes(':') ? value : `${String(contentId).split(':')[0]}:${value}`;
}

export class MediaSuggestionsService {
  #memory;
  #ledger;
  #clock;
  #ttl;
  #logger;
  /** household → {at, value} (carry-on build, ledger parents) */
  #households = new Map();
  /** @type {Map<string, Promise<Object>>} */
  #building = new Map();

  /**
   * @param {Object} deps
   * @param {Object} deps.memory - HouseholdMediaMemoryService (favourites, carryOnBuild + rankCarryOnBuild, removed, describeMany, nowPlaying)
   * @param {Object} [deps.playLedger] - PlayLedgerRecorder (parents of what is playing)
   */
  constructor({ memory, playLedger = null, clock = Date, ttlMs = DEFAULT_TTL_MS, logger = console }) {
    if (!memory) throw new TypeError('MediaSuggestionsService requires memory');
    this.#memory = memory;
    this.#ledger = playLedger;
    this.#clock = clock;
    this.#ttl = ttlMs;
    this.#logger = logger;
  }

  /**
   * @param {{householdId?: string, deviceId?: string|null}} q
   * @returns {Promise<{deviceId, generatedAt, rows, empty}>}
   */
  async suggest({ householdId, deviceId = null } = {}) {
    if (deviceId !== null && !SCREEN_ID.test(String(deviceId))) {
      const error = new Error(`Not a screen id: ${deviceId}`);
      error.code = 'INVALID_SCREEN_ID';
      throw error;
    }
    const house = await this.#cached(this.#households, householdId ?? '', () => this.#buildHousehold(householdId));
    // Favourites and exclusions are cheap and change on a tap: read every time;
    // so is ranking carry on for this screen (no catalog lookups).
    const [favourites, exclude, carryOn] = await Promise.all([
      this.#section('favourites', () => this.#favourites(householdId)),
      this.#excluded(householdId, house.parentsOf),
      this.#section('carry-on', () => this.#rankCarryOn(house.carryBuild, householdId, deviceId)),
    ]);
    const { rows, empty } = assembleSuggestions({ favourites, carryOn, exclude });
    return { deviceId, generatedAt: house.generatedAt, rows, empty, degraded: house.degraded === true };
  }

  /** Drop every cached candidate (a change that is not per household, e.g. a watched mark). */
  invalidateAll() {
    this.#households.clear();
  }

  /** Drop cached candidates for a household. */
  invalidate(householdId) {
    this.#households.delete(householdId ?? '');
  }

  async #cached(map, key, build) {
    const hit = map.get(key);
    if (hit && this.#clock.now() - hit.at < (hit.ttl ?? this.#ttl)) return hit.value;
    const flight = `h|${key}`;
    if (!this.#building.has(flight)) {
      const run = Promise.resolve().then(build)
        .then((value) => {
          map.delete(key);
          map.set(key, { at: this.#clock.now(), value, ttl: value?.degraded ? Math.min(DEGRADED_TTL_MS, this.#ttl) : this.#ttl });
          return value;
        })
        .finally(() => this.#building.delete(flight));
      this.#building.set(flight, run);
    }
    return this.#building.get(flight);
  }

  async #section(name, fn) {
    try {
      return await fn();
    } catch (error) {
      this.#logger.warn?.('media.suggestions.section_failed', { section: name, error: error.message });
      return [];
    }
  }

  async #buildHousehold(householdId) {
    const started = this.#clock.now();
    const [ledgerRows, carryBuild] = await Promise.all([
      this.#ledgerRows(),
      this.#section('carry-on', () => this.#memory.carryOnBuild({ householdId, limit: CANDIDATES_PER_ROW })),
    ]);
    const build = Array.isArray(carryBuild) ? null : carryBuild;
    const parentsOf = {};
    for (const row of ledgerRows) {
      if (!parentsOf[row.contentId]) parentsOf[row.contentId] = [row.parentId, row.grandparentId].filter(Boolean);
    }
    this.#logger.info?.('media.suggestions.built', {
      householdId: householdId ?? null, ms: this.#clock.now() - started, carryOnCandidates: build?.candidates?.length ?? 0,
      ledgerRows: ledgerRows.length,
    });
    // `degraded`: carry on's catalog lookups ran out of time (cached briefly).
    return { generatedAt: new Date(this.#clock.now()).toISOString(), parentsOf, carryBuild: build, degraded: build?.degraded === true };
  }

  async #ledgerRows() {
    if (!this.#ledger?.plays) return [];
    try {
      const rows = await this.#ledger.plays({
        from: new Date(this.#clock.now() - LEDGER_DAYS * DAY_MS).toISOString(), limit: 100000, nowEpoch: this.#clock.now(),
      });
      // A shared video is never a habit: kept out here too, whatever the ledger holds.
      return rows.filter((row) => !isEphemeralContentId(row?.contentId));
    } catch (error) {
      this.#logger.warn?.('media.suggestions.ledger_read_failed', { error: error.message });
      return [];
    }
  }

  async #favourites(householdId) {
    const { items } = await this.#memory.listFavourites(householdId);
    return (items || []).filter((f) => !isEphemeralContentId(f?.id)).slice(0, CANDIDATES_PER_ROW).map((f) => ({
      id: f.id, kind: f.kind ?? 'item', type: f.type ?? null, title: f.title ?? null, thumbnail: f.thumbnail ?? null,
    }));
  }

  async #rankCarryOn(build, householdId, deviceId) {
    if (!build) return [];
    const { items } = await this.#memory.rankCarryOnBuild(build, { householdId, deviceId, limit: CANDIDATES_PER_ROW });
    return (items || []).map((e) => ({
      id: e.contentId, kind: 'item', type: e.type ?? null, title: e.title ?? null, thumbnail: e.thumbnail ?? null,
      reason: e.reason ?? null, percent: e.percent ?? null, playhead: e.playhead ?? null, duration: e.duration ?? null,
      playedOn: e.playedOn?.deviceId ?? null,
      parentId: qualify(e.parentId, e.contentId),
      grandparentId: qualify(e.grandparentId, e.contentId),
      parentTitle: e.parentTitle ?? null, grandparentTitle: e.grandparentTitle ?? null,
    }));
  }

  async #excluded(householdId, parentsOf = {}) {
    const out = new Set();
    try {
      const live = await this.#memory.nowPlaying?.();
      for (const np of live?.list || []) {
        if (!np?.contentId) continue;
        out.add(np.contentId);
        for (const parent of parentsOf[np.contentId] || []) out.add(parent);
      }
    } catch (error) {
      this.#logger.warn?.('media.suggestions.now_playing_failed', { error: error.message });
    }
    try {
      const { items } = await this.#memory.listRemoved(householdId);
      for (const r of items || []) if (r?.id) out.add(r.id);
    } catch (error) {
      this.#logger.warn?.('media.suggestions.removed_read_failed', { error: error.message });
    }
    return out;
  }
}

export default MediaSuggestionsService;
