import express from 'express';
import { asyncHandler, errorHandlerMiddleware } from '#system/http/middleware/index.mjs';
import { statLocalFileResource, streamMediaResourceWithRanges } from '#system/http/streamFile.mjs';
import { sendPlaceholderSvg } from '#system/proxy/placeholders.mjs';
import { splatPath } from '#api/utils/wildcard.mjs';
import { parseStreamParams } from '#shared-contracts/media/playerFeatures.mjs';
import { parseSidecarParams } from '#shared-contracts/media/subtitles.mjs';
import { normalizePlaybackQuality } from '#shared-contracts/media/playbackQuality.mjs';

const LONG_CACHE = 'public, max-age=31536000';
const IMMUTABLE_CACHE = 'public, max-age=31536000, immutable';
// The media tree holds hand-swapped UX assets (sounds, gifs, menu art) that
// keep their filename when replaced. A year-long max-age pinned a replaced
// fireball.mp3 in the garage kiosk's cache; revalidating costs a 304.
const REVALIDATE_CACHE = 'public, no-cache';

function waitForDrainOrClose(res) {
  if (res.destroyed) return Promise.resolve('close');
  return new Promise((resolve) => {
    const finish = (event) => {
      res.off('drain', onDrain);
      res.off('close', onClose);
      resolve(event);
    };
    const onDrain = () => finish('drain');
    const onClose = () => finish('close');
    res.once('drain', onDrain);
    res.once('close', onClose);
  });
}

/** Build HTTP passthrough handlers at composition time; these are not ports. */
export function createProxyPassthroughHandlers(proxyService) {
  const bind = (service) => proxyService?.isConfigured?.(service)
    ? (req, res) => proxyService.proxy(service, req, res)
    : null;
  return {
    plex: bind('plex'),
    plexLive: bind('plex-live'),
    plexLiveArt: bind('plex-live-art'),
    immich: bind('immich'),
    // Additional Immich servers, keyed by service name (e.g. a family archive).
    immichInstances: Object.fromEntries(
      (proxyService?.getServices?.() || [])
        .filter((name) => name !== 'immich' && proxyService.getAdapter?.(name)?.kind === 'immich')
        .map((name) => [name, bind(name)])
    ),
    reddit: bind('reddit'),
    komga: bind('komga'),
    audiobookshelf: bind('audiobookshelf'),
  };
}

