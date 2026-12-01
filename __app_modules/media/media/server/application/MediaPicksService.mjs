/**
 * MediaPicksService — "Something for now" on the start page (job 5,
 * __docs/reference/media/media-app.md). At most five things the household
 * already holds, each with one stated reason, the same all day. Rules:
 * #domains/media/mediaPicks.mjs.
 *
 * Sources (each optional; a failing one is logged and left empty):
 *   next       carry on's next-episode candidates that carry on itself does not show
 *   favourite  household favourites with no play in the last 60 days (play ledger)
 *   added      library additions of the last 7 days nobody has played
 *   unwatched  films and shows in the household's libraries nobody has started
 *
 * The day's picks are built once per household per local date (seeded by the
 * date) and kept in memory; a restart rebuilds the same ones from the same
 * sources. What changes on a tap is applied on every read: anything playing
 * right now and anything removed from the household list drops out (the line
 * may then hold fewer than five; nothing new is drawn in its place that day).
 * No gateway call.
 */
import { choosePicks, PICKS_DEFAULTS } from "../domain/mediaPicks.mjs";
import { isEphemeralContentId } from "../../../../../__capabilities/playback/server/ephemeral-content.mjs";

const DAY_MS = 24 * 60 * 60 * 1000;
const LEDGER_DAYS = 120;
const SOURCE_LIMIT = 40;
const COLLECTION_TYPES = new Set(['show', 'season', 'album', 'artist', 'collection', 'playlist']);

/** Catalog parent ids arrive bare (`123`); picks compare qualified ids (`plex:123`). */
function qualify(id, contentId) {
  if (id === undefined || id === null || id === '') return null;
  const value = String(id);
  return value.includes(':') ? value : `${String(contentId).split(':')[0]}:${value}`;
}

const display = (e) => ({
  id: e.id,
  kind: e.kind ?? (COLLECTION_TYPES.has(e.type) ? 'collection' : 'item'),
  type: e.type ?? null,
  title: e.title ?? null,
  thumbnail: e.thumbnail ?? null,
  ...(e.parentId ? { parentId: e.parentId } : {}),
  ...(e.grandparentId ? { grandparentId: e.grandparentId } : {}),
});

export class MediaPicksService {
  #memory;
  #ledger;
  #library;
  #nowLocal;
  #clock;
  #logger;
  #max;
  /** household → { date, value } */
  #days = new Map();
  /** household|date → Promise */
  #building = new Map();

  /**
   * @param {Object} deps
   * @param {Object} deps.memory - HouseholdMediaMemoryService (listFavourites, carryOnBuild, rankCarryOnBuild, nowPlaying, listRemoved)
   * @param {Object} [deps.playLedger] - PlayLedgerRecorder (plays)
   * @param {{unwatched?: Function, recentlyAdded?: Function}} [deps.library] - the household's own library
   * @param {Function} deps.nowLocal - local `YYYY-MM-DD HH:mm:ss` (the date seeds the day's picks)
   */
  constructor({ memory, playLedger = null, library = null, nowLocal, clock = Date, logger = console, max = PICKS_DEFAULTS.max }) {
    if (!memory) throw new TypeError('MediaPicksService requires memory');
    if (typeof nowLocal !== 'function') throw new TypeError('MediaPicksService requires nowLocal');
    this.#memory = memory;
    this.#ledger = playLedger;
    this.#library = library;
    this.#nowLocal = nowLocal;
    this.#clock = clock;
    this.#logger = logger;
    this.#max = max;
  }

  /**
   * @param {{householdId?: string}} [q]
   * @returns {Promise<{date: string, items: Object[]}>}
   */
  async picks({ householdId } = {}) {
    const date = String(this.#nowLocal()).slice(0, 10);
    const key = householdId ?? '';
    let day = this.#days.get(key);
    if (!day || day.date !== date) {
      day = { date, value: await this.#build(key, householdId, date) };
      if (!day.value.failed) this.#days.set(key, day);
    }
    const exclude = await this.#excluded(householdId);
    const items = day.value.items.filter((p) => ![p.id, p.parentId, p.grandparentId].some((k) => k && exclude.has(k)));
    return { date, items };
  }

  /** Drop the day's picks for every household (a watched mark changes what qualifies). */
  invalidateAll() {
    this.#days.clear();
  }

  async #build(key, householdId, date) {
    const flight = `${key}|${date}`;
    if (!this.#building.has(flight)) {
      const run = this.#compose(householdId, date).finally(() => this.#building.delete(flight));
      this.#building.set(flight, run);
    }
    return this.#building.get(flight);
  }

  async #compose(householdId, date) {
    const started = this.#clock.now();
    const rows = await this.#ledgerRows();
    const lastPlayed = new Map();
    for (const row of rows) {
      for (const k of [row.contentId, row.parentId, row.grandparentId]) {
        if (!k) continue;
        const at = Date.parse(row.startedAt);
        if (Number.isFinite(at) && at > (lastPlayed.get(k) ?? 0)) lastPlayed.set(k, at);
      }
    }
    const results = await Promise.all([
      this.#source('next', () => this.#next(householdId)),
      this.#source('favourite', () => this.#favourites(householdId, lastPlayed)),
      this.#source('added', () => this.#added(lastPlayed)),
      this.#source('unwatched', () => this.#unwatched(lastPlayed)),
    ]);
    const sources = Object.fromEntries(results.map(({ code, items }) => [code, items]));
    const failed = results.every((r) => r.failed);
    const items = choosePicks({ sources, seed: `${date}|${householdId ?? ''}`, max: this.#max });
    this.#logger.info?.('media.picks.built', {
      householdId: householdId ?? null, date, ms: this.#clock.now() - started,
      candidates: Object.fromEntries(results.map(({ code, items: list }) => [code, list.length])),
      picked: items.map((p) => p.reason.code),
    });
    return { items, failed };
  }

