// __backend/src/1_adapters/content/media/youtube/YouTubeAdapter.mjs

import { HttpClient } from '#system/services/HttpClient.mjs';

const CACHE_TTL_MS = 30 * 60 * 1000; // 30 minutes
const PIPED_TIMEOUT_MS = 5000;
// A new search is slower than a stream lookup (measured 2-10 s cold); stays
// under the youtube source budget (ContentRuntimePolicy, 9 s).
const PIPED_SEARCH_TIMEOUT_MS = 8500;
const CIRCUIT_BREAK_THRESHOLD = 3;
const CIRCUIT_BREAK_DURATION_MS = 5 * 60 * 1000; // 5 minutes

/**
 * YouTubeAdapter — resolves YouTube video IDs to direct stream URLs
 * via self-hosted Piped API. Falls back to YouTube embed on any failure.
 */
export class YouTubeAdapter {
  #host;
  #logger;
  #httpClient;
  #cache = new Map();
  #consecutiveFailures = 0;
  #circuitBrokenUntil = 0;

  constructor({ host, logger = console, httpClient } = {}) {
    if (!host) throw new Error('YouTubeAdapter requires host (Piped API URL)');
    this.#host = host.replace(/\/$/, '');
    this.#logger = logger;
    this.#httpClient = httpClient || new HttpClient({ logger });
  }

  /**
   * Whether a Piped stream entry is a mirror rather than YouTube's own: the "LBRY" entry Piped adds for a video
   * also on Odysee (its URL on player.odycdn.com, which refuses other players with a 401).
   */
  static isMirrorStream(stream) {
    if (!stream || typeof stream !== 'object') return true;
    if (String(stream.quality ?? '').toUpperCase() === 'LBRY') return true;
    try {
      const host = new URL(String(stream.url ?? '')).hostname;
      return /(^|\.)odycdn\.com$|(^|\.)odysee\.com$|(^|\.)lbry\.(com|tv)$/i.test(host);
    } catch {
      return false;
    }
  }

  /**
   * Get stream info for a YouTube video.
   * @param {string} videoId
   * @param {Object} [opts]
   * @param {string} [opts.quality='360p'] - '360p', '480p', or '720p'
   * @returns {Promise<Object|null>} Stream info or null on failure
   */
  async getStreamInfo(videoId, { quality = '360p' } = {}) {
    const data = await this.#streamData(videoId);
    return data ? this.#selectStreams(data, quality) : null;
  }

  /**
   * Title, channel, thumbnail and length of a video, from the same Piped
   * lookup (and cache) as getStreamInfo, but without needing a playable
   * stream: a share preview only describes the video.
   * @returns {Promise<{title: string|null, uploader: string|null, thumbnailUrl: string|null, duration: number|null}|null>}
   */
  async getVideoMeta(videoId) {
    const data = await this.#streamData(videoId);
    if (!data) return null;
    return {
      title: data.title || null,
      uploader: data.uploader || null,
      thumbnailUrl: data.thumbnailUrl || null,
      duration: data.duration || null,
    };
  }

  /** The raw Piped `/streams/<id>` answer (cached, behind the circuit breaker), or null. */
  async #streamData(videoId) {
    if (!videoId) return null;

    // Circuit breaker: skip Piped if it's been failing
    if (Date.now() < this.#circuitBrokenUntil) {
      this.#logger.debug?.('youtube.adapter.circuit-open', { videoId });
      return null;
    }

    // Check cache
    const cacheKey = `stream:${videoId}`;
    const cached = this.#getFromCache(cacheKey);
    if (cached) return cached;

    try {
      const res = await this.#httpClient.get(
        `${this.#host}/streams/${encodeURIComponent(videoId)}`,
        { timeout: PIPED_TIMEOUT_MS }
      );

