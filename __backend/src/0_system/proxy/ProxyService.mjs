/**
 * ProxyService - Generic HTTP proxy with retry logic
 *
 * Provides a reusable proxy service that can forward requests to
 * any external service using an IProxyAdapter for configuration.
 *
 * Features:
 * - Authentication injection (headers or query params)
 * - Configurable retry with exponential backoff
 * - Request/response streaming
 * - Timeout handling
 *
 * @module infrastructure/proxy
 */

import http from 'http';
import https from 'https';
import { URL } from 'url';
import { sendPlaceholderSvg } from './placeholders.mjs';
import { createStreamTransferMeter } from './streamTransferMeter.mjs';
import { createSegmentDeliveryMeter } from './segmentDeliveryMeter.mjs';

const SEGMENT_SWEEP_EVERY_MS = 15_000;

/** Who asked: the client address behind NPM and its user agent. */
function clientOf(req) {
  const xff = String(req.headers?.['x-forwarded-for'] || '').split(',')[0].trim();
  return {
    client: req.headers?.['x-real-ip'] || xff || req.socket?.remoteAddress || null,
    userAgent: String(req.headers?.['user-agent'] || '').slice(0, 160) || null,
  };
}

/**
 * ProxyService class
 */
export class ProxyService {
  #adapters = new Map();
  #logger;
  #request;
  #errorReplacedListeners = [];
  #segmentMeterOptions;
  #segmentMeter = null;
  #segmentSweepTimer = null;

  /**
   * @param {Object} [options]
   * @param {Object} [options.logger] - Logger instance
   * @param {Function} [options.request] - Optional upstream request port; defaults to the native protocol property call
   * @param {Object} [options.segmentMeterOptions] - Overrides for the transcode segment meter (tests)
   */
  constructor(options = {}) {
    this.#logger = options.logger || console;
    this.#segmentMeterOptions = options.segmentMeterOptions || {};
    this.#request = options.request ?? ((protocol, requestOptions, onResponse) => protocol.request(requestOptions, onResponse));
  }

  /**
   * Be told when an upstream error is replaced (see getErrorReplacement). The
   * listener runs after the response is sent and must not throw; a slow or
   * failing listener never touches the request.
   * @param {(event: {service: string, path: string, statusCode: number, reason: string|null}) => void} listener
   */
  onErrorReplaced(listener) {
    if (typeof listener === 'function') this.#errorReplacedListeners.push(listener);
  }

  /**
   * Register a proxy adapter
   * @param {import('./IProxyAdapter.mjs').IProxyAdapter} adapter
   */
  register(adapter) {
    const name = adapter.getServiceName();
    this.#adapters.set(name, adapter);
    this.#logger.debug?.('proxy.adapter.registered', { service: name });
  }

  /**
   * Get a registered adapter
   * @param {string} serviceName
   * @returns {import('./IProxyAdapter.mjs').IProxyAdapter | null}
   */
  getAdapter(serviceName) {
    return this.#adapters.get(serviceName) || null;
  }

  /**
   * Check if a service is configured
   * @param {string} serviceName
   * @returns {boolean}
   */
  isConfigured(serviceName) {
    const adapter = this.#adapters.get(serviceName);
    return adapter ? adapter.isConfigured() : false;
  }

