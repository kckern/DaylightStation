// __backend/src/adapters/content/media/plex/PlexClient.mjs

import { InfrastructureError } from '#system/utils/errors/index.mjs';

function timeoutMs(deadline) {
  if (Number.isFinite(deadline)) return Math.max(0, deadline);
  if (!deadline || typeof deadline !== 'object') return null;
  if (Number.isFinite(deadline.timeoutMs)) return Math.max(0, deadline.timeoutMs);
  const at = deadline.expiresAt ?? deadline.at;
  return Number.isFinite(at) ? Math.max(0, at - Date.now()) : null;
}

function boundedSignal(signal, deadline) {
  const ms = timeoutMs(deadline);
  if (ms === null) return { signal, cleanup: () => {}, timedOut: () => false };
  const controller = new AbortController();
  let timeoutFired = false;
  const abortFromCaller = () => controller.abort(signal.reason);
  if (signal?.aborted) abortFromCaller();
  else signal?.addEventListener('abort', abortFromCaller, { once: true });
  const timer = setTimeout(() => {
    timeoutFired = true;
    const error = new Error('Plex request deadline exceeded');
    error.code = 'TIMEOUT';
    controller.abort(error);
  }, ms);
  return {
    signal: controller.signal,
    timedOut: () => timeoutFired,
    cleanup: () => { clearTimeout(timer); signal?.removeEventListener('abort', abortFromCaller); },
  };
}

/**
 * Low-level Plex API client for making authenticated requests to Plex Media Server.
 */

/** A metadata read at or above this always gets its own log line. */
const SLOW_METADATA_MS = 1000;

export class PlexClient {
  #host;
  #token;
  #protocol;
  #platform;
  #httpClient;
  #logger;
  #requestSequence = 0;

  /**
   * @param {Object} config
   * @param {string} config.host - Plex server URL (e.g., http://192.0.2.10:32400)
   * @param {string} [config.token] - Plex auth token
   * @param {string} [config.protocol='dash'] - Streaming protocol
   * @param {string} [config.platform='Chrome'] - Client platform
   * @param {Object} deps
   * @param {import('#system/services/HttpClient.mjs').HttpClient} deps.httpClient
   * @param {Object} [deps.logger=console]
   */
  constructor(config, deps = {}) {
    if (!config.host) {
      throw new InfrastructureError('PlexClient requires host', {
        code: 'MISSING_DEPENDENCY',
        dependency: 'host'
      });
    }
    if (!deps.httpClient) {
      throw new InfrastructureError('PlexClient requires httpClient', {
        code: 'MISSING_DEPENDENCY',
        dependency: 'httpClient'
      });
    }
    this.#host = config.host.replace(/\/$/, '');
    this.#token = config.token || '';
    this.#protocol = config.protocol || 'dash';
    this.#platform = config.platform || 'Chrome';
    this.#httpClient = deps.httpClient;
    this.#logger = deps.logger || console;
  }

