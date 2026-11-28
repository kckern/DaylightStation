/**
 * Share API (mounted at /api/v1/share) — anything shared from the phone.
 *
 *   POST /text                 a share (the shared text, as a quick input of kind text) for the default target
 *   POST /to/:target/text      the same, for one configured target (one route per target)
 *   GET  /targets              { defaultTarget, targets: [{ id, label }] }
 *   GET  /preview?url=|text=1  what a URL is (title, channel, thumbnail, length), fetching nothing; for
 *                              what nothing can cast: { kind:'text', castable:false, destination, destinations }
 *   POST /jobs/:id/retry       (JSON only) {target?} try again, for the same or another target (or `phone`)
 *   GET  /jobs/:id             what a started share is doing (the screen's intro polls this)
 *   GET  /jobs/:id/thumbnail   the job's own thumbnail, relayed (image only; no URL from the client)
 *   GET  /jobs/:id/media       the fetched video (Range supported); 404 until it is fetched
 *
 * The POST routes are the shared quick-input route: they guard themselves
 * (origin, device binding, allowance) and app.mjs keeps the app-wide CORS and
 * body parsers off their exact paths (shareIntakePaths).
 *
 * Reference: __docs/reference/core/share.md
 */
import express from 'express';
import { asyncHandler } from '#system/http/middleware/index.mjs';
import { streamMediaResourceWithRanges } from '#system/http/streamFile.mjs';
import { quickInputRoute, quickInputPreflight } from '../../../../../__capabilities/quick-input/server/api.mjs';

export function createShareRouter({ endpoints, policy, router: shareRouter, logger = console }) {
  if (!endpoints?.byTarget || !shareRouter) throw new Error('createShareRouter requires endpoints and the share router');
  const router = express.Router();
  const route = (target) => ({ kind: 'text', logger, naming: { logContext: { bot: 'share', kind: 'text', target } } });

  router.options('/text', quickInputPreflight(route(policy.defaultTarget)));
  router.post('/text', ...quickInputRoute(endpoints.default, route(policy.defaultTarget)));
  for (const [target, endpoint] of endpoints.byTarget) {
    router.options(`/to/${target}/text`, quickInputPreflight(route(target)));
    router.post(`/to/${target}/text`, ...quickInputRoute(endpoint, route(target)));
  }

  router.get('/targets', (req, res) => {
    res.set('Cache-Control', 'no-store');
    // `phone: true`: this server takes a share for the phone itself (an older one does not say so).
    res.json({
      defaultTarget: policy.defaultTarget, targets: policy.targets, phone: true,
      // Receivers of what nothing can cast, and which one is the default.
      destinations: policy.destinations ?? [], fallback: policy.fallback ?? null,
    });
  });

  router.get('/preview', asyncHandler(async (req, res) => {
    // A repeated parameter is not a URL (an array); `text` is the shared text when it holds no link.
    const raw = typeof req.query.url === 'string' ? req.query.url.trim() : '';
    // `text=1` says "plain text, no link": the text itself never rides in a URL (it would be logged).
    const plainText = req.query.text === '1';
    let url = null;
    try {
      const parsed = new URL(raw);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') url = parsed.toString();
    } catch { /* not a URL: maybe plain text below */ }
    if (!url && !plainText) return res.status(400).json({ error: 'bad url' });
    res.set('Cache-Control', 'no-store');
    const preview = url ? await shareRouter.preview(url) : null;
    if (preview) return res.json(preview);
    // Nothing casts it: what the share sheet offers instead (the default destination), never a refusal.
    // The host only is logged: the rest of a link can say who or what it is about.
    logger.debug?.('share.preview.not-castable', { host: url ? new URL(url).hostname.slice(0, 100) : null });
    const gateway = shareRouter.gateway;
    if (!gateway) return res.status(404).json({ error: 'no_handler' });
    return res.json(await gateway.preview({ text: url || 'text', url }));
  }));

  const jobId = (req) => {
    const id = String(req.params.id);
    return /^s[0-9a-f]{12}$/.test(id) ? id : null;
  };

  router.get('/jobs/:id', asyncHandler(async (req, res) => {
    const id = jobId(req);
    if (!id) return res.status(400).json({ error: 'bad job id' });
    const status = await shareRouter.status(id);
    res.set('Cache-Control', 'no-store');
    if (!status) return res.status(404).json({ state: 'gone' });
    return res.json(status);
  }));

  router.post('/jobs/:id/retry', (req, res, next) => {
    // JSON only: a cross-site form post (text/plain) must not retry anything.
    if (!req.is('application/json')) return res.status(415).json({ error: 'unsupported_media_type' });
    return next();
  }, express.json({ limit: '2kb' }), asyncHandler(async (req, res) => {
    const id = jobId(req);
    if (!id) return res.status(400).json({ error: 'bad job id' });
    const asked = req.body?.target;
    if (asked !== undefined && asked !== null && !(typeof asked === 'string'
      && (asked === policy.phoneTarget || policy.targets.some((t) => t.id === asked)))) {
      return res.status(400).json({ error: 'unknown target' });
    }
    res.set('Cache-Control', 'no-store');
    const result = await shareRouter.retry(id, { target: asked || null });
    if (!result || result.reason === 'gone') return res.status(404).json({ state: 'gone' });
    if (result.reason === 'stale') return res.status(404).json({ state: 'gone', failure: 'stale' });
    if (result.reason === 'too_many') return res.status(429).json({ error: 'too many retries' });
    if (result.reason === 'unplayable') return res.status(409).json({ error: 'not playable on the phone' });
    if (result.reason === 'busy') return res.status(429).json({ error: 'too many shares running' });
    if (!result.ok) return res.status(400).json({ error: 'target required' });
    // The input this share came from now answers a duplicate with the job it follows.
    if (result.origin) endpoints.remember?.(result.origin.username, result.origin.inputId, result.summary);
    return res.json(result.summary);
  }));

  // The job's OWN stored thumbnail, relayed: the phone takes only backend-origin art for the
  // lock screen and mini player. No URL ever comes from the client.
  const IMAGE_TYPES = /^image\/(jpeg|png|webp|gif)$/;
  router.get('/jobs/:id/thumbnail', asyncHandler(async (req, res) => {
    const id = jobId(req);
    if (!id) return res.status(400).json({ error: 'bad job id' });
    const image = await shareRouter.thumbnail(id);
    const type = String(image?.contentType || '').split(';')[0].trim().toLowerCase();
    if (!image?.body || !IMAGE_TYPES.test(type)) return res.status(404).json({ error: 'no thumbnail' });
    res.set({ 'Content-Type': type, 'Cache-Control': 'private, max-age=300', 'X-Content-Type-Options': 'nosniff' });
    return res.send(image.body);
  }));

  router.get('/jobs/:id/media', asyncHandler(async (req, res) => {
    const id = jobId(req);
    if (!id) return res.status(400).json({ error: 'bad job id' });
    const media = await shareRouter.media(id);
    if (!media) return res.status(404).json({ error: 'not fetched' });
    return streamMediaResourceWithRanges(req, res, media, { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  }));

  return router;
}

export default createShareRouter;
