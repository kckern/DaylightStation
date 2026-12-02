/**
 * Share API (mounted at /api/v1/share) — anything shared from the phone.
 *
 *   POST /text                 a share (the shared text, as a quick input of kind text) for the default target
 *   POST /to/:target/text      the same, for one configured target (one route per target)
 *   GET  /targets              { defaultTarget, targets: [{ id, label, device }], phone: true,
 *                                destinations, fallback }
 *   POST /link                 (JSON only) { url, target, from? } a link played from the household site
 *                              (Media's search): the same handler as a share, no quick input; a link the
 *                              handler declines is 422 { error: 'declined', reason }
 *                              (503 for reason `unavailable`: the source did not answer)
 *   GET  /preview?url=|text=1  what a URL is (title, channel, thumbnail, length), fetching nothing; for
 *                              what nothing can cast: { kind:'text', castable:false, destination, destinations }
 *   POST /jobs/:id/retry       (JSON only) {target?} try again, for the same or another target (or `phone`)
 *   GET  /playlists/:pl        a shared playlist: its items and their jobs
 *   POST /playlists/:pl/items/:i/job   the queue reached an item: its job (and the next item's) now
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
import { quickInputRoute, quickInputPreflight, parseClientFeatures } from '../../../../../__capabilities/quick-input/server/api.mjs';

/** A device id the site's own requests carry (`X-Daylight-Device`), as the screen's note may name it. */
const ORIGIN_DEVICE_ID = /^(fleet|browser|ephemeral):[A-Za-z0-9._-]{1,96}$/;

/**
 * Who asked for a link played from the household site: the device the request names
 * (never a phone's share), with the name the person gave that browser.
 */
function siteOrigin(req) {
  const id = req.deviceIdSource === 'header' && ORIGIN_DEVICE_ID.test(String(req.deviceId ?? '')) ? req.deviceId : null;
  const raw = typeof req.body?.from === 'string' ? req.body.from.trim() : '';
  const name = raw && raw.length <= 80 ? raw : null;
  if (id) return { kind: 'device', id, ...(name ? { name } : {}) };
  // A request that names no device (an old page, a script): a routine carries the name.
  return { kind: 'routine', name: name || 'Media app' };
}

/**
 * @param {Array<{ id, label, device }>} [deps.targets] - the targets as `/targets` lists them, each with
 *   its household device (the composition builds it: sharePolicy's shareTargetsView); default: no device
 */
