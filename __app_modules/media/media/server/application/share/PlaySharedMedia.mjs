/**
 * PlaySharedMedia — the share router's handler for a media link (today a video link): fetch the
 * video and play it on the target screen, nothing kept.
 *
 * Which service a link belongs to, and how a video is fetched (a fetch service
 * over the VPN, then the app's own fetcher), is the sources' business
 * (ISharedMediaSource adapters). This use case owns what happens around it:
 *
 *   share  -> job (downloading), screen told to play the video's OWN content id at once
 *             (`source.contentIdFor`, e.g. `youtube:<id>`) with the share as metadata
 *             (`{ share: { jobId } }`: the screen's session reports it as `currentItem.share`);
 *             a source with no canonical id keeps the legacy `share:<job>`
 *   same video already fetched (the file index) -> ready at once: no second fetch
 *   fetched            -> ready: the screen's intro lets the Player play the file
 *   not fetchable      -> streaming: the same video plays from the source's stream
 *                         (`streamContentId`), when the source has one and the video
 *                         is not simply unavailable (private, removed)
 *   no stream either   -> failed: the scene shows it and lets go, the screen is
 *                         stopped after `failureHoldMs`, the sharer is notified
 *   no progress for `stallMs` -> the fetch is cancelled and treated as not fetchable
 *   the screen will not start -> the fetch is cancelled, the sharer is notified
 *   app restarted      -> status/media/item adopt the job again from a source that
 *                         still holds the video; otherwise it is gone. The video's own
 *                         id stays valid either way: it finds the file again through the
 *                         index (`localFile`), or plays the stream
 *
 * Ports (all injected):
 *   sources: ISharedMediaSource[]
 *   screens.load(deviceId, query) -> Promise<{ ok }>;  screens.stop(deviceId) -> Promise
 *   notify(username, { title, body }) -> Promise
 *   presentation(provider) -> { provider, logo, accent } for the scene, or null
 *   schedule(fn, ms) -> run fn once after ms (the composition's timer)
 *   streamPlayable(contentId) -> Promise<boolean>   (optional) can the PHONE play this stream? an embed cannot
 *   displayName(username) -> string|null   (optional) the sharer's name for the screen's "Shared from ..." note
 *   fetchImage(url) -> Promise<{ contentType, body }|null>   (optional) relay of a job's own thumbnail
 *   fileIndex: IShareFileIndex   (optional) which fetched file holds which video, across jobs and restarts
 *
 * Reference: __docs/reference/core/share.md
 */
import { isSharedMediaSource } from './ports/ISharedMediaSource.mjs';
import { isShareFileIndex } from './ports/IShareFileIndex.mjs';

export const SHARE_FAILURE_HOLD_MS = 8000;
/** No new bytes for this long and the fetch is given up (the fetchers have their own, shorter, deadlines). */
export const SHARE_STALL_MS = 150_000;
/** A job older than this is not retried: the share is too old to be what the person means. */
export const SHARE_RETRY_MAX_AGE_MS = 30 * 60_000;
/** The target that is not a screen: nothing is woken, the phone plays the file or stream itself. */
export const PHONE_TARGET = 'phone'; // the same word as household/share's sharePolicy PHONE_TARGET

/** A job may be retried this many times; a person may have this many jobs downloading before a retry starts another. */
export const SHARE_MAX_RETRIES = 5;
const THUMB_TTL_MS = 10 * 60_000;
const THUMB_NEGATIVE_TTL_MS = 60_000;
export const SHARE_MAX_LIVE_PER_USER = 5;

/** What the unauthenticated status says for each failure code: fixed text, never the raw error (it may name hosts). */
const FAILURE_TEXT = Object.freeze({
  unavailable: "This video isn't available.",
  'fetch-failed': 'The video could not be fetched.',
  'screen-unreachable': 'The screen did not start.',
  superseded: 'A newer share replaced this one.',
  stale: 'That share was too old.',
  other: 'The share did not play.',
});

const FAILURES = Object.freeze(['unavailable', 'fetch-failed', 'screen-unreachable', 'superseded', 'stale', 'other']);
/** Fetches running at once, across all screens; the rest wait their turn. */
export const SHARE_MAX_CONCURRENT_FETCHES = 2;
/** A job waits for a fetch slot at most this long, then fails (a queue that never moves must not hold it forever). */
/** A video at least this long (seconds, as its source says) starts from the stream while the file downloads. */
export const SHARE_QUICKSTART_MIN_SEC = 300;
/** A shared playlist plays its first this many items ("Playing the first 50" when longer). */
export const SHARE_PLAYLIST_MAX_ITEMS = 50;
const PLAYLIST_READ_TTL_MS = 60_000;
const PLAYLIST_MAX_READS = 2;
export const SHARE_PLAYLIST_ID = /^pl-[0-9a-f]{8}$/;
/** A shared playlist fetches the playing item and this many after it (`share/config.yml` `playlist.prefetchAhead`). */
export const SHARE_PREFETCH_AHEAD = 3;
/** A video the service refused ("Video unavailable") is not fetched again for this long, in any share. */
export const SHARE_UNAVAILABLE_TTL_MS = 6 * 3600_000;
const UNAVAILABLE_MAX = 500;
export const SHARE_QUEUE_MAX_WAIT_MS = 3 * 60_000;
/** A fetch kept running for a job whose screen failed is cancelled this long after the failure. */
export const SHARE_HELD_FETCH_MAX_MS = 10 * 60_000;

/**
 * Whether what a screen's session shows IS this job. `shown` is what the screens port reads of the session's
 * current item: `{ contentId, share }`, where `share` is the item's `currentItem.share` (`{ jobId, playlist? }`),
 * or a bare content id string (an older port, or a legacy id).
 *
 *   currentItem.share.jobId === job.id                     a single share (any content id)
 *   currentItem.share.playlist.id is the job's playlist    an item of a shared playlist (its job may not be known yet),
 *     and the shown content id is the job's video          matched by the VIDEO (`contentId`, the job's own id), not by
 *                                                          the item's position: a queue the screen ordered differently
 *                                                          never makes one item stand for another. Without the job's
 *                                                          id (a legacy source) the index is compared.
 *   contentId `share:<job>` / `share:pl-<id>:<index>`      the legacy ids
 *
 * A screen playing the same video WITHOUT the share's metadata (from a menu) is not this job.
 * @param {string|null} [contentId] - the job's own content id (its source's `contentIdFor`)
 */
export function shownIsJob(shown, job, contentId = null) {
  if (!shown || !job) return false;
  if (typeof shown === 'string') {
    if (shown === `share:${job.id}`) return true;
    return Boolean(job.playlist) && shown === `share:${job.playlist.id}:${job.playlist.index}`;
  }
  if (typeof shown !== 'object') return false;
  const share = shown.share && typeof shown.share === 'object' ? shown.share : null;
  if (share?.jobId && share.jobId === job.id) return true;
  if (job.playlist && share?.playlist && share.playlist.id === job.playlist.id) {
    if (contentId && typeof shown.contentId === 'string') return shown.contentId === contentId;
    if (Number(share.playlist.index) === job.playlist.index) return true;
  }
  return typeof shown.contentId === 'string' && shownIsJob(shown.contentId, job);
}

/** What the screens port answered is readable now (not a promise, not nothing). */
const readable = (shown) => shown != null && typeof shown.then !== 'function';
/** A short, log-safe description of what a screen shows. */
const describeShown = (shown) => String((typeof shown === 'object' ? shown?.contentId : shown) ?? '').slice(0, 60) || null;

export class PlaySharedMedia {
  #jobs; #sources; #screens; #maxRetries; #maxLive; #streamPlayable; #fetchImage;
  /** provider -> what an untitled video of it is called, as its source names it (providerLabel). */
  #labels = new Map();
  #thumbs = new Map();
  #thumbFlight = new Map();
  #displayName;
  #playlists = new Map();
  #readCache = new Map();
  #readsRunning = 0;
  #maxFetches; #quickstartMinSec; #quickFetching = new Set(); #fetchActive = 0; #fetchQueue = []; #queued = new Map(); #fetching = new Set(); #notify; #presentation; #logger; #maxHeight; #failureHoldMs; #stallMs; #schedule; #clock;
  #sourceOf = new Map();
  #fileIndex;
  #prefetchAhead;
  /** `<provider>:<sourceId>` -> when the service refused it (a permanent failure, remembered a bounded time). */
  #unavailable = new Map();
  /** Jobs fetched only because they are ahead of the playing item: they give way to fetches a screen waits on. */
  #ahead = new Set();

