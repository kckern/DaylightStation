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
 * The day's picks are chosen ONCE per household per local date (seeded by the
 * date) and stored: in memory and, through `dayStore`, in a small file, so a
 * restart the same day reads the same picks instead of choosing again. They
 * are chosen again only when the local date changes. A day whose library
 * source failed (Plex down) is neither stored nor kept: the next read tries
 * again. What changes during the day only filters, never reshuffles: on every
 * read anything playing right now (and the show or album it belongs to),
 * anything removed from the household list and anything marked watched since
 * the day was chosen drops out. The line may then hold fewer than five; nothing
 * new is drawn in its place that day. No gateway call.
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
  #store;
  /** household → { date, items, watched: string[] } */
  #days = new Map();
  /** household|date → Promise */
  #building = new Map();

  /**
   * @param {Object} deps
   * @param {Object} deps.memory - HouseholdMediaMemoryService (listFavourites, carryOnBuild, rankCarryOnBuild, nowPlaying, listRemoved)
   * @param {Object} [deps.playLedger] - PlayLedgerRecorder (plays)
   * @param {{unwatched?: Function, recentlyAdded?: Function}} [deps.library] - the household's own library
   * @param {Function} deps.nowLocal - local `YYYY-MM-DD HH:mm:ss` (the date seeds the day's picks)
   * @param {{load: Function, save: Function}} [deps.dayStore] - the day's picks per household, kept across restarts
   */
  constructor({ memory, playLedger = null, library = null, nowLocal, clock = Date, logger = console, max = PICKS_DEFAULTS.max, dayStore = null }) {
    if (!memory) throw new TypeError('MediaPicksService requires memory');
    if (typeof nowLocal !== 'function') throw new TypeError('MediaPicksService requires nowLocal');
    this.#memory = memory;
    this.#ledger = playLedger;
    this.#library = library;
    this.#nowLocal = nowLocal;
    this.#clock = clock;
    this.#logger = logger;
    this.#max = max;
    this.#store = dayStore;
  }

  /**
   * @param {{householdId?: string}} [q]
   * @returns {Promise<{date: string, items: Object[]}>}
   */
  async picks({ householdId } = {}) {
    const date = String(this.#nowLocal()).slice(0, 10);
    const day = await this.#day(householdId, date);
    const exclude = await this.#excluded(householdId);
    for (const id of day.watched || []) exclude.add(id);
    const items = day.items.filter((p) => ![p.id, p.parentId, p.grandparentId].some((k) => k && exclude.has(k)));
    return { date, items };
  }

  /**
   * A watched mark (or its undo) on an item: the day's picks are filtered by
   * it, never chosen again.
   * @param {string} contentId
   * @param {boolean} [watched]
   */
  async noteWatched(contentId, watched = true) {
    if (typeof contentId !== 'string' || !contentId) return;
    for (const [key, day] of this.#days) {
      const set = new Set(day.watched || []);
      const had = set.has(contentId);
      if (watched) set.add(contentId); else set.delete(contentId);
      if (had === set.has(contentId)) continue;
      day.watched = [...set];
      await this.#save(key, day);
    }
  }

  /** Forget the days held in memory (a test fixture's reset); a stored day is read again. */
  invalidateAll() {
    this.#days.clear();
  }

  /** The stored day for this household and date, else a new one chosen now. */
  async #day(householdId, date) {
    const key = householdId ?? '';
    const held = this.#days.get(key);
    if (held && held.date === date) return held;
    const stored = await this.#load(key);
    if (stored && stored.date === date) {
      this.#days.set(key, stored);
      return stored;
    }
    const built = await this.#build(key, householdId, date);
    const day = { date, items: built.items, watched: [] };
    if (built.failed) {
      // A library source failed: nothing is kept, the next read chooses again.
      this.#logger.warn?.('media.picks.day_not_kept', { householdId: householdId ?? null, date, failed: built.failedSources });
      return day;
    }
    this.#days.set(key, day);
    await this.#save(key, day);
    return day;
  }

  async #load(key) {
    if (typeof this.#store?.load !== 'function') return null;
    try {
      const value = await this.#store.load(key || undefined);
      if (!value || typeof value.date !== 'string' || !Array.isArray(value.items)) return null;
      return { date: value.date, items: value.items, watched: Array.isArray(value.watched) ? value.watched : [] };
    } catch (error) {
      this.#logger.warn?.('media.picks.day_read_failed', { error: error.message });
      return null;
    }
  }

  async #save(key, day) {
    if (typeof this.#store?.save !== 'function') return;
    try {
      await this.#store.save(key || undefined, { date: day.date, items: day.items, watched: day.watched || [] });
    } catch (error) {
      this.#logger.warn?.('media.picks.day_write_failed', { error: error.message });
    }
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
    // The library is what the day is drawn from: if it could not be read, the
    // day is not kept (a cached empty or thin day would hold until midnight).
    const failedSources = results.filter((r) => r.failed).map((r) => r.code);
    const failed = failedSources.some((code) => code === 'added' || code === 'unwatched') || failedSources.length === results.length;
    const items = choosePicks({ sources, seed: `${date}|${householdId ?? ''}`, max: this.#max });
    this.#logger.info?.('media.picks.built', {
      householdId: householdId ?? null, date, ms: this.#clock.now() - started,
      candidates: Object.fromEntries(results.map(({ code, items: list }) => [code, list.length])),
      picked: items.map((p) => p.reason.code),
    });
    return { items, failed, failedSources };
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
    const rankedBuild = typeof this.#memory.rankCarryOnBuild === 'function'
      ? await this.#memory.rankCarryOnBuild(build, { householdId, limit: 12 })
      : null;
    const ranked = rankedBuild?.items ?? [];
    // Carry on's kind rule holds here too: a next part of something last
    // played in an app (a Fitness programme, a piano lesson), by a routine or
    // as a test is not media, so it is never a pick. A stale series is still
    // offered: that is what "next" is for.
    const notMedia = new Set((rankedBuild?.dropped ?? [])
      .filter((d) => String(d?.reason).startsWith('kind:'))
      .map((d) => d.contentId));
    // What Carry on shows is not offered again here.
    const shown = new Set(ranked.flatMap((e) => [e.contentId, qualify(e.parentId, e.contentId), qualify(e.grandparentId, e.contentId)]).filter(Boolean));
    return (build.candidates || [])
      .filter((e) => e?.reason === 'next-episode' && e.contentId && !notMedia.has(e.contentId))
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
    const answer = (await this.#library.unwatched({ limit: SOURCE_LIMIT })) || [];
    // `{ items, failed }`: a library section could not be read.
    if (!Array.isArray(answer) && answer.failed) throw new Error(`unwatched: ${answer.failed === true ? 'a library failed' : answer.failed}`);
    const items = Array.isArray(answer) ? answer : (answer.items || []);
    return items.filter((i) => i?.id && !lastPlayed.has(i.id)).map(display);
  }

  async #excluded(householdId) {
    const out = new Set();
    try {
      const live = await this.#memory.nowPlaying?.();
      const playing = (live?.list || []).map((np) => np?.contentId).filter(Boolean);
      for (const id of playing) out.add(id);
      // An episode playing takes its show and season out too (a picked show is on now).
      if (playing.length && typeof this.#memory.describeMany === 'function') {
        const described = await this.#memory.describeMany(playing);
        for (const id of playing) {
          const d = described?.get?.(id);
          for (const parent of [d?.parentId, d?.grandparentId]) {
            const q = qualify(parent, id);
            if (q) out.add(q);
          }
        }
      }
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
