// __backend/src/4_api/v1/routers/queue.mjs
import express from 'express';
import { asyncHandler } from '#system/http/middleware/index.mjs';
import { parseActionRouteId } from "#api/v1/utils/actionRouteParser.mjs";
import { splatPath } from "#api/utils/wildcard.mjs";
import { presentPublicResources } from "#api/v1/presenters/publicResourceRefs.mjs";

// Same rule as content-catalog's listConfigCodec isPlainObject; kept local so the
// playback API does not import another capability's domain.
function isPlainObject(value) {
  if (value === null || typeof value !== 'object') return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** The text fields of a text item's metadata (spec 4.1, B4); called only when textKind is set. */
function textFields(md) {
  return {
    textKind: md.textKind,
    ...(md.picture === true && { picture: true }),
    ...(md.speaker && { speaker: md.speaker }),
    ...(md.office && { office: md.office }),
    ...(md.conference && { conference: md.conference }),
    ...(md.session && { session: md.session }),
    ...(md.reference && { reference: md.reference }),
  };
}

export function toQueueItem(item) {
  const qi = {
    // Identity
    id: item.id,           // React key + backwards compat
    contentId: item.id,    // Canonical content identifier (source:localId)
    title: item.title,
    source: item.source,

    // Playback
    mediaUrl: item.mediaUrl,
    mediaType: item.mediaType,
    format: item.metadata?.contentFormat || item.metadata?.format || item.mediaType,
    duration: item.duration,
    // A live item says so (STEER.4a/AC3), as in the play response.
    ...((item.isLive === true || item.metadata?.live === true) ? { isLive: true } : {}),

    // Display
    thumbnail: item.thumbnail,
    image: item.thumbnail,

    // Resume state
    resumable: item.resumable,
    resumePosition: item.resumePosition,
    watchProgress: item.watchProgress,
    // When that place was last heard (ISO with the household offset): only beside a resume
    // position on a resumable item. The phone steps back by the time away (readalong spec 5.9).
    ...(item.lastPlayedAt && item.resumable && item.resumePosition > 0 ? { lastPlayedAt: item.lastPlayedAt } : {}),

    // Behavior flags
    shuffle: item.shuffle || false,
    continuous: item.continuous || false,
    // Only when the source decided: the Player forwards resume:false to /play,
    // which then starts from 0, so a default false made queued titles never resume.
    ...(typeof item.resume === 'boolean' ? { resume: item.resume } : {}),
    active: item.active !== false,
    ...(item.shader && { shader: item.shader }),

    // Hierarchy context
    parentTitle: item.metadata?.parentTitle,
    grandparentTitle: item.metadata?.grandparentTitle,
    parentId: item.metadata?.parentId,
    parentIndex: item.metadata?.parentIndex,
    itemIndex: item.metadata?.itemIndex,

    // Audio metadata
    artist: item.metadata?.artist || item.metadata?.grandparentTitle,
    albumArtist: item.metadata?.albumArtist,
    album: item.metadata?.album || item.metadata?.parentTitle,

    // List identity for server-side progress namespace resolution
    listId: item.metadata?.listId || null,

    // Which file the audio is (a kept copy on the phone re-downloads when it changes).
    ...(item.fileVersion ? { fileVersion: item.fileVersion } : {}),
  };

  // Readalong content (scripture, poetry, talks) — text body + style for ContentScroller
  if (item.content) qi.content = item.content;
  if (item.style) qi.style = item.style;
  if (item.subtitle) qi.subtitle = item.subtitle;

  // Slideshow config (stamped by QueryAdapter on image items)
  if (item.slideshow) qi.slideshow = item.slideshow;
  if (item.titlecard) qi.titlecard = item.titlecard;
  if (item.segment) qi.segment = item.segment;
  // A clip's playback timeline (origins + catalog end), so the player can map
  // the window's end without a `/play` round trip.
  if (item.contentTimeline) qi.contentTimeline = item.contentTimeline;
  if (item.surround) qi.surround = item.surround;
  if (item.surroundPart !== undefined) qi.surroundPart = item.surroundPart;

  // App items queued from a list carry that list item's params to the opened app.
  if (qi.format === 'app' && isPlainObject(item.params)) qi.params = item.params;

  // Explicit public display metadata; provider transport details stay internal.
  if (item.metadata) {
    qi.metadata = {
      width: item.metadata.width,
      height: item.metadata.height,
      parentTitle: item.metadata.parentTitle,
      subtitle: item.metadata.subtitle,
      author: item.metadata.author,
      narrator: item.metadata.narrator,
      partIndex: item.metadata.partIndex,
      ...(item.metadata.people?.length > 0 && { people: item.metadata.people }),
      ...(item.metadata.capturedAt && { capturedAt: item.metadata.capturedAt }),
      ...(item.metadata.localDateTime && { localDateTime: item.metadata.localDateTime }),
      ...(item.metadata.captureTimeZone && { captureTimeZone: item.metadata.captureTimeZone }),
      ...(item.metadata.location && { location: item.metadata.location }),
      // Text items (spec 4.1, B4): the phone reads textKind once; a talk has a picture.
      // Only a text item carries these keys (as toListItem): a Plex item's own speaker
      // or reference never reaches the phone as text fields.
      ...(item.metadata.textKind && textFields(item.metadata)),
    };
  }

  return qi;
}

export function createQueueRouter(config) {
  // `contentExpression` is INJECTED. A router may not import 2_domains
  // (api-layer-guidelines.md: "API has no domain knowledge"); it receives the
  // parser and calls fromQuery on it.
  const { contentExpression } = config;
  const { contentAccessService, logger = console } = config;
  const { queuePresentationService } = config;
  const router = express.Router();

  router.get('/catalog/audio-browse', asyncHandler(async (req, res) => {
    if (req.query.profile !== 'audio-only') return res.status(400).json({ error: 'Unknown playback profile' });
    return res.json({ items: contentAccessService.audioBrowse() });
  }));

  router.get('/catalog/audio-sources', asyncHandler(async (req, res) => {
    if (req.query.profile !== 'audio-only') return res.status(400).json({ error: 'Unknown playback profile' });
    return res.json({ items: contentAccessService.audioListSources() });
  }));

  // The audio libraries with their kinds (music, books, talks): the phone's library and search.
  router.get('/catalog/audio-libraries', asyncHandler(async (req, res) => {
    if (req.query.profile !== 'audio-only') return res.status(400).json({ error: 'Unknown playback profile' });
    return res.json({ items: await contentAccessService.audioLibraries(), default: 'music' });
  }));

  // The Read along section (spec 8.1): text collections with their counts.
  router.get('/catalog/text-collections', asyncHandler(async (req, res) => {
    if (req.query.profile !== 'audio-only') return res.status(400).json({ error: 'Unknown playback profile' });
    return res.json({ items: await contentAccessService.textCollections() });
  }));

  router.get('/catalog/audio-lists', asyncHandler(async (req, res) => {
    const { source, profile } = req.query;
    const skip = Number(req.query.skip ?? 0);
    if (profile !== 'audio-only' || typeof source !== 'string'
        || !Number.isSafeInteger(skip) || skip < 0) {
      return res.status(400).json({ error: 'Invalid audio list catalog request' });
    }
    const take = 4;
    const result = await contentAccessService.audioListCatalog({ source, skip, take });
    if (!result) return res.status(400).json({ error: 'Unknown audio list source' });
    const { items, total } = result;
    return res.json({
      items: presentPublicResources(items),
      ...(skip + take < total && { nextCursor: skip + take }),
    });
  }));

  const handleQueueRequest = asyncHandler(async (req, res) => {
    const { source } = req.params;
    const rawPath = splatPath(req);

    const { source: parsedSource, localId, compoundId } = parseActionRouteId({
      source,
      path: rawPath
    });

    const expr = contentExpression.fromQuery(req.query);
    const shuffle = expr.options.shuffle === true || expr.options.shuffle === 'true' || expr.options.shuffle === '1';
    const limitRaw = expr.options.limit;
    const limitParsed = Number.parseInt(limitRaw, 10);
    const limit = Number.isFinite(limitParsed) && limitParsed > 0 ? limitParsed : null;

    const profile = req.query.profile;
    if (profile !== undefined && profile !== 'audio-only') {
      return res.status(400).json({ error: 'Unknown playback profile' });
    }
    const outcome = await contentAccessService.queue({
      compoundId, parsedSource, localId, shuffle, ...(profile && { profile }),
    });
    const resolvedSource = outcome.source;

    if (outcome.kind === 'unknown_source') {
      logger.warn?.('queue.source.unknown', { compoundId, source: resolvedSource, ip: req.ip });
      return res.status(404).json({ error: `Unknown source: ${resolvedSource}` });
    }

    if (outcome.kind === 'unsupported') {
      logger.warn?.('queue.source.no_playables', { compoundId, source: resolvedSource, ip: req.ip });
      return res.status(400).json({
        error: 'Source does not support queue resolution',
        source: resolvedSource
      });
    }

    const finalId = outcome.finalId;
    const audioConfig = outcome.audio;
    // `start=<contentId>`: begin at that item. In order, the queue keeps its
    // order and `startIndex` points at it (as a book's does); shuffled, it is
    // placed first and the rest follow shuffled. An ordered work (a book,
    // which always names its own start) is never reordered: only its start
    // moves. An id not in the queue is ignored. A move onto a speaker plays
    // the session's queue this way.
    // Known limit: a station sequence is ordered before this, so a shuffled
    // start goes ahead of its pinned head.
    const start = typeof req.query.start === 'string' && req.query.start.trim() ? req.query.start.trim() : null;
    let startItems = outcome.items;
    let startId = outcome.startId ?? null;
    if (start) {
      const at = startItems.findIndex((item) => item?.id === start || (item?.localId != null && `${item.source}:${item.localId}` === start));
      if (at >= 0) {
        const found = startItems[at];
        const orderedWork = Boolean(outcome.startId);
        if (shuffle && !orderedWork) startItems = [found, ...startItems.slice(0, at), ...startItems.slice(at + 1)];
        startId = found.id;
      } else {
        logger.info?.('queue.start.unknown', { compoundId, start });
      }
    }
    const { items, totalDuration, startIndex } = queuePresentationService.prepare({
      containerId: finalId,
      items: startItems,
      limit,
      ...(startId && { startId }),
      ...(profile && { profile }),
    });

    logger.info?.('queue.resolve', {
      source: resolvedSource,
      localId,
      count: items.length,
      totalDuration,
      ...(Number.isInteger(startIndex) && { startIndex }),
    });

    const queueItems = presentPublicResources(items.map(toQueueItem));

    res.json({
      source: resolvedSource,
      id: compoundId,
      count: queueItems.length,
      totalDuration,
      // An ordered work (a book, a talk series, a course heard as audio) is answered in
      // its own order, never reordered or shuffled; startIndex is where to start (the
      // part heard last, at its resumePosition). Absent for shows and music, whose
      // order already starts at the next item. A client that ignores it starts at 0.
      ...(Number.isInteger(startIndex) && { startIndex }),
      thumbnail: outcome.thumbnail || queueItems[0]?.thumbnail || null,
      ...(audioConfig && { audio: audioConfig }),
      items: queueItems
    });
  });

  router.get('/:source/*splat', handleQueueRequest);
  router.get('/:source', handleQueueRequest);

  return router;
}

export default createQueueRouter;
