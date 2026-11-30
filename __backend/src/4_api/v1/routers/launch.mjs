import { sendInternalError } from '#api/utils/internalError.mjs';
/**
 * Launch API Router
 *
 * Endpoints:
 * - POST /api/v1/launch - Launch content on a target device
 *
 * @module api/v1/routers/launch
 */
import express from 'express';
import { splatPath } from '#api/utils/wildcard.mjs';

/**
 * Create launch API router
 *
 * @param {Object} config
 * @param {Object} config.launchService - LaunchService for orchestrating content launches
 * @param {Object} [config.logger] - Logger instance
 * @returns {express.Router}
 */
export function createLaunchRouter(config) {
  const { launchService, resolveAccessContext = null, logger = console } = config;
  const router = express.Router();

  /**
   * POST / - Launch content on a target device
   *
   * Body:
   * - contentId: string - Compound content ID (e.g., 'retroarch:n64/mario-kart-64')
   * - targetDeviceId: string - Device to launch on (e.g., 'shield-tv')
   */
  router.post('/', async (req, res) => {
    const { contentId, targetDeviceId } = req.body;

    if (!contentId) {
      return res.status(400).json({
        error: 'Missing required field: contentId'
      });
    }

    try {
      const accessContext = resolveAccessContext ? await resolveAccessContext(req,{targetDeviceId,activityId:contentId}) : undefined;
      const result = await launchService.launch({ contentId, targetDeviceId, ...(accessContext && {accessContext}) });
      res.json(result);
    } catch (error) {
      const status = error.status ?? (error.name === 'ValidationError' ? 400
        : error.name === 'EntityNotFoundError' ? 404
        : 500);
      logger.error?.('launch.api.error', { contentId, targetDeviceId, error: error.message });
      res.status(status).json({
        error: error.message,
        ...(error.code && { code: error.code }),
        ...(error.details && { details: error.details })
      });
    }
  });

  /**
   * GET /intent/:contentId - Resolve launch intent params for a content ID.
   * Returns { target, params } that FKB clients can use with fully.startIntent()
   * to launch apps directly without ADB. Query `device` = the calling kiosk.
   * A launch the gate refuses answers 403 { code: PLAY_TIME_NEEDED | NOT_ELIGIBLE }.
   */
  router.get('/intent{/*splat}', async (req, res) => {
    const contentId = splatPath(req);
    if (!contentId) {
      return res.status(400).json({ error: 'Missing contentId' });
    }

    try {
      const accessContext = resolveAccessContext ? await resolveAccessContext(req,{activityId:contentId}) : undefined;
      // ?device= names the kiosk that will start the intent (the launch gate
      // checks paid game time on that screen).
      const deviceId = typeof req.query?.device === 'string' && req.query.device ? req.query.device : null;
      const result = await launchService.resolveIntent(contentId, accessContext, { deviceId });
      if (!result) {
        return res.status(404).json({ error: 'No launch intent found for ' + contentId });
      }
      res.json(result);
    } catch (error) {
      if (error.status >= 400 && error.status < 500) return res.status(error.status).json({error:error.message,code:error.code,...(error.details && {details:error.details})});
      logger.error?.('launch.intent.resolve.error', { contentId, error: error.message });
      sendInternalError(res, { error: error.message });
    }
  });

  return router;
}

export default createLaunchRouter;