export function createShareRouter({ endpoints, policy, router: shareRouter, targets = null, logger = console }) {
  const listed = targets ?? policy.targets.map((t) => ({ id: t.id, label: t.label, device: null }));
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
    // `device`: the household device each target plays on, so a client that speaks
    // devices (Media's screen list) offers only the screens a share can reach.
    res.json({
      defaultTarget: policy.defaultTarget, targets: listed, phone: true,
      // Receivers of what nothing can cast, and which one is the default.
      destinations: policy.destinations ?? [], fallback: policy.fallback ?? null,
    });
  });

  // A link played from the household site (the Media app's search box): the same handler,
  // jobs, intro, failover and newest-wins as a share, without the quick-input intake (that
  // is the PHONE's queue: a device bound to a person, once-only per input id). A screen
  // only: nobody on the site follows a `phone` job. JSON only, so a cross-site form post
  // cannot start one. Nothing of the link is logged here (the handler logs the video id).
  router.post('/link', (req, res, next) => {
    if (!req.is('application/json')) return res.status(415).json({ error: 'unsupported_media_type' });
    return next();
  }, express.json({ limit: '4kb' }), asyncHandler(async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const target = req.body?.target;
    if (typeof target !== 'string' || !policy.targets.some((t) => t.id === target)) {
      return res.status(400).json({ error: 'unknown target' });
    }
    const raw = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
    let url = null;
    try {
      const parsed = new URL(raw);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') url = parsed.toString();
    } catch { /* malformed: 400 below */ }
    if (!url || raw.length > 2048) return res.status(400).json({ error: 'bad url' });
    const result = await shareRouter.route({ text: url, target, username: null, origin: siteOrigin(req) });
    // A link a source recognises but will not play (a book not on loan): say why. Nothing is saved to
    // the Journal from here: the site names nobody to save it for.
    // A source that could not answer in time is not a verdict: try again (503).
    if (!result.routed && result.declined) return res.status(result.reason === 'unavailable' ? 503 : 422).json({ error: 'declined', reason: result.declined });
    if (!result.routed) return res.status(422).json({ error: 'unusable_input' });
    return res.json(result.summary);
  }));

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
    const features = parseClientFeatures(req.get('X-Daylight-Share-Features'));
    const preview = url ? await shareRouter.preview(url, { features }) : null;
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
    // A direct link that no longer plays (the loan ended): say why; a source that could not answer is retried later.
    if (result.reason === 'declined') {
      return res.status(result.declined === 'unavailable' ? 503 : 422).json({ error: 'declined', reason: result.declined ?? null });
    }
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

  const PLAYLIST = /^pl-[0-9a-f]{8}$/;
  const playlistParams = (req) => {
    const pl = String(req.params.pl);
    const index = Number(req.params.i);
    return PLAYLIST.test(pl) && Number.isInteger(index) && index >= 0 && index < 200 ? { pl, index } : null;
  };

  // A shared playlist: every item (title, still, length) and which already have a job.
  router.get('/playlists/:pl', (req, res) => {
    if (!PLAYLIST.test(String(req.params.pl))) return res.status(400).json({ error: 'bad playlist id' });
    res.set('Cache-Control', 'no-store');
    const status = shareRouter.playlistStatus(String(req.params.pl));
    return status ? res.json(status) : res.status(404).json({ state: 'gone' });
  });

  // The queue reached an item: its job is created now (idempotent), and the next item's. The screen's intro asks this.
  // Bounded per playlist (a stuck client must not churn jobs): 60 asks a minute.
  const asks = new Map();
  // Only asks that CHANGE the item count: the same item again is idempotent and free.
  const tooMany = (pl, index) => {
    const now = Date.now();
    const state = asks.get(pl) ?? { last: null, times: [] };
    state.times = state.times.filter((t) => now - t < 60_000);
    if (index !== state.last) { state.times.push(now); state.last = index; }
    asks.set(pl, state);
    if (asks.size > 100) asks.delete(asks.keys().next().value);
    return state.times.length > 60;
  };
  router.post('/playlists/:pl/items/:i/job', (req, res) => {
    const p = playlistParams(req);
    if (!p) return res.status(400).json({ error: 'bad playlist item' });
    res.set('Cache-Control', 'no-store');
    // The item's own id as the screen shows it (`youtube:<id>`): the handler finds the item by its video, so a queue
    // the screen ordered differently never makes item i stand for another video. Absent for a legacy queue id.
    const rawContentId = typeof req.query?.contentId === 'string' ? req.query.contentId : null;
    if (rawContentId !== null && !/^[a-z][a-z0-9-]{0,30}:[A-Za-z0-9_:/.-]{1,200}$/.test(rawContentId)) return res.status(400).json({ error: 'bad content id' });
    if (tooMany(p.pl, p.index)) return res.status(429).set('Retry-After', '60').json({ error: 'too many asks' });
    const r = rawContentId ? shareRouter.playlistItem(p.pl, p.index, { contentId: rawContentId }) : shareRouter.playlistItem(p.pl, p.index);
    if (!r) return res.status(404).json({ state: 'gone' });
    // A refused item ("Video unavailable") has no job: the screen skips it at once. `unavailable` names every item
    // of the playlist known to be refused (their own ids), so the screen skips those without asking.
    return res.json({
      jobId: r.jobId, index: r.index, count: r.count,
      ...(r.unavailable ? { state: 'unavailable' } : {}),
      ...(Array.isArray(r.unavailableIds) ? { unavailable: r.unavailableIds } : {}),
    });
  });

  // The item's file, like /jobs/<id>/media. READ-ONLY: it never creates a job (only the queue reaching the item does).
  router.get('/playlists/:pl/items/:i/media', asyncHandler(async (req, res) => {
    const p = playlistParams(req);
    if (!p) return res.status(400).json({ error: 'bad playlist item' });
    const jobId = shareRouter.playlistItemJobId(p.pl, p.index);
    const media = jobId ? await shareRouter.media(jobId) : null;
    if (!media) return res.status(404).json({ error: 'not fetched' });
    return streamMediaResourceWithRanges(req, res, media, { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  }));

  // An item's still, through the relay (no job, read-only): the phone takes only backend-origin art.
  router.get('/playlists/:pl/items/:i/thumbnail', asyncHandler(async (req, res) => {
    const p = playlistParams(req);
    if (!p) return res.status(400).json({ error: 'bad playlist item' });
    const image = await shareRouter.playlistThumbnail(p.pl, p.index);
    const type = String(image?.contentType || '').split(';')[0].trim().toLowerCase();
    if (!image?.body || !/^image\/(jpeg|png|webp|gif)$/.test(type)) return res.status(404).json({ error: 'no thumbnail' });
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
