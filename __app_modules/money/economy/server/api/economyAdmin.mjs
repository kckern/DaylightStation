import express from 'express';
import { asyncHandler, errorHandlerMiddleware } from '#system/http/middleware/index.mjs';
import { STATUS as MARKET_STATUS } from './market.mjs';

/**
 * Economy Admin API, mounted at /api/v1/admin/economy behind the admin
 * role/app gate: `req.user` is the signed-in grown-up, and every handler
 * refuses without one (401 NO_ADMIN). The actor recorded on settings saves,
 * correction batches and earn-rule changes is `req.user.sub` (the signed-in username); market actions
 * record the parent as `admin:<id>` (a fingerprint would record the bare id).
 *
 *   GET    /overview                          parent overview + last integrity result + ledger store
 *   POST   /integrity                         run the integrity check now
 *   GET    /kids/:id                          one child's bank (200 history rows) + ledgerStore
 *   GET    /ledger?person&type&from&to&ref&cursor&limit   journal search, newest first (limit ≤ 500)
 *   GET    /ledger/:txnId
 *   GET    /settings                          live market block, revision, draft
 *   POST   /settings/draft    {area, patch, baseRevision?}   edit one area of the draft → valid, errors, preview, changed, live
 *   DELETE /settings/draft
 *   POST   /settings/save                     write the draft (history copy first)
 *   GET    /settings/history
 *   POST   /settings/rollback/:n
 *   GET    /earn-rules        PUT /earn-rules {doc}        GET /earn-rules/history
 *   GET    /earn-rules/what-if?week           paid vs owed per person for the week, per currency, + ledgerStore
 *   POST   /corrections/plan  {kind, …}       adjust | reverse | backfill | reprice
 *   POST   /corrections/:id/apply {confirm}   POST /corrections/:id/undo
 *   GET    /corrections       GET /corrections/:id
 *   GET    /why?person&at                     every offer's prices + policy outcome at an instant
 *   GET    /rollout                           the seven rollout steps (state + how)
 *   GET    /rollout/migration                 plan;   POST /rollout/migration/apply
 *   POST   /waiting/approvals/:id {approve, note}
 *   POST   /waiting/redeem    {token}
 *   POST   /waiting/cash-in   {person, usd}   → the child's confirming intent
 *   POST   /waiting/free-grant {person, product, units, note}
 *   POST   /waiting/family-time {device}      unlimited arcade time on a device
 *   POST   /waiting/switches  {spending_paused}
 *
 * Config-changing rollout steps (ledger switch, market live, paidPlay, the
 * Bank tile, TV enforcement) have no routes: the rollout page shows state and how.
 */
// The market's codes, then the Admin's (the Admin wins: a draft that does not
// validate is the editor's 422, not the market's 503).
const STATUS = {
  ...MARKET_STATUS,
  NO_ADMIN: 401, PRECONDITION: 409, NOT_ISSUED: 409,
  STALE_DRAFT: 409, NO_DRAFT: 409, CONFIG_INVALID: 422, CONFIG_UNREADABLE: 503, CONFIG_UNWRITABLE: 422,
  WRONG_AREA: 400, NO_HISTORY: 404, BATCH_APPLIED: 409, NOT_APPLIED: 409, STALE_PREVIEW: 409, NEEDS_CONFIRM: 428,
  BAD_KIND: 400, BAD_AMOUNT: 400, BAD_RATE: 400, ALREADY_REVERSED: 409, INSUFFICIENT: 402, UNKNOWN_TXN: 404,
  NOT_REVERSIBLE: 409, UNKNOWN_BATCH: 404, NO_PERSON: 400, NO_WEEKS: 400, UNKNOWN_CURRENCY: 400, BAD_REQUEST: 400,
  BAD_TRANCHE: 400, BATCH_TXN: 409, NO_ACTOR: 400, NO_PEOPLE: 400,
  NO_EARNINGS: 503, NO_EARN_RULES: 503, NO_MIGRATION: 503, ADMIN_UNAVAILABLE: 503,
};

