/**
 * YouTubeSharedVideoSource — the share router's YouTube source
 * (ISharedVideoSource): recognises a YouTube video link in shared text and
 * fetches the video through the fetch chain (the VPN fetch service, then the
 * app's own yt-dlp). When it cannot be fetched, it streams from `youtube:<id>`.
 *
 * What a share PLAYS is the video's own id (`contentIdFor`: `youtube:<videoId>`) or the
 * playlist's (`listContentIdFor`: `youtube:list/<listId>`, from a video on:
 * `youtube:list/<listId>/<videoId>`). The `youtube:` content source resolves them: the
 * fetched file when one is on disk, else the stream; the list as its videos' ids.
 *
 * Only the 11-character video id is kept from a shared link. The fetch URL is
 * rebuilt from that id (`YouTubeVideoId.watchUrl`), so the shared text never
 * reaches yt-dlp.
 *
 *   https://www.youtube.com/watch?v=<id>     (also m., music.; any extra params)
 *   https://youtu.be/<id>
 *   https://www.youtube.com/shorts/<id> | /live/<id> | /embed/<id> | /v/<id>
 *
 * Reference: __docs/reference/core/share.md
 */
import { YouTubeVideoId } from "../../../../../../__capabilities/content-catalog/server/domain/value-objects/YouTubeVideoId.mjs";
import { ISharedVideoSource } from "../../../../../../__app_modules/media/media/server/application/share/ports/ISharedVideoSource.mjs";
import { isPrivateHost } from '#system/utils/privateHost.mjs';
import { youtubeListContentId, isRealPlaylistId } from './YouTubeContentSource.mjs';

/** The provider id the scene's logo and accent are looked up by (provenance config). */
export const YOUTUBE_PROVIDER = 'youtube';

const HOSTS = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtube-nocookie.com', 'www.youtube-nocookie.com']);
const PATH_KINDS = new Set(['shorts', 'live', 'embed', 'v']);

function idOrNull(raw) {
  try { return new YouTubeVideoId(String(raw ?? '')); } catch { return null; }
}

/** @param {string} url @returns {YouTubeVideoId|null} */
export function youtubeVideoIdFrom(url) {
  let parsed;
  try { parsed = new URL(String(url ?? '')); } catch { return null; }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
  const host = parsed.hostname.toLowerCase();
  const parts = parsed.pathname.split('/').filter(Boolean);
  if (host === 'youtu.be') return parts.length >= 1 ? idOrNull(parts[0]) : null;
  if (!HOSTS.has(host)) return null;
  if (parts[0] === 'watch') return idOrNull(parsed.searchParams.get('v'));
  if (PATH_KINDS.has(parts[0]) && parts[1]) return idOrNull(parts[1]);
  return null;
}

/**
 * A playlist worth playing: a person's list (`PL…`) or an album (`OLAK5uy_…`). Mixes and radio
 * (`RD…`), the "uploads" and "auto" lists (`UL…`, `UU…`), liked, watch-later and the rest are
 * generated for the viewer and endless: they are the single video.
 */
export { isRealPlaylistId };

/**
 * What a YouTube link names: the video (or null) and its REAL playlist (or null).
 * `youtube.com/playlist?list=PL…` is a playlist alone; `watch?v=X&list=PL…` is a video in one; a mix is only the video.
 * @returns {{ videoId: string|null, playlistId: string|null }|null}
 */
export function youtubeLinkFrom(url) {
  let parsed;
  try { parsed = new URL(String(url ?? '')); } catch { return null; }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
  const host = parsed.hostname.toLowerCase();
  const list = parsed.searchParams.get('list');
  const playlistId = isRealPlaylistId(list) ? list : null;
  const videoId = youtubeVideoIdFrom(url)?.value ?? null;
  if (HOSTS.has(host) && parsed.pathname.split('/').filter(Boolean)[0] === 'playlist') {
    return playlistId ? { videoId: null, playlistId } : null;
  }
  return videoId ? { videoId, playlistId } : null;
}

/** The whole preview lookup (every rung together) gets this long. */
export const PREVIEW_BUDGET_MS = 3000;
/** A playlist read is reused this long (the share's accept, its screen's queue load and `/play` on the list). */
const PLAYLIST_TTL_MS = 60_000;
/** A found preview is reused this long. */
export const PREVIEW_TTL_MS = 10 * 60_000;
const PREVIEW_CACHE_MAX = 200;
/** A lookup that was skipped (the probe cap was full): nothing was learned, so nothing is cached. */
const BUSY = Symbol('busy');
/** After oEmbed has the title, how long Piped / yt-dlp get to add the length before the answer goes out. */
export const PREVIEW_FILL_GRACE_MS = 600;
/** Less budget than this left after oEmbed: answer with what we have. */
const MIN_FILL_BUDGET_MS = 300;

