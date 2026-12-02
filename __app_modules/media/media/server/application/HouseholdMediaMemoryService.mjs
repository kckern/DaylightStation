/**
 * HouseholdMediaMemoryService — the household's shared memory of what has
 * played, across every screen.
 *
 *   recent      RQ-FIND-11  items played anywhere, newest first, labelled
 *                           with the screen they last played on
 *   carry on    RQ-FIND-12  unfinished items with every screen's open spot
 *               RQ-PLAY-09  (an item stays while ANY screen holds one), plus
 *                           the next episode of a series; anything playing on
 *                           a screen right now is returned as `nowOn` instead
 *   favourites  RQ-FIND-14  household items and collections
 *   history     job 6       the ledger's plays grouped into sittings, each named
 *                           (domain/playReading.mjs groupSittings, sittingLabel)
 *   removal     RQ-FIND-15  hide from recent / carry on / suggestions, undoable
 *   marks       RQ-FIND-13  watched / unwatched (MarkContentWatched)
 *   continue    lookup §13  Continue listening: long audio really heard (listened
 *                           time ≥ continue.minListenedMin), one row per book or
 *                           series, legacy entries reviewed (keep / clear). The
 *                           phone's Continue and carry on's long audio (the web's
 *                           Continue) are this one answer. Rules in
 *                           domain/continueListening.mjs.
 *
 * Pure list rules live in #domains/media/householdMediaList.mjs; this service
 * gathers progress records, the household lists, live screen state and item
 * display fields.
 *
 * Display fields come from the content catalog per item, cached for a few
 * minutes and bounded by a per-lookup timeout: a slow Plex must degrade an
 * entry to its bare id, never hang the start page.
 */
import { stampIso } from "../../../../../__capabilities/playback/server/public.mjs";
import {
  addFavourite,
  removeFavourite,
  markRemoved,
  restoreRemoved,
  isHiddenByRemoval,
  buildHouseholdRecent,
  buildCarryOn,
  finishedEpisodeCandidates,
} from "../domain/householdMediaList.mjs";
import { readPlayReadingConfig } from "./playReadingConfig.mjs";
import { kindOfPlay, groupSittings, sittingLabel } from "../domain/playReading.mjs";
import { rankCarryOn, seriesKey, localEpoch } from "../domain/carryOnRules.mjs";
import { openSpotsOf, isSpotFinished, compareTimestamps, fleetIdOf } from "../../../../../__capabilities/playback/server/spot-history.mjs";
import {
  continueSettings,
  continueCandidates,
  isLongFormAudio,
  collapsesIntoParent,
  judgeContinueGroup,
  reviewDecision,
  isContinueTextKind,
} from "../domain/continueListening.mjs";
import { canonicalTextId, textKindOf, textProgressKey, scriptureProgressKey } from "../../../../../__capabilities/content-catalog/server/domain/text/textIds.mjs";
import { libraryKindMap, libraryKindOf } from "../../../../../__capabilities/content-catalog/server/queue-policy.mjs";
import { ValidationError } from '#domains/core/errors/index.mjs';

const DEFAULT_DESCRIBE_TIMEOUT_MS = 4000;
const DEFAULT_DESCRIBE_TTL_MS = 5 * 60 * 1000;
// "The catalog has no such item" is remembered briefly; a FAILED lookup
// (timeout, server down) is not remembered at all.
const NOT_FOUND_TTL_MS = 10 * 1000;
// A book whose parts could not be listed (a loan that will not open, a slow
// fulfillment) is not asked again for this long: each try can spend half a
// request's budget.
const PARTS_FAILED_TTL_MS = 30 * 1000;
// Whole-request budget for display/next-episode lookups. Past it, entries
// are returned with null display fields rather than waiting on the server.
const DEFAULT_REQUEST_DEADLINE_MS = 8000;
// Media-server requests serialize; more in flight only queues them there.
const DESCRIBE_CONCURRENCY = 4;
const NEXT_EPISODE_OFFERS = 8;
// Finished items scanned for episodes. Type is only known after a lookup, so
// the scan is capped in lookups, not in candidates: a run of finished songs
// cannot hide the episode behind them.
const NEXT_EPISODE_SCAN = 40;
const NEXT_EPISODE_LOOKUPS = 24;
const RECENT_LEDGER_DAYS = 14;
// History: the window and the sittings returned, and how many of each sitting's
// items are described (a catalog lookup each on a cold cache). The ledger keeps
// 90 days, so a longer window reads nothing more.
const HISTORY_DAYS = 14;
const HISTORY_MAX_DAYS = 90;
const HISTORY_SITTINGS = 60;
const HISTORY_DESCRIBED_ITEMS = 3;
// Carry on: candidates read before ranking (dropped ones must not starve the
// list), the ledger window that says what kind each play was, and the window
// momentum counts in.
const CARRY_ON_CANDIDATES = 40;
const CARRY_ON_LEDGER_DAYS = 45;
const MOMENTUM_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;
// Songs are replayed, not resumed: a half-played track is not "carry on".
const NOT_RESUMABLE_TYPES = new Set(['track']);
// Continue listening: unfinished records looked at per answer (newest first).
// Each costs a catalog lookup on a cold cache, a book's part list one more.
const CONTINUE_SCAN = 60;
// Text items (scripture chapters, talks, poems) older than that window are looked at
// too, up to this many: the household's video and music progress would otherwise
// keep every chapter out of the newest 60 (2026-12-01: the newest text record was
// candidate 279 of 692). Their lookups are local files, not the media server.
const TEXT_CONTINUE_SCAN = 24;

function clampLimit(value, fallback, max = 200) {
  const n = Number.parseInt(value, 10);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.min(n, max);
}

function listItemsOf(list) {
  if (Array.isArray(list)) return list;
  if (Array.isArray(list?.children)) return list.children;
  if (Array.isArray(list?.items)) return list.items;
  return [];
}

/** A parent id as a content id ("123" beside "plex:456" → "plex:123"). */
function qualifyId(id, contentId) {
  if (id === undefined || id === null || id === '') return null;
  const value = String(id);
  return value.includes(':') ? value : `${String(contentId).split(':')[0]}:${value}`;
}

/**
 * scripture / talk / poem for the id of one chapter, talk or poem, else null: a
 * hymn, and the container-shaped keys older progress holds (`talk:ldsgc202510`,
 * `scripture:nt`, `readalong:scripture/kjvf`), which keep their old treatment.
 */