  constructor({
    jobs, sources = [], screens, notify = async () => {}, presentation = () => null,
    logger = console, maxHeight = 1080, failureHoldMs = SHARE_FAILURE_HOLD_MS, stallMs = SHARE_STALL_MS,
    schedule, clock = Date.now, maxRetries = SHARE_MAX_RETRIES, maxLivePerUser = SHARE_MAX_LIVE_PER_USER,
    streamPlayable = null, fetchImage = null, displayName = () => null, maxConcurrentFetches = SHARE_MAX_CONCURRENT_FETCHES,
    quickstartMinSec = SHARE_QUICKSTART_MIN_SEC, fileIndex = null, prefetchAhead = SHARE_PREFETCH_AHEAD,
  }) {
    if (!jobs || !screens?.load || typeof schedule !== 'function') {
      throw new Error('PlaySharedMedia requires jobs, screens and schedule');
    }
    if (!sources.every(isSharedMediaSource)) throw new Error('PlaySharedMedia sources must be ISharedMediaSource');
    if (fileIndex !== null && !isShareFileIndex(fileIndex)) throw new Error('PlaySharedMedia fileIndex must be IShareFileIndex');
    this.#fileIndex = fileIndex;
    this.#prefetchAhead = Number.isInteger(prefetchAhead) && prefetchAhead >= 0 ? prefetchAhead : SHARE_PREFETCH_AHEAD;
    this.#jobs = jobs;
    this.#sources = sources;
    this.#screens = screens;
    this.#notify = notify;
    this.#presentation = presentation;
    this.#logger = logger;
    this.#maxHeight = maxHeight;
    this.#failureHoldMs = failureHoldMs;
    this.#stallMs = stallMs;
    this.#schedule = schedule;
    this.#clock = clock;
    this.#maxRetries = maxRetries;
    this.#maxLive = maxLivePerUser;
    this.#streamPlayable = streamPlayable;
    this.#fetchImage = fetchImage;
    this.#displayName = displayName;
    this.#maxFetches = maxConcurrentFetches;
    this.#quickstartMinSec = quickstartMinSec;
    // The 30-job cap never evicts a job a screen is showing right now.
    jobs.setProtector?.((job) => {
      if (!job.target || job.target === PHONE_TARGET) return false;
      try { const shown = this.#screens.current?.(job.target); return readable(shown) && shownIsJob(shown, job, this.#jobContentId(job)); } catch { return false; }
    });
  }

  get kind() { return 'media'; }

  #recognize(url) {
    for (const source of this.#sources) {
      const found = source.recognize(url);
      if (found) {
        // Every job and playlist starts here, so a provider's label is known before anything asks for it.
        if (found.provider && typeof source.label === 'string' && source.label) this.#labels.set(found.provider, source.label);
        return { source, ...found };
      }
    }
    return null;
  }

  matches(url) { return this.#recognize(url) !== null; }

  /** The video's own content id as its source names it (`youtube:<id>`), or null (the legacy `share:` id is used). */
  #canonicalOf(source, sourceId) {
    if (!sourceId) return null;
    try { return source?.contentIdFor?.(sourceId) || null; } catch { return null; }
  }