/** A lookup that found nothing (or ran out of budget) is not repeated for this long. */
export const PREVIEW_NEGATIVE_TTL_MS = 45_000;
/** At most this many yt-dlp metadata processes at once; past it the rung is skipped. */
export const PREVIEW_MAX_PROBES = 2;

const clean = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);
const seconds = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Math.round(Number(v)) : null);

/** The still every YouTube video has, from its id alone (no network call). */
export const ytimgThumbnail = (videoId) => `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
/** 16:9 stills first (maxresdefault does not exist for every video), the 4:3 letterboxed hqdefault last. */
export const ytimgStills = (videoId) => ['maxresdefault', 'sddefault', 'hqdefault'].map((n) => `https://i.ytimg.com/vi/${videoId}/${n}.jpg`);

/**
 * The thumbnail a job stores: a source's own only when it is already YouTube's (ytimg),
 * since the relay serves only those hosts; a Piped proxy URL (its own host, maybe webp)
 * becomes the id's ytimg still instead.
 */
export function storedThumbnail(raw, videoId) {
  const kept = safeThumbnail(raw, videoId);
  try {
    const host = new URL(kept).hostname;
    return host === 'ytimg.com' || host.endsWith('.ytimg.com') || host === 'img.youtube.com' ? kept : ytimgThumbnail(videoId);
  } catch { return ytimgThumbnail(videoId); }
}

/** A host the phone cannot reach from outside the house (kept here for this adapter's own callers). */
export { isPrivateHost };

/**
 * Keep a source's thumbnail only when the phone can load it: https, and not on an
 * internal host (a self-hosted Piped answers with its own proxy URL). Anything else
 * becomes the id's ytimg still.
 */
export function safeThumbnail(raw, videoId) {
  const candidate = clean(raw);
  if (candidate) {
    try {
      const url = new URL(candidate);
      if (url.protocol === 'https:' && !isPrivateHost(url.hostname)) return url.toString();
    } catch { /* fall through to the derived still */ }
  }
  return ytimgThumbnail(videoId);
}

export class YouTubeSharedVideoSource extends ISharedVideoSource {
  /** An untitled video from this source, until its title is known. */
  get label() { return 'YouTube video'; }
  /** The hosts this source's thumbnails come from (the relay fetches nothing else for it). */
  get imageHosts() { return ['i.ytimg.com', 'ytimg.com', 'img.youtube.com']; }

  #fetcher;
  #running = new Map();
  #probeImage; #stills = new Map(); #oembed; #piped; #ytdlp; #clock; #fillGraceMs; #budgetMs; #negativeTtlMs; #maxProbes; #logger;
  #probing = 0;
  /** videoId -> { until, value } (value null = nothing found) or { promise } (in flight) */
  #previews = new Map();
  /** `listId:limit` -> { at, value }: the share and the `youtube:list/` content source read the same list once. */
  #lists = new Map();

  /**
   * @param {object} deps
   * @param {{ fetch(url, options), stored(name), cancel(name) }} deps.fetcher - the fetch chain
   *   (FailoverVideoFetcher: the VPN fetch service, then the app's own yt-dlp)
   * @param {{ oembed?: { get(videoId, { timeoutMs, signal }) }, piped?: { getVideoMeta(id) }, ytdlp?: { describe(url, { timeoutMs, signal }) } }} [deps.metadata] - the
   *   preview ladder: oEmbed first (title, channel, thumbnail, fast), which Piped and then a
   *   metadata-only yt-dlp run only add the length to; if oEmbed has nothing (private, removed,
   *   down) the ladder is Piped, then yt-dlp, as before. Each may be absent.
   * @param {() => number} [deps.clock] - injected for the cache lifetimes only; the budget is
   *   real time (a real `setTimeout`, and `performance.now()` for what is left of it)
   * @param {number} [deps.previewBudgetMs]
   */
  constructor({
    fetcher, metadata = {}, clock = Date.now, previewBudgetMs = PREVIEW_BUDGET_MS,
    probeImage = null, negativeTtlMs = PREVIEW_NEGATIVE_TTL_MS, maxProbes = PREVIEW_MAX_PROBES, fillGraceMs = PREVIEW_FILL_GRACE_MS, logger = console,
  }) {
    super();
    if (!fetcher?.fetch) throw new Error('YouTubeSharedVideoSource requires a fetcher');
    this.#fetcher = fetcher;
    this.#probeImage = typeof probeImage === 'function' ? probeImage : null;
    this.#oembed = metadata?.oembed || null;
    this.#fillGraceMs = fillGraceMs;
    this.#piped = metadata?.piped || null;
    this.#ytdlp = metadata?.ytdlp || null;
    this.#clock = clock;
    this.#budgetMs = previewBudgetMs;
    this.#negativeTtlMs = negativeTtlMs;
    this.#maxProbes = maxProbes;
    this.#logger = logger;
  }

