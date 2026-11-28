/**
 * IProxyAdapter - Interface for external service proxies
 *
 * Defines the contract for proxy adapters that forward requests
 * to external services with authentication and retry logic.
 *
 * @module infrastructure/proxy
 */

/**
 * Check if an object implements IProxyAdapter
 * @param {Object} obj
 * @returns {boolean}
 */
export function isProxyAdapter(obj) {
  return (
    obj &&
    typeof obj.getServiceName === 'function' &&
    typeof obj.getBaseUrl === 'function' &&
    typeof obj.isConfigured === 'function'
  );
}

/**
 * IProxyAdapter interface definition
 *
 * Required methods:
 *
 * getServiceName(): string
 *   Return service identifier ('plex', 'immich', 'audiobookshelf', 'freshrss').
 *
 * getBaseUrl(): string
 *   Return target service base URL.
 *
 * isConfigured(): boolean
 *   Check if adapter has valid configuration (host, credentials).
 *
 * Optional methods:
 *
 * getAuthHeaders(): object | null
 *   Return headers for authentication (e.g., { 'Authorization': 'Bearer ...' }).
 *   Default: null (no auth headers)
 *
 * getAuthParams(): object | null
 *   Return query params for authentication (e.g., { 'X-Plex-Token': '...' }).
 *   Default: null (no auth params)
 *
 * transformPath(path: string): string
 *   Transform incoming path to target path (path rewriting).
 *   Default: identity (no transformation)
 *
 * getRetryConfig(): { maxRetries: number, delayMs: number }
 *   Return retry configuration for this service.
 *   Default: { maxRetries: 3, delayMs: 500 }
 *
 * shouldRetry(statusCode: number, attempt: number, path: string): boolean
 *   Determine if request should be retried for given status. `path` is the
 *   upstream path, for adapters whose retry policy depends on what was asked for.
 *   Default: retry on 5xx errors and 429
 *
 * getTimeout(): number
 *   Request timeout in milliseconds.
 *   Default: 30000 (30 seconds)
 *
 * getErrorFallback(): string | undefined
 *   If defined, ProxyService returns a placeholder SVG instead of JSON errors
 *   on upstream failure. Use for image-serving proxies (Reddit, Komga, Immich).
 *   Return 'svg' to opt in. Omit to get default JSON error behavior.
 *
 * getFallbackPath(path: string, statusCode: number): string | null
 *   On a 4xx, return an alternate upstream path to try instead, for upstreams
 *   that advertise an asset at one path and serve it at another. Retried once,
 *   with auth re-applied; a fallback never gets its own fallback. Return null
 *   (the default) to let the error stand.
 *
 * getErrorReplacement(path: string, statusCode: number): { status, headers?, body } | null
 *   On a 4xx/5xx (after retries and any fallback), answer with this status and
 *   JSON body instead of piping the upstream error through — for upstreams whose
 *   status misleads the client (Plex's 404 for a file it cannot READ becomes
 *   503 source-unreadable). Return null (the default) to pass the error through.
 *
 * allowsPath(path: string): boolean
 *   When defined, a request whose (transformed) path it rejects answers 404
 *   without reaching the upstream. For adapters whose credential reaches more
 *   than the proxy should expose (a Plex account token on plex.tv).
 *   Default: every path is forwarded.
 *
 * getBodyRewriter(path: string): ((text: string) => string) | null
 *   For a path whose 2xx body must be changed before it reaches the client,
 *   return a text → text function. ProxyService then asks the upstream for an
 *   uncompressed body, buffers it, rewrites it and sends it with a recomputed
 *   content-length (a rewriter that throws becomes a 502, never the original
 *   bytes). For small text documents only, such as HLS playlists whose URLs
 *   carry the upstream credential. Return null (the default) to stream as-is.
 *
 * isMeteredStreamPath(path: string): boolean
 *   A long media transfer (a direct-play file) that gets `proxy.stream.*`
 *   delivery telemetry. Default: nothing is metered.
 *
 * classifyMeteredPath(path: string):
 *     { kind: 'stream' }
 *   | { kind: 'segment', sessionKey, track, index, mediaSeconds, mediaSecondsSource }
 *   | null
 *   Supersedes isMeteredStreamPath when defined. 'segment' is one numbered
 *   media segment of a segmented (HLS/DASH) session: ProxyService aggregates
 *   them per sessionKey+track into `proxy.transcode.*` rows (see
 *   segmentDeliveryMeter). `mediaSeconds` is the segment's media length when
 *   the adapter knows it, else null; `mediaSecondsSource` says how it knows.
 *   Init headers and playlists are not segments.
 */

export const IProxyAdapter = {
  // Required
  getServiceName() {},
  getBaseUrl() {},
  isConfigured() {},

  // Optional (have defaults in ProxyService)
  getAuthHeaders() { return null; },
  getAuthParams() { return null; },
  transformPath(path) { return path; },
  getRetryConfig() { return { maxRetries: 3, delayMs: 500 }; },
  shouldRetry(statusCode, attempt) { return statusCode >= 500 || statusCode === 429; },
  getTimeout() { return 30000; },
  getFallbackPath(path, statusCode) { return null; },
  getErrorReplacement(path, statusCode) { return null; },
  getBodyRewriter(path) { return null; }
};

export default { IProxyAdapter, isProxyAdapter };