/** Create the HTTP translation layer for proxy operations. */
export function createProxyRouter(config = {}) {
  const router = express.Router();
  const {
    proxyMediaService,
    mintPlaybackStream,
    getSubtitleSidecar = null,
    compositeHeroService,
    remoteThumbnailService = null,
    dynamicStreamService,
    libbyStreamService = null,
    libbyCoverService = null,
    passthroughHandlers = {},
    logger = console,
  } = config;

  router.get('/libby/cover/:cardId/:titleId', asyncHandler(async (req, res) => {
    if (!libbyCoverService) return res.status(503).json({ error: 'Libby cover proxy not configured' });
    const controller = new AbortController();
    let result;
    let reader;
    let cancellation;
    let bodyComplete = false;
    const cancelReader = () => {
      if (reader && !cancellation) cancellation = reader.cancel().catch(() => {});
      return cancellation;
    };
    const abort = () => { controller.abort(); void cancelReader(); };
    req.once('aborted', abort);
    res.once('close', abort);
    try {
      result = await libbyCoverService.open({ cardId: req.params.cardId, titleId: req.params.titleId, signal: controller.signal });
      if (controller.signal.aborted || res.destroyed) return;
      if (result.kind === 'gone') return res.status(410).json({ error: 'Libby loan is no longer available' });
      if (result.kind === 'credential_unavailable') return res.status(401).json({ error: 'Libby authentication unavailable' });
      if (result.kind !== 'opened') return res.status(502).json({ error: 'Libby cover upstream unavailable' });
      res.status(200).set({
        'Content-Type': result.contentType,
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      if (result.contentLength != null) res.set('Content-Length', result.contentLength);
      reader = result.body.getReader();
      while (!controller.signal.aborted) {
        const { done, value } = await reader.read();
        if (done) { bodyComplete = true; break; }
        if (controller.signal.aborted) break;
        if (!res.write(Buffer.from(value)) && await waitForDrainOrClose(res) === 'close') break;
      }
      if (!res.destroyed) res.end();
    } catch {
      logger.warn?.('libby.cover.relay_failed', { reason: 'stream_unavailable' });
      if (!res.destroyed) {
        if (res.headersSent) res.destroy();
        else res.status(502).json({ error: 'Libby cover upstream unavailable' });
      }
    } finally {
      req.off('aborted', abort);
      res.off('close', abort);
      if (reader) {
        if (!bodyComplete) await cancelReader();
        else await cancellation;
        reader.releaseLock();
      } else if (result?.body) await result.body.cancel().catch(() => {});
      await result?.cleanup?.();
    }
  }));

  router.get('/libby/stream/:handle', asyncHandler(async (req, res) => {
    if (!libbyStreamService) {
      return res.status(503).json({ error: 'Libby stream proxy not configured' });
    }

    const controller = new AbortController();
    const abort = () => controller.abort();
    req.once('aborted', abort);
    res.once('close', abort);
    let result;
    let reader;
    let bodyComplete = false;
    try {
      result = await libbyStreamService.open({
        handle: req.params.handle,
        method: req.method,
        range: req.headers.range ?? null,
        signal: controller.signal,
      });

      if (result.kind === 'gone') {
        return res.status(410).json({ error: 'Libby loan or stream lease is no longer available' });
      }
      if (result.kind === 'invalid_range') {
        return res.status(416).json({ error: 'Invalid byte range' });
      }
      if (result.kind === 'range_not_satisfiable') {
        if (result.contentRange) res.set('Content-Range', result.contentRange);
        return res.status(416).json({ error: 'Byte range not satisfiable' });
      }
      if (result.kind === 'credential_unavailable') {
        return res.status(401).json({ error: 'Libby authentication unavailable' });
      }
      if (result.kind !== 'opened') {
        return res.status(502).json({ error: 'Libby audio upstream unavailable' });
      }

      res.status(result.status);
      res.set({
        'Content-Type': result.contentType,
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      if (result.contentLength) res.set('Content-Length', result.contentLength);
      if (result.contentRange) res.set('Content-Range', result.contentRange);
      if (result.acceptRanges) res.set('Accept-Ranges', result.acceptRanges);
      if (result.etag) res.set('ETag', result.etag);
      if (result.lastModified) res.set('Last-Modified', result.lastModified);
      if (!result.body) return res.end();

      reader = result.body.getReader();
      while (true) {
        const { done, value } = await reader.read();
        if (done) { bodyComplete = true; break; }
        if (!res.write(Buffer.from(value)) && await waitForDrainOrClose(res) === 'close') break;
      }
      if (!res.destroyed) return res.end();
    } finally {
      req.off('aborted', abort);
      res.off('close', abort);
      if (reader && !bodyComplete) await reader.cancel().catch(() => {});
      result?.cleanup?.();
    }
  }));

  async function sendAudio(req, res, result) {
    if (result.kind !== 'audio_stream') {
      return res.status(422).json({ error: 'Audio rendition unavailable' });
    }
    const headers = { 'Content-Type': 'audio/mpeg', 'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff' };
    if (req.method === 'HEAD') return res.set(headers).end();
    const controller = new AbortController();
    res.once('close', () => controller.abort());
    const audio = await result.open(controller.signal);
    if (!audio) return res.status(503).json({ error: 'Audio rendition capacity unavailable' });
    audio.once('error', error => {
      if (res.destroyed) return;
      if (res.headersSent) res.destroy(error);
      else res.type('json').status(502).json({ error: 'Audio rendition failed' });
    });
    res.set(headers);
    return audio.pipe(res);
  }

  router.get('/audio/:source/*splat', asyncHandler(async (req, res) => {
    if (req.query.stream !== 'audio') return res.status(400).json({ error: 'Expected an audio stream' });
    const controller = new AbortController();
    res.once('close', () => controller.abort());
    const result = await proxyMediaService.getProviderAudio(req.params.source, splatPath(req), controller.signal);
    return sendAudio(req, res, result);
  }));

  router.get('/media/stream/*splat', asyncHandler(async (req, res) => {
    const stream = req.query.stream === 'audio' ? 'audio' : undefined;
    const result = await proxyMediaService.getContentMedia(splatPath(req), stream ? { stream } : undefined);
    if (stream) return sendAudio(req, res, result);
    if (result.kind === 'unconfigured') {
      return res.status(404).json({ error: 'Media adapter not configured' });
    }
    if (result.kind === 'not_found') return res.status(404).json({ error: 'File not found' });
    if (result.kind === 'archive_error') {
      return res.status(422).json({ error: 'Could not decompress .mxl score' });
    }
    if (result.kind === 'document') {
      res.set({
        'Content-Type': 'application/vnd.recordare.musicxml+xml; charset=utf-8',
        'Cache-Control': LONG_CACHE,
        'X-Content-Type-Options': 'nosniff',
        'Access-Control-Allow-Origin': '*',
      });
      return res.send(result.body);
    }
    return streamMediaResourceWithRanges(req, res, result.resource, {
      'Cache-Control': LONG_CACHE,
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Access-Control-Allow-Origin': '*',
    });
  }));

  router.get('/plex/stream/:ratingKey', asyncHandler(async (req, res) => {
    const ratingKey = req.params.ratingKey;
    const startOffset = Number.parseInt(req.query.offset) || 0;
    const session = typeof req.query.session === 'string' && req.query.session
      ? req.query.session
      : null;
    // RQ-STEER-14: the person's audio/subtitle choice, when the stream URL carries one.
    const tracks = parseStreamParams(req.query);
    const quality = normalizePlaybackQuality(req.query);
    const result = await mintPlaybackStream.execute({ ratingKey, startOffset, session, ...quality, ...(tracks ? { tracks } : {}) });
    if (result.kind === 'unconfigured') {
      return res.status(404).json({ error: 'Plex adapter not configured' });
    }
    if (result.kind === 'not_found') {
      // A failure reaching Plex (its metadata could not be fetched) is not "this item
      // does not exist": say try again, so a downloader or player retries rather than
      // marking the track gone from the library.
      if (result.reason === 'transient') {
        res.set('Retry-After', '10');
        return res.status(503).json({ error: 'Media server did not answer', ratingKey, reason: 'transient', retryable: true });
      }
      return res.status(404).json({
        error: 'Could not generate stream URL',
        ratingKey,
        reason: result.reason,
      });
    }
    return res.redirect(result.url);
  }));

  // A text subtitle stream as WebVTT (sidecar), drawn by the Player over the
  // picture: choosing it never re-mints or burns. Image subtitles answer 415
  // (they can only be burned). Auth to the media server stays server-side.
  router.get('/plex/subtitles/:ratingKey/:streamId', asyncHandler(async (req, res) => {
    const ids = parseSidecarParams(req.params);
    if (!ids) return res.status(400).json({ error: 'ratingKey and streamId must be numeric ids' });
    if (!getSubtitleSidecar) return res.status(404).json({ error: 'Subtitle sidecar not configured' });
    const result = await getSubtitleSidecar.execute(ids);
    if (result.kind === 'found') {
      res.set({
        'Content-Type': 'text/vtt; charset=utf-8',
        'Cache-Control': 'private, max-age=3600',
        'X-Content-Type-Options': 'nosniff',
        'Access-Control-Allow-Origin': '*',
      });
      return res.send(result.vtt);
    }
    if (result.kind === 'unsupported') return res.status(415).json({ error: 'Image subtitle: burn only', ...ids, reason: result.reason });
    if (result.kind === 'unconfigured') return res.status(404).json({ error: 'Plex adapter not configured' });
    if (result.kind === 'transient') {
      res.set('Retry-After', '10');
      return res.status(503).json({ error: 'Media server did not answer', ...ids, reason: result.reason, retryable: true });
    }
    return res.status(404).json({ error: 'Subtitle not found', ...ids, reason: result.reason ?? null });
  }));

  router.get('/local-content/stream/:type/*splat', asyncHandler(async (req, res) => {
    const type = req.params.type;
    const relativePath = splatPath(req);
    if (req.query.stream === 'audio') return sendLocalContentAudio(req, res, type, relativePath);
    const result = await proxyMediaService.getLocalContentMedia({ type, mediaRef: relativePath });
    if (result.kind === 'unconfigured') {
      return res.status(503).json({ error: 'LocalContent adapter not configured' });
    }
    if (result.kind === 'invalid_type') {
      return res.status(400).json({ error: `Unknown content type: ${type}` });
    }
    if (result.kind === 'not_found') {
      return res.status(404).json({ error: 'Media file not found', type, path: relativePath });
    }
    if (result.kind === 'disk_missing') {
      return res.status(404).json({ error: 'Media file not found on disk', path: result.path });
    }
    return streamMediaResourceWithRanges(req, res, result.resource, {
      'Cache-Control': LONG_CACHE,
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Access-Control-Allow-Origin': '*',
    });
  }));

  // A talk's sound alone (spec 7.6): the mp4's audio track stream-copied into a
  // cached .m4a, same timeline as the mp4, served with ranges (Keep downloads it,
  // Read plays it). Only talks have one.
  async function sendLocalContentAudio(req, res, type, relativePath) {
    if (type !== 'talk') return res.status(422).json({ error: 'no_audio_rendition' });
    let resource = null;
    try {
      const file = await proxyMediaService.getLocalContentAudio({ type, mediaRef: relativePath });
      if (file) resource = statLocalFileResource(file, { mimeType: 'audio/mp4' });
    } catch (error) {
      if (error?.code === 'INVALID_TALK_ID') return res.status(400).json({ error: 'invalid_talk_id' });
      const fields = { type, path: relativePath, code: error?.code ?? null, error: error?.message || String(error) };
      if (error?.code === 'RENDITION_FAILED_RECENTLY') {
        // Already logged as text.rendition.failed when it failed; say when it will be tried again.
        logger.debug?.('proxy.talk-audio.failed', fields);
        res.set('Retry-After', String(Math.max(1, Math.ceil((Number(error.retryAfterMs) || 0) / 1000))));
      } else {
        logger.warn?.('proxy.talk-audio.failed', fields);
        res.set('Retry-After', '30');
      }
      return res.status(503).json({ error: 'rendition_failed' });
    }
    if (!resource) return res.status(404).json({ error: 'Media file not found', type, path: relativePath });
    return streamMediaResourceWithRanges(req, res, resource, {
      // Derived and rebuilt when its mp4 changes: store, but always revalidate (ETag).
      'Cache-Control': 'private, no-cache',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Access-Control-Allow-Origin': '*',
    });
  }

  router.use('/plex', resizePlexThumbnail, requiredPassthrough(
    passthroughHandlers.plex,
    'Plex proxy not configured (ProxyService required)',
  ));
  router.use('/plex-live', requiredPassthrough(
    passthroughHandlers.plexLive,
    'Plex live TV proxy not configured (needs a Plex token)',
  ));
  router.use('/plex-live-art', placeholderPassthrough(passthroughHandlers.plexLiveArt, 'plex-live-art'));
  router.use('/immich', requiredPassthrough(
    passthroughHandlers.immich,
    'Immich proxy not configured (ProxyService required)',
  ));
  for (const [name, handler] of Object.entries(passthroughHandlers.immichInstances || {})) {
    router.use(`/${name}`, requiredPassthrough(handler, `Immich proxy "${name}" not configured`));
  }
  router.use('/reddit', placeholderPassthrough(passthroughHandlers.reddit, 'reddit'));

  router.get('/komga/composite/:bookId/:page', asyncHandler(async (req, res) => {
    const result = await compositeHeroService.get({ id: req.params.bookId, page: req.params.page });
    if (result.kind === 'invalid') {
      return res.status(400).json({ error: 'Invalid bookId or page' });
    }
    if (result.kind === 'unconfigured') {
      return res.status(503).json({ error: 'Komga proxy not configured' });
    }
    if (result.kind === 'placeholder') return sendPlaceholderSvg(res);
    if (result.kind === 'hit') {
      res.set({ 'Content-Type': 'image/jpeg', 'Cache-Control': LONG_CACHE, 'X-Cache': 'HIT' });
      return result.resource.open().pipe(res);
    }
    res.set({
      'Content-Type': 'image/jpeg',
      'Content-Length': result.artifact.length,
      'Cache-Control': LONG_CACHE,
      'X-Cache': 'MISS',
    });
    return res.send(result.artifact);
  }));

  router.use('/komga', placeholderPassthrough(passthroughHandlers.komga, 'komga'));
  router.use('/abs', requiredPassthrough(
    passthroughHandlers.audiobookshelf,
    'Audiobookshelf proxy not configured',
  ));

  router.get('/retroarch/thumbnail{/*splat}', asyncHandler(async (req, res) => {
    if (!remoteThumbnailService) {
      return res.status(503).json({ error: 'RetroArch thumbnail proxy not configured' });
    }
    const result = await remoteThumbnailService.get(splatPath(req));
    if (result.kind === 'missing_path') {
      return res.status(400).json({ error: 'No thumbnail path specified' });
    }
    if (result.kind === 'forbidden') {
      return res.status(403).json({ error: 'Path traversal not allowed' });
    }
    if (result.kind === 'unavailable') {
      res.set('Cache-Control', 'no-store');
      return res.status(503).json({ error: 'Thumbnail upstream unavailable' });
    }
    if (result.kind === 'hit') {
      res.set({
        'Content-Type': result.resource.mimeType,
        'Cache-Control': IMMUTABLE_CACHE,
        'X-Cache': 'HIT',
      });
      return result.resource.open().pipe(res);
    }
    res.set({
      'Content-Type': result.contentType,
      'Cache-Control': IMMUTABLE_CACHE,
      'X-Cache': 'MISS',
    });
    return res.send(result.artifact);
  }));

  router.get('/media{/*splat}', asyncHandler(async (req, res) => {
    const relativePath = splatPath(req);
    const result = await proxyMediaService.getMediaTreeResource(relativePath);
    if (result.kind === 'unconfigured') {
      return res.status(503).json({ error: 'Media path not configured' });
    }
    if (result.kind === 'missing_path') return res.status(400).json({ error: 'No path specified' });
    if (result.kind === 'forbidden') {
      return res.status(403).json({ error: 'Path traversal not allowed' });
    }
    if (result.kind === 'not_found') {
      return res.status(404).json({ error: 'Media file not found', path: relativePath });
    }
    if (result.kind === 'not_file') return res.status(400).json({ error: 'Path is not a file' });
    streamMediaResourceWithRanges(req, res, result.resource, {
      'Cache-Control': REVALIDATE_CACHE,
      'X-Content-Type-Options': 'nosniff',
      'Access-Control-Allow-Origin': '*',
    });
    logger.debug?.('proxy.media.served', { path: relativePath, mimeType: result.resource.mimeType });
  }));

  router.get('/stream', asyncHandler(async (req, res) => {
    const result = await dynamicStreamService.open({
      sourceUrl: req.query.src,
      profileName: req.query.profile ? String(req.query.profile) : undefined,
      range: req.headers.range,
    });
    if (result.kind === 'missing_source') {
      return res.status(400).json({ error: 'Missing src parameter' });
    }
    if (result.kind === 'blocked') return res.status(400).json({ error: 'Blocked host' });
    if (result.kind === 'invalid') {
      return res.status(400).json({ error: result.message || 'Invalid src URL' });
    }
    if (result.kind === 'too_many_redirects') {
      return res.status(502).json({ error: 'Too many redirects' });
    }
    if (result.kind === 'fetch_failed') {
      return res.status(502).json({ error: 'Upstream fetch failed' });
    }
    if (result.kind === 'upstream_error') {
      return res.status(result.status).json({ error: `Upstream returned ${result.status}` });
    }
    if (result.kind === 'playlist') {
      res.set({
        'Content-Type': 'application/vnd.apple.mpegurl',
        'Cache-Control': 'no-cache',
        'X-Content-Type-Options': 'nosniff',
        'Access-Control-Allow-Origin': '*',
      });
      return res.send(result.body);
    }

    res.status(result.status);
    res.set('Content-Type', result.contentType);
    res.set('Access-Control-Allow-Origin', '*');
    res.set('Accept-Ranges', result.acceptRanges);
    if (result.contentRange) res.set('Content-Range', result.contentRange);
    if (result.contentLength) res.set('Content-Length', result.contentLength);
    if (!result.body) return res.end();
    try {
      const reader = result.body.getReader();
      const pump = async () => {
        const { done, value } = await reader.read();
        if (done) return res.end();
        res.write(Buffer.from(value));
        return pump();
      };
      await pump();
    } catch (error) {
      logger.warn?.('proxy.stream.pipeFailed', { host: result.host, error: error.message });
      if (!res.headersSent) res.status(502).end();
      else res.end();
    }
  }));

  router.use(errorHandlerMiddleware({ shape: 'string' }));
  return router;
}

function resizePlexThumbnail(req, _res, next) {
  const width = Number.parseInt(req.query?.w, 10);
  const height = Number.parseInt(req.query?.h, 10);
  if (Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0
      && !req.path.startsWith('/photo/')) {
    req.url = `/photo/:/transcode?width=${width}&height=${height}&upscale=1&url=${encodeURIComponent(req.path)}`;
  }
  next();
}

function requiredPassthrough(handler, message) {
  return async (req, res, next) => {
    if (!handler) return res.status(503).json({ error: message });
    try {
      await handler(req, res);
    } catch (error) {
      if (res.headersSent) return res.end();
      next(error);
    }
  };
}

function placeholderPassthrough(handler, name) {
  return async (req, res) => {
    try {
      if (handler) await handler(req, res);
      else sendPlaceholderSvg(res);
    } catch (error) {
      console.error(`[proxy] ${name} error:`, name === 'reddit' ? error.message : error);
      sendPlaceholderSvg(res);
    }
  };
}

export default createProxyRouter;