  /** The stills to try for this video, 16:9 first (the relay falls back through them). */
  thumbnailCandidates(sourceId) {
    const id = idOrNull(sourceId);
    return id ? ytimgStills(id.value) : [];
  }

  /**
   * The best still that exists: maxresdefault (16:9), then sddefault, else what the source gave
   * (oEmbed's is the 4:3 hqdefault). Asked once per id (an hour) and only when a probe is wired.
   * The probe answers true (exists), false (a definite 404) or null (could not tell: a timeout,
   * a network error): only definite answers are remembered, so a blip is never cached as "no still".
   */
  async #bestStill(id, current, signal) {
    if (!this.#probeImage) return current;
    const hit = this.#stills.get(id.value);
    if (hit && hit.until > this.#clock()) return hit.url ?? current;
    let url = null;
    let definite = true;
    for (const candidate of ytimgStills(id.value).slice(0, 2)) {
      if (signal?.aborted) return current;
      let answer = null;
      try { answer = await this.#probeImage(candidate, { signal }); } catch { answer = null; }
      if (answer === true) { url = candidate; break; }
      if (answer !== false) definite = false;
    }
    if (url || definite) {
      this.#stills.set(id.value, { until: this.#clock() + 60 * 60_000, url });
      while (this.#stills.size > PREVIEW_CACHE_MAX) this.#stills.delete(this.#stills.keys().next().value);
    }
    return url ?? current;
  }

  /** The id's own still, for a job whose lookups all failed. null for a bad id. */
  fallbackThumbnail(sourceId) {
    const id = idOrNull(sourceId);
    return id ? ytimgThumbnail(id.value) : null;
  }

  /**
   * Title, channel, thumbnail and length of the video, within a 3 s budget; a found
   * preview is cached 10 minutes by id, and a failure or timeout 45 s (so a loop of
   * one bad id costs one lookup per window). null on any failure: a preview never
   * fails a share.
   */
  async preview(sourceId) {
    const id = idOrNull(sourceId);
    if (!id) return null;
    const key = id.value;
    const hit = this.#previews.get(key);
    if (hit?.promise) return hit.promise;
    if (hit && hit.until > this.#clock()) return hit.value;
    if (hit) this.#previews.delete(key);

    const promise = this.#lookup(id).then((value) => {
      if (value === BUSY) { this.#previews.delete(key); return null; }
      // A preview with no length yet is kept short: the next ask may find it.
      this.#previews.set(key, { until: this.#clock() + (value?.durationSec ? PREVIEW_TTL_MS : this.#negativeTtlMs), value });
      while (this.#previews.size > PREVIEW_CACHE_MAX) this.#previews.delete(this.#previews.keys().next().value);
      return value;
    });
    this.#previews.set(key, { promise });
    return promise;
  }

  async #lookup(id) {
    const startedAt = performance.now();
    const abort = new AbortController();
    const ctx = { startedAt, signal: abort.signal, partial: null, key: id.value };
    let timer;
    const budget = new Promise((resolve) => { timer = setTimeout(() => resolve('timeout'), this.#budgetMs); });
    try {
      const found = await Promise.race([this.#ladder(id, ctx), budget]);
      if (found === 'timeout') {
        // Nothing a lookup started may outlive its budget: the yt-dlp child is killed.
        abort.abort();
        this.#logger.warn?.('share.preview.timeout', { videoId: id.value, budgetMs: this.#budgetMs, partial: !!ctx.partial });
        // What oEmbed already told is worth returning: the job keeps filling the rest later.
        return ctx.partial;
      }
      this.#logger.debug?.('share.preview.done', { videoId: id.value, found: !!found && found !== BUSY, ms: Math.round(performance.now() - startedAt) });
      return found;
    } catch (error) {
      this.#logger.warn?.('share.preview.failed', { videoId: id.value, error: error.message });
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * oEmbed first. With the title in hand, Piped (then yt-dlp) may add the length, but only
   * for a short grace: a slow one never holds the title back, and a length that arrives
   * after the answer upgrades the cached entry. No oEmbed answer (private, removed,
   * down): the slower sources, as before.
   */
  async #ladder(id, ctx) {
    const first = await this.#fromOEmbed(id, ctx);
    if (!first) return this.#fallbackLadder(id, ctx);
    ctx.partial = first;   // the title is out: from here a slow length or still never holds it back
    const left = this.#budgetMs - (performance.now() - ctx.startedAt);
    const canFill = Boolean(this.#piped?.getVideoMeta || this.#ytdlp?.describe);
    if (left < MIN_FILL_BUDGET_MS || (!canFill && !this.#probeImage)) return first;

    // The length (Piped / yt-dlp) and the best still (ytimg probes) in parallel, inside the budget.
    const fill = canFill ? this.#fillLength(id, ctx) : Promise.resolve(null);
    const still = this.#probeImage ? this.#bestStill(id, first.thumbnail, ctx.signal) : Promise.resolve(first.thumbnail);
    const settled = { length: undefined, thumbnail: undefined };
    const track = Promise.all([
      fill.then((v) => { settled.length = v; }),
      still.then((v) => { settled.thumbnail = v; }),
    ]);
    let timer;
    const grace = new Promise((resolve) => { timer = setTimeout(resolve, Math.min(this.#fillGraceMs, left)); });
    await Promise.race([track, grace]);
    clearTimeout(timer);

    const result = {
      ...first,
      ...(settled.length ? { durationSec: settled.length } : {}),
      ...(settled.thumbnail ? { thumbnail: settled.thumbnail } : {}),
    };
    // Whatever was still running when the answer went out upgrades the cached entry when it lands.
    track.then(() => this.#upgrade(ctx.key, result, { durationSec: settled.length, thumbnail: settled.thumbnail })).catch(() => {});
    return result;
  }

  async #fromOEmbed(id, ctx) {
    if (!this.#oembed?.get) return null;
    const left = this.#budgetMs - (performance.now() - ctx.startedAt);
    if (left <= 0) return null;
    try {
      const got = await this.#oembed.get(id.value, { timeoutMs: Math.min(1500, Math.ceil(left)), signal: ctx.signal });
      if (!got?.title) return null;
      return { title: clean(got.title), channel: clean(got.author), thumbnail: storedThumbnail(got.thumbnail, id.value), durationSec: null };
    } catch (error) {
      this.#logger.debug?.('share.preview.oembed-failed', { videoId: id.value, error: error.message });
      return null;
    }
  }

  /** The length only: Piped, then a metadata-only yt-dlp run. null when neither has it. */
  async #fillLength(id, ctx) {
    if (this.#piped?.getVideoMeta) {
      try {
        const length = seconds((await this.#piped.getVideoMeta(id.value))?.duration);
        if (length) return length;
      } catch (error) {
        this.#logger.debug?.('share.preview.piped-failed', { videoId: id.value, error: error.message });
      }
    }
    const info = await this.#describeWithYtdlp(id, ctx);
    return info && info !== BUSY ? seconds(info.duration) : null;
  }

  /** A length or a still that landed after the answer went out: the cached entry (the one that was returned) gets it. */
  #upgrade(key, returned, { durationSec, thumbnail }) {
    const entry = this.#previews.get(key);
    if (entry?.value !== returned) return;
    const next = { ...returned, ...(durationSec ? { durationSec } : {}), ...(thumbnail ? { thumbnail } : {}) };
    if (next.durationSec === returned.durationSec && next.thumbnail === returned.thumbnail) return;
    this.#previews.set(key, { until: this.#clock() + (next.durationSec ? PREVIEW_TTL_MS : this.#negativeTtlMs), value: next });
  }

  async #fallbackLadder(id, ctx) {
    if (this.#piped?.getVideoMeta) {
      try {
        const meta = await this.#piped.getVideoMeta(id.value);
        if (meta?.title) {
          return {
            title: clean(meta.title), channel: clean(meta.uploader),
            thumbnail: await this.#bestStill(id, storedThumbnail(meta.thumbnailUrl, id.value), ctx.signal), durationSec: seconds(meta.duration),
          };
        }
      } catch (error) {
        this.#logger.debug?.('share.preview.piped-failed', { videoId: id.value, error: error.message });
      }
    }
    const info = await this.#describeWithYtdlp(id, ctx);
    if (info === BUSY) return BUSY;
    if (info?.title) {
      return { title: clean(info.title), channel: clean(info.channel), thumbnail: await this.#bestStill(id, storedThumbnail(info.thumbnail, id.value), ctx.signal), durationSec: seconds(info.duration) };
    }
    return null;
  }

  /** The metadata-only yt-dlp run, under the probe cap and what is left of the budget. null / BUSY / info. */
  async #describeWithYtdlp(id, { startedAt, signal }) {
    if (!this.#ytdlp?.describe) return null;
    const left = this.#budgetMs - (performance.now() - startedAt);
    if (left <= 0 || signal.aborted) return null;
    if (this.#probing >= this.#maxProbes) {
      this.#logger.debug?.('share.preview.ytdlp-busy', { videoId: id.value, probing: this.#probing });
      return BUSY;
    }
    this.#probing += 1;
    try {
      // Only what is left of the budget, so the child cannot outlive the lookup.
      return (await this.#ytdlp.describe(id.watchUrl, { timeoutMs: Math.ceil(left), signal })) || null;
    } catch (error) {
      this.#logger.debug?.('share.preview.ytdlp-failed', { videoId: id.value, error: error.message });
      return null;
    } finally {
      this.#probing -= 1;
    }
  }

  recognize(url) {
    const link = youtubeLinkFrom(url);
    if (!link) return null;
    return { provider: YOUTUBE_PROVIDER, sourceId: link.videoId, ...(link.playlistId && { playlistId: link.playlistId }) };
  }

  /**
   * The items of a playlist, flat (no video is fetched): title, channel, thumbnail and the first `limit`
   * items with their lengths. null when it cannot be read (private, removed, no yt-dlp) within its budget.
   */
  async playlist(listId, { limit = 50, timeoutMs = 8000 } = {}) {
    if (!isRealPlaylistId(listId) || !this.#ytdlp?.describePlaylist) return null;
    const key = `${listId}:${limit}`;
    const hit = this.#lists.get(key);
    if (hit?.promise) return hit.promise;
    if (hit && this.#clock() - hit.at < PLAYLIST_TTL_MS) return hit.value;
    const promise = this.#readPlaylist(listId, { limit, timeoutMs }).then((value) => {
      // A list that could not be read is not remembered: the next ask tries again.
      if (value) this.#lists.set(key, { at: this.#clock(), value });
      else this.#lists.delete(key);
      while (this.#lists.size > 20) this.#lists.delete(this.#lists.keys().next().value);
      return value;
    });
    this.#lists.set(key, { promise });
    return promise;
  }

  async #readPlaylist(listId, { limit, timeoutMs }) {
    try {
      const out = await this.#ytdlp.describePlaylist(`https://www.youtube.com/playlist?list=${listId}`, { limit, timeoutMs });
      const items = (out?.items ?? []).map((i) => ({
        sourceId: i.id, url: i.id ? `https://www.youtube.com/watch?v=${i.id}` : null,
        title: clean(i.title), durationSec: seconds(i.duration), thumbnail: i.id ? ytimgThumbnail(i.id) : null,
      })).filter((i) => idOrNull(i.sourceId));
      if (!items.length) return null;
      return {
        title: clean(out.title), channel: clean(out.channel), thumbnail: items[0].thumbnail,
        count: Number.isFinite(out.count) && out.count >= items.length ? out.count : items.length, items,
      };
    } catch (error) {
      this.#logger.warn?.('share.playlist.failed', { error: String(error.message).slice(0, 80) });
      return null;
    }
  }

  async fetch(sourceId, options = {}) {
    const id = idOrNull(sourceId);
    if (!id) return { kind: 'failed', error: 'not a YouTube video id', reason: 'error' };
    const ctrl = new AbortController();
    this.#running.set(options.name, ctrl);
    try {
      return await this.#fetcher.fetch(id.watchUrl, { ...options, signal: ctrl.signal });
    } finally {
      this.#running.delete(options.name);
    }
  }

  async stored(name) {
    const held = await this.#fetcher.stored?.(name);
    return held ? { provider: YOUTUBE_PROVIDER, ...held } : null;
  }

  async cancel(name) {
    this.#running.get(name)?.abort();
    await this.#fetcher.cancel?.(name);
  }

  /** The last fallback: the `youtube:` content source streams the same video (Piped, yt-dlp stream, embed). */
  streamContentId(sourceId) {
    const id = idOrNull(sourceId);
    return id ? `youtube:${id.value}` : null;
  }

  /** What a share plays: the video's own id, which resolves to the fetched file when one is on disk. */
  contentIdFor(sourceId) { return this.streamContentId(sourceId); }

  /** A shared playlist's own id: `youtube:list/<listId>`, or `youtube:list/<listId>/<videoId>` from that video on. */
  listContentIdFor(listId, { from = null } = {}) {
    if (!isRealPlaylistId(listId)) return null;
    return youtubeListContentId(listId, idOrNull(from)?.value ?? null);
  }
}

export default YouTubeSharedVideoSource;
