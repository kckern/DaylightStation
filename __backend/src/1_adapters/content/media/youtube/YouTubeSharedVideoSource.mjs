/**
 * YouTubeSharedVideoSource — the share router's YouTube source
 * (ISharedVideoSource): recognises a YouTube video link in shared text and
 * fetches the video through the fetch chain (the VPN fetch service, then the
 * app's own yt-dlp). When it cannot be fetched, it streams from `youtube:<id>`.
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

/** The whole preview lookup (every rung together) gets this long. */
export const PREVIEW_BUDGET_MS = 3000;
/** A found preview is reused this long. */
export const PREVIEW_TTL_MS = 10 * 60_000;
const PREVIEW_CACHE_MAX = 200;

const clean = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);
const seconds = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Math.round(Number(v)) : null);

export class YouTubeSharedVideoSource extends ISharedVideoSource {
  #fetcher;
  #running = new Map();
  #piped; #ytdlp; #clock; #budgetMs; #logger;
  /** videoId -> { until, value } (found) or { promise } (in flight) */
  #previews = new Map();

  /**
   * @param {object} deps
   * @param {{ fetch(url, options), stored(name), cancel(name) }} deps.fetcher - the fetch chain
   *   (FailoverVideoFetcher: the VPN fetch service, then the app's own yt-dlp)
   * @param {{ piped?: { getVideoMeta(id) }, ytdlp?: { probe(url, opts) } }} [deps.metadata] - the
   *   preview ladder: Piped first, then a yt-dlp probe. Either may be absent.
   * @param {() => number} [deps.clock]
   * @param {number} [deps.previewBudgetMs]
   */
  constructor({ fetcher, metadata = {}, clock = Date.now, previewBudgetMs = PREVIEW_BUDGET_MS, logger = console }) {
    super();
    if (!fetcher?.fetch) throw new Error('YouTubeSharedVideoSource requires a fetcher');
    this.#fetcher = fetcher;
    this.#piped = metadata?.piped || null;
    this.#ytdlp = metadata?.ytdlp || null;
    this.#clock = clock;
    this.#budgetMs = previewBudgetMs;
    this.#logger = logger;
  }

  /**
   * Title, channel, thumbnail and length of the video, within a 3 s budget; cached
   * 10 minutes by id. null on any failure: a preview never fails a share.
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
      if (value) {
        this.#previews.set(key, { until: this.#clock() + PREVIEW_TTL_MS, value });
        while (this.#previews.size > PREVIEW_CACHE_MAX) this.#previews.delete(this.#previews.keys().next().value);
      } else {
        this.#previews.delete(key);
      }
      return value;
    });
    this.#previews.set(key, { promise });
    return promise;
  }

  async #lookup(id) {
    const startedAt = this.#clock();
    let timer;
    const budget = new Promise((resolve) => { timer = setTimeout(() => resolve('timeout'), this.#budgetMs); });
    try {
      const found = await Promise.race([this.#ladder(id), budget]);
      if (found === 'timeout') {
        this.#logger.warn?.('share.preview.timeout', { videoId: id.value, budgetMs: this.#budgetMs });
        return null;
      }
      this.#logger.debug?.('share.preview.done', { videoId: id.value, found: !!found, ms: this.#clock() - startedAt });
      return found;
    } catch (error) {
      this.#logger.warn?.('share.preview.failed', { videoId: id.value, error: error.message });
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  async #ladder(id) {
    if (this.#piped?.getVideoMeta) {
      try {
        const meta = await this.#piped.getVideoMeta(id.value);
        if (meta?.title) {
          return { title: clean(meta.title), channel: clean(meta.uploader), thumbnail: clean(meta.thumbnailUrl), durationSec: seconds(meta.duration) };
        }
      } catch (error) {
        this.#logger.debug?.('share.preview.piped-failed', { videoId: id.value, error: error.message });
      }
    }
    if (this.#ytdlp?.probe) {
      try {
        const info = await this.#ytdlp.probe(id.watchUrl, { timeoutMs: this.#budgetMs });
        if (info?.title) {
          return { title: clean(info.title), channel: clean(info.channel || info.uploader), thumbnail: clean(info.thumbnail), durationSec: seconds(info.duration) };
        }
      } catch (error) {
        this.#logger.debug?.('share.preview.ytdlp-failed', { videoId: id.value, error: error.message });
      }
    }
    return null;
  }

  recognize(url) {
    const id = youtubeVideoIdFrom(url);
    return id ? { provider: YOUTUBE_PROVIDER, sourceId: id.value } : null;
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
}

export default YouTubeSharedVideoSource;