/** The most rows one ledger search returns. */
export const LEDGER_LIMIT_MAX = 500;

const refusal = (code, message) => Object.assign(new Error(message), { code });

const route = (fn) => asyncHandler(async (req, res) => {
  try {
    const actor = req.user?.sub; // tokenResolver sets { sub, hid, sid, roles }
    if (!actor) throw refusal('NO_ADMIN', 'Sign in as an admin to use the economy Admin.');
    res.set('Cache-Control', 'no-store').json(await fn(req, { actor, parent: `admin:${actor}` }));
  } catch (err) {
    const status = STATUS[err?.code];
    if (!status) throw err;
    res.status(status).json({ error: err.message, code: err.code, ...(err.details || {}) });
  }
});

// A real calendar date written YYYY-MM-DD (CorrectionsService checks its weeks the same way).
const isDay = (v) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
};
const str = (v) => (typeof v === 'string' && v !== '' ? v : null);

export function createEconomyAdminRouter({ settings, corrections, read, earnRules, earningsWhatIf, money, market, intents, ledger, getMigration = () => null, logger = console }) {
  const router = express.Router();

  /* ---- read ---- */
  router.get('/overview', route(() => read.overview()));
  router.post('/integrity', route(() => read.checkIntegrity()));
  router.get('/kids/:id', route((req) => read.kid(req.params.id)));
  router.get('/ledger', route((req) => read.searchJournal({
    person: str(req.query.person), type: str(req.query.type), from: str(req.query.from), to: str(req.query.to), ref: str(req.query.ref),
    cursor: Number(req.query.cursor) || 0, limit: Math.min(LEDGER_LIMIT_MAX, Math.max(1, Number(req.query.limit) || 50)),
  })));
  router.get('/ledger/:txnId', route((req) => read.transaction(req.params.txnId)));
  router.get('/why', route((req) => read.why({ person: str(req.query.person), at: str(req.query.at) })));
  router.get('/rollout', route(() => read.rollout()));

  /* ---- settings ---- */
  router.get('/settings', route(() => settings.get()));
  router.post('/settings/draft', route((req, { actor }) => {
    const { area, patch, baseRevision = null } = req.body || {};
    if (!area || !patch || typeof patch !== 'object') throw refusal('BAD_REQUEST', 'area and patch are required');
    return settings.draft({ area, patch, actor, baseRevision: str(baseRevision) });
  }));
  router.delete('/settings/draft', route(() => { settings.discard(); return { discarded: true }; }));
  router.post('/settings/save', route((req, { actor }) => settings.save({ actor })));
  router.get('/settings/history', route(() => settings.history()));
  router.post('/settings/rollback/:n', route((req, { actor }) => settings.rollback({ n: Number(req.params.n), actor })));

  /* ---- earn rules ---- */
  router.get('/earn-rules', route(() => earnRules.describe()));
  router.put('/earn-rules', route((req, { actor }) => {
    const doc = req.body?.doc;
    if (!doc || typeof doc !== 'object') throw refusal('BAD_REQUEST', 'doc is required');
    return earnRules.replace({ doc, actorId: actor });
  }));
  router.get('/earn-rules/history', route(() => earnRules.history()));
  router.get('/earn-rules/what-if', route(async (req) => {
    const week = str(req.query.week);
    if (week !== null && !isDay(week)) throw refusal('BAD_REQUEST', `week "${week}" is not a YYYY-MM-DD date`);
    return { rows: await earningsWhatIf({ week }), ledgerStore: read.ledgerStore?.() ?? null };
  }));

  /* ---- corrections ---- */
  router.post('/corrections/plan', route((req, { actor }) => {
    const { kind, ...args } = req.body || {};
    return corrections.plan({ ...args, kind, actor });
  }));
  router.post('/corrections/:id/apply', route((req, { actor }) => corrections.apply({ id: req.params.id, actor, confirm: req.body?.confirm === true })));
  router.post('/corrections/:id/undo', route((req, { actor }) => corrections.undo({ id: req.params.id, actor })));
  router.get('/corrections', route(() => corrections.list()));
  router.get('/corrections/:id', route((req) => {
    const b = corrections.get(req.params.id);
    if (!b) throw refusal('UNKNOWN_BATCH', `no correction batch ${req.params.id}`);
    return b;
  }));

  /* ---- migration ---- */
  const migration = () => {
    const m = getMigration();
    if (!m) throw refusal('NO_MIGRATION', 'the migration is not available on this server');
    return m;
  };
  router.get('/rollout/migration', route(() => { const m = migration(); return { status: m.status(), plan: m.plan() }; }));
  router.post('/rollout/migration/apply', route(async (req, { actor }) => {
    const report = await migration().apply();
    logger.info?.('economy.admin.migration.applied', { actor, users: report.length });
    return report;
  }));

  /* ---- what is waiting on a grown-up ---- */
  router.post('/waiting/approvals/:id', route((req, { parent }) => money.decideApproval(req.params.id, { approve: req.body?.approve === true, parent, note: req.body?.note || null })));
  router.post('/waiting/redeem', route((req, { parent }) => {
    const token = str(req.body?.token);
    if (!token) throw refusal('BAD_REQUEST', 'token is required');
    return money.redeem({ token, parent });
  }));
  router.post('/waiting/cash-in', route((req, { parent }) => {
    const { person, usd } = req.body || {};
    if (!person) throw refusal('BAD_REQUEST', 'person is required');
    if (!(Number(usd) > 0)) throw refusal('BAD_AMOUNT', 'usd must be positive');
    // Cash-in credits the journal wallet: before the ledger switch the child's coins are elsewhere.
    if (read.ledgerStore?.() !== 'journal') throw refusal('PRECONDITION', "cash-in needs the ledger on the journal; until the ledger switch the children's coins are in the per-user ledgers");
    return intents.create({ owner: person, action: 'cash-in', details: { usd: Number(usd) }, createdByParent: parent });
  }));
  router.post('/waiting/free-grant', route((req, { actor }) => {
    const { person, product, units, note = null } = req.body || {};
    if (!person || !product) throw refusal('BAD_REQUEST', 'person and product are required');
    if (!(Number(units) > 0)) throw refusal('BAD_AMOUNT', 'units must be positive');
    return market.grantFree({ person, product, units: Number(units), authorizedBy: { kind: 'admin', person: actor }, note });
  }));
  router.post('/waiting/family-time', route((req, { actor }) => {
    const device = str(req.body?.device);
    if (!device) throw refusal('BAD_REQUEST', 'device is required');
    return market.openGrant({ product: 'game-time', device, consumer: 'arcade', participants: [actor], unlimited: true, openedBy: { kind: 'admin', person: actor } });
  }));
  router.post('/waiting/switches', route(async (req, { actor, parent }) => {
    const sw = {};
    if (typeof req.body?.spending_paused === 'boolean') sw.spending_paused = req.body.spending_paused;
    if (!Object.keys(sw).length) throw refusal('BAD_REQUEST', 'spending_paused (true or false) is required');
    const next = await ledger.store.updateState('switches', (s) => ({ ...s, ...sw, _by: parent, _at: new Date(ledger.now()).toISOString() }));
    logger.info?.('economy.switches.changed', { by: parent, switches: sw });
    return next;
  }));

  router.use(errorHandlerMiddleware({ shape: 'string', logger }));
  return router;
}

/**
 * The Admin's stand-in when it could not be built at boot: every route
 * answers 503 ADMIN_UNAVAILABLE (the reason is in the server log).
 */
export function createUnavailableAdminRouter(reason = null) {
  const router = express.Router();
  router.use((req, res) => {
    res.status(503).set('Cache-Control', 'no-store').json({ error: 'The economy Admin is unavailable; see the server log.', code: 'ADMIN_UNAVAILABLE', ...(reason ? { reason } : {}) });
  });
  return router;
}

export default createEconomyAdminRouter;