  /**
   * Make authenticated request to Plex API
   * @param {string} path - API endpoint path
   * @param {Object} [options] - Request options
   * @param {boolean} [options.includeToken] - Whether to append token as query param (default: false, uses header)
   * @returns {Promise<Object>} JSON response
   */
  /**
   * Every decision, and every SLOW metadata read, gets its own line. A fast
   * metadata read is sampled: a few lines a minute plus the sampler's
   * per-minute aggregate, whose ratingKey buckets show the keys being
   * re-fetched hundreds of times.
   */
  #logPhaseCompleted(fields) {
    if (fields.phase !== 'metadata' || fields.elapsedMs >= SLOW_METADATA_MS || !this.#logger.sampled) {
      this.#logger.info?.('plex.request.phase-completed', fields);
      return;
    }
    this.#logger.sampled('plex.request.phase-completed', fields, { maxPerMinute: 3, aggregate: true });
  }

  async request(path, options = {}) {
    let url = `${this.#host}${path}`;
    // Log only recognized startup phase fields, never an authenticated URL
    // or arbitrary query/error text. A started event without its completion
    // distinguishes an upstream wait from a decoder that never initialized.
    const parsedPath = new URL(path, 'http://plex.invalid');
    const metadataKey = parsedPath.pathname.match(/^\/library\/metadata\/(\d+)$/)?.[1];
    const isDecision = parsedPath.pathname === '/video/:/transcode/universal/decision';
    const phase = metadataKey ? 'metadata' : isDecision ? 'decision' : null;
    const sessionId = parsedPath.searchParams.get('X-Plex-Session-Identifier');
    const phaseFields = phase ? {
      requestId: ++this.#requestSequence,
      phase,
      ratingKey: metadataKey ?? parsedPath.searchParams.get('path')?.match(/^\/library\/metadata\/(\d+)$/)?.[1] ?? null,
      ...(sessionId && /^[A-Za-z0-9._~:-]{1,200}$/.test(sessionId) ? { sessionIdentifier: sessionId } : {}),
    } : null;
    const startedAt = Date.now();
    // Metadata reads are ~300K a week and almost all fast: their started line
    // said nothing the completion does not. The decision phase keeps it,
    // because a decision that never completes is the startup hang it exists
    // to show.
    if (phaseFields?.phase === 'decision') this.#logger.info?.('plex.request.phase-started', phaseFields);

    // Always include token as query param when available to support reverse proxies
    if (this.#token) {
      const separator = url.includes('?') ? '&' : '?';
      url = `${url}${separator}X-Plex-Token=${this.#token}`;
    }

    const bounded = boundedSignal(options.signal, options.deadline);
    try {
      const response = await this.#httpClient.get(url, {
        headers: {
          'Accept': 'application/json',
          ...(this.#token ? { 'X-Plex-Token': this.#token } : {})
        },
        ...(bounded.signal ? { signal: bounded.signal } : {})
      });

      if (phaseFields) this.#logPhaseCompleted({
        ...phaseFields, elapsedMs: Date.now() - startedAt, status: response.status ?? null,
      });

      return response.data;
    } catch (error) {
      const code = bounded.timedOut() ? 'TIMEOUT' : (error?.name === 'AbortError' || options.signal?.aborted ? 'ABORTED' : error.code || 'MEDIA_API_ERROR');
      // A caller that cancelled (a search the browser abandoned) is not a
      // Plex failure: one debug line, not an error per keystroke.
      const level = code === 'ABORTED' ? 'debug' : 'error';
      this.#logger[level]?.(phaseFields ? 'plex.request.phase-failed' : 'plex.request.failed', {
        ...(phaseFields ?? { path: parsedPath.pathname }),
        elapsedMs: Date.now() - startedAt,
        code: error.code ?? null,
        status: error.response?.status ?? error.status ?? null,
        errorName: error.name,
      });
      const wrapped = new Error('Media API request failed');
      wrapped.code = code;
      if (wrapped.code === 'TIMEOUT') wrapped.name = 'TimeoutError';
      if (wrapped.code === 'ABORTED') wrapped.name = 'AbortError';
      wrapped.status = error.response?.status ?? error.status ?? null;
      wrapped.isTransient = error.isTransient || false;
      wrapped.cause = error;
      throw wrapped;
    } finally {
      bounded.cleanup();
    }
  }

  /**
   * Make a raw request and return the full URL (for redirect/proxy scenarios)
   * @param {string} path - API endpoint path
   * @returns {string} Full URL with token
   */
  buildUrl(path) {
    const separator = path.includes('?') ? '&' : '?';
    return `${this.#host}${path}${separator}X-Plex-Token=${this.#token}`;
  }

  /**
   * Select a part's audio and/or subtitle stream (Plex's own per-file choice,
   * the same call Plex clients make: `PUT /library/parts/:id`). A subtitle id
   * of `0` turns subtitles off. Returns the HTTP status.
   * @param {string|number} partId
   * @param {{ audioStreamId?: string, subtitleStreamId?: string }} streams
   */
  async selectPartStreams(partId, { audioStreamId, subtitleStreamId } = {}) {
    const params = new URLSearchParams();
    if (audioStreamId != null) params.set('audioStreamID', String(audioStreamId));
    if (subtitleStreamId != null) params.set('subtitleStreamID', String(subtitleStreamId));
    params.set('allParts', '1');
    if (this.#token) params.set('X-Plex-Token', this.#token);
    const url = `${this.#host}/library/parts/${encodeURIComponent(String(partId))}?${params.toString()}`;
    const response = await this.#httpClient.put(url, null, {
      headers: { Accept: 'application/json', ...(this.#token ? { 'X-Plex-Token': this.#token } : {}) },
    });
    return response?.status ?? null;
  }

  /**
   * The raw bytes of one subtitle stream (`GET /library/streams/:id`): the
   * file itself for an external subtitle, Plex's extraction for an embedded
   * one. Bounded by `timeout`; never logs the authenticated URL.
   * @param {string|number} streamId
   * @returns {Promise<Buffer>}
   */
  async getStreamBytes(streamId, { timeout = 20_000 } = {}) {
    const id = String(streamId);
    if (!/^\d{1,12}$/.test(id)) throw new Error('invalid stream id');
    let url = `${this.#host}/library/streams/${id}`;
    if (this.#token) url = `${url}?X-Plex-Token=${this.#token}`;
    const headers = this.#token ? { 'X-Plex-Token': this.#token } : {};
    const startedAt = Date.now();
    try {
      // Production wires axios (no requestRaw); the app's HttpClient has requestRaw. Support both.
      const response = typeof this.#httpClient.requestRaw === 'function'
        ? await this.#httpClient.requestRaw('GET', url, { headers, timeout, responseType: 'buffer' })
        : await this.#httpClient.get(url, { headers, timeout, responseType: 'arraybuffer' });
      const status = response?.status ?? null;
      if (status != null && (status < 200 || status >= 300)) {
        const error = new Error(`stream answered ${status}`);
        error.status = status;
        throw error;
      }
      const body = response?.data ?? response?.body ?? null;
      return Buffer.from(body ?? []);
    } catch (error) {
      this.#logger.warn?.('plex.request.stream-failed', {
        streamId: id, elapsedMs: Date.now() - startedAt,
        status: error?.response?.status ?? error?.status ?? null, code: error?.code ?? null,
      });
      throw error;
    }
  }

  /**
   * Alternative clear logos Plex knows for an item (the choices behind its "select art" picker).
   * @returns {Promise<Object>} MediaContainer.Metadata[] entries: { key, ratingKey, provider, selected, thumb }
   */
  async getClearLogos(ratingKey) {
    return this.request(`/library/metadata/${encodeURIComponent(String(ratingKey))}/clearLogos`);
  }

  /**
   * Make Plex use one of the alternatives as the item's clear logo.
   * @param {string} choice - the alternative's ratingKey (or key) from getClearLogos
   * @returns {Promise<number|null>} HTTP status
   */
  async selectClearLogo(ratingKey, choice) {
    const params = new URLSearchParams({ url: String(choice) });
    if (this.#token) params.set('X-Plex-Token', this.#token);
    const url = `${this.#host}/library/metadata/${encodeURIComponent(String(ratingKey))}/clearLogo?${params.toString()}`;
    const response = await this.#httpClient.put(url, null, {
      headers: { Accept: 'application/json', ...(this.#token ? { 'X-Plex-Token': this.#token } : {}) },
    });
    return response?.status ?? null;
  }

  /**
   * First bytes of an image (enough for a PNG IHDR / JPEG SOF), without downloading the file.
   * Relative keys go to Plex with the token; absolute URLs (metadata-static.plex.tv) go as they are.
   * @returns {Promise<Buffer|null>}
   */
  async imageHead(keyOrUrl, { bytes = 65535, timeout = 10_000 } = {}) {
    const absolute = /^https?:\/\//i.test(keyOrUrl);
    let url = absolute ? keyOrUrl : `${this.#host}${keyOrUrl}`;
    const headers = { Range: `bytes=0-${bytes}` };
    if (!absolute && this.#token) {
      url = `${url}${url.includes('?') ? '&' : '?'}X-Plex-Token=${this.#token}`;
      headers['X-Plex-Token'] = this.#token;
    }
    // Production wires axios (no requestRaw); the app's HttpClient has requestRaw. Support both.
    const response = typeof this.#httpClient.requestRaw === 'function'
      ? await this.#httpClient.requestRaw('GET', url, { headers, timeout, responseType: 'buffer' })
      : await this.#httpClient.get(url, { headers, timeout, responseType: 'arraybuffer' });
    const body = response?.data ?? response?.body ?? null;
    return body ? Buffer.from(body) : null;
  }

  /**
   * HTTP status Plex answers for the first byte of a media part — whether it
   * will actually SERVE the file, which checkFiles (a stat) cannot tell.
   * @param {string} partKey - e.g. /library/parts/494586/1599193403/file.mp4
   * @returns {Promise<number>}
   */
  async partStatus(partKey, { timeout = 10_000 } = {}) {
    const separator = partKey.includes('?') ? '&' : '?';
    const url = `${this.#host}${partKey}${this.#token ? `${separator}X-Plex-Token=${this.#token}` : ''}`;
    const response = await this.#httpClient.requestRaw('GET', url, {
      headers: { Range: 'bytes=0-0', ...(this.#token ? { 'X-Plex-Token': this.#token } : {}) },
      timeout,
      responseType: 'buffer',
    });
    return response.status;
  }

  /**
   * Get all library sections
   * @returns {Promise<Object>}
   */
  async getLibrarySections() {
    return this.request('/library/sections');
  }

  /**
   * Get container contents by key
   * @param {string} key - Container path (e.g., /library/sections/1/all)
   * @returns {Promise<Object>}
   */
  async getContainer(key, options) {
    return options === undefined ? this.request(key) : this.request(key, options);
  }

  /**
   * Get metadata for a specific item by rating key
   * @param {string} ratingKey - Plex item rating key
   * @returns {Promise<Object>}
   */
  async getMetadata(ratingKey, options = {}) {
    return this.request(`/library/metadata/${ratingKey}`, options);
  }

  /**
   * Search Plex hub for media items
   * Migrated from: mediaMemoryValidator.mjs:66-84
   * @param {string} query - Search query
   * @param {Object} [options] - Search options
   * @param {string} [options.libraryId] - Filter by library section ID
   * @param {number} [options.limit] - Max results per hub (default: 10)
   * @param {AbortSignal} [options.signal] - Cancels the request
   * @returns {Promise<{results: Array, collectionTags: Array}>} Flattened search results, plus the Collections hub's tag entries (unresolved)
   */
  async hubSearch(query, options = {}) {
    const { libraryId, limit = 10, signal } = options;

    let path = `/hubs/search?query=${encodeURIComponent(query)}&limit=${limit}`;
    if (libraryId) {
      path += `&sectionId=${libraryId}`;
    }

    const response = await this.request(path, signal ? { signal } : {});
    const container = response.MediaContainer || {};

    // Flatten results from all hubs
    const results = [];
    // The Collections hub answers in `Directory`, not `Metadata`: one collection
    // TAG per match (type "tag", tagType 2, id = the tag index), without the
    // collection's ratingKey. Hand them back separately for the adapter to
    // resolve; reading only `Metadata` dropped every collection from search.
    const collectionTags = [];
    for (const hub of container.Hub || []) {
      for (const dir of hub.Directory || []) {
        const isCollectionTag = Number(dir.tagType) === 2
          || (hub.type === 'collection' && dir.type === 'tag');
        if (!isCollectionTag || !dir.tag || dir.id == null || dir.librarySectionID == null) continue;
        collectionTags.push({
          id: String(dir.id),
          tag: dir.tag,
          count: dir.count ?? null,
          librarySectionID: dir.librarySectionID,
          librarySectionTitle: dir.librarySectionTitle || null,
        });
      }
      for (const item of hub.Metadata || []) {
        results.push({
          ratingKey: item.ratingKey,
          id: item.ratingKey, // Legacy alias
          title: item.title,
          parent: item.parentTitle || null, // For TV episodes: season name
          grandparent: item.grandparentTitle || null, // For TV episodes: show name
          // A track's own performer (Plex sets it where it differs from the album artist).
          original: item.originalTitle || null,
          year: item.year,
          type: item.type,
          guid: item.guid,
          thumb: item.thumb || null,
          parentThumb: item.parentThumb || null,
          grandparentThumb: item.grandparentThumb || null,
          composite: item.composite || null,
          leafCount: item.leafCount || null,
          childCount: item.childCount || null,
          librarySectionTitle: item.librarySectionTitle || null,
          librarySectionID: item.librarySectionID || null
        });
      }
    }

    return { results, collectionTags };
  }

  /**
   * Search seasons by title. `/hubs/search` has no season hub, so a season
   * named "Ancient Philosophy" (Peterson Academy) never came back from it;
   * `/search?type=3` does match season titles.
   * @param {string} query
   * @param {Object} [options]
   * @param {number} [options.limit]
   * @param {AbortSignal} [options.signal] - Cancels the request
   * @returns {Promise<Array>} Season results in the same shape as hubSearch results
   */
  async searchSeasons(query, options = {}) {
    const { limit = 10, signal } = options;
    const response = await this.request(
      `/search?query=${encodeURIComponent(query)}&type=3&limit=${limit}`,
      signal ? { signal } : {},
    );
    return (response.MediaContainer?.Metadata || [])
      .filter(item => item.type === 'season')
      .map(item => ({
        ratingKey: item.ratingKey,
        id: item.ratingKey,
        title: item.title,
        parent: item.parentTitle || null, // The show
        grandparent: null,
        original: null,
        year: item.year,
        type: 'season',
        guid: item.guid,
        thumb: item.thumb || null,
        parentThumb: item.parentThumb || null,
        grandparentThumb: null,
        composite: null,
        leafCount: item.leafCount || null,
        childCount: item.childCount || null,
        librarySectionTitle: item.librarySectionTitle || null,
        librarySectionID: item.librarySectionID || null
      }));
  }
}

export default PlexClient;
