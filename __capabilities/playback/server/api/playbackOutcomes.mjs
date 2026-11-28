import express from 'express';
import { asyncHandler } from '#system/http/middleware/index.mjs';

/**
 * Playback outcomes: what the client's automatic quality ladder learned about
 * a play (risk memory, see __docs/reference/player/playback-quality.md).
 *
 * POST /api/v1/playback/outcomes
 *   { incidentId, contentId, kind: 'stepped'|'held'|'floor'|'healthy',
 *     rung: {maxResolution, maxVideoBitrate}, display?, client?, scopeKey?, evidence? }
 *   -> 200 { duplicate, change, entry }   (idempotent on incidentId)
 *   -> 400 on a malformed body
 *
 * `display` falls back to the X-Daylight-Device header when the client sent
 * one (the deviceResolver's User-Agent fallback is not an identity).
 *
 * @param {object} deps
 * @param {{execute: Function}} deps.recordPlaybackOutcome
 */
export function createPlaybackOutcomesRouter({ recordPlaybackOutcome, logger = null }) {
  const router = express.Router();

  router.post('/outcomes', asyncHandler(async (req, res) => {
    const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
    const headerDisplay = req.deviceIdSource === 'header' && typeof req.deviceId === 'string' ? req.deviceId : undefined;
    const input = { ...body, display: body.display ?? headerDisplay };
    const result = await recordPlaybackOutcome.execute(input);
    logger?.debug?.('playback.outcomes.response', { incidentId: body.incidentId, change: result.change, duplicate: result.duplicate });
    res.json(result);
  }));

  return router;
}

export default createPlaybackOutcomesRouter;
