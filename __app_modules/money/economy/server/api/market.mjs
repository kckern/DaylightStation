import express from 'express';
import { asyncHandler, errorHandlerMiddleware } from '#system/http/middleware/index.mjs';

/**
 * Household market API (spec §6–§13), mounted at /api/v1/economy/market.
 *
 * Nothing here moves value on a bare call. Child actions open an intent that
 * a fingerprint at the reader confirms (IntentService); parent actions need a
 * parent's confirmed `identify` intent (parentIntentId) or a parent scan within
 * the relay's admin session window. Consumers (the arcade) open grants only
 * from a confirmed intent or a remote-start code.
 *
 * Kid surfaces
 *   GET    /people                                  who has a bank: the children, [{id, name}]
 *   GET    /people/:id/bank                         the bank read model (incl. this week's statement)
 *   POST   /people/:id/statement/print              print this week's statement
 *   POST   /quotes            {person, offer, currency}
 *   POST   /intents           {owner, action, details, offer?, currency?}   → intent (waiting for a finger)
 *   GET    /intents/:id                             poll an intent's state/result
 *   DELETE /intents/:id                             cancel
 *   GET    /transfers/preview ?from&to&currency&amount
 *   GET    /cash-out/quote    ?person&coins
 *   GET    /deposits/preview  ?person&offer&amount
 * Consumers
 *   POST   /grants            {intentId | code, product, device, consumer}
 *   GET    /grants/:id        status;  GET /grants?device=… open grants
 *   POST   /grants/:id/usage  {observedPlayingMs?, deltaMs?, status}  → {action, say, remainingMs, …}
 *   POST   /grants/:id/close  {reason, observedPlayingMs?, stopFailed?}
 * Parent
 *   GET    /parent/overview
 *   POST   /parent/approvals/:id   {approve, parentIntentId?}
 *   POST   /parent/redeem          {token, parentIntentId?}
 *   POST   /parent/cash-in         {person, usd, parentIntentId?}  → the child's confirming intent
 *   POST   /parent/free-grant      {person, product, units, note, parentIntentId?}
 *   POST   /parent/switches        {spending_paused?, …}
 *   POST   /parent/reverse/:txnId  {note}
 *   POST   /parent/reprint/:id
 *   POST   /parent/grants          {product, device, consumer, unlimited:true}   family time
 *   GET    /parent/migration       plan;  POST /parent/migration  apply
 *   GET    /status                 config validity, mode, defaults used
 *   GET    /integrity
 */
export const STATUS = {
  POLICY_REFUSED: 409, NEEDS_APPROVAL: 409, CAP_REACHED: 409, NOT_SOLD: 409, QUOTE_EXPIRED: 409, GRANT_OPEN: 409, NO_TIME: 402,
  UNAFFORDABLE: 402, RESERVE_SHORT: 409, FEED_STALE: 503, MARKET_CLOSED: 409, CONFIG_INVALID: 503, MARKET_OFF: 409,
  NO_INTENT: 404, NO_GRANT: 404, UNKNOWN_PERSON: 404, NO_POOL: 404, NO_DEPOSIT: 404, NO_POSITION: 404, UNKNOWN_INSTRUMENT: 404,
  NOT_PARENT: 403, NOT_CONFIRMED: 403, BAD_CODE: 403, PRINT_FAILED: 502, ALREADY_REDEEMED: 409, VOIDED: 409, EXPIRED: 409,
  HOLD_PERIOD: 409, LOCKED: 409, BAD_AMOUNT: 400, INVESTING_OFF: 409, CASH_OUT_OFF: 409, CASH_IN_OFF: 409, POOLS_OFF: 409,
  NEEDS_AGREEMENT: 409, NOT_A_MEMBER: 409, NOT_A_CONSUMER: 403, UNKNOWN_ACTION: 400, BAD_REQUEST: 400,
  NO_APPROVAL: 404, UNKNOWN_TXN: 404, UNKNOWN_ENTITLEMENT: 404, NOT_YOURS: 403,
  NOT_PRINTABLE: 409, NOT_REPRINTABLE: 409, NOT_REFUNDABLE: 409, NOT_REVERSIBLE: 409, PARTIAL_DUPLICATE: 409, BAD_RULE: 400,
  INSUFFICIENT: 402, UNKNOWN_CURRENCY: 409, ZERO_LINE: 400,
  // Config problems the household can fix: the service is unavailable, not broken.
  CORRUPT_JOURNAL: 503, NO_RULE: 503, UNKNOWN_SOURCE: 503, BAD_FORMULA: 503, CYCLE: 503,
};