function continueTextKindOf(contentId) {
  const kind = textKindOf(contentId);
  if (!isContinueTextKind(kind)) return null;
  const id = canonicalTextId(contentId);
  if (kind === 'scripture') return scriptureProgressKey(id) ? kind : null;
  if (kind === 'talk') return id.slice('talk:'.length).split('/').length === 3 ? kind : null;
  return id.slice('readalong:poetry/'.length).split('/').length === 2 ? kind : null;
}

function localIdOf(id) {
  const value = String(id ?? '');
  const colon = value.indexOf(':');
  return colon >= 0 ? value.slice(colon + 1) : value;
}

export class HouseholdMediaMemoryService {
  #progressMemory;
  #listsStore;
  #catalog;
  #mark;
  #nowPlaying;
  #nowTimestamp;
  #clock;
  #logger;
  #describeTimeoutMs;
  #runtime;
  #playLedger;
  #describeTtlMs;
  #requestDeadlineMs;
  #continueConfig;
  #libraryKinds;
  #textCollections;
  #playReadingConfig;
  #screenAliases;
  #householdMember;
  #timezone;
  #progressTimeZone;
  /** @type {Map<string, {at:number, value:Array|null}>} a book's parts, by book id */
  #partsCache = new Map();
  /** @type {Map<string, {at:number, ttl:number, value:Object|null}>} */
  #describeCache = new Map();
  // Who wants to hear that the household list changed (suggestions cache).
  #listChanged = new Set();
  #active = 0;
  /** @type {Function[]} */
  #waiters = [];

  /**
   * @param {Object} deps
   * @param {{listAllProgress: Function}} deps.progressMemory
   * @param {import('./ports/IHouseholdMediaListsDatastore.mjs').IHouseholdMediaListsDatastore} deps.listsStore
   * @param {Object} deps.contentCatalog - resolveSource / getItem / getList
   * @param {{execute: Function}} deps.markContentWatched
   * @param {{list: Function}|null} [deps.nowPlaying] - live screen state; null = unknown
   * @param {Function} deps.nowTimestamp - same stamp format progress records use
   * @param {{now: Function}} [deps.clock]
 * @param {{withDeadline: Function}} [deps.runtime]
   */
  constructor({
    progressMemory,
    listsStore,
    contentCatalog,
    markContentWatched,
    nowPlaying = null,
    nowTimestamp,
    clock = Date,
    logger = console,
    describeTimeoutMs = DEFAULT_DESCRIBE_TIMEOUT_MS,
    describeTtlMs = DEFAULT_DESCRIBE_TTL_MS,
    // { withDeadline(promise, ms, message) } — bounds each catalog lookup.
    // Injected (timers live in adapters); absent = unbounded.
    runtime = null,
    // PlayLedgerRecorder — per-screen start history; null = progress only.
    playLedger = null,
    // Overall budget for one recent()/carryOn() call's catalog lookups.
    carryOnDeadlineMs = DEFAULT_REQUEST_DEADLINE_MS,
    // () => household media config `continue` ({minListenedMin, unplayedDays}).
    continueConfig = () => null,
    // () => household media config `play_on_demand.library_kinds` (books / talks / music).
    libraryKinds = () => null,
    // The text: source ({containerOf(id)}), or a function answering it: the book,
    // conference or poem collection a text item's Continue row is (spec 8.4, B9).
    textCollections = null,
    // () => the household media config, read for `play_reading.app_screens`
    // (screens that belong to an app, for plays recorded before contexts).
    playReadingConfig = () => null,
    // (deviceId, householdId) => the screen's id plus its merged duplicates
    // (ScreenRegistryService.aliasesOf); absent = the id alone.
    screenAliases = null,
    // (userId, householdId|null) => {name} when the user is a member of that
    // household (null = the default one) with a name, else null. History names
    // only these; anyone else is left out of a sitting's audience and label.
    householdMember = null,
    // () => the IANA timezone the ledger's `localTime` stamps are written in.
    timezone = null,
    // The IANA zone progress records' bare `lastPlayed` stamps are written in (nowTimestamp's):
    // recent rows then carry `lastPlayedAt`, ISO with its offset. Absent = no `lastPlayedAt`.
    progressTimeZone = null,
  }) {
    if (typeof progressMemory?.listAllProgress !== 'function') throw new TypeError('HouseholdMediaMemoryService requires progressMemory.listAllProgress');
    if (!listsStore) throw new TypeError('HouseholdMediaMemoryService requires listsStore');
    if (typeof nowTimestamp !== 'function') throw new TypeError('HouseholdMediaMemoryService requires nowTimestamp');
    this.#progressMemory = progressMemory;
    this.#listsStore = listsStore;
    this.#catalog = contentCatalog;
    this.#mark = markContentWatched;
    this.#nowPlaying = nowPlaying;
    this.#nowTimestamp = nowTimestamp;
    this.#clock = clock;
    this.#logger = logger;
    this.#describeTimeoutMs = describeTimeoutMs;
    this.#describeTtlMs = describeTtlMs;
    this.#runtime = runtime;
    this.#playLedger = playLedger;
    this.#requestDeadlineMs = carryOnDeadlineMs;
    this.#continueConfig = typeof continueConfig === 'function' ? continueConfig : () => null;
    this.#libraryKinds = typeof libraryKinds === 'function' ? libraryKinds : () => null;
    this.#textCollections = typeof textCollections === 'function' ? textCollections : () => textCollections;
    this.#playReadingConfig = typeof playReadingConfig === 'function' ? playReadingConfig : () => null;
    this.#screenAliases = typeof screenAliases === 'function' ? screenAliases : async (id) => [id];
    this.#householdMember = typeof householdMember === 'function' ? householdMember : () => null;
    this.#timezone = typeof timezone === 'function' ? timezone : () => null;
    this.#progressTimeZone = typeof progressTimeZone === 'string' && progressTimeZone ? progressTimeZone : null;
  }