      const data = res.data;
      this.#consecutiveFailures = 0;
      this.#putInCache(cacheKey, data);
      return data;
    } catch (err) {
      this.#consecutiveFailures++;
      this.#logger.warn?.('youtube.adapter.piped.failed', {
        videoId,
        error: err.message,
        consecutiveFailures: this.#consecutiveFailures,
      });

      if (this.#consecutiveFailures >= CIRCUIT_BREAK_THRESHOLD) {
        this.#circuitBrokenUntil = Date.now() + CIRCUIT_BREAK_DURATION_MS;
        this.#logger.warn?.('youtube.adapter.circuit-break', {
          until: new Date(this.#circuitBrokenUntil).toISOString(),
        });
      }

      return null;
    }
  }

  /**
   * Search YouTube videos by text through Piped (`/search?filter=videos`).
   * Live streams and anything without a length are left out: a search result
   * is something to play from the start. Failures count toward the same
   * circuit breaker as stream lookups and answer an empty list.
   * @param {string} text
   * @param {Object} [opts]
   * @param {number} [opts.take=20]
   * @returns {Promise<Array<{videoId, title, thumbnail, uploader, duration}>>}
   */
  async search(text, { take = 20 } = {}) {
    const q = String(text || '').trim();
    if (!q) return [];
    if (Date.now() < this.#circuitBrokenUntil) {
      this.#logger.debug?.('youtube.adapter.circuit-open', { op: 'search' });
      return [];
    }

    const cacheKey = `search:${q.toLowerCase()}`;
    let data = this.#getFromCache(cacheKey);
    if (!data) {
      try {
        const res = await this.#httpClient.get(
          `${this.#host}/search?q=${encodeURIComponent(q)}&filter=videos`,
          { timeout: PIPED_SEARCH_TIMEOUT_MS }
        );
        data = res.data;
        this.#consecutiveFailures = 0;
        this.#putInCache(cacheKey, data);
      } catch (err) {
        this.#consecutiveFailures++;
        this.#logger.warn?.('youtube.adapter.search.failed', {
          error: err.message,
          consecutiveFailures: this.#consecutiveFailures,
        });
        if (this.#consecutiveFailures >= CIRCUIT_BREAK_THRESHOLD) {
          this.#circuitBrokenUntil = Date.now() + CIRCUIT_BREAK_DURATION_MS;
        }
        return [];
      }
    }

    const results = [];
    for (const entry of data?.items || []) {
      if (entry?.type !== 'stream') continue;
      const videoId = String(entry.url || '').match(/[?&]v=([\w-]{6,})/)?.[1];
      if (!videoId || !(entry.duration > 0)) continue;
      results.push({
        videoId,
        title: entry.title || videoId,
        thumbnail: entry.thumbnail || null,
        uploader: entry.uploaderName || null,
        duration: entry.duration,
      });
      if (results.length >= take) break;
    }
    return results;
  }

  /**
   * Get detail sections for a YouTube video (feed detail format).
   * Always returns a valid response — embed fallback on Piped failure.
   * @param {string} videoId
   * @param {Object} [opts]
   * @param {string} [opts.quality='360p']
   * @returns {Promise<Object>} { sections: [...] }
   */
  async getDetail(videoId, { quality = '360p' } = {}) {
    const embedFallback = `https://www.youtube.com/embed/${encodeURIComponent(videoId)}?autoplay=1`;

    const streamInfo = await this.getStreamInfo(videoId, { quality });

    if (!streamInfo) {
      // Piped failed — return embed-only
      return {
        sections: [{
          type: 'embed',
          data: { provider: 'youtube', url: embedFallback, aspectRatio: '16:9' },
        }],
      };
    }

    // Native player with embed fallback baked in
    return {
      sections: [{
        type: 'player',
        data: {
          provider: 'youtube',
          ...streamInfo,
          embedFallback,
        },
      }],
    };
  }

  // ======================================================================
  // Stream selection
  // ======================================================================

  #selectStreams(data, quality) {
    // Piped lists a video that is also on Odysee with an extra combined "LBRY" stream FIRST, at its CDN
    // (player.odycdn.com), which answers 401 to anything but its own player: every Blender film shared on
    // 2026-11-28 failed its quickstart stream this way. Only YouTube's own streams are offered.
    const videoStreams = (data.videoStreams || []).filter((s) => !YouTubeAdapter.isMirrorStream(s));
    const audioStreams = data.audioStreams || [];
    const duration = data.duration || null;
    const meta = {
      duration,
      title: data.title || null,
      uploader: data.uploader || null,
      uploaderAvatar: data.uploaderAvatar || null,
      thumbnailUrl: data.thumbnailUrl || null,
    };

    // For 360p: use combined stream (videoOnly=false)
    if (quality === '360p') {
      const combined = videoStreams.find(
        s => !s.videoOnly && s.mimeType?.startsWith('video/mp4')
      );
      if (combined) {
        return { url: combined.url, mimeType: combined.mimeType || 'video/mp4', ...meta };
      }
      // No combined stream — try any combined stream
      const anyCombined = videoStreams.find(s => !s.videoOnly);
      if (anyCombined) {
        return { url: anyCombined.url, mimeType: anyCombined.mimeType || 'video/mp4', ...meta };
      }
      return null;
    }

    // For 480p/720p: video-only + audio
    const targetQuality = quality === '720p' ? '720p' : '480p';
    const videoOnly = this.#findBestVideoStream(videoStreams, targetQuality);
    const audio = this.#findBestAudioStream(audioStreams);

    if (videoOnly && audio) {
      return {
        videoUrl: videoOnly.url,
        audioUrl: audio.url,
        mimeType: videoOnly.mimeType || 'video/mp4',
        ...meta,
      };
    }

    // Fallback: try combined 360p
    return this.#selectStreams(data, '360p');
  }

  #findBestVideoStream(streams, targetQuality) {
    // Prefer mp4, match target quality, fall back to nearest lower
    const mp4Only = streams.filter(s => s.videoOnly && s.mimeType?.startsWith('video/mp4'));
    const exact = mp4Only.find(s => s.quality === targetQuality);
    if (exact) return exact;

    // Fall back to nearest quality
    const qualityOrder = ['720p', '480p', '360p', '240p', '144p'];
    const targetIdx = qualityOrder.indexOf(targetQuality);
    for (let i = targetIdx + 1; i < qualityOrder.length; i++) {
      const fallback = mp4Only.find(s => s.quality === qualityOrder[i]);
      if (fallback) return fallback;
    }
    return mp4Only[0] || null;
  }

  #findBestAudioStream(streams) {
    // Prefer ORIGINAL track over DUBBED, then mp4, highest bitrate
    const mp4Audio = streams.filter(s => s.mimeType?.startsWith('audio/mp4'));

    // 1. ORIGINAL track (best bitrate)
    const original = mp4Audio
      .filter(s => s.audioTrackType === 'ORIGINAL')
      .sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0));
    if (original.length > 0) return original[0];

    // 2. English track (any type)
    const english = mp4Audio
      .filter(s => s.audioTrackLocale?.startsWith('en'))
      .sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0));
    if (english.length > 0) return english[0];

    // 3. Streams without track metadata (single-language videos)
    const untagged = mp4Audio
      .filter(s => !s.audioTrackType)
      .sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0));
    if (untagged.length > 0) return untagged[0];

    // 4. Any mp4 audio, highest bitrate
    const sorted = mp4Audio.sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0));
    return sorted[0] || streams[0] || null;
  }

  // ======================================================================
  // Cache helpers (same pattern as YouTubeFeedAdapter)
  // ======================================================================

  #getFromCache(key) {
    const entry = this.#cache.get(key);
    if (!entry) return null;
    if (Date.now() - entry.ts > CACHE_TTL_MS) {
      this.#cache.delete(key);
      return null;
    }
    return entry.data;
  }

  #putInCache(key, data) {
    this.#cache.set(key, { data, ts: Date.now() });
    if (this.#cache.size > 100) {
      const oldest = this.#cache.keys().next().value;
      this.#cache.delete(oldest);
    }
  }
}