class HttpRefusal extends Error { constructor(code, message) { super(message); this.code = code; } }

// What a child may open from a kid surface. Cash-in is parent-only
// (/parent/cash-in); identify-anyone is for the shared surfaces that wait
// for "whoever touches" and is never a parent's proof.
const CHILD_ACTIONS = new Set([
  'identify', 'purchase', 'top-up', 'join', 'cover', 'transfer', 'pool-create', 'pool-join', 'contribute',
  'pool-approve', 'deposit', 'deposit-break', 'deposit-rollover', 'buy', 'sell', 'cash-out', 'remote-start',
]);

const route = (fn) => asyncHandler(async (req, res) => {
  try {
    res.json(await fn(req));
  } catch (err) {
    const status = STATUS[err?.code];
    if (!status) throw err;
    res.status(status).json({ error: err.message, code: err.code, ...(err.details || {}) });
  }
});

export function createMarketRouter({ market, money, savings, intents, bank, ledger, jobs, getMigration = () => null, parentCheck, logger = console }) {
  const router = express.Router();

  const requireParent = async (req) => {
    const who = await parentCheck(req.body?.parentIntentId || req.query?.parentIntentId || null);
    if (!who) throw new HttpRefusal('NOT_PARENT', 'A grown-up needs to confirm with a fingerprint.');
    return who;
  };

  const confirmedPerson = (intentId, { actions = ['identify', 'remote-start'] } = {}) => {
    const i = intents.get(intentId);
    if (!i || i.state !== 'done' || !actions.includes(i.action)) throw new HttpRefusal('NOT_CONFIRMED', 'That has not been confirmed at the reader.');
    if (ledger.now() - Date.parse(i.createdAt) > 15 * 60000) throw new HttpRefusal('NOT_CONFIRMED', 'That confirmation is too old.');
    return i;
  };

  /* ---- kid surfaces ---- */
  router.get('/people', route(() => bank.people()));
  router.get('/people/:id/bank', route((req) => bank.forPerson(req.params.id)));

  router.post('/people/:id/statement/print', route(async (req) => money.printStatement({ person: req.params.id, statement: bank.statement(req.params.id) })));

  router.post('/quotes', route(async (req) => {
    const { person, offer, currency } = req.body || {};
    return market.quote(person, offer, currency);
  }));

  router.post('/intents', route(async (req) => {
    const { owner, action, details = {}, offer = null, currency = null } = req.body || {};
    if (!owner || !action) throw new HttpRefusal('BAD_REQUEST', 'owner and action are required');
    if (!CHILD_ACTIONS.has(action)) throw new HttpRefusal('BAD_REQUEST', `${action} cannot be opened here`);
    let quote = null;
    if (action === 'purchase' || action === 'top-up') {
      quote = await market.quote(owner, offer, currency);
      if (quote.outcome === 'refuse' || quote.outcome === 'quote-only') throw new HttpRefusal('POLICY_REFUSED', quote.message || 'Not right now.');
    }
    if (action === 'transfer') {
      const pre = await money.previewTransfer({ from: owner, to: details.to, currency: details.currency, amount: details.amount });
      if (pre.outcome === 'refuse') throw new HttpRefusal('POLICY_REFUSED', pre.message);
    }
    const { trace, ...q } = quote || {};
    return intents.create({ owner, action, details, quote: quote ? q : null });
  }));

  router.get('/intents/:id', route(async (req) => {
    const i = intents.get(req.params.id);
    if (!i) throw new HttpRefusal('NO_INTENT', 'nothing waiting');
    return i;
  }));
  router.delete('/intents/:id', route((req) => intents.cancel(req.params.id)));

  router.get('/transfers/preview', route((req) => money.previewTransfer({ from: req.query.from, to: req.query.to, currency: req.query.currency, amount: Number(req.query.amount) })));
  router.get('/cash-out/quote', route((req) => { const { reading, ...q } = money.cashOutQuote({ person: req.query.person, coins: Number(req.query.coins) }); return q; }));
  router.get('/deposits/preview', route((req) => savings.previewDeposit({ person: req.query.person, offerId: req.query.offer, amount: Number(req.query.amount) })));

  /* ---- consumers ---- */
  router.post('/grants', route(async (req) => {
    // Only the confirmed person opens the grant: other players join with
    // their own finger (a `join` intent), never by being named in the body.
    const { intentId = null, code = null, product, device, consumer, meter = 'observed' } = req.body || {};
    let person;
    if (code) person = (await intents.redeemStartCode({ code, device })).person;
    else person = confirmedPerson(intentId).owner;
    return market.openGrant({ product, device, consumer, participants: [person], meter, openedBy: { kind: code ? 'code' : 'intent', ref: code || intentId } });
  }));
  router.get('/grants', route((req) => market.openGrants({}).filter((g) => !req.query.device || g.device === req.query.device).map((g) => market.grantStatus(g))));
  router.get('/grants/:id', route(async (req) => { const g = market.grant(req.params.id); if (!g) throw new HttpRefusal('NO_GRANT', 'no such game'); return market.grantStatus(g); }));
  router.post('/grants/:id/usage', route((req) => market.reportUsage(req.params.id, req.body || {})));
  router.post('/grants/:id/close', route((req) => market.closeGrant(req.params.id, req.body || {}).then(({ grant, ...s }) => s)));

  /* ---- parent ---- */
  router.get('/parent/overview', route(async (req) => { await requireParent(req); return bank.parentOverview(); }));
  router.post('/parent/approvals/:id', route(async (req) => { const p = await requireParent(req); return money.decideApproval(req.params.id, { approve: !!req.body?.approve, parent: p, note: req.body?.note || null }); }));
  router.post('/parent/redeem', route(async (req) => { const p = await requireParent(req); return money.redeem({ token: req.body?.token, parent: p }); }));
  router.post('/parent/cash-in', route(async (req) => {
    const p = await requireParent(req);
    const { person, usd } = req.body || {};
    if (!(Number(usd) > 0)) throw new HttpRefusal('BAD_AMOUNT', 'usd must be positive');
    return intents.create({ owner: person, action: 'cash-in', details: { usd: Number(usd) }, createdByParent: p });
  }));
  router.post('/parent/free-grant', route(async (req) => {
    const p = await requireParent(req);
    const { person, product, units, note = null } = req.body || {};
    return market.grantFree({ person, product, units: Number(units), authorizedBy: { kind: 'parent', person: p }, note });
  }));
  router.post('/parent/switches', route(async (req) => {
    const p = await requireParent(req);
    const { parentIntentId, ...sw } = req.body || {};
    const next = await ledger.store.updateState('switches', (s) => ({ ...s, ...sw, _by: p, _at: new Date().toISOString() }));
    logger.info?.('economy.switches.changed', { by: p, switches: sw });
    return next;
  }));
  router.post('/parent/reverse/:txnId', route(async (req) => { const p = await requireParent(req); return ledger.reverse(req.params.txnId, { authorizedBy: { kind: 'parent', person: p }, note: req.body?.note || null }); }));
  router.post('/parent/reprint/:id', route(async (req) => { const p = await requireParent(req); return money.reprint(req.params.id, { parent: p }); }));
  router.post('/parent/grants', route(async (req) => {
    const p = await requireParent(req);
    const { product, device, consumer } = req.body || {};
    return market.openGrant({ product, device, consumer, participants: [p], unlimited: true, openedBy: { kind: 'parent', person: p } });
  }));
  router.get('/parent/migration', route(async (req) => { await requireParent(req); const migration = getMigration(); if (!migration) throw new HttpRefusal('BAD_REQUEST', 'migration is not available'); return { status: migration.status(), plan: migration.plan() }; }));
  router.post('/parent/migration', route(async (req) => { await requireParent(req); const migration = getMigration(); if (!migration) throw new HttpRefusal('BAD_REQUEST', 'migration is not available'); return migration.apply(); }));

  router.get('/status', route(async () => { const r = ledger.config(); return { mode: r.config.mode, valid: r.valid, errors: r.errors, defaultsUsed: r.defaultsUsed }; }));
  router.get('/integrity', route(async () => ({ problems: jobs.integrity() })));

  router.use(errorHandlerMiddleware({ shape: 'string' }));
  return router;
}
