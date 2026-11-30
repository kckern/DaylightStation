/**
 * Browser client for the household market API (/api/v1/economy/market).
 * Every call resolves to { ok: true, value } or { ok: false, code, message,
 * status } so screens branch on a shape, never on a thrown error.
 */
import { DaylightAPI } from '@/lib/api.mjs';
import getLogger from '@/lib/logging/Logger.js';

let _logger;
const logger = () => (_logger ??= getLogger().child({ component: 'economy-market-api' }));
const BASE = 'api/v1/economy/market';

async function call(path, data, method = 'GET') {
  try {
    const value = await DaylightAPI(`${BASE}/${path}`, data || {}, method);
    return { ok: true, value };
  } catch (err) {
    const body = err?.body || {};
    const out = { ok: false, status: err?.status ?? null, code: body.code || (err?.transient ? 'OFFLINE' : 'ERROR'), message: body.error || err?.message || 'Something went wrong.', details: body };
    logger().warn('market.api.refused', { path, method, status: out.status, code: out.code });
    return out;
  }
}

export const marketApi = {
  people: () => call('people'),
  bank: (person) => call(`people/${encodeURIComponent(person)}/bank`),
  printStatement: (person) => call(`people/${encodeURIComponent(person)}/statement/print`, {}, 'POST'),
  quote: (person, offer, currency) => call('quotes', { person, offer, currency }, 'POST'),
  openIntent: ({ owner, action, details = {}, offer = null, currency = null }) => call('intents', { owner, action, details, offer, currency }, 'POST'),
  intent: (id) => call(`intents/${encodeURIComponent(id)}`),
  cancelIntent: (id) => call(`intents/${encodeURIComponent(id)}`, {}, 'DELETE'),
  previewTransfer: (q) => call(`transfers/preview?${new URLSearchParams(q)}`),
  cashOutQuote: (person, coins) => call(`cash-out/quote?${new URLSearchParams({ person, coins })}`),
  previewDeposit: (person, offer, amount) => call(`deposits/preview?${new URLSearchParams({ person, offer, amount })}`),
  openGrant: (body) => call('grants', body, 'POST'),
  grant: (id) => call(`grants/${encodeURIComponent(id)}`),
  grantsOn: (device) => call(`grants?${new URLSearchParams({ device })}`),
  reportUsage: (id, body) => call(`grants/${encodeURIComponent(id)}/usage`, body, 'POST'),
  closeGrant: (id, body) => call(`grants/${encodeURIComponent(id)}/close`, body, 'POST'),
  status: () => call('status'),
  parent: {
    overview: (parentIntentId) => call(`parent/overview?${new URLSearchParams({ parentIntentId })}`),
    decide: (id, approve, parentIntentId) => call(`parent/approvals/${encodeURIComponent(id)}`, { approve, parentIntentId }, 'POST'),
    redeem: (token, parentIntentId) => call('parent/redeem', { token, parentIntentId }, 'POST'),
    cashIn: (person, usd, parentIntentId) => call('parent/cash-in', { person, usd, parentIntentId }, 'POST'),
    freeGrant: (body) => call('parent/free-grant', body, 'POST'),
    switches: (body) => call('parent/switches', body, 'POST'),
    familyTime: (body) => call('parent/grants', body, 'POST'),
  },
};

/**
 * Wait for an intent to finish (a finger at the reader). Polls; resolves to
 * { state: 'done'|'failed'|'expired'|'cancelled', intent } — never throws.
 * onUpdate(intent) fires on every change (e.g. waiting for the second finger).
 */
export async function waitForIntent(id, { onUpdate = null, everyMs = 700, signal = null } = {}) {
  let last = null;
  for (;;) {
    if (signal?.aborted) return { state: 'cancelled', intent: last };
    const r = await marketApi.intent(id);
    if (r.ok) {
      const i = r.value;
      if (!last || i.state !== last.state || (i.confirmed?.length ?? 0) !== (last.confirmed?.length ?? 0)) onUpdate?.(i);
      last = i;
      // 'running' = confirmed, the action is being carried out: keep waiting.
      if (i.state !== 'open' && i.state !== 'running') return { state: i.state, intent: i };
      if (i.state === 'open' && Date.parse(i.expiresAt) < Date.now()) return { state: 'expired', intent: i };
    }
    await new Promise((res) => setTimeout(res, everyMs));
  }
}