  /** Whether watched/unwatched marks are wired (the router answers 501 if not). */
  get canMarkWatched() {
    return Boolean(this.#mark);
  }

  #budget() {
    // `degraded` turns true when a lookup ran out of time or failed, so a
    // caller can say its display fields are incomplete (not "not found").
    return { deadlineAt: this.#clock.now() + this.#requestDeadlineMs, degraded: false };
  }

  /**
   * Listen for household-list changes (removal, restore, watched marks).
   * @param {(change: {householdId: string|null, reason: string, id: string}) => void} listener
   * @returns {() => void} unsubscribe
   */
  onListChanged(listener) {
    if (typeof listener !== 'function') return () => {};
    this.#listChanged.add(listener);
    return () => this.#listChanged.delete(listener);
  }

  #emitListChanged(change) {
    for (const listener of [...this.#listChanged]) {
      try { listener(change); } catch (error) {
        this.#logger.warn?.('media.household-list.listener_failed', { reason: change.reason, error: error.message });
      }
    }
  }

  // ── Reads ────────────────────────────────────────────────────────────────

  async recent({ householdId, limit } = {}) {
    const [records, removed, plays] = await Promise.all([
      this.#records(),
      this.#listsStore.loadRemoved(householdId),
      this.#ledgerPlays({ from: new Date(this.#clock.now() - RECENT_LEDGER_DAYS * DAY_MS).toISOString() }),
    ]);
    const zone = this.#progressTimeZone;
    const entries = buildHouseholdRecent(records, {
      removed, plays, limit: clampLimit(limit, 24),
      lastPlayedAt: zone ? (stamp) => stampIso(stamp, zone) : null,
    });
    const budget = this.#budget();
    const items = await this.#withDisplay(entries, budget);
    return { items, degraded: budget.degraded };
  }

  /**
   * Carry on: only plays someone would resume (not an app's, a routine's, a
   * song, a clip, a finished or a stale spot), one per series, ranked by
   * recency, time put in, momentum, fit and this screen (domain/carryOnRules.mjs).
   * The same as rankCarryOnBuild(await carryOnBuild()).
   * @param {{householdId?: string, limit?: number|string, deviceId?: string|null}} [q] - `deviceId`: the
   *   asking screen; its spots rank a little higher
   */
  async carryOn({ householdId, limit, deviceId = null } = {}) {
    const build = await this.carryOnBuild({ householdId, limit });
    return this.rankCarryOnBuild(build, { householdId, deviceId, limit });
  }

  /**
   * The expensive, screen-independent part of carry on: candidates described
   * (catalog lookups), `nowOn`, and what the ledger says of each play (its kind,
   * each series' momentum). A caller that answers many screens (suggestions)
   * keeps one build per household and ranks it per screen.
   * @returns {Promise<{candidates: Object[], nowOn: Object[], nowPlayingKnown: boolean, degraded: boolean,
   *   reading: {latestKind: Map<string,string>, momentum: Map<string,number>, ledgerRows: number}}>}
   */
  async carryOnBuild({ householdId, limit } = {}) {
    const max = clampLimit(limit, 20);
    const budget = this.#budget();
    const [records, removed, live, reading] = await Promise.all([
      this.#records(),
      this.#listsStore.loadRemoved(householdId),
      this.#readNowPlaying(),
      this.#playReading(),
    ]);
    // Unfinished items and next episodes compete on recency (the time the
    // spot was left / the previous episode was finished), so a series the
    // household is in the middle of is never crowded out by old leftovers.
    // Display lookups hit the media server (whose requests serialize), so only
    // the newest few times the limit are described; songs filtered out of
    // those leave room without a second pass.
    const { items, nowOn } = buildCarryOn(records, { removed, nowPlaying: live.list, limit: Math.max(max * 3, CARRY_ON_CANDIDATES) });
    // Long audio (books, talks) is Continue listening's answer, the same one the
    // phone reads: listened, one row per book. It is left out of the plain list.
    const kinds = this.#kinds();
    const playing = new Set((live.list || []).map((np) => np.contentId));
    const decisions = await this.#loadDecisions(householdId);
    const continued = await this.#continueRows(records, removed, decisions, budget, reading.latestKind);
    // A chapter, talk or poem leaves the plain list only when it is folded into a
    // Continue row (its book's); otherwise it stays as it was.
    const unfinished = (await this.#withDisplay(items, budget))
      .filter((item) => !NOT_RESUMABLE_TYPES.has(item.type))
      .filter((item) => !isLongFormAudio(item, this.#kindOf(item, kinds)))
      .filter((item) => !continued.foldedTextIds.has(item.contentId))
      .map((item) => ({ item, at: item.spots?.[0]?.lastPlayed ?? item.lastPlayed }));
    const listening = continued
      .rows
      .filter((row) => !playing.has(row.playContentId))
      .map((row) => ({ item: this.#asCarryOnEntry(row), at: row.lastPlayed }));
    const nextEpisodes = (await this.#nextEpisodes(records, removed, live.list, Math.min(max, NEXT_EPISODE_OFFERS), budget))
      .map((item) => ({ item, at: item.afterPlayedAt }));
    const candidates = [...unfinished, ...listening, ...nextEpisodes]
      .sort((a, b) => compareTimestamps(b.at, a.at))
      .slice(0, Math.max(max, CARRY_ON_CANDIDATES))
      .map(({ item }) => item);
    return {
      candidates,
      nowOn: await this.#withDisplay(nowOn, budget),
      nowPlayingKnown: live.known,
      degraded: budget.degraded,
      reading,
    };
  }

  /**
   * Qualify and rank a carry-on build for one screen. Cheap (no catalog
   * lookups): the asking screen's aliases and the rules. An item with no ledger
   * row is kept, so nothing vanishes for lack of history.
   * @param {Awaited<ReturnType<HouseholdMediaMemoryService['carryOnBuild']>>} build
   * @param {{householdId?: string, deviceId?: string|null, limit?: number|string}} [q]
   * @returns {Promise<{items: Object[], nowOn: Object[], nowPlayingKnown: boolean, degraded: boolean}>}
   */
  async rankCarryOnBuild(build, { householdId, deviceId = null, limit } = {}) {
    const max = clampLimit(limit, 20);
    const candidates = build?.candidates || [];
    const latestKind = build?.reading?.latestKind || new Map();
    const momentum = build?.reading?.momentum || new Map();
    const thisScreenIds = await this.#screenIdsOf(deviceId, householdId);
    const { items, dropped } = rankCarryOn(candidates, {
      now: this.#nowTimestamp(),
      // A Continue listening row is a book: its plays are its parts'.
      kindOf: (id, entry) => latestKind.get(entry?.playContentId ?? id) ?? null,
      thisScreenIds,
      momentumOf: (key) => momentum.get(key) ?? 0,
      limit: max,
    });
    const byReason = {};
    for (const { reason } of dropped) byReason[reason] = (byReason[reason] ?? 0) + 1;
    const data = {
      householdId: householdId ?? null, deviceId: deviceId ?? null, candidates: candidates.length,
      kept: items.length, dropped: byReason, ledgerRows: build?.reading?.ledgerRows ?? 0,
    };
    // Every start-page load ranks, and nearly every ranking drops a same-series part,
    // so a line is worth an info only when it left a play out for its kind (an app,
    // a routine, a test): that is the judgement worth reading later.
    if (dropped.some(({ reason }) => String(reason).startsWith('kind:'))) this.#logger.info?.('media.carry-on.ranked', data);
    else if (typeof this.#logger.sampled === 'function') this.#logger.sampled('media.carry-on.ranked', data, { maxPerMinute: 6, aggregate: true });
    else this.#logger.debug?.('media.carry-on.ranked', data);
    return {
      items,
      // What was left out and why (`kind:app`, `stale`, `same-series`, ...):
      // Something for now must not offer what carry on left out for its kind.
      dropped,
      nowOn: build?.nowOn || [],
      nowPlayingKnown: build?.nowPlayingKnown === true,
      degraded: build?.degraded === true,
    };
  }

  /**
   * Continue listening (lookup spec §13): long audio really heard, one row per
   * book or series, newest first. Undecided legacy rows are included (flagged
   * `legacy`) so nothing disappears before a person decides; `reviewCount` says
   * how many there are.
   * @returns {Promise<{items: Object[], reviewCount: number, minListenedMin: number, degraded: boolean}>}
   */
  async continueListening({ householdId, limit } = {}) {
    const max = clampLimit(limit, 20);
    const budget = this.#budget();
    const [records, removed, decisions, reading] = await Promise.all([
      this.#records(),
      this.#listsStore.loadRemoved(householdId),
      this.#loadDecisions(householdId),
      this.#playReading(),
    ]);
    const { rows, minListenedMin } = await this.#continueRows(records, removed, decisions, budget, reading.latestKind);
    return {
      items: rows.slice(0, max),
      reviewCount: rows.filter((row) => row.legacy).length,
      minListenedMin,
      degraded: budget.degraded,
    };
  }

  /** The undecided legacy rows: progress from before listened time was measured. */
  async continueReview({ householdId } = {}) {
    const budget = this.#budget();
    const [records, removed, decisions, reading] = await Promise.all([
      this.#records(),
      this.#listsStore.loadRemoved(householdId),
      this.#loadDecisions(householdId),
      this.#playReading(),
    ]);
    const { rows } = await this.#continueRows(records, removed, decisions, budget, reading.latestKind);
    return { items: rows.filter((row) => row.legacy), degraded: budget.degraded };
  }

  /**
   * Decide legacy rows: `keep` makes the row a normal Continue entry, `clear`
   * takes it out (until it is heard for the threshold again). `all` decides
   * every undecided legacy row at once.
   * @param {{householdId?: string, contentId?: string, all?: boolean, decision: 'keep'|'clear'}} input
   * @returns {Promise<{decided: string[], decision: string}>}
   */
  async decideContinueReview({ householdId, contentId = null, all = false, decision } = {}) {
    const at = this.#nowTimestamp();
    const entry = reviewDecision(decision, at);
    if (!entry) throw new ValidationError('decision must be keep or clear', { code: 'INVALID_DECISION', field: 'decision' });
    let ids;
    if (all) {
      ids = (await this.continueReview({ householdId })).items.map((row) => row.contentId);
    } else {
      const id = typeof contentId === 'string' ? contentId.trim() : '';
      if (!id) throw new ValidationError('contentId is required', { code: 'MISSING_ID', field: 'contentId' });
      ids = [id];
    }
    if (ids.length) {
      const decisions = await this.#loadDecisions(householdId);
      for (const id of ids) decisions[id] = entry;
      await this.#listsStore.saveContinueDecisions(decisions, householdId);
    }
    this.#logger.info?.('media.continue.review_decided', { householdId: householdId ?? null, decision, count: ids.length, all: !!all });
    for (const id of ids) this.#emitListChanged({ householdId: householdId ?? null, reason: `review-${decision}`, id });
    return { decided: ids, decision };
  }

  /**
   * History (job 6): the ledger's plays over `days`, grouped into sittings
   * (groupSittings: one screen, kind and container, close in time), newest
   * first. Plays that are not household use are left out. Removal is applied
   * after grouping: an item removed from the household list at or after its
   * play leaves its sitting (a sitting left empty goes), so a removal never
   * splits a sitting in two. Each sitting is named server-side (sittingLabel);
   * the first few items of each are described from the catalog, newest
   * sittings first, each content id once. `audience` keeps only members of
   * this household. `tz` is the timezone the `localTime` stamps are in.
   * @param {{householdId?: string, days?: number|string, limit?: number|string}} [q]
   * @returns {Promise<{sittings: Object[], tz: string|null, degraded: boolean}>}
   */
  async history({ householdId, days, limit } = {}) {
    const window = clampLimit(days, HISTORY_DAYS, HISTORY_MAX_DAYS);
    const max = clampLimit(limit, HISTORY_SITTINGS);
    const tz = this.#readTimezone();
    if (!this.#playLedger) return { sittings: [], tz, degraded: false };
    const [plays, removed] = await Promise.all([
      this.#ledgerPlays({ from: new Date(this.#clock.now() - window * DAY_MS).toISOString() }),
      this.#listsStore.loadRemoved(householdId),
    ]);
    const appScreens = this.appScreens();
    const sittings = [];
    for (const sitting of groupSittings(plays, { appScreens })) {
      if (sittings.length >= max) break;
      const items = sitting.items.filter((item) => !isHiddenByRemoval(removed, item.contentId, item.localTime ?? item.startedAt));
      if (!items.length) continue;
      sittings.push({ ...sitting, items, count: Math.max(items.length, sitting.count - (sitting.items.length - items.length)) });
    }
    // Newest sittings first, each id once: when the budget runs out, the
    // older rows are the ones left without pictures.
    const budget = this.#budget();
    const wanted = [...new Set(sittings.flatMap((s) => s.items.slice(0, HISTORY_DESCRIBED_ITEMS).map((i) => i.contentId)))];
    const displays = new Map();
    await Promise.all(wanted.map(async (id) => { displays.set(id, await this.#describe(id, budget)); }));
    const members = new Map();
    const memberName = (userId) => {
      if (!members.has(userId)) members.set(userId, this.#memberName(userId, householdId));
      return members.get(userId);
    };
    const out = sittings.map((sitting) => {
      const items = sitting.items.map((item, index) => {
        const display = index < HISTORY_DESCRIBED_ITEMS ? displays.get(item.contentId) ?? null : null;
        return {
          contentId: item.contentId,
          title: display?.title ?? item.title ?? null,
          thumbnail: display?.thumbnail ?? null,
          type: display?.type ?? item.kind ?? null,
          startedAt: item.startedAt,
          localTime: item.localTime ?? null,
          parentId: item.parentId ?? null,
          grandparentId: item.grandparentId ?? null,
          ...(display?.grandparentTitle ? { grandparentTitle: display.grandparentTitle } : {}),
          ...(display?.parentTitle ? { parentTitle: display.parentTitle } : {}),
        };
      });
      const audience = sitting.audience
        .map((id) => ({ id, name: memberName(id) }))
        .filter((person) => person.name);
      const surface = sitting.surface ?? (sitting.kind === 'app' ? appScreens[sitting.deviceId] ?? null : null);
      const described = { ...sitting, surface, items, audience: audience.map((person) => person.id) };
      return {
        id: `${sitting.deviceId}|${sitting.startedAt}`,
        deviceId: sitting.deviceId,
        screenId: fleetIdOf(sitting.deviceId),
        kind: sitting.kind,
        surface,
        launchedFrom: sitting.launchedFrom,
        origin: sitting.origin,
        startedAt: sitting.startedAt,
        lastStartedAt: sitting.lastStartedAt,
        localTime: sitting.localTime,
        count: sitting.count,
        label: sittingLabel(described, { appScreens, nameOf: memberName }),
        audience,
        items,
      };
    });
    this.#logger.debug?.('media.history.read', {
      householdId: householdId ?? null, days: window, rows: plays.length, sittings: out.length,
      described: wanted.length, degraded: budget.degraded,
    });
    return { sittings: out, tz, degraded: budget.degraded };
  }

  /** A member of this household's name; null for anyone else, or a member with no name. */
  #memberName(userId, householdId) {
    if (typeof userId !== 'string' || !userId) return null;
    let member = null;
    try { member = this.#householdMember(userId, householdId ?? null); } catch { member = null; }
    const name = typeof member?.name === 'string' ? member.name.trim() : '';
    return name || null;
  }

  #readTimezone() {
    try {
      const tz = this.#timezone();
      return typeof tz === 'string' && tz ? tz : null;
    } catch {
      return null;
    }
  }

  /**
   * Play-ledger query: starts by screen and/or time window, newest first.
   * @param {{deviceId?:string, from?:string, to?:string, limit?:number}} q
   */
  async plays({ deviceId = null, from = null, to = null, limit } = {}) {
    if (!this.#playLedger) return { items: [], ledger: false };
    const rows = await this.#playLedger.plays({ deviceId, from, to, limit: clampLimit(limit, 100, 1000), nowEpoch: this.#clock.now() });
    return { items: rows, ledger: true };
  }

  /**
   * Display fields for several content ids under one request budget — the
   * same cache, concurrency limit and deadlines as recent / carry on. A miss
   * maps to null. For other household views (played earlier, suggestions).
   * @param {string[]} contentIds
   * @returns {Promise<Map<string, Object|null>>}
   */
  async describeMany(contentIds) {
    const budget = this.#budget();
    const unique = [...new Set((contentIds || []).filter((id) => typeof id === 'string' && id))];
    const out = new Map();
    await Promise.all(unique.map(async (id) => { out.set(id, await this.#describe(id, budget)); }));
    return out;
  }

  /**
   * What is on a screen right now (same sources as carry on's `nowOn`).
   * @returns {Promise<{known: boolean, list: Array<{deviceId, screenId, contentId, state, position}>}>}
   */
  async nowPlaying() {
    return this.#readNowPlaying();
  }

  async listFavourites(householdId) {
    return { items: await this.#listsStore.loadFavourites(householdId) };
  }

  async listRemoved(householdId) {
    const removed = await this.#listsStore.loadRemoved(householdId);
    return { items: Object.entries(removed).map(([id, entry]) => ({ id, removedAt: entry?.removedAt ?? null })) };
  }

  // ── Writes ───────────────────────────────────────────────────────────────

  async addFavourite(householdId, entry) {
    let enriched = { ...(entry || {}) };
    if (!enriched.title || !enriched.thumbnail) {
      const display = enriched.id ? await this.#describe(String(enriched.id), this.#budget()) : null;
      enriched = {
        ...enriched,
        title: enriched.title ?? display?.title ?? null,
        thumbnail: enriched.thumbnail ?? display?.thumbnail ?? null,
        type: enriched.type ?? display?.type ?? null,
      };
    }
    const next = addFavourite(await this.#listsStore.loadFavourites(householdId), enriched, this.#nowTimestamp());
    await this.#listsStore.saveFavourites(next, householdId);
    this.#logger.info?.('media.favourite.added', { householdId: householdId ?? null, id: next[0].id, kind: next[0].kind });
    return { item: next[0], items: next };
  }

  async removeFavourite(householdId, id) {
    const before = await this.#listsStore.loadFavourites(householdId);
    const next = removeFavourite(before, id);
    if (next.length !== before.length) await this.#listsStore.saveFavourites(next, householdId);
    this.#logger.info?.('media.favourite.removed', { householdId: householdId ?? null, id, existed: next.length !== before.length });
    return { removed: next.length !== before.length, items: next };
  }

  async removeFromList(householdId, id) {
    const at = this.#nowTimestamp();
    const next = markRemoved(await this.#listsStore.loadRemoved(householdId), id, at);
    await this.#listsStore.saveRemoved(next, householdId);
    this.#logger.info?.('media.household-list.removed', { householdId: householdId ?? null, id });
    this.#emitListChanged({ householdId: householdId ?? null, reason: 'removed', id });
    return { id, removedAt: at };
  }

  async restoreToList(householdId, id) {
    const before = await this.#listsStore.loadRemoved(householdId);
    const existed = Object.prototype.hasOwnProperty.call(before, id);
    if (existed) await this.#listsStore.saveRemoved(restoreRemoved(before, id), householdId);
    this.#logger.info?.('media.household-list.restored', { householdId: householdId ?? null, id, existed });
    this.#emitListChanged({ householdId: householdId ?? null, reason: 'restored', id });
    return { id, restored: existed };
  }

  async markWatched(contentId, watched) {
    if (!this.#mark) throw new Error('markContentWatched is not configured');
    const result = await this.#mark.execute({ contentId, watched: !!watched });
    // Marks are household-wide progress: every household's lists may change.
    this.#emitListChanged({ householdId: null, reason: 'watched', id: contentId, watched: !!watched });
    return result;
  }

  // ── Internals ────────────────────────────────────────────────────────────

  async #records() {
    const all = await this.#progressMemory.listAllProgress();
    return all.map(({ namespaceId, progress }) => ({
      contentId: progress.contentId,
      namespaceId,
      playhead: progress.playhead,
      duration: progress.duration,
      percent: progress.duration ? undefined : progress.percent,
      lastPlayed: progress.lastPlayed,
      completedAt: progress.completedAt,
      spots: progress.spots,
      lastDevice: progress.lastDevice,
      listenedSec: progress.listenedSec,
      listenLegacy: progress.listenLegacy === true,
    }));
  }

  async #ledgerPlays(query) {
    if (!this.#playLedger) return [];
    try {
      return await this.#playLedger.plays({ ...query, limit: 5000, nowEpoch: this.#clock.now() });
    } catch (error) {
      this.#logger.warn?.('media.household-list.ledger_read_failed', { error: error.message });
      return [];
    }
  }

  /**
   * What the play ledger says of recent plays (45 days): the kind of each
   * item's newest play (kindOfPlay, with play_reading.app_screens for rows
   * written before contexts), and each series' momentum (distinct media plays
   * in the last 7 days). No ledger = empty maps.
   */
  async #playReading() {
    const plays = await this.#ledgerPlays({ from: new Date(this.#clock.now() - CARRY_ON_LEDGER_DAYS * DAY_MS).toISOString() });
    const appScreens = this.appScreens();
    const newest = new Map();
    for (const row of plays) {
      if (!row?.contentId) continue;
      const prev = newest.get(row.contentId);
      if (!prev || (Date.parse(row.startedAt) || 0) > (Date.parse(prev.startedAt) || 0)) newest.set(row.contentId, row);
    }
    const latestKind = new Map([...newest].map(([id, row]) => [id, kindOfPlay(row, { appScreens })]));
    const nowMs = localEpoch(this.#nowTimestamp());
    const sets = new Map();
    for (const row of plays) {
      const at = localEpoch(row?.localTime);
      if (!row?.contentId || at === null || nowMs === null || nowMs - at > MOMENTUM_DAYS * DAY_MS) continue;
      if (kindOfPlay(row, { appScreens }) !== 'media') continue;
      const key = seriesKey({ contentId: row.contentId, type: row.kind ?? null, parentId: row.parentId ?? null, grandparentId: row.grandparentId ?? null });
      if (!sets.has(key)) sets.set(key, new Set());
      sets.get(key).add(row.contentId);
    }
    const momentum = new Map([...sets].map(([key, ids]) => [key, ids.size]));
    return { latestKind, momentum, ledgerRows: plays.length };
  }

  /** The asking screen's id plus every duplicate merged into it; [] when none asked. */
  async #screenIdsOf(deviceId, householdId) {
    if (!deviceId) return [];
    try {
      const ids = await this.#screenAliases(deviceId, householdId);
      return Array.isArray(ids) && ids.length ? ids : [deviceId];
    } catch (error) {
      this.#logger.warn?.('media.carry-on.screen_aliases_failed', { deviceId, error: error.message });
      return [deviceId];
    }
  }

  async #readNowPlaying() {
    if (!this.#nowPlaying?.list) return { known: false, list: [] };
    try {
      return { known: true, list: (await this.#nowPlaying.list()) || [] };
    } catch (error) {
      this.#logger.warn?.('media.household-list.now_playing_failed', { error: error.message });
      return { known: false, list: [] };
    }
  }

  async #nextEpisodes(records, removed, nowPlaying, room, budget) {
    const byId = new Map();
    for (const record of records) {
      const prev = byId.get(record.contentId);
      if (!prev || compareTimestamps(record.lastPlayed, prev.lastPlayed) > 0) byId.set(record.contentId, record);
    }
    const playing = new Set((nowPlaying || []).map((np) => np.contentId));
    const seenShows = new Set();
    const out = [];
    let lookups = 0;
    for (const candidate of finishedEpisodeCandidates(records, { removed, limit: NEXT_EPISODE_SCAN })) {
      if (out.length >= room || lookups >= NEXT_EPISODE_LOOKUPS || this.#expired(budget)) break;
      lookups += 1;
      const current = await this.#describe(candidate.contentId, budget);
      if (!current || current.type !== 'episode' || !current.parentId) continue;
      const showKey = current.grandparentId || current.parentId;
      if (seenShows.has(showKey)) continue;
      seenShows.add(showKey);

      const next = await this.#findNextEpisode(candidate.contentId, current, budget);
      if (!next?.id) continue;
      const nextRecord = byId.get(next.id);
      // Already started (it is carry-on in its own right) or finished: no offer.
      if (nextRecord && (isSpotFinished(nextRecord) || openSpotsOf(nextRecord).length)) continue;
      if (playing.has(next.id)) continue;
      if (nextRecord && isHiddenByRemoval(removed, next.id, nextRecord.lastPlayed)) continue;
      if (!nextRecord && removed?.[next.id]) continue;

      const display = (await this.#describe(next.id, budget)) || this.#displayOf(next);
      out.push({
        contentId: next.id,
        reason: 'next-episode',
        after: candidate.contentId,
        afterPlayedAt: candidate.lastPlayed ?? null,
        namespaceId: null,
        lastPlayed: null,
        playhead: 0,
        duration: 0,
        percent: 0,
        finished: false,
        completedAt: null,
        playedOn: null,
        spots: [],
        ...display,
      });
    }
    return out;
  }

  async #findNextEpisode(contentId, current, budget) {
    const source = contentId.split(':')[0];
    const resolution = this.#catalog?.resolveSource?.(source, contentId);
    if (!resolution || typeof this.#catalog.getList !== 'function') return null;
    try {
      const season = listItemsOf(await this.#withTimeout(this.#catalog.getList(resolution, String(current.parentId)), budget));
      const index = season.findIndex((item) => item?.id === contentId);
      if (index >= 0 && index + 1 < season.length) return season[index + 1];
      if (index < 0 || !current.grandparentId) return null;
      // Season finished — first episode of the next season.
      const seasons = listItemsOf(await this.#withTimeout(this.#catalog.getList(resolution, String(current.grandparentId)), budget));
      const seasonIndex = seasons.findIndex((s) => localIdOf(s?.id) === String(current.parentId));
      const nextSeason = seasonIndex >= 0 ? seasons[seasonIndex + 1] : null;
      if (!nextSeason?.id) return null;
      const episodes = listItemsOf(await this.#withTimeout(this.#catalog.getList(resolution, localIdOf(nextSeason.id)), budget));
      return episodes[0] || null;
    } catch (error) {
      // A swallowed timeout means a next episode may be missing from this answer.
      if (budget) budget.degraded = true;
      this.#logger.warn?.('media.household-list.next_episode_failed', { contentId, error: error.message });
      return null;
    }
  }

  async #withDisplay(entries, budget) {
    return Promise.all(entries.map(async (entry) => ({
      ...entry,
      ...((await this.#describe(entry.contentId, budget)) || this.#displayOf(null)),
    })));
  }

  #displayOf(item) {
    const meta = item?.metadata || {};
    return {
      title: item?.title ?? null,
      thumbnail: item?.thumbnail ?? item?.imageUrl ?? item?.image ?? null,
      type: meta.type ?? item?.type ?? null,
      parentTitle: meta.parentTitle ?? item?.parentTitle ?? null,
      grandparentTitle: meta.grandparentTitle ?? item?.grandparentTitle ?? null,
      parentId: meta.parentId ?? null,
      grandparentId: meta.grandparentId ?? null,
      itemIndex: meta.itemIndex ?? null,
      // The season's own number ("Season 2" may be titled anything): lets a
      // collection row say "Continue S2E7" (FIND.8b/AC2).
      parentIndex: meta.parentIndex ?? null,
      // The library the item comes from: its kind (books / talks / music) decides
      // whether it is Continue listening's (play_on_demand.library_kinds).
      librarySectionID: meta.librarySectionID ?? null,
      librarySectionTitle: meta.librarySectionTitle ?? null,
      // A kind the item declares itself (a source with no library: Libby parts
      // are books). Wins over the library's; only a string is kept.
      libraryKind: typeof meta.libraryKind === 'string' ? meta.libraryKind : null,
    };
  }

  /**
   * Screens that belong to an app (deviceId → 'fitness' | 'piano' | 'school'),
   * read per call so a config reload applies. For kindOfPlay / groupSittings on
   * ledger rows written before play contexts existed. Never throws; {} if unset.
   * @returns {Object<string,string>}
   */
  appScreens() {
    let config = null;
    try { config = this.#playReadingConfig(); } catch { config = null; }
    return readPlayReadingConfig(config).appScreens;
  }

  #kinds() {
    let config = null;
    try { config = this.#libraryKinds(); } catch { config = null; }
    return libraryKindMap(config);
  }

  #kindOf(display, kinds) {
    // A display with no declared kind (most sources): the library decides.
    return libraryKindOf({ metadata: {
      libraryKind: display?.libraryKind ?? null,
      librarySectionID: display?.librarySectionID ?? null,
      librarySectionTitle: display?.librarySectionTitle ?? null,
    } }, kinds);
  }

  async #loadDecisions(householdId) {
    if (typeof this.#listsStore.loadContinueDecisions !== 'function') return {};
    try {
      return { ...((await this.#listsStore.loadContinueDecisions(householdId)) || {}) };
    } catch (error) {
      this.#logger.warn?.('media.continue.decisions_read_failed', { error: error.message });
      return {};
    }
  }

  /**
   * Every Continue listening row (qualified and undecided legacy), newest first.
   * Reads progress fresh each call, so a finish or a hide shows at once.
   */
  async #continueRows(records, removed, decisions, budget, latestKind = new Map()) {
    let config = null;
    try { config = this.#continueConfig(); } catch { config = null; }
    const settings = continueSettings(config);
    const kinds = this.#kinds();
    let textExtra = 0;
    // Each candidate's text kind, read once (scripture / talk / poem, else null).
    const candidates = continueCandidates(records, {
      removed, nowEpoch: this.#clock.now(), unplayedDays: settings.unplayedDays,
    }).map((record) => ({ record, textKind: continueTextKindOf(record.contentId) }))
      .filter(({ textKind }, i) => i < CONTINUE_SCAN || (textKind && (textExtra += 1) <= TEXT_CONTINUE_SCAN));
    const displays = await Promise.all(candidates.map(({ record }) => this.#describe(record.contentId, budget)));
    const seen = new Set();
    const rows = [];
    // Every progress id folded into a text collection's row (carry on leaves them out).
    const foldedTextIds = new Set();
    for (let i = 0; i < candidates.length; i++) {
      const { record: current, textKind: candidateTextKind } = candidates[i];
      const display = displays[i];
      if (!display) continue;
      const kind = this.#kindOf(display, kinds);
      // A text item's row is its book, conference or poem collection; one whose
      // collection is not found (no text source, a chapter not in the index) is
      // judged as any other item.
      const textParent = candidateTextKind ? await this.#textContainerOf(current.contentId, budget) : null;
      const textKind = textParent ? candidateTextKind : null;
      if (!isLongFormAudio({ type: display.type, duration: current.duration, textKind }, kind)) continue;
      const parentId = textParent
        || (!textKind && collapsesIntoParent(kind) ? qualifyId(display.parentId, current.contentId) : null);
      const groupId = parentId || current.contentId;
      // The newest unfinished part speaks for its book; older ones are folded in.
      if (seen.has(groupId)) continue;
      seen.add(groupId);
      const parts = parentId ? await this.#partsOf(parentId, budget) : null;
      const parent = parentId ? await this.#describe(parentId, budget) : null;
      // Text parts match progress by key: a chapter heard in any text version or
      // recording, a talk under its short or long id, is the same part.
      const keyOf = textParent ? textProgressKey : null;
      const match = keyOf || ((id) => id);
      const keys = new Set([groupId, current.contentId, ...(parts || []).map((p) => p.id)].map(match));
      const part = textParent && Array.isArray(parts) ? parts.find((p) => match(p.id) === match(current.contentId)) : null;
      const groupRecords = records.filter((r) => keys.has(match(r.contentId)));
      const judged = judgeContinueGroup({
        groupId,
        current,
        // A scripture chapter's part line is "Chapter 32" (the book is the title); the
        // Doctrine and Covenants is numbered in sections ("Section 4").
        display: textKind === 'scripture' && part?.chapter != null
          ? { ...display, title: `${groupId.startsWith('text:scripture/dc/') ? 'Section' : 'Chapter'} ${part.chapter}` }
          : display,
        parent,
        parts,
        groupRecords,
        removed,
        decisions,
        minListenedSec: settings.minListenedMin * 60,
        kind,
        textKind,
        keyOf,
        // The kind of the current part's newest play: an app's or a test's takes
        // the book out, for the phone's Continue and the web's carry on alike.
        playKind: latestKind.get(current.contentId) ?? null,
      });
      if (judged.row) {
        rows.push(judged.row);
        if (textKind) for (const r of groupRecords) foldedTextIds.add(r.contentId);
      }
    }
    return { rows, minListenedMin: settings.minListenedMin, foldedTextIds };
  }

  /** A book's parts in order ({id, title, duration s}), cached like display fields. */
  async #partsOf(bookId, budget) {
    const cached = this.#partsCache.get(bookId);
    if (cached && this.#clock.now() - cached.at < (cached.ttl ?? this.#describeTtlMs)) return cached.value;
    if (this.#expired(budget)) { budget.degraded = true; return null; }
    const source = bookId.split(':')[0];
    const resolution = this.#catalog?.resolveSource?.(source, bookId);
    if (!resolution || typeof this.#catalog.getList !== 'function') return null;
    await this.#acquire();
    try {
      const items = listItemsOf(await this.#withTimeout(this.#catalog.getList(resolution, localIdOf(bookId)), budget));
      const value = items
        .filter((item) => item?.id)
        .map((item) => ({
          id: String(item.id),
          title: item.title ?? null,
          // A text collection's rows give their length as durationSec.
          duration: Number(item.duration ?? item.metadata?.duration ?? item.durationSec) || 0,
          ...(item.chapter != null ? { chapter: item.chapter } : {}),
        }));
      this.#partsCache.set(bookId, { at: this.#clock.now(), value });
      return value;
    } catch (error) {
      if (budget) budget.degraded = true;
      this.#logger.warn?.('media.continue.parts_failed', { bookId, error: error.message });
      this.#partsCache.set(bookId, { at: this.#clock.now(), ttl: PARTS_FAILED_TTL_MS, value: null });
      return null;
    } finally {
      this.#release();
    }
  }

  /** The text: collection (book, conference, poem collection) of a text item, or null. */
  async #textContainerOf(contentId, budget) {
    let source = null;
    try { source = this.#textCollections(); } catch { source = null; }
    if (typeof source?.containerOf !== 'function') return null;
    if (this.#expired(budget)) { budget.degraded = true; return null; }
    try {
      return (await this.#withTimeout(source.containerOf(contentId), budget)) || null;
    } catch (error) {
      if (budget) budget.degraded = true;
      this.#logger.warn?.('media.continue.text_container_failed', { contentId, error: error.message });
      return null;
    }
  }

  /** A Continue listening row as a carry-on entry (the web's Continue). */
  #asCarryOnEntry(row) {
    const percent = row.duration > 0 ? Math.round((row.playhead / row.duration) * 100) : 0;
    return {
      ...row,
      reason: 'unfinished',
      // Judged by Continue listening's rules, not carry on's (carryOnRules.mjs).
      continueListening: true,
      namespaceId: null,
      percent,
      finished: false,
      completedAt: null,
      playedOn: null,
      spots: [],
      parentTitle: row.partTitle ?? null,
      grandparentTitle: row.byline ?? null,
      parentId: null,
      grandparentId: null,
    };
  }

  #expired(budget) {
    return Boolean(budget) && this.#clock.now() >= budget.deadlineAt;
  }

  async #acquire() {
    if (this.#active < DESCRIBE_CONCURRENCY) { this.#active += 1; return; }
    await new Promise((resolve) => this.#waiters.push(resolve));
  }

  #release() {
    const next = this.#waiters.shift();
    if (next) next();
    else this.#active -= 1;
  }

  async #describe(contentId, budget) {
    const cached = this.#describeCache.get(contentId);
    if (cached && this.#clock.now() - cached.at < cached.ttl) return cached.value;
    if (this.#expired(budget)) { budget.degraded = true; return null; }
    await this.#acquire();
    try {
      if (this.#expired(budget)) { budget.degraded = true; return null; }
      const source = contentId.split(':')[0];
      const resolution = this.#catalog?.resolveSource?.(source, contentId);
      const item = resolution ? await this.#withTimeout(this.#catalog.getItem(resolution, contentId), budget) : null;
      const value = item ? this.#displayOf(item) : null;
      this.#describeCache.set(contentId, { at: this.#clock.now(), ttl: value ? this.#describeTtlMs : NOT_FOUND_TTL_MS, value });
      return value;
    } catch (error) {
      // Not cached: a timeout or an unreachable server says nothing about the item.
      if (budget) budget.degraded = true;
      const data = { contentId, error: error.message };
      if (typeof this.#logger.sampled === 'function') {
        this.#logger.sampled('media.household-list.describe_failed', data, { maxPerMinute: 10, aggregate: true });
      } else {
        this.#logger.warn?.('media.household-list.describe_failed', data);
      }
      return null;
    } finally {
      this.#release();
    }
  }

  #withTimeout(promise, budget) {
    const remaining = budget ? budget.deadlineAt - this.#clock.now() : Infinity;
    if (remaining <= 0) return Promise.reject(new Error('request deadline passed'));
    if (!this.#runtime?.withDeadline) return Promise.resolve(promise);
    return this.#runtime.withDeadline(
      Promise.resolve(promise),
      Math.min(this.#describeTimeoutMs, remaining),
      'catalog lookup timeout',
    );
  }
}

export default HouseholdMediaMemoryService;
