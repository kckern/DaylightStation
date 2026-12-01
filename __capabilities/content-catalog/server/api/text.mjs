import express from 'express';
import { splatPath } from '#api/utils/wildcard.mjs';

const TEXT_CACHE_CONTROL = 'private, max-age=3600';

/**
 * /api/v1/text — the text of a readalong item for the phone (spec 4.2): one block
 * shape for scripture, talks, poems and hymns, with timing and a text-only `rev`.
 *
 * GET /item/:source/<id>
 *   200 the text (`{id, kind, title, byline, context, blocks, timing, rev}`), with
 *       `Cache-Control: private, max-age=3600` and an ETag that changes when the text
 *       OR its timing changes (a new anchor); If-None-Match on it answers 304
 *   204 the item exists and has no text (logged by TextService as text.item.none)
 *   400 no id
 *   404 unknown item, or a container (a conference, a collection)
 *   502 the catalog could not be read (logged by TextService as text.item.failed)
 *
 * Anchors (spec 4.4) and browse (8.2) are added by later tasks.
 * Served events (`text.item.served`, `text.item.none`) are logged by TextService.
 *
 * @param {object} deps
 * @param {{item:Function}} deps.textService
 * @param {object} [deps.logger] structured logger
 */
export function createTextRouter({ textService, logger = {} } = {}) {
  if (typeof textService?.item !== 'function') throw new TypeError('createTextRouter requires textService');
  const router = express.Router();

  router.get('/item/:source{/*splat}', async (req, res) => {
    const { source } = req.params;
    const localId = splatPath(req);
    if (!localId) return res.status(400).json({ error: 'text id required' });
    try {
      const out = await textService.item(source, localId);
      if (out?.kind === 'ok') {
        res.set('Cache-Control', TEXT_CACHE_CONTROL).set('ETag', `"${out.etag}"`);
        // req.fresh compares If-None-Match with the ETag just set (lists, weak tags, *).
        if (req.fresh) return res.status(304).end();
        return res.json(out.text);
      }
      if (out?.kind === 'none') return res.status(204).end();
      if (out?.kind === 'failed') return res.status(502).json({ error: 'failed' });
      return res.status(404).json({ error: 'not_found' });
    } catch (err) {
      logger.warn?.('text.item.failed', { source, id: localId, error: String(err?.message ?? err) });
      return res.status(500).json({ error: 'failed' });
    }
  });

  return router;
}

export default createTextRouter;