  async #source(code, fn) {
    try {
      const items = (await fn()) || [];
      return { code, items: items.filter((e) => e?.id && !isEphemeralContentId(e.id)) };
    } catch (error) {
      this.#logger.warn?.('media.picks.source_failed', { source: code, error: error.message });
      return { code, items: [], failed: true };
    }
  }

  async #ledgerRows() {
    if (!this.#ledger?.plays) return [];
    try {
      return await this.#ledger.plays({
        from: new Date(this.#clock.now() - LEDGER_DAYS * DAY_MS).toISOString(), limit: 100000, nowEpoch: this.#clock.now(),
      });
    } catch (error) {
      this.#logger.warn?.('media.picks.ledger_read_failed', { error: error.message });
      return [];
    }
  }

  async #next(householdId) {
    if (typeof this.#memory.carryOnBuild !== 'function') return [];
    const build = await this.#memory.carryOnBuild({ householdId, limit: 12 });
    if (!build || Array.isArray(build)) return [];
    const ranked = typeof this.#memory.rankCarryOnBuild === 'function'
      ? (await this.#memory.rankCarryOnBuild(build, { householdId, limit: 12 }))?.items ?? []
      : [];
    // What Carry on shows is not offered again here.
    const shown = new Set(ranked.flatMap((e) => [e.contentId, qualify(e.parentId, e.contentId), qualify(e.grandparentId, e.contentId)]).filter(Boolean));
    return (build.candidates || [])
      .filter((e) => e?.reason === 'next-episode' && e.contentId)
      .map((e) => ({
        ...display({
          id: e.contentId, kind: 'item', type: e.type ?? 'episode', title: e.title, thumbnail: e.thumbnail,
          parentId: qualify(e.parentId, e.contentId), grandparentId: qualify(e.grandparentId, e.contentId),
        }),
        seriesTitle: e.grandparentTitle ?? e.parentTitle ?? null,
      }))
      .filter((e) => ![e.id, e.parentId, e.grandparentId].some((k) => k && shown.has(k)));
  }

  async #favourites(householdId, lastPlayed) {
    const { items } = await this.#memory.listFavourites(householdId);
    const now = this.#clock.now();
    const quiet = PICKS_DEFAULTS.favouriteQuietDays * DAY_MS;
    return (items || [])
      .map((f) => ({ f, at: lastPlayed.get(f.id) ?? null }))
      .filter(({ at }) => at === null || now - at >= quiet)
      .map(({ f, at }) => ({ ...display(f), quietDays: at === null ? null : Math.floor((now - at) / DAY_MS) }));
  }

  async #added(lastPlayed) {
    if (typeof this.#library?.recentlyAdded !== 'function') return [];
    const since = this.#clock.now() - PICKS_DEFAULTS.addedWithinDays * DAY_MS;
    const items = (await this.#library.recentlyAdded({ since: new Date(since).toISOString(), limit: SOURCE_LIMIT })) || [];
    return items
      .filter((i) => i?.id && Date.parse(i.addedAt) >= since)
      .filter((i) => !lastPlayed.has(i.id) && !(i.latestId && lastPlayed.has(i.latestId)))
      .map(display);
  }

  async #unwatched(lastPlayed) {
    if (typeof this.#library?.unwatched !== 'function') return [];
    const items = (await this.#library.unwatched({ limit: SOURCE_LIMIT })) || [];
    return items.filter((i) => i?.id && !lastPlayed.has(i.id)).map(display);
  }

  async #excluded(householdId) {
    const out = new Set();
    try {
      const live = await this.#memory.nowPlaying?.();
      for (const np of live?.list || []) if (np?.contentId) out.add(np.contentId);
    } catch (error) {
      this.#logger.warn?.('media.picks.now_playing_failed', { error: error.message });
    }
    try {
      const { items } = (await this.#memory.listRemoved?.(householdId)) ?? { items: [] };
      for (const r of items || []) if (r?.id) out.add(r.id);
    } catch (error) {
      this.#logger.warn?.('media.picks.removed_read_failed', { error: error.message });
    }
    return out;
  }
}

export default MediaPicksService;