  /** A playlist's own content id as its source names it, from a video on when the link named one; or null. */
  #canonicalListOf(source, listId, from = null) {
    if (!listId) return null;
    try { return source?.listContentIdFor?.(listId, { from }) || null; } catch { return null; }
  }

  /** A job's canonical id (its source's), or null for a job with no source or sourceId (adopted after a restart). */
  #jobContentId(job) {
    return job ? this.#canonicalOf(this.#sourceOf.get(job.id), job.sourceId) : null;
  }

  /**
   * The fetched file of a video, when one is on disk and the media route can serve it
   * (`media(jobId)`: the job in memory, or adopted again from the source that holds it). This is what the video's
   * own content source asks (`youtube:<id>` resolves to the file); it NEVER starts a fetch. An index entry whose
   * file nobody holds any more is forgotten.
   * @returns {Promise<{ jobId: string, height: number|null, title: string|null, duration: number|null }|null>}
   */
  async localFile(provider, sourceId) {
    if (!this.#fileIndex || !provider || !sourceId) return null;
    let hit = null;
    try { hit = this.#fileIndex.lookup(provider, sourceId); } catch { hit = null; }
    if (!hit?.name) return null;
    const media = await this.media(hit.name);
    if (!media) {
      // In memory but not playable (failed after it was fetched) keeps its entry for the sweep; held by nobody goes.
      if (!this.#jobs.get(hit.name)) { try { this.#fileIndex.forget(hit.name); } catch { /* a hint only */ } }
      this.#logger.debug?.('share.file-index.stale', { provider, sourceId, name: hit.name });
      return null;
    }
    return { jobId: hit.name, height: hit.height ?? null, title: hit.title ?? null, duration: hit.duration ?? null };
  }

  /** The fetched file is recorded under the video, so a second share or a restart finds it again. */
  #indexFile(job, { height = null, title = null, duration = null, durable = false } = {}) {
    if (!this.#fileIndex || !job?.sourceId || !job.provider) return;
    try { this.#fileIndex.record({ provider: job.provider, sourceId: job.sourceId, name: job.id, height, title, duration, durable: durable === true }); } catch (error) {
      this.#logger.warn?.('share.file-index.record-failed', { jobId: job.id, error: String(error.message).slice(0, 120) });
    }
  }

  /**
   * A job this share can attach to: one still loading, or a finished one the screen is
   * STILL playing (its session says `share:<job>`). A finished job on a screen that has
   * moved on is history: sharing the video again plays it again. When the screen's
   * session cannot be read at once, only a loading job counts.
   */
  #attachable(match) {
    const candidates = this.#jobs.liveVideoOn(match).filter((j) => !j.playlist);
    const loading = candidates.find((j) => j.state === 'downloading');
    if (loading) return loading;
    let shown;
    try { shown = this.#screens.current?.(match.target); } catch { shown = undefined; }
    if (!readable(shown)) shown = undefined;   // not readable synchronously
    return candidates.find((j) => shownIsJob(shown, j, this.#jobContentId(j))) ?? null;
  }

  /**
   * A shared playlist: read once (flat, first 50), kept as a record whose items have NO job yet. Each item's job is
   * created just in time (`playlistItem`): the playing item and the next one only. The screen's queue is
   * `share:<pl>` (its items are `share:<pl>:<index>`, resolved lazily); the newest share to a screen replaces it.
   * A playlist that cannot be read falls back to the video when the link has one, else fails plainly.
   */
  async #acceptPlaylist({ url, found, target, username, inputId, origin }) {
    const list = await this.#readPlaylist(found);
    if (!list) {
      if (found.sourceId) return this.#acceptOne({ url, found: { ...found, playlistId: undefined }, target, username, inputId, origin, load: true });
      return { kind: 'playlist', provider: found.provider, target, failure: 'playlist-unavailable' };
    }
    let items = list.items.slice(0, SHARE_PLAYLIST_MAX_ITEMS);
    if (found.sourceId) {
      const at = items.findIndex((i) => i.sourceId === found.sourceId);
      // From this video on; one that is past the first 50 starts a list of its own, followed by what follows nothing.
      items = at >= 0 ? items.slice(at) : [{ sourceId: found.sourceId, url, title: null, durationSec: null, thumbnail: null }];
    }
    const id = `pl-${[...globalThis.crypto.getRandomValues(new Uint8Array(4))].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
    const record = {
      id, listId: found.playlistId, fromSourceId: found.sourceId ?? null, source: found.source, provider: found.provider, target, username, inputId, origin,
      title: list.title, channel: list.channel, thumbnail: list.thumbnail, total: list.count, capped: list.count > SHARE_PLAYLIST_MAX_ITEMS,
      items: items.map((i) => ({ ...i, jobId: null })), createdAt: this.#clock(), supersededBy: null,
    };
    this.#supersedePlaylists(record);
    this.#playlists.set(id, record);
    while (this.#playlists.size > 20) this.#playlists.delete(this.#playlists.keys().next().value);
    if (target !== PHONE_TARGET) this.#supersedeOlder({ id: null, target });   // single shares loading there give way too
    this.#fillWindow(record, 0);
    if (target !== PHONE_TARGET) void this.#loadPlaylist(record);
    this.#logger.info?.('share.playlist.accepted', { playlist: id, count: record.items.length, target });
    const canonical = this.#recordContentId(record);
    return {
      // `contentId` stays the legacy queue (the phone plays it natively, with its just-in-time jobs);
      // `canonicalContentId` is the playlist's own id, what a screen is loaded with.
      kind: 'playlist', provider: found.provider, target, playlistId: id, contentId: `share:${id}`,
      ...(canonical ? { canonicalContentId: canonical } : {}),
      count: record.items.length, total: record.total, capped: record.capped,
    };
  }

  /**
   * The screen load of a playlist's queue, as a single share's: the answer is checked, a screen on an older
   * bundle that rejects the share origin gets the routine one, and a failure ends the playlist's jobs and tells the
   * sharer ONCE (not once per prefetched item).
   */
  /** The playlist's own content id: the list from the shared video on (the record's items exactly), or null. */
  #recordContentId(record) {
    return this.#canonicalListOf(record.source, record.listId, record.fromSourceId);
  }

  async #loadPlaylist(record) {
    const { id, target } = record;
    // clearRest: an awake screen receives this as a play-now command, and only clearRest makes its Player read the
    // whole list from /queue (without it, it asks /play for one item). A cold screen's URL matches `queue` first.
    // The playlist's own id when its source names one: its items are the videos' own ids, and the share rides
    // as metadata (`share.playlist`: the screen asks each item's job just in time with it).
    const canonical = this.#recordContentId(record);
    const asked = { queue: canonical || `share:${id}`, clearRest: true };
    const share = canonical ? { share: { playlist: id } } : {};
    const gone = () => record.supersededBy !== null;
    try {
      let result = await this.#screens.load(target, asked, { origin: this.#originOf({ username: record.username }), ...share });
      if (result && result.ok === false && /origin\.kind/.test(String(result.steps?.load?.wsError ?? ''))) {
        if (gone()) return;
        result = await this.#screens.load(target, asked, { origin: this.#routineOriginOf({ username: record.username }), ...share });
      }
      if (gone()) return;
      if (result && result.ok === false) { this.#playlistFailed(record, result.error || 'the screen did not start'); return; }
      this.#logger.info?.('share.playlist.screen-loaded', { playlist: id, target });
    } catch (error) {
      if (!gone()) this.#playlistFailed(record, error.message);
    }
  }

  /** A playlist whose screen would not start: its jobs end `screen-unreachable`-style and the sharer hears once. */
  #playlistFailed(record, error) {
    record.supersededBy = record.supersededBy ?? 'failed';
    this.#logger.warn?.('share.playlist.failed', { playlist: record.id, target: record.target, error: String(error).slice(0, 120) });
    for (const item of record.items) {
      if (!item.jobId) continue;
      this.#jobs.fail(item.jobId, error, { code: 'screen-unreachable', stage: 'screen' });
      Promise.resolve(this.#sourceOf.get(item.jobId)?.cancel?.(item.jobId)).catch(() => {});
      this.#queued.delete(item.jobId);
    }
    this.#notifyPlaylistOnce(record, 'The screen did not start, so the shared playlist was not played.');
  }

  #notifyPlaylistOnce(record, body) {
    if (record.notified || !record.username) return;
    record.notified = true;
    Promise.resolve(this.#notify(record.username, { title: 'Share did not play', body })).catch(() => {});
  }

  /** The newest share replaces the whole playlist a screen had: its jobs end `superseded`. */
  #supersedePlaylists(next) {
    for (const old of this.#playlists.values()) {
      // A screen has one playlist; the phone has none of its own to replace (one person's phone only).
      if (old.target !== next.target || old.supersededBy || old.id === next.id) continue;
      if (next.target === PHONE_TARGET && old.username !== next.username) continue;
      old.supersededBy = next.id;
      for (const item of old.items) {
        if (!item.jobId) continue;
        if (this.#jobs.supersede(item.jobId, null)) {
          Promise.resolve(this.#sourceOf.get(item.jobId)?.cancel?.(item.jobId)).catch(() => {});
          this.#queued.delete(item.jobId);
        }
      }
      this.#logger.info?.('share.playlist.superseded', { playlist: old.id, by: next.id });
    }
  }

  /** A single share to a screen replaces the playlist it was playing: the record says so (its queue can create no more jobs). */
  #supersedeScreenPlaylists(job) {
    for (const old of this.#playlists.values()) {
      if (old.target !== job.target || old.supersededBy) continue;
      old.supersededBy = job.id;
      this.#logger.info?.('share.playlist.superseded', { playlist: old.id, by: job.id });
    }
  }

  /**
   * What an untitled video of this provider is called ("YouTube video"), from its source; "Video" for one no source
   * names. The content source asks this rather than knowing any service.
   * @param {string} provider
   * @returns {string}
   */
  providerLabel(provider) {
    return this.#labels.get(provider) || 'Video';
  }

  #unavailableKey(provider, sourceId) { return provider && sourceId ? `${provider}:${sourceId}` : null; }

  /** Whether the service refused this video recently (any share): it is not fetched again. */
  #knownUnavailable(provider, sourceId) {
    const key = this.#unavailableKey(provider, sourceId);
    const at = key ? this.#unavailable.get(key) : undefined;
    if (at === undefined) return false;
    if (this.#clock() - at < SHARE_UNAVAILABLE_TTL_MS) return true;
    this.#unavailable.delete(key);
    return false;
  }

  #rememberUnavailable(job) {
    const key = this.#unavailableKey(job.provider, job.sourceId);
    if (!key) return;
    this.#unavailable.delete(key);
    this.#unavailable.set(key, this.#clock());
    while (this.#unavailable.size > UNAVAILABLE_MAX) this.#unavailable.delete(this.#unavailable.keys().next().value);
    const record = job.playlist ? this.#playlists.get(job.playlist.id) : null;
    for (const item of record?.items ?? []) if (item.sourceId === job.sourceId) item.unavailable = true;
  }

  /**
   * The job for one item, created now if it has none (never loads a screen: the queue plays it).
   *   refused by the service (now or before, any share) -> no job: the item is unavailable (null)
   *   failed for a passing reason (an error, a stall)    -> fetched again ONCE when the item is reached
   *   given up by the window (superseded)                -> a new job when the window comes back to it
   * `ahead`: fetched only because it is ahead of the playing item (it gives way to a fetch a screen waits on).
   */
  #playlistItemJob(record, index, { ahead = false } = {}) {
    const item = record.items[index];
    if (!item || record.supersededBy) return null;
    if (item.unavailable || this.#knownUnavailable(record.provider, item.sourceId)) { item.unavailable = true; return null; }
    const existing = item.jobId ? this.#jobs.get(item.jobId) : null;
    if (existing && existing.state !== 'failed') {
      if (!ahead) this.#ahead.delete(existing.id);
      return existing;
    }
    if (existing?.failure === 'unavailable') { item.unavailable = true; return null; }
    if (existing && existing.failure !== 'superseded') {
      if (ahead || (item.retries ?? 0) >= 1) return existing;   // a passing failure is retried once, and only when reached
      item.retries = (item.retries ?? 0) + 1;
    }
    const out = this.#acceptOne({
      // The item's own link, as its source named it: the use case never builds a service's URL.
      url: item.url ?? null, found: { source: record.source, provider: record.provider, sourceId: item.sourceId },
      target: record.target, username: record.username, inputId: null, origin: record.origin, load: false,
      playlist: { id: record.id, index, count: record.items.length, title: record.title },
    });
    item.jobId = out.jobId;
    if (ahead) this.#ahead.add(out.jobId);
    return this.#jobs.get(out.jobId);
  }

  /**
   * The playing item i and the next `prefetchAhead` have jobs (created in queue order, so they fetch in that order
   * under the global cap); every other item's fetch is given up: behind i, or past the window after a jump.
   * @returns {object|null} item i's job, null when it is unavailable
   */
  #fillWindow(record, i) {
    const last = Math.min(record.items.length - 1, i + this.#prefetchAhead);
    const job = this.#playlistItemJob(record, i);
    for (let k = i + 1; k <= last; k += 1) this.#playlistItemJob(record, k, { ahead: true });
    for (let k = 0; k < record.items.length; k += 1) {
      if (k >= i && k <= last) continue;
      const other = record.items[k].jobId;
      if (other && this.#jobs.supersede(other, job?.id ?? null)) {
        Promise.resolve(this.#sourceOf.get(other)?.cancel?.(other)).catch(() => {});
        this.#queued.delete(other);
        this.#ahead.delete(other);
      }
    }
    return job;
  }

  /** The canonical ids of a record's items known to be unavailable (the screen skips them without asking). */
  #unavailableIds(record) {
    return record.items.filter((item) => item.unavailable).map((item) => this.#canonicalOf(record.source, item.sourceId)).filter(Boolean);
  }

  /**
   * The item the queue reaches (playing or skipped to): its job exists now, the next `prefetchAhead` items' are
   * started, and the fetches of items outside that window are given up. An item the service refused has no job:
   * `{ jobId: null, unavailable: true }` (the screen skips it). `unavailableIds` names every item of the record
   * known to be refused, so the screen skips those too without asking.
   * @returns {{ jobId: string|null, index: number, count: number, item: object, unavailable?: true, unavailableIds: string[] }|null}
   *   null for an unknown or replaced playlist
   */
  /**
   * `contentId`, when the screen sends it, is the item's own id (the video it shows): the item is found by it, the
   * index being only a hint (the nearest occurrence wins for a video listed twice). A video the record does not hold
   * is no item. Without it (a legacy `share:pl-<id>:<i>` id) the index is the item.
   */
  playlistItem(playlistId, index, { contentId = null } = {}) {
    const record = this.#playlists.get(playlistId);
    let i = Number(index);
    if (!record || record.supersededBy || !Number.isInteger(i) || i < 0) return null;
    if (typeof contentId === 'string' && contentId) {
      const at = record.items.map((item, k) => (this.#canonicalOf(record.source, item.sourceId) === contentId ? k : -1)).filter((k) => k >= 0);
      if (!at.length) return null;
      if (!at.includes(i)) i = at.reduce((best, k) => (Math.abs(k - i) < Math.abs(best - i) ? k : best), at[0]);
    }
    if (i >= record.items.length) return null;
    const job = this.#fillWindow(record, i);
    const unavailableIds = this.#unavailableIds(record);
    if (!job) {
      this.#logger.info?.('share.playlist.item-skipped', { playlist: record.id, index: i, reason: 'unavailable' });
      return { jobId: null, index: i, count: record.items.length, item: record.items[i], unavailable: true, unavailableIds };
    }
    return { jobId: job.id, index: i, count: record.items.length, item: record.items[i], unavailableIds };
  }

  /** The job an item already has, WITHOUT creating one (the read-only routes use this). */
  playlistItemJobId(playlistId, index) {
    const record = this.#playlists.get(playlistId);
    const item = record?.items?.[Number(index)];
    return item?.jobId ?? null;
  }

  /**
   * An item's still through the image relay (read-only, no job): the playlist's flat read names the thumbnail
   * and only the relay's own host rules fetch it.
   */
  async playlistThumbnail(playlistId, index) {
    const record = this.#playlists.get(playlistId);
    const item = record?.items?.[Number(index)];
    if (!item?.thumbnail || !this.#fetchImage) return null;
    const key = `${playlistId}:${index}`;
    const hit = this.#thumbs.get(key);
    if (hit && this.#clock() - hit.at < (hit.value ? THUMB_TTL_MS : THUMB_NEGATIVE_TTL_MS)) return hit.value;
    let value = null;
    try { value = (await this.#fetchImage(item.thumbnail)) || null; } catch { value = null; }
    this.#thumbs.set(key, { at: this.#clock(), value });
    while (this.#thumbs.size > 60) this.#thumbs.delete(this.#thumbs.keys().next().value);
    return value;
  }

  /** What a remote or the phone reads of a shared playlist: every item (title, still, length), and which have jobs. */
  playlistStatus(playlistId) {
    const record = this.#playlists.get(playlistId);
    if (!record) return null;
    const canonical = this.#recordContentId(record);
    return {
      id: record.id, kind: 'playlist', provider: record.provider, title: record.title, channel: record.channel, thumbnail: record.thumbnail,
      target: record.target, count: record.items.length, total: record.total, capped: record.capped, supersededBy: record.supersededBy,
      canonicalContentId: canonical,
      items: record.items.map((item, index) => ({
        index, contentId: `share:${record.id}:${index}`, canonicalContentId: this.#canonicalOf(record.source, item.sourceId), title: item.title,
        // Through the backend's image relay, never the raw ytimg URL (the phone takes only backend-origin art).
        thumbnail: item.thumbnail ? `/api/v1/share/playlists/${record.id}/items/${index}/thumbnail` : null, durationSec: item.durationSec,
        jobId: item.jobId, state: item.unavailable ? 'failed' : (item.jobId ? (this.#jobs.get(item.jobId)?.state ?? null) : null),
        failure: item.unavailable ? 'unavailable' : (item.jobId ? (this.#jobs.get(item.jobId)?.failure ?? null) : null),
      })),
    };
  }

  /**
   * Newest wins on a screen: a job still loading there for ANOTHER video ends as
   * `superseded` (its fetch cancelled, or dropped from the queue before it ever
   * starts). A job already playing is left: the share takes over the screen and the
   * screen's own note and put-back cover what was playing.
   */
  #supersedeOlder(newJob) {
    for (const older of [...this.#jobs.downloadingOn(newJob.target), ...this.#jobs.backgroundFetchingOn(newJob.target)]) {
      if (older.id === newJob.id) continue;
      if (!this.#jobs.supersede(older.id, newJob.id)) continue;
      this.#queued.delete(older.id);
      Promise.resolve(this.#sourceOf.get(older.id)?.cancel?.(older.id)).catch(() => {});
      this.#logger.info?.('share.video.superseded', { jobId: older.id, by: newJob.id, target: newJob.target });
    }
  }

  /** How many of the running fetches belong to quickstart jobs (their screens already play the stream). */
  #quickRunning() {
    let n = 0;
    for (const id of this.#fetching) if (this.#quickFetching.has(id)) n += 1;
    return n;
  }

  /**
   * Room for a fetch: `maxConcurrentFetches` in all, but a quickstart fetch does not hold a SHORT
   * share back: while one runs, a short share may take one more slot than the cap (its screen
   * waits on the download; the long one's screen is already playing).
   */
  #hasRoom(quick) {
    return this.#fetchActive < this.#maxFetches + (quick ? 0 : Math.min(1, this.#quickRunning()));
  }

  /** A fetch starts now when there is room; otherwise it waits its turn. */
  #enqueueFetch(job, source) {
    if (this.#hasRoom(false)) { this.#startFetch(job, source); return; }
    this.#queued.set(job.id, this.#clock());
    this.#fetchQueue.push({ job, source });
    this.#logger.info?.('share.video.queued', { jobId: job.id, waiting: this.#fetchQueue.length });
  }

  #startFetch(job, source) {
    this.#fetchActive += 1;
    this.#queued.delete(job.id);
    this.#fetching.add(job.id);
    this.#jobs.progressClock?.(job.id);
    void this.#fetch(job, source).finally(() => {
      this.#fetching.delete(job.id);
      this.#quickFetching.delete(job.id);
      this.#fetchActive -= 1;
      this.#pump();
    });
  }

  /** Waiting fetches start in this order: shares whose screen waits on the file first, quickstart background fetches last. */
  #pump() {
    for (;;) {
      this.#fetchQueue = this.#fetchQueue.filter(({ job }) => {
        const current = this.#jobs.get(job.id);
        const alive = current && (current.state === 'downloading' || (current.state === 'streaming' && current.quickstart));
        if (!alive) this.#queued.delete(job.id);   // superseded or failed while waiting
        return alive;
      });
      const isQuick = (e) => this.#jobs.get(e.job.id)?.quickstart === true;
      const isAhead = (e) => this.#ahead.has(e.job.id);
      const next = this.#fetchQueue.find((e) => !isQuick(e) && !isAhead(e) && this.#hasRoom(false))
        ?? this.#fetchQueue.find((e) => !isQuick(e) && this.#hasRoom(false))
        ?? this.#fetchQueue.find((e) => isQuick(e) && this.#hasRoom(true));
      if (!next) return;
      this.#fetchQueue = this.#fetchQueue.filter((e) => e !== next);
      this.#queued.delete(next.job.id);
      this.#startFetch(next.job, next.source);
    }
  }

  /** `#sourceOf` follows the jobs: an entry whose job was evicted goes too. */
  #pruneSources() {
    for (const id of this.#sourceOf.keys()) {
      if (!this.#jobs.get(id)) { this.#sourceOf.delete(id); this.#thumbs.delete(id); }
    }
  }

  /**
   * Start one share. Returns at once; the fetch and the screen run on.
   * A target of `phone` wakes no screen: only the fetch runs, and the phone
   * plays the file or the stream itself.
   * `origin`, when given, is who asked for the load (a link played from the household
   * site names its own device); without it the load is a share from a phone.
   * @returns {{ kind: 'video', provider: string, jobId: string, target: string }}
   */
  accept({ url, target, username = null, inputId = null, origin = null, features = [] }) {
    let found = this.#recognize(url);
    if (!found) throw new Error('not a video link any source recognises');
    // A phone build that does not advertise playlist support takes a video in a playlist as the video.
    if (found.playlistId && target === PHONE_TARGET && !features.includes('playlist')) {
      if (!found.sourceId) return { kind: 'playlist', provider: found.provider, target, failure: 'playlist-unsupported' };
      found = { ...found, playlistId: undefined };
    }
    // A link to a playlist (or a video inside a real one) plays the whole list, from that video on.
    if (found.playlistId && typeof found.source.playlist === 'function') {
      return this.#acceptPlaylist({ url, found, target, username, inputId, origin });
    }
    return this.#acceptOne({ url, found, target, username, inputId, origin, load: true });
  }

  #acceptOne({ url, found, target, username, inputId, origin, load, playlist = null }) {
    // The same video already loading or playing on that screen: no second fetch, no restart.
    if (target !== PHONE_TARGET && !playlist) {
      const running = this.#attachable({ target, provider: found.provider, sourceId: found.sourceId });
      if (running) {
        this.#logger.info?.('share.video.attached', { jobId: running.id, target });
        const id = this.#canonicalOf(found.source, found.sourceId);
        return { kind: 'video', provider: found.provider, jobId: running.id, target, ...(id ? { canonicalContentId: id } : {}), attached: true };
      }
    }
    const job = this.#jobs.create({ provider: found.provider, sourceId: found.sourceId, target, username, sourceUrl: url, inputId, origin });
    if (playlist) this.#jobs.inPlaylist(job.id, playlist);
    this.#pruneSources();
    this.#sourceOf.set(job.id, found.source);
    this.#logger.info?.('share.video.accepted', { jobId: job.id, provider: found.provider, sourceId: found.sourceId, target });
    // A playlist item never replaces its own playlist's other item: the playlist as a whole replaces others.
    if (target !== PHONE_TARGET && !playlist) { this.#supersedeOlder(job); this.#supersedeScreenPlaylists(job); }
    if (this.#fileIndex) void this.#reuseOrFetch(job, found.source);
    else this.#enqueueFetch(job, found.source);
    void this.#describe(job, found.source);
    if (load && target !== PHONE_TARGET) void this.#load(job, found.source);
    this.#watch(job.id);
    const id = this.#canonicalOf(found.source, found.sourceId);
    return { kind: 'video', provider: found.provider, jobId: job.id, target, ...(id ? { canonicalContentId: id } : {}) };
  }

  /**
   * The same video already fetched (by an earlier share, before a restart too): the job is ready at once with that
   * file, and nothing is fetched. Otherwise the fetch starts as usual.
   */
  async #reuseOrFetch(job, source) {
    let file = null;
    try { file = await this.localFile(job.provider, job.sourceId); } catch { file = null; }
    // Still wanting its file: loading, or a quickstart that went to the stream while the index was asked.
    const wantsFile = (j) => Boolean(j) && (j.state === 'downloading' || (j.state === 'streaming' && j.quickstart && !j.fileReady));
    if (!wantsFile(this.#jobs.get(job.id))) return;   // superseded or failed while the index was asked
    const media = file && file.jobId !== job.id ? await this.media(file.jobId) : null;
    if (media && this.#jobs.get(job.id)?.state === 'downloading') {
      this.#jobs.ready(job.id, { media, title: file.title, duration: file.duration });
      this.#logger.info?.('share.video.reused', { jobId: job.id, file: file.jobId, provider: job.provider, sourceId: job.sourceId });
      return;
    }
    if (!wantsFile(this.#jobs.get(job.id))) return;
    this.#enqueueFetch(job, source);
  }

  /**
   * Try a share again, for the same or another target.
   *
   * A job still in play (downloading, ready or streaming) is REUSED, never
   * fetched twice: the same job id moves to the new target (the old screen is
   * stopped, the new one told to play it; `phone` wakes nothing). A failed job
   * is superseded by a new job from the stored source URL (a fresh fetch).
   *
   * @returns {Promise<{ ok: true, summary: object }|{ ok: false, reason: 'gone'|'stale'|'no_target'|'too_many'|'busy'|'unplayable' }|null>}
   *   null when this handler does not know the job
   */
  async retry(jobId, { target = null } = {}) {
    const job = await this.#job(jobId);
    if (!job) return null;
    if (this.#clock() - job.createdAt > SHARE_RETRY_MAX_AGE_MS) return { ok: false, reason: 'stale' };
    const origin = job.inputId ? { username: job.username, inputId: job.inputId } : null;

    // A failed job already retried: the same new job again, nothing more is started.
    if (job.state === 'failed' && job.retriedAs) {
      const again = this.#jobs.get(job.retriedAs);
      if (again) {
        return { ok: true, origin, summary: { kind: 'video', provider: again.provider, jobId: again.id, target: again.target, reused: false, previousJobId: job.id } };
      }
    }
    if (job.retries >= this.#maxRetries) return { ok: false, reason: 'too_many' };
    const next = target || job.target || null;
    if (!next) return { ok: false, reason: 'no_target' };
    const source = this.#sourceOf.get(job.id);

    // The screen failed but the fetch is still running or finished: pick it up on the new target.
    let current = job;
    let forceLoad = false;
    if (job.state === 'failed' && job.failure === 'screen-unreachable' && (this.#fetching.has(job.id) || job.held)) {
      current = this.#jobs.revive(job.id) ?? job;
      forceLoad = current.state !== 'failed';
      if (forceLoad) this.#watch(job.id);
    }

    if (current.state === 'failed') {
      if (!job.sourceUrl) return { ok: false, reason: 'gone' };
      if (job.username && this.#jobs.liveFor(job.username) >= this.#maxLive) return { ok: false, reason: 'busy' };
      this.#jobs.noteRetry(job.id);
      Promise.resolve(source?.cancel?.(job.id)).catch(() => {});
      // The one video, with a job of its own: a stored link that carried `list=PL…` must not become a playlist here.
      const again = this.#recognize(job.sourceUrl);
      const summary = again
        ? this.#acceptOne({ url: job.sourceUrl, found: { ...again, playlistId: undefined }, target: next, username: job.username, inputId: job.inputId, origin: job.origin ?? null, load: true })
        : this.accept({ url: job.sourceUrl, target: next, username: job.username, inputId: job.inputId, origin: job.origin ?? null });
      this.#jobs.retriedAs(job.id, summary.jobId);
      this.#logger.info?.('share.video.retried', { jobId: job.id, newJobId: summary.jobId, target: next, reused: false });
      return { ok: true, origin, summary: { ...summary, reused: false, previousJobId: job.id } };
    }

    // A stream may be only an embed (a web page): the phone cannot play it, so a job already
    // streaming does not move to the phone unless its stream passes the same check.
    if (next === PHONE_TARGET && job.state === 'streaming' && !job.fileReady && job.target !== PHONE_TARGET && !(await this.#playableOnPhone(job.streamContentId))) {
      this.#logger.info?.('share.video.retry-unplayable', { jobId: job.id });
      return { ok: false, reason: 'unplayable' };
    }
    this.#jobs.noteRetry(job.id);
    const moved = next !== job.target;
    this.#jobs.retarget(job.id, next);
    if (moved && job.target && job.target !== PHONE_TARGET && !forceLoad) this.#stopScreen(job.id, job.target);
    // Same target while the fetch runs: the screen is already waiting on it. A
    // finished job, or a new target, is told to play it (a replay).
    if (next !== PHONE_TARGET && (moved || forceLoad || current.state !== 'downloading')) void this.#load(this.#jobs.get(job.id), source);
    this.#logger.info?.('share.video.retried', { jobId: job.id, newJobId: job.id, target: next, reused: true, moved });
    return { ok: true, origin, summary: { kind: 'video', provider: job.provider, jobId: job.id, target: next, reused: true, previousJobId: job.id } };
  }

  /**
   * Stop a screen, but only one that is showing THIS share: stopping a screen stops
   * whatever it is playing, and a screen may have moved on (or been moved on) since.
   * `force` is for a screen just told to play this share that turned out to be no
   * longer wanted (its session may not report it yet).
   */
  /**
   * Who started this load, for the screen's own note: a share from a phone, never an
   * "Automation" (what a load nobody names becomes). The sharer's name, when known.
   */
  #originOf(job) {
    if (job.origin) return job.origin;
    const name = this.#sharerName(job);
    return { kind: 'share', device: 'phone', ...(name ? { name } : {}) };
  }

  /** The same origin as a routine named for the phone: what a screen on an older bundle accepts. */
  #routineOriginOf(job) {
    const name = this.#sharerName(job);
    return { kind: 'routine', name: name ? `${name}'s phone` : 'A phone' };
  }

  /** The sharer's display name from the household profile (never an id), or null. */
  #sharerName(job) {
    let name = null;
    try { name = job.username ? this.#displayName(job.username) : null; } catch { name = null; }
    return typeof name === 'string' && name.trim() ? name.trim().slice(0, 80) : null;
  }

  #stopScreen(jobId, target, { force = false } = {}) {
    const stop = () => Promise.resolve(this.#screens.stop?.(target)).catch((e) => {
      this.#logger.warn?.('share.video.stop-failed', { jobId, error: e.message });
    });
    if (force) return stop();
    return Promise.resolve(this.#screens.current?.(target)).then((shown) => {
      const job = this.#jobs.get(jobId) ?? { id: jobId };
      if (shownIsJob(shown, job, this.#jobContentId(job))) return stop();
      this.#logger.debug?.('share.video.stop-skipped', { jobId, target, showing: describeShown(shown) });
      return null;
    }).catch((e) => {
      this.#logger.warn?.('share.video.stop-failed', { jobId, error: e.message });
    });
  }

  /**
   * What a link is, for the share sheet, without starting anything.
   * @returns {Promise<{ kind: 'video', provider: string, title, channel, thumbnail, durationSec }|null>} null when no source takes the link
   */
  async preview(url, { features = [] } = {}) {
    const found = this.#recognize(url);
    if (!found) return null;
    // A client that does not advertise playlist support is shown what it understands: a bare playlist link is
    // not described (an old phone shows no preview for it), a video in a playlist is the video.
    // The bare `{ kind: 'video' }` is what the router answered for it when this returned null and
    // the handler's kind was 'video'; the household site's link search still offers it as a video
    // (a screen plays the whole list), so the wire value stays 'video' whatever the handler's kind.
    const playlists = features.includes('playlist');
    if (found.playlistId && !found.sourceId && !playlists) return { kind: 'video' };
    const wantsList = Boolean(found.playlistId) && typeof found.source.playlist === 'function';
    // The playlist and the video are two reads: asked together.
    const [list, p] = await Promise.all([
      wantsList ? this.#readPlaylist(found) : null,
      found.sourceId ? this.#safePreview(found.source, found.sourceId) : null,
    ]);
    // A playlist link on its own, readable: the playlist is what is shared.
    if (found.playlistId && !found.sourceId) {
      if (!list) return { kind: 'playlist', provider: found.provider, title: null, channel: null, thumbnail: null, count: null, failure: 'playlist-unavailable', message: "That playlist isn't available" };
      return {
        kind: 'playlist', provider: found.provider, title: list.title, channel: list.channel, thumbnail: list.thumbnail,
        count: list.count, capped: list.count > SHARE_PLAYLIST_MAX_ITEMS,
        ...(list.count > SHARE_PLAYLIST_MAX_ITEMS ? { note: `Playing the first ${SHARE_PLAYLIST_MAX_ITEMS}` } : {}),
      };
    }
    return {
      kind: 'video', provider: found.provider,
      title: p?.title ?? null, channel: p?.channel ?? null,
      // Deterministic from the id, so a still exists even when every lookup failed.
      thumbnail: p?.thumbnail ?? this.#stillOf(found.source, found.sourceId), durationSec: p?.durationSec ?? null,
      // A video inside a real playlist plays the whole list from here (the default); the phone sends the
      // video alone, without `list=`, for "Just this video".
      ...(playlists && found.playlistId && list ? { playlist: { id: found.playlistId, title: list.title, count: list.count, capped: list.count > SHARE_PLAYLIST_MAX_ITEMS } } : {}),
    };
  }

  /** A playlist read, kept 60 s by list id (the accept right after a preview reuses it) and at most 2 at once. */
  async #readPlaylist(found) {
    const key = found.playlistId;
    const hit = this.#readCache.get(key);
    if (hit && this.#clock() - hit.at < PLAYLIST_READ_TTL_MS) return hit.value;
    if (this.#readsRunning >= PLAYLIST_MAX_READS) {
      this.#logger.warn?.('share.playlist.read-busy', {});
      return null;
    }
    this.#readsRunning += 1;
    try {
      const value = (await found.source.playlist(key, { limit: SHARE_PLAYLIST_MAX_ITEMS })) || null;
      if (value) {
        this.#readCache.set(key, { at: this.#clock(), value });
        while (this.#readCache.size > 20) this.#readCache.delete(this.#readCache.keys().next().value);
      }
      return value;
    } catch (error) {
      this.#logger.warn?.('share.playlist.read-failed', { error: String(error.message).slice(0, 80) });
      return null;
    } finally {
      this.#readsRunning -= 1;
    }
  }

  #stillOf(source, sourceId) {
    try { return source.fallbackThumbnail?.(sourceId) ?? null; } catch { return null; }
  }

  async #safePreview(source, sourceId) {
    try { return (await source.preview?.(sourceId)) || null; } catch (error) {
      this.#logger.warn?.('share.video.preview-failed', { sourceId, error: error.message });
      return null;
    }
  }

  /** The job's title, thumbnail and length from the source, in parallel with the fetch. Never blocks or fails it. */
  async #describe(job, source) {
    const p = await this.#safePreview(source, job.sourceId);
    const still = this.#stillOf(source, job.sourceId);
    if (p || still) {
      this.#jobs.preview(job.id, { ...(p || {}), thumbnail: p?.thumbnail ?? still });
      this.#logger.debug?.('share.video.previewed', { jobId: job.id, hasThumbnail: !!(p?.thumbnail || still) });
    }
    // Even with no answer at all: a video of unknown length streams first (#maybeQuickstart).
    await this.#maybeQuickstart(job.id, source, p?.durationSec ?? null);
    // The length may land after the first answer (the source gives the title first): ask again twice.
    if (!(p?.durationSec > 0)) this.#reaskLength(job.id, source, 1500, 5000);
  }

  /** Ask the source again after each delay, until the job has a length (or is no longer loading). */
  #reaskLength(jobId, source, ...delays) {
    const [delay, ...rest] = delays;
    if (delay === undefined) return;
    this.#schedule(async () => {
      const job = this.#jobs.get(jobId);
      // A job that went on streaming (unknown length) still wants its title and length for the screen and the phone.
      if (!job || !['downloading', 'streaming'].includes(job.state)) return;
      const p = await this.#safePreview(source, job.sourceId);
      if (p) this.#jobs.preview(jobId, p);
      if (p?.durationSec > 0) { await this.#maybeQuickstart(jobId, source, p.durationSec); return; }
      this.#reaskLength(jobId, source, ...rest);
    }, delay);
  }

  /**
   * A video starts from the stream NOW, so the screen plays within seconds, while the fetch goes on
   * in the background, unless it is KNOWN to be short (its source's own length under
   * `quickstartMinSec`): only then is download-first quicker than a stream and a swap. A video of
   * unknown length streams first: a metadata lookup that times out (it did, 2026-11-28, for a
   * 40-minute video) must not leave the screen waiting for the whole download. The phone only takes
   * a stream it can play.
   */
  async #maybeQuickstart(jobId, source, durationSec) {
    const known = Number.isFinite(durationSec) && durationSec > 0;
    if (known && durationSec < this.#quickstartMinSec) return;
    const job = this.#jobs.get(jobId);
    if (!job || job.state !== 'downloading') return;
    const contentId = source?.streamContentId?.(job.sourceId) || null;
    if (!contentId) return;
    // The stream must be one a player plays (video / HLS), never an embed page, whatever the target:
    // the embed stays the failover's last resort (#notFetchable) and nothing more.
    if (!(await this.#playableOnPhone(contentId))) return;
    if (this.#jobs.get(jobId)?.state !== 'downloading') return;   // it moved while the check ran
    if (!this.#jobs.quickstart(jobId, contentId)) return;
    this.#quickFetching.add(jobId);
    this.#logger.info?.('share.video.quickstart', { jobId, durationSec: known ? Math.round(durationSec) : null, lengthKnown: known });
  }

  /** The job, adopted again from a source after a restart when one still holds its video. */
  async #job(jobId) {
    const job = this.#jobs.get(jobId);
    if (job) return job;
    for (const source of this.#sources) {
      let held = null;
      try { held = await source.stored?.(jobId); } catch (error) {
        this.#logger.warn?.('share.video.adopt-failed', { jobId, error: error.message });
      }
      if (held?.media) {
        this.#sourceOf.set(jobId, source);
        this.#logger.info?.('share.video.adopted', { jobId, provider: held.provider });
        return this.#jobs.adopt(jobId, held);
      }
    }
    return null;
  }

  /** What the screen's intro polls. null for an unknown or expired job. */
  async status(jobId) {
    const job = await this.#job(jobId);
    if (!job) return null;
    return {
      id: job.id,
      kind: 'video',
      // The video's own content id (what a screen plays for this share), null for a job adopted after a restart.
      canonicalContentId: this.#jobContentId(job),
      state: job.state,
      progress: job.progress,
      title: job.title,
      channel: job.channel ?? null,
      thumbnail: job.thumbnail ?? null,
      durationSec: job.duration ?? null,
      failed: job.state === 'failed' ? FAILURE_TEXT[FAILURES.includes(job.failure) ? job.failure : 'other'] : null,
      failure: job.state === 'failed' ? (FAILURES.includes(job.failure) ? job.failure : 'other') : null,
      target: job.target ?? null,
      supersededBy: job.supersededBy ?? null,
      quickstart: job.quickstart === true,
      playlist: job.playlist ?? null,
      fileReady: job.fileReady === true,
      backgroundFetch: job.quickstart ? (job.backgroundFetch ?? null) : null,
      fileHeight: job.fileHeight ?? null,
      streamHeight: job.streamHeight ?? null,
      sharedBy: this.#sharerName(job),
      queued: this.#queued.has(job.id),
      stage: job.state === 'failed' ? (job.failedStage || 'fetch') : (job.state === 'downloading' ? 'fetch' : 'play'),
      provenance: this.#presentation(job.provider),
    };
  }

  /** What the `share:` content source plays. null for an unknown or failed job. */
  async item(jobId) {
    const job = await this.#job(jobId);
    if (!job || job.state === 'failed') return null;
    return {
      id: job.id, state: job.state, title: job.title, duration: job.duration, thumbnail: job.thumbnail ?? null, channel: job.channel ?? null,
      provider: job.provider, streamContentId: job.streamContentId, target: job.target ?? null,
      quickstart: job.quickstart === true, fileReady: job.fileReady === true, playlist: job.playlist ?? null,
    };
  }

  /**
   * The job's own thumbnail, fetched server-side (https, public host, size cap: the
   * relay's rules) and kept briefly. Only the URL the job stored is ever fetched.
   * @returns {Promise<{ contentType: string, body: Buffer }|null>}
   */
  async thumbnail(jobId) {
    const job = await this.#job(jobId);
    if (!job?.thumbnail || !this.#fetchImage) return null;
    const hit = this.#thumbs.get(job.id);
    if (hit && this.#clock() - hit.at < (hit.value ? THUMB_TTL_MS : THUMB_NEGATIVE_TTL_MS)) return hit.value;
    if (this.#thumbFlight.has(job.id)) return this.#thumbFlight.get(job.id);
    const flight = (async () => {
      let value = null;
      const tryFetch = async (url) => {
        try { return (await this.#fetchImage(url)) || null; } catch (error) {
          this.#logger.warn?.('share.video.thumbnail-failed', { jobId: job.id, error: String(error.message).slice(0, 100) });
          return null;
        }
      };
      value = await tryFetch(job.thumbnail);
      if (!value) {
        // The stored thumbnail's host is not one the relay takes (a Piped proxy), the still does not
        // exist, or its fetch failed: the source's own stills stand in, 16:9 first.
        let candidates = [];
        try { candidates = this.#sourceOf.get(job.id)?.thumbnailCandidates?.(job.sourceId) ?? []; } catch { candidates = []; }
        if (!candidates.length) {
          try { const one = this.#sourceOf.get(job.id)?.fallbackThumbnail?.(job.sourceId); if (one) candidates = [one]; } catch { /* none */ }
        }
        for (const url of candidates) {
          if (url === job.thumbnail) continue;
          value = await tryFetch(url);
          if (value) break;
        }
      }
      // A failure is remembered briefly too, so a loop on one job costs one fetch a minute.
      this.#thumbs.set(job.id, { at: this.#clock(), value });
      while (this.#thumbs.size > 30) this.#thumbs.delete(this.#thumbs.keys().next().value);
      return value;
    })().finally(() => this.#thumbFlight.delete(job.id));
    this.#thumbFlight.set(job.id, flight);
    return flight;
  }

  /**
   * The fetched video's opaque media resource, or null. READ-ONLY for a job not in memory: the file is asked of the
   * sources that hold it (`stored`) and nothing is added to the job store, since a plain play of a video whose file
   * is on disk (`youtube:<id>` from a menu, through the file index) must never evict a live share's job.
   */
  async media(jobId) {
    const job = this.#jobs.get(jobId);
    if (job) return job.state === 'ready' || job.fileReady ? job.media : null;
    for (const source of this.#sources) {
      let held = null;
      try { held = await source.stored?.(jobId); } catch { held = null; }
      if (held?.media) return held.media;
    }
    return null;
  }

  async #fetch(job, source) {
    const startedAt = this.#clock();
    let lastLogged = 0;
    try {
      const result = await source.fetch(job.sourceId, {
        name: job.id,
        maxHeight: this.#maxHeight,
        onProgress: (f) => {
          this.#jobs.progress(job.id, f);
          if (f - lastLogged >= 0.25) {
            lastLogged = f;
            this.#logger.debug?.('share.video.progress', { jobId: job.id, progress: Number(f.toFixed(2)) });
          }
        },
        onAttempt: ({ fetcher, n }) => this.#logger.info?.('share.video.fetch-attempt', { jobId: job.id, fetcher, n }),
      });
      const now = this.#jobs.get(job.id);
      // The screen failed while this ran: keep the file, a retarget plays at once.
      if (now?.state === 'failed' && now.failure === 'screen-unreachable' && result?.kind === 'downloaded') {
        this.#jobs.hold(job.id, { media: result.media, title: result.title, duration: result.duration });
        this.#logger.info?.('share.video.held', { jobId: job.id });
        return;
      }
      // A quickstart job already plays from the stream: the file is recorded, nothing is interrupted.
      if (now?.state === 'streaming' && now.quickstart) {
        if (result?.kind === 'downloaded') {
          this.#jobs.fileReady(job.id, { media: result.media, title: result.title, duration: result.duration, height: result.height });
          this.#indexFile(now, { height: result.height, title: result.title, duration: result.duration, durable: result.durable });
          this.#logger.info?.('share.video.file-ready', { jobId: job.id, ms: this.#clock() - startedAt });
        } else {
          // A cancel we made already said so; any other end of the fetch is a failure of the FILE only.
          this.#jobs.backgroundEnded(job.id, result?.reason === 'cancelled' ? 'cancelled' : 'failed');
          if (result?.reason !== 'cancelled') this.#logger.warn?.('share.video.background-fetch-failed', { jobId: job.id, reason: result?.reason ?? 'error' });
        }
        return;
      }
      if (now?.state !== 'downloading') return;
      if (result?.kind === 'downloaded') {
        this.#jobs.ready(job.id, { media: result.media, title: result.title, duration: result.duration });
        this.#indexFile(now, { height: result.height, title: result.title, duration: result.duration, durable: result.durable });
        this.#logger.info?.('share.video.ready', { jobId: job.id, ms: this.#clock() - startedAt, duration: result.duration });
        return;
      }
      if (result?.reason === 'cancelled') return;
      void this.#notFetchable(job, source, result?.error || 'fetch failed', result?.reason || 'error');
    } catch (error) {
      if (this.#jobs.get(job.id)?.state === 'downloading') void this.#notFetchable(job, source, error.message, 'error');
      else { this.#jobs.backgroundEnded(job.id, 'failed'); this.#logger.debug?.('share.video.background-fetch-threw', { jobId: job.id }); }
    }
  }

  /**
   * The last fallback: play the source's stream of the same video, else fail. The
   * phone cannot play every stream (an embed is a web page), so for it the stream
   * must pass `streamPlayable`; a screen takes whatever the source streams.
   */
  async #notFetchable(job, source, error, reason) {
    // A video the service itself refuses (private, removed) would only stream to its error page.
    let contentId = reason === 'unavailable' ? null : (source?.streamContentId?.(job.sourceId) || null);
    if (contentId && this.#streamPlayable) {
      let playable = null;
      if (this.#jobs.get(job.id)?.target === PHONE_TARGET) playable = await this.#playableOnPhone(contentId);
      // The job may have moved while the check ran: only a job that is on the phone NOW needs it.
      if (this.#jobs.get(job.id)?.target === PHONE_TARGET) {
        if (playable === null) playable = await this.#playableOnPhone(contentId);
        if (!playable) {
          this.#logger.info?.('share.video.stream-unplayable-on-phone', { jobId: job.id });
          contentId = null;
        }
      }
    }
    if (contentId) {
      this.#jobs.stream(job.id, contentId, `${reason}: ${String(error).slice(0, 160)}`);
      this.#logger.warn?.('share.video.streaming', { jobId: job.id, reason, error: String(error).slice(0, 200) });
      return;
    }
    this.#failed(job, error, 'fetch', reason === 'unavailable' ? 'unavailable' : 'fetch-failed');
  }

  /** Whether the phone can play this stream (no check wired: assumed it can). A throw counts as no. */
  async #playableOnPhone(contentId) {
    if (!this.#streamPlayable) return true;
    try { return Boolean(await this.#streamPlayable(contentId)); } catch { return false; }
  }

  /**
   * The deadlines a job lives under, checked every `stallMs / 3`:
   *   waiting for a fetch slot  -> fails `fetch-failed` after SHARE_QUEUE_MAX_WAIT_MS
   *   downloading               -> no progress for `stallMs`: cancelled, streamed instead
   *   failed but its fetch runs (the screen failed, the fetch was kept) -> cancelled
   *                               SHARE_HELD_FETCH_MAX_MS after the failure, so it never
   *                               holds one of the fetch slots for good
   */
  #watch(jobId) {
    const every = Math.max(1000, Math.round(this.#stallMs / 3));
    const check = () => {
      const job = this.#jobs.get(jobId);
      if (!job) return;
      if (this.#queued.has(jobId)) {
        // A fetch only ahead of the playing item may wait for its turn as long as it takes.
        if (!this.#ahead.has(jobId) && this.#clock() - this.#queued.get(jobId) >= SHARE_QUEUE_MAX_WAIT_MS) {
          this.#queued.delete(jobId);
          this.#fetchQueue = this.#fetchQueue.filter((e) => e.job.id !== jobId);
          this.#logger.warn?.('share.video.queue-timeout', { jobId, quickstart: job.quickstart === true });
          // A quickstart job already plays from the stream: only its file is given up.
          if (job.state === 'downloading') this.#failed(job, 'waited too long for a fetch slot', 'fetch', 'fetch-failed');
          return;
        }
        this.#schedule(check, every);
        return;
      }
      if (job.state === 'downloading') {
        if (this.#clock() - job.progressAt >= this.#stallMs) {
          const source = this.#sourceOf.get(jobId);
          this.#logger.warn?.('share.video.stalled', { jobId, progress: job.progress, stallMs: this.#stallMs });
          Promise.resolve(source?.cancel?.(jobId)).catch(() => {});
          void this.#notFetchable(job, source, `no progress for ${Math.round(this.#stallMs / 1000)}s`, 'stalled');
          return;
        }
        this.#schedule(check, every);
        return;
      }
      if (job.state === 'streaming' && job.quickstart && !job.fileReady && this.#fetching.has(jobId)) {
        // The background fetch of a quickstart job: bounded like any other, but ending it only gives up
        // the file (the stream keeps playing; the sharer is not alerted).
        const stop = (reason, event) => {
          this.#logger.info?.(event, { jobId });
          this.#jobs.backgroundEnded(jobId, 'cancelled');
          Promise.resolve(this.#sourceOf.get(jobId)?.cancel?.(jobId)).catch(() => {});
          return reason;
        };
        // The screen has moved on: nobody will use the file. Only once it has been SEEN playing the
        // share (while it wakes it still shows what was there before, which is not "moved on").
        let shown = null;
        try { shown = this.#screens.current?.(job.target) ?? null; } catch { shown = null; }
        if (readable(shown) && job.target !== PHONE_TARGET) {
          if (shownIsJob(shown, job, this.#jobContentId(job))) {
            if (!job.seenOnScreen) this.#jobs.seenOnScreen(jobId);
          } else if (job.seenOnScreen) {
            stop('moved-on', 'share.video.background-fetch-abandoned');
            return;
          }
        }
        if (this.#clock() - job.progressAt >= this.#stallMs) {
          stop('stalled', 'share.video.background-fetch-stalled');
          return;
        }
        this.#schedule(check, Math.min(every, 15_000));
        return;
      }
      if (job.state === 'failed' && this.#fetching.has(jobId)) {
        if (this.#clock() - job.updatedAt >= SHARE_HELD_FETCH_MAX_MS) {
          this.#logger.warn?.('share.video.held-fetch-expired', { jobId });
          Promise.resolve(this.#sourceOf.get(jobId)?.cancel?.(jobId)).catch(() => {});
          return;
        }
        this.#schedule(check, every);
      }
    };
    this.#schedule(check, every);
  }

  async #load(job, source) {
    // What this load was for: a retry may move the job on while it is in flight.
    const { target, generation } = job;
    const stale = () => {
      const now = this.#jobs.get(job.id);
      return !now || now.generation !== generation || now.target !== target;
    };
    // A newer share took this screen while the load ran: its own load owns the screen now.
    const superseded = () => this.#jobs.get(job.id)?.failure === 'superseded';
    try {
      // The video's own id, with the share as metadata; the legacy `share:<job>` for a source with no canonical id.
      const canonical = this.#canonicalOf(source ?? this.#sourceOf.get(job.id), job.sourceId);
      const play = { play: canonical || `share:${job.id}` };
      const share = canonical ? { share: { jobId: job.id } } : {};
      let result = await this.#screens.load(target, play, { origin: this.#originOf(job), ...share });
      // A screen still on an older bundle rejects `origin.kind: share`: once more with a
      // routine origin, which it understands and which still reads as a name.
      // Only when the load as a whole failed (a WebSocket rejection followed by a URL load
      // that played is a success), and only for a job that still owns this screen.
      if (result && result.ok === false && /origin\.kind/.test(String(result.steps?.load?.wsError ?? ''))) {
        if (superseded() || stale()) return;
        this.#logger.warn?.('share.video.origin-fallback', { jobId: job.id, target });
        result = await this.#screens.load(target, play, { origin: this.#routineOriginOf(job), ...share });
        if (superseded()) return;   // the newer share's own load owns the screen: no stop
        if (stale()) {
          if (!(result && result.ok === false)) this.#stopScreen(job.id, target, { force: true });
          return;
        }
      }
      if (superseded()) {
        this.#logger.debug?.('share.video.load-superseded', { jobId: job.id, target, by: 'newer-share' });
        return;
      }
      if (stale()) {
        // The job is on another target now: this one's answer changes nothing. A screen
        // that did start is let go (it was only just told to play this share).
        if (!(result && result.ok === false)) this.#stopScreen(job.id, target, { force: true });
        this.#logger.debug?.('share.video.load-superseded', { jobId: job.id, target });
        return;
      }
      if (result && result.ok === false) {
        // The fetch is NOT cancelled: a retarget can then play the same file at once.
        this.#failed(job, result.error || `the screen did not start (${result.failedStep || 'load'})`, 'screen', 'screen-unreachable');
        return;
      }
      this.#logger.info?.('share.video.screen-loaded', { jobId: job.id, target });
    } catch (error) {
      if (stale() || superseded()) return;
      this.#failed(job, error.message, 'screen', 'screen-unreachable');
    }
  }

  #failed(job, error, stage, code = 'other') {
    const before = this.#jobs.get(job.id);
    if (!before || before.state === 'failed') return;
    this.#jobs.fail(job.id, error, { code, stage });
    this.#logger.warn?.('share.video.failed', { jobId: job.id, stage, error: String(error).slice(0, 200) });
    // The scene shows the failure and lets go by itself; stopping the screen is the backstop.
    // The target is read from the job, which a retry may have moved; the phone has no screen to stop.
    const target = before.target;
    // A playlist job is excluded: the guarded stop would end the WHOLE queue for one prefetched item.
    if (stage === 'fetch' && target && target !== PHONE_TARGET && !before.playlist) {
      this.#schedule(() => this.#stopScreen(job.id, target), this.#failureHoldMs);
    }
    if (code === 'unavailable') this.#rememberUnavailable(before);
    const inPlaylist = before.playlist ? this.#playlists.get(before.playlist.id) : null;
    if (inPlaylist && code === 'unavailable') {
      this.#logger.info?.('share.playlist.item-unavailable', { playlist: inPlaylist.id, index: before.playlist.index });
    } else if (inPlaylist) {
      this.#notifyPlaylistOnce(inPlaylist, stage === 'screen' ? 'The screen did not start, so the shared playlist was not played.' : 'A video in the shared playlist could not be fetched or streamed.');
    } else if (job.username) {
      const body = stage === 'screen'
        ? 'The screen did not start, so the shared video was not played.'
        : 'The shared video could not be fetched or streamed, so it was not played.';
      Promise.resolve(this.#notify(job.username, { title: 'Share did not play', body })).catch((e) => {
        this.#logger.warn?.('share.video.notify-failed', { jobId: job.id, error: e.message });
      });
    }
  }
}

export default PlaySharedMedia;