  /**
   * List all registered services
   * @returns {string[]}
   */
  getServices() {
    return Array.from(this.#adapters.keys());
  }

  /**
   * Proxy a request to an external service
   * @param {string} serviceName - Service to proxy to
   * @param {Object} req - Express request object
   * @param {Object} res - Express response object
   * @returns {Promise<void>}
   */
  async proxy(serviceName, req, res) {
    const adapter = this.#adapters.get(serviceName);
    if (!adapter) {
      res.status(404).json({ error: `Unknown service: ${serviceName}` });
      return;
    }

    if (!adapter.isConfigured()) {
      res.status(503).json({ error: `Service not configured: ${serviceName}` });
      return;
    }

    // An adapter can confine its credential to the paths it exists to serve.
    if (typeof adapter.allowsPath === 'function') {
      const path = adapter.transformPath?.(req.url) || req.url;
      if (!adapter.allowsPath(path)) {
        this.#logger.warn?.('proxy.path-refused', { service: serviceName, path: String(path).split('?')[0] });
        res.status(404).json({ error: 'Not found', service: serviceName });
        return;
      }
    }

    const retryConfig = adapter.getRetryConfig?.() || { maxRetries: 3, delayMs: 500 };
    const timeout = adapter.getTimeout?.() || 30000;

    await this.#proxyWithRetry(adapter, req, res, retryConfig, timeout, 0);
  }

  /**
   * Delivery-rate telemetry for a long media transfer (see streamTransferMeter).
   * `proxy.stream.progress` every 30 s while open, `proxy.stream.transfer` at
   * the end: kbps plus the share of time the CLIENT side held the upstream back
   * (pipe backpressure), which tells a slow client link from a slow upstream.
   * Never throws into the pipe.
   * @private
   */
  #meterStream(adapter, req, proxyRes, res, path, serviceName, requestStartedAtMs) {
    try {
      const kind = typeof adapter.classifyMeteredPath === 'function'
        ? adapter.classifyMeteredPath(path)
        : (typeof adapter.isMeteredStreamPath === 'function' && adapter.isMeteredStreamPath(path) ? { kind: 'stream' } : null);
      if (kind?.kind === 'segment') {
        this.#meterSegment(kind, req, proxyRes, res, serviceName, requestStartedAtMs);
        return;
      }
      if (kind?.kind !== 'stream') return;
      const meter = createStreamTransferMeter();
      const base = {
        service: serviceName,
        part: String(path).split('?')[0].replace(/^.*\/library\/parts\//, ''),
        range: req.headers?.range || null,
        ...clientOf(req),
      };
      proxyRes.on('data', (chunk) => {
        meter.data(chunk.length);
        const row = meter.progressIfDue();
        if (row) this.#logger.info?.('proxy.stream.progress', { ...base, ...row });
      });
      proxyRes.on('pause', () => meter.pause());
      proxyRes.on('resume', () => meter.resume());
      let done = false;
      const finish = (completed) => {
        if (done) return;
        done = true;
        const summary = meter.summary({ completed });
        if (summary) this.#logger.info?.('proxy.stream.transfer', { ...base, ...summary });
      };
      proxyRes.on('end', () => finish(true));
      res.on('close', () => finish(res.writableFinished));
    } catch (error) {
      this.#logger.warn?.('proxy.stream.meter-failed', { error: error?.message });
    }
  }

  /**
   * Per-session delivery telemetry for transcode media segments (see
   * segmentDeliveryMeter): `proxy.transcode.progress` at most every 30 s and
   * `proxy.transcode.transfer` once the session goes idle. The adapter names
   * the segment (`classifyMeteredPath`); only 2xx responses count. Never
   * throws into the pipe.
   * @private
   */
  #meterSegment(seg, req, proxyRes, res, serviceName, requestStartedAtMs) {
    const status = proxyRes.statusCode;
    if (!(status >= 200 && status < 300)) return;
    const handle = this.#getSegmentMeter().start({
      key: `${serviceName}:${seg.sessionKey}:${seg.track ?? ''}`,
      index: seg.index,
      mediaSeconds: seg.mediaSeconds ?? null,
      mediaSecondsSource: seg.mediaSecondsSource ?? null,
      requestStartedAtMs,
      base: { service: serviceName, sessionKey: seg.sessionKey, track: seg.track ?? null, ...clientOf(req) },
    });
    proxyRes.on('data', (chunk) => handle.data(chunk.length));
    proxyRes.on('end', () => handle.end({ completed: true }));
    res.on('close', () => handle.end({ completed: res.writableFinished }));
  }

  /** @private */
  #getSegmentMeter() {
    if (this.#segmentMeter) return this.#segmentMeter;
    this.#segmentMeter = createSegmentDeliveryMeter({
      ...this.#segmentMeterOptions,
      onRow: (event, row) => this.#logger.info?.(event, row),
    });
    this.#segmentSweepTimer = setInterval(() => {
      try { this.#segmentMeter.sweep(); } catch (error) {
        this.#logger.warn?.('proxy.transcode.meter-failed', { error: error?.message });
      }
    }, SEGMENT_SWEEP_EVERY_MS);
    this.#segmentSweepTimer.unref?.();
    return this.#segmentMeter;
  }

  /**
   * Proxy with retry logic
   * @param {string|null} [pathOverride] - Upstream path to fetch INSTEAD of the
   *   one derived from `req.url`. Set only when re-issuing against an adapter's
   *   `getFallbackPath()`; its presence is also what stops a fallback chaining
   *   into another fallback.
   * @private
   */
  async #proxyWithRetry(adapter, req, res, retryConfig, timeout, attempt, pathOverride = null) {
    const serviceName = adapter.getServiceName();
    // The client already hung up (a <video> that moved on, a remount that
    // swapped its src): nothing to fetch for, and a retry would only open
    // another upstream stream nobody reads.
    if (res.destroyed || res.writableEnded) return;
    const baseUrl = adapter.getBaseUrl();
    const path = pathOverride ?? (adapter.transformPath?.(req.url) || req.url);

    // Build target URL
    const targetUrl = new URL(path, baseUrl);

    // Add auth params if provided
    const authParams = adapter.getAuthParams?.();
    if (authParams) {
      for (const [key, value] of Object.entries(authParams)) {
        if (!targetUrl.searchParams.has(key)) {
          targetUrl.searchParams.set(key, value);
        }
      }
    }

    // Build headers
    const headers = { ...req.headers };
    delete headers.host; // Don't forward host header

    // A body the adapter rewrites must arrive as plain text: ask the upstream
    // not to compress it rather than decoding every encoding here.
    const rewritesBody = typeof adapter.getBodyRewriter === 'function' && adapter.getBodyRewriter(path) != null;
    if (rewritesBody) delete headers['accept-encoding'];

    // Add auth headers if provided
    const authHeaders = adapter.getAuthHeaders?.();
    if (authHeaders) {
      Object.assign(headers, authHeaders);
    }

    const protocol = targetUrl.protocol === 'https:' ? https : http;

    const options = {
      hostname: targetUrl.hostname,
      port: targetUrl.port || (targetUrl.protocol === 'https:' ? 443 : 80),
      path: targetUrl.pathname + targetUrl.search,
      method: req.method,
      headers,
      timeout
    };

    return new Promise((resolve) => {
      // When the client disconnects, abort the upstream request too. Without
      // this an abandoned media stream kept pulling from Plex until the 60s
      // timeout — on 2026-09-28 the Player's remounts left ~2.9 GB of such
      // orphaned transfers competing with the stream actually being watched.
      let clientClosed = false;
      const onClientClose = () => {
        if (res.writableFinished) return;
        clientClosed = true;
        this.#logger.debug?.('proxy.client-closed', { service: serviceName, attempt });
        proxyReq.destroy();
        resolve();
      };
      res.once('close', onClientClose);

      const requestStartedAtMs = Date.now();
      // Which request failed, for the error lines. Pathname only: the query
      // string carries the upstream credential the adapter added.
      const requestIdentity = () => ({
        target: targetUrl.pathname,
        method: req.method,
        deviceId: req.deviceId ?? null,
        elapsedMs: Date.now() - requestStartedAtMs,
      });
      const proxyReq = this.#request(protocol, options, (proxyRes) => {
        const statusCode = proxyRes.statusCode;
        // Stop watching the client once the upstream body is fully delivered.
        proxyRes.once('end', () => res.removeListener('close', onClientClose));

        // Check if should retry
        const shouldRetry = adapter.shouldRetry?.(statusCode, attempt, path) ??
          (statusCode >= 500 || statusCode === 429);

        if (shouldRetry && attempt < retryConfig.maxRetries) {
          this.#logger.debug?.('proxy.retry', {
            service: serviceName,
            statusCode,
            attempt: attempt + 1,
            maxRetries: retryConfig.maxRetries
          });

          // Consume response to free up connection
          proxyRes.resume();
          res.removeListener('close', onClientClose);

          setTimeout(() => {
            this.#proxyWithRetry(adapter, req, res, retryConfig, timeout, attempt + 1)
              .then(resolve);
          }, retryConfig.delayMs);
          return;
        }

        // Follow upstream redirects internally (opt-in via getMaxRedirects).
        // Immich's `?size=fullsize` 302-redirects to `?size=preview` when
        // full-size generation is disabled; the relative Location would
        // otherwise resolve against the app origin and return HTML (a blank
        // <img>). Following it server-side keeps the response an actual image.
        const maxRedirects = adapter.getMaxRedirects?.() ?? 0;
        const isRedirect = [301, 302, 303, 307, 308].includes(statusCode);
        if (maxRedirects > 0 && isRedirect && proxyRes.headers.location) {
          proxyRes.resume(); // discard redirect body
          this.#followRedirect(
            adapter, proxyRes.headers.location, headers, timeout, res, maxRedirects
          ).then(resolve);
          return;
        }

        // An upstream can advertise an asset at one path and serve it at
        // another: a Plex playlist whose thumb field is set but whose image file
        // is gone still has its auto-composite. Give the adapter one chance to
        // name where the asset actually lives before this becomes an error.
        // `pathOverride` guards the recursion — a fallback gets no fallback.
        if (statusCode >= 400 && !pathOverride) {
          const fallbackPath = adapter.getFallbackPath?.(path, statusCode);
          if (fallbackPath) {
            proxyRes.resume(); // discard the miss
            this.#logger.debug?.('proxy.fallbackPath', {
              service: serviceName,
              statusCode,
              from: path,
              to: fallbackPath,
            });
            this.#proxyWithRetry(adapter, req, res, retryConfig, timeout, 0, fallbackPath)
              .then(resolve);
            return;
          }
        }

        // An adapter can say an upstream error means something other than what
        // its status says — Plex answers 404 for a media file it exists-but-
        // cannot-read (the NAS zeroed its mode), and a 404 tells the player
        // "gone for good". See PlexProxyAdapter.getErrorReplacement.
        if (statusCode >= 400 && !res.headersSent) {
          const replacement = adapter.getErrorReplacement?.(path, statusCode);
          if (replacement) {
            proxyRes.resume(); // discard upstream error body
            this.#logger.warn?.('proxy.error-replaced', {
              service: serviceName,
              statusCode,
              replacedWith: replacement.status,
              reason: replacement.body?.reason ?? null,
              attempt,
            });
            res.writeHead(replacement.status, {
              'content-type': 'application/json',
              ...(replacement.headers || {}),
            });
            res.end(JSON.stringify(replacement.body ?? {}));
            resolve();
            const event = {
              service: serviceName, path, statusCode, reason: replacement.body?.reason ?? null,
            };
            for (const listener of this.#errorReplacedListeners) {
              try { listener(event); } catch (error) {
                this.#logger.warn?.('proxy.error-replaced.listener-failed', { error: error.message });
              }
            }
            return;
          }
        }

        // Forward response — or fall back to placeholder SVG for image proxies
        const isImageProxy = typeof adapter.getErrorFallback === 'function';
        if (statusCode >= 400 && isImageProxy) {
          proxyRes.resume(); // discard upstream error body
          this.#logger.warn?.('proxy.imageFallback', {
            service: serviceName,
            statusCode,
            target: targetUrl.pathname,
          });
          sendPlaceholderSvg(res);
          resolve();
          return;
        }

        // An adapter can rewrite a successful text body before it leaves (an
        // HLS playlist whose URLs carry the upstream credential). Buffered, so
        // only for small documents; the adapter decides which paths qualify.
        const rewriter = statusCode >= 200 && statusCode < 300 ? adapter.getBodyRewriter?.(path) : null;
        if (typeof rewriter === 'function' && !res.headersSent) {
          this.#sendRewrittenBody(adapter, req, proxyRes, res, rewriter, statusCode, serviceName).then(resolve);
          return;
        }

        if (!res.headersSent) {
          const responseHeaders = { ...proxyRes.headers };

          // Let adapters inject/override response headers (e.g. Cache-Control)
          const cacheHeaders = adapter.getResponseHeaders?.(req.url, statusCode, responseHeaders);
          if (cacheHeaders) {
            Object.assign(responseHeaders, cacheHeaders);
          }

          res.writeHead(statusCode, responseHeaders);
        }
        this.#meterStream(adapter, req, proxyRes, res, path, serviceName, requestStartedAtMs);
        proxyRes.pipe(res);
        proxyRes.on('end', resolve);
      });

      const isImageProxy = typeof adapter.getErrorFallback === 'function';

      proxyReq.on('error', (err) => {
        if (clientClosed) return; // our own abort after the client left
        this.#logger.error?.('proxy.error', {
          service: serviceName,
          error: err.message,
          attempt,
          ...requestIdentity(),
        });

        if (isImageProxy) {
          sendPlaceholderSvg(res);
        } else if (!res.headersSent) {
          res.status(502).json({
            error: 'Proxy error',
            service: serviceName,
            details: err.message
          });
        }
        resolve();
      });

      proxyReq.on('timeout', () => {
        proxyReq.destroy();
        this.#logger.error?.('proxy.timeout', {
          service: serviceName,
          // `reason`/`target` say WHAT timed out: before 2026-11-28 this line
          // carried only the service, and 1,800 Plex timeouts in two days
          // could not be traced to an item or a screen.
          reason: 'upstream-timeout',
          timeout,
          attempt,
          ...requestIdentity(),
        });

        if (isImageProxy) {
          sendPlaceholderSvg(res);
        } else if (!res.headersSent) {
          res.status(504).json({
            error: 'Gateway timeout',
            service: serviceName
          });
        }
        resolve();
      });

      // Pipe request body for POST/PUT/PATCH
      if (['POST', 'PUT', 'PATCH'].includes(req.method)) {
        req.pipe(proxyReq);
      } else {
        proxyReq.end();
      }
    });
  }

  /**
   * Buffer an upstream body, pass it through the adapter's rewriter and send
   * the result. A rewriter that throws turns into a 502: forwarding the
   * original bytes would leak whatever the rewrite exists to remove.
   * @private
   */
  #sendRewrittenBody(adapter, req, proxyRes, res, rewriter, statusCode, serviceName) {
    return new Promise((resolve) => {
      const chunks = [];
      proxyRes.on('data', (chunk) => chunks.push(chunk));
      proxyRes.on('error', (error) => {
        this.#logger.error?.('proxy.rewrite.upstream-error', { service: serviceName, error: error.message });
        if (!res.headersSent) res.status(502).json({ error: 'Proxy error', service: serviceName });
        resolve();
      });
      proxyRes.on('end', () => {
        if (res.destroyed || res.writableEnded) return resolve();
        let body;
        try {
          body = Buffer.from(String(rewriter(Buffer.concat(chunks).toString('utf8'))), 'utf8');
        } catch (error) {
          this.#logger.error?.('proxy.rewrite.failed', { service: serviceName, error: error.message });
          res.status(502).json({ error: 'Proxy rewrite failed', service: serviceName });
          return resolve();
        }
        const responseHeaders = { ...proxyRes.headers };
        delete responseHeaders['content-length'];
        delete responseHeaders['content-encoding'];
        delete responseHeaders['transfer-encoding'];
        delete responseHeaders.etag;
        const extra = adapter.getResponseHeaders?.(req.url, statusCode, responseHeaders);
        if (extra) Object.assign(responseHeaders, extra);
        responseHeaders['content-length'] = String(body.length);
        res.writeHead(statusCode, responseHeaders);
        res.end(body);
        resolve();
      });
    });
  }

  /**
   * Follow an upstream redirect server-side (GET), resolving the Location
   * against the adapter's base URL and re-applying auth. Recurses up to
   * `depth` hops, then pipes the final response. Used so redirects that
   * point back at the upstream (e.g. Immich size fallbacks) don't leak a
   * relative Location to the browser. Reuses the image-proxy SVG fallback.
   * @private
   */
  #followRedirect(adapter, location, reqHeaders, timeout, res, depth) {
    const serviceName = adapter.getServiceName();
    const targetUrl = new URL(location, adapter.getBaseUrl());

    const headers = { ...reqHeaders };
    delete headers.host;
    const authHeaders = adapter.getAuthHeaders?.();
    if (authHeaders) Object.assign(headers, authHeaders);

    const protocol = targetUrl.protocol === 'https:' ? https : http;
    const isImageProxy = typeof adapter.getErrorFallback === 'function';
    const failover = () => {
      if (isImageProxy) sendPlaceholderSvg(res);
      else if (!res.headersSent) res.status(502).json({ error: 'Proxy error', service: serviceName });
    };

    return new Promise((resolve) => {
      const requestStartedAtMs = Date.now();
      const proxyReq = this.#request(protocol, {
        hostname: targetUrl.hostname,
        port: targetUrl.port || (targetUrl.protocol === 'https:' ? 443 : 80),
        path: targetUrl.pathname + targetUrl.search,
        method: 'GET',
        headers,
        timeout,
      }, (proxyRes) => {
        const statusCode = proxyRes.statusCode;

        if ([301, 302, 303, 307, 308].includes(statusCode) && proxyRes.headers.location && depth > 1) {
          proxyRes.resume();
          this.#followRedirect(adapter, proxyRes.headers.location, reqHeaders, timeout, res, depth - 1)
            .then(resolve);
          return;
        }

        if (statusCode >= 400 && isImageProxy) {
          proxyRes.resume();
          this.#logger.warn?.('proxy.imageFallback', { service: serviceName, statusCode, target: targetUrl.pathname });
          sendPlaceholderSvg(res);
          resolve();
          return;
        }

        if (!res.headersSent) {
          const responseHeaders = { ...proxyRes.headers };
          const cacheHeaders = adapter.getResponseHeaders?.(targetUrl.pathname + targetUrl.search, statusCode, responseHeaders);
          if (cacheHeaders) Object.assign(responseHeaders, cacheHeaders);
          res.writeHead(statusCode, responseHeaders);
        }
        // No `req` here: the meter only reads headers, which are the client's own.
        this.#meterStream(adapter, { headers: reqHeaders }, proxyRes, res, targetUrl.pathname, serviceName, requestStartedAtMs);
        proxyRes.pipe(res);
        proxyRes.on('end', resolve);
      });

      proxyReq.on('error', (err) => {
        this.#logger.error?.('proxy.redirectError', { service: serviceName, error: err.message });
        failover();
        resolve();
      });
      proxyReq.on('timeout', () => {
        proxyReq.destroy();
        this.#logger.error?.('proxy.redirectTimeout', { service: serviceName, timeout });
        failover();
        resolve();
      });
      proxyReq.end();
    });
  }

  /**
   * Create Express middleware for a service
   * @param {string} serviceName
   * @returns {Function} Express middleware
   */
  createMiddleware(serviceName) {
    return async (req, res) => {
      await this.proxy(serviceName, req, res);
    };
  }
}

/**
 * Create a ProxyService instance
 * @param {Object} [options]
 * @returns {ProxyService}
 */
export function createProxyService(options = {}) {
  return new ProxyService(options);
}

export default ProxyService;
