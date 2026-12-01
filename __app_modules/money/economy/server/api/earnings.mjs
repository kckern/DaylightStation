/**
 * `/api/v1/earnings` — what the household's earn rules pay for a week of
 * evidence. READ-ONLY and reusable by any surface (teacher console, fitness,
 * admin): it prices and reports, and writes nothing to any ledger.
 *
 * Changing rates is NOT here. Each surface gates its own write route and
 * calls the same EarnRulesService with the actor it verified — the teacher
 * console's lives under `/api/v1/school/teacher/economy/…` behind the
 * TeacherGate (its capability cookie is scoped to /api/v1/school).
 *
 * Routes:
 *   GET /preview?week=YYYY-MM-DD              → the roster's week (display: the Gem
 *                                               Board's shared priced week when it is wired)
 *   GET /preview/:learnerId?week=YYYY-MM-DD   → one learner's week
 *   GET /rules                                → { ruleset, kinds }
 *   GET /workout/:sessionId                   → one workout's ring silver per learner in it
 *   GET /workout/:sessionId/paid              → what the bank actually minted for one workout, per learner (ledger entries; no projection)
 *   GET /standings                            → per learner: bank silver, week rings, gem
 *   GET /gems?week=YYYY-MM-DD[&fresh=1]       → the Gem Board: learners × gem categories
 *                                               (kept until new evidence or 60 s; fresh: re-read
 *                                               the evidence now, never the kept board)
 *
 * `week` is any study day inside the wanted Monday→Sunday week; omitted means
 * the current one. Use cases arrive built (api-no-apps / api-no-domains).
 */
import express from 'express';
import { asyncHandler, errorHandlerMiddleware } from '#system/http/middleware/index.mjs';

export function createEarningsRouter({ earningsPreview, earnRules, workoutEarnings = null, gemBoard = null, logger = console } = {}) {
  if (!earningsPreview?.preview || !earningsPreview?.roster) throw new Error('createEarningsRouter requires earningsPreview');
  if (!earnRules?.describe) throw new Error('createEarningsRouter requires earnRules');
  const router = express.Router();
  const weekOf = (req) => (typeof req.query.week === 'string' && req.query.week ? req.query.week : null);

  router.get('/preview', asyncHandler(async (req, res) => {
    // A display read: the Portal asks for it beside /gems, so both share one priced week.
    const week = weekOf(req);
    res.set('Cache-Control', 'no-store').json(await (gemBoard?.pricedWeek ? gemBoard.pricedWeek({ week }) : earningsPreview.roster({ week })));
  }));

  router.get('/preview/:learnerId', asyncHandler(async (req, res) => {
    res.set('Cache-Control', 'no-store').json(await earningsPreview.preview({ learnerId: req.params.learnerId, week: weekOf(req) }));
  }));

  router.get('/rules', asyncHandler(async (_req, res) => {
    res.set('Cache-Control', 'no-store').json(await earnRules.describe());
  }));

  const needWorkout = (res) => {
    if (workoutEarnings?.workout && workoutEarnings?.standings) return false;
    res.status(503).json({ error: 'workout earnings unavailable' });
    return true;
  };

  router.get('/workout/:sessionId/paid', asyncHandler(async (req, res) => {
    if (!workoutEarnings?.paid) { res.status(503).json({ error: 'workout earnings unavailable' }); return; }
    res.set('Cache-Control', 'no-store').json(await workoutEarnings.paid(String(req.params.sessionId)));
  }));

  router.get('/workout/:sessionId', asyncHandler(async (req, res) => {
    if (needWorkout(res)) return;
    res.set('Cache-Control', 'no-store').json(await workoutEarnings.workout(String(req.params.sessionId)));
  }));

  router.get('/standings', asyncHandler(async (_req, res) => {
    if (needWorkout(res)) return;
    res.set('Cache-Control', 'no-store').json(await workoutEarnings.standings());
  }));

  router.get('/gems', asyncHandler(async (req, res) => {
    if (!gemBoard?.board) { res.status(503).json({ error: 'gem board unavailable' }); return; }
    res.set('Cache-Control', 'no-store').json(await gemBoard.board({ week: weekOf(req), fresh: req.query.fresh === '1' }));
  }));

  router.use(errorHandlerMiddleware({ shape: 'string', logger }));
  return router;
}

export default createEarningsRouter;
