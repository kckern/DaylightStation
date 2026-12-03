import express from 'express';
import { sendInternalError } from '#api/utils/internalError.mjs';
import { splatPath } from '#api/utils/wildcard.mjs';

const TEXT_CACHE_CONTROL = 'private, max-age=3600';

/** A whole number >= 0 from a JSON number or a string of digits only; NaN for anything else. */
function wholeNumber(v) {
  const n = typeof v === 'number' ? v : (typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : NaN);
  return Number.isInteger(n) && n >= 0 ? n : NaN;
}

/** `{block, positionMs, rev}` from a request body, or null when it is not one. */
function anchorBody(body) {
  const block = wholeNumber(body?.block);
  const positionMs = wholeNumber(body?.positionMs);
  const rev = body?.rev;
  if (Number.isNaN(block) || Number.isNaN(positionMs) || typeof rev !== 'string' || !rev) return null;
  return { block, positionMs, rev };
}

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
 * POST /anchors/:source/<id>   body `{block, positionMs, rev}` ("The reading is here", spec 4.4)
 *   200 `{timing}`, the merged timing (source `anchored`), with the new ETag
 *   400 no id, or a body that is not a whole block index, a whole position in ms and a rev
 *       (strings of digits are accepted and coerced; the service is never called)
 *   404 unknown item, a container, or an item with no text
 *   409 `{error:'refused', why}` (`rev` | `not-timed` | `position` | `order`)
 *   502 the catalog or the anchor file could not be read or written
 *
 * GET /browse/<path>   one level of the Read along library (spec 8.2), the `text:<path>` level
 *   200 `{id, title, kind, parents: [{id, title}], items: [{id, title, line2, kind, playable,
 *       browsable, durationSec?, progress?, listId?, session?, number?}], total}`; `progress`
 *       is how much of a row was heard, 0..1 (absent when not started; a scripture chapter
 *       counts in any version), `durationSec` only when its length is known
 *   404 no path, a path that is no level, or no browse service composed
 *   502 the level could not be read (logged by TextBrowseService as text.browse.failed)
 *
 * Served, saved and refused events (`text.item.served`, `text.item.none`,
 * `text.anchor.saved`, `text.anchor.refused`, `text.anchor.failed`, `text.browse.served`)
 * are logged by the services; the router logs only a throw.
 *
 * @param {object} deps
 * @param {{item:Function, anchor:Function}} deps.textService
 * @param {{browse:Function}} [deps.textBrowse] TextBrowseService
 * @param {object} [deps.logger] structured logger
 */
export function createTextRouter({ textService, textBrowse = null, logger = {} } = {}) {
  if (typeof textService?.item !== 'function' || typeof textService?.anchor !== 'function') {
    throw new TypeError('createTextRouter requires textService with item and anchor');
  }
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
      return sendInternalError(res, { error: 'failed' });
    }
  });

  // app.mjs already parses JSON bodies for every route; this parser keeps the router
  // whole when it is mounted alone (router tests) and is skipped once a body is parsed.
  router.post('/anchors/:source{/*splat}', express.json({ limit: '4kb' }), async (req, res) => {
    const { source } = req.params;
    const localId = splatPath(req);
    if (!localId) return res.status(400).json({ error: 'text id required' });
    const body = anchorBody(req.body);
    if (!body) return res.status(400).json({ error: 'block, positionMs and rev required' });
    try {
      const out = await textService.anchor(source, localId, body);
      if (out?.kind === 'ok') {
        if (out.etag) res.set('ETag', `"${out.etag}"`);
        return res.json({ timing: out.timing });
      }
      if (out?.kind === 'refused') return res.status(409).json({ error: 'refused', why: out.why });
      if (out?.kind === 'failed') return res.status(502).json({ error: 'failed' });
      return res.status(404).json({ error: 'not_found' });
    } catch (err) {
      logger.warn?.('text.anchor.failed', { source, id: localId, error: String(err?.message ?? err) });
      return sendInternalError(res, { error: 'failed' });
    }
  });

  router.get('/browse{/*splat}', async (req, res) => {
    const browsePath = splatPath(req);
    if (!browsePath || typeof textBrowse?.browse !== 'function') return res.status(404).json({ error: 'not_found' });
    try {
      const out = await textBrowse.browse(browsePath);
      if (out?.kind === 'ok') return res.json(out.level);
      if (out?.kind === 'failed') return res.status(502).json({ error: 'failed' });
      return res.status(404).json({ error: 'not_found' });
    } catch (err) {
      logger.warn?.('text.browse.failed', { path: browsePath, error: String(err?.message ?? err) });
      return sendInternalError(res, { error: 'failed' });
    }
  });

  return router;
}

export default createTextRouter;
