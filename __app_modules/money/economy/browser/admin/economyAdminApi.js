/**
 * Browser client for the economy Admin API (/api/v1/admin/economy). The
 * signed-in admin session is the proof; no fingerprint is involved.
 * Every call resolves to { ok: true, value } or
 * { ok: false, code, message, status, details } so pages branch on a shape,
 * never on a thrown error. `message` is the server's refusal, shown as is.
 */
import { DaylightAPI } from '@/lib/api.mjs';
import getLogger from '@/lib/logging/Logger.js';

let _logger;
const logger = () => (_logger ??= getLogger().child({ component: 'economy-admin-api' }));
const BASE = 'api/v1/admin/economy';
const enc = encodeURIComponent;

/** Drop empty filters so the query string carries only what was set. */
const qs = (q = {}) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) if (v !== null && v !== undefined && v !== '') p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : '';
};

async function call(path, data, method = 'GET') {
  try {
    const value = await DaylightAPI(`${BASE}/${path}`, data || {}, method);
    return { ok: true, value };
  } catch (err) {
    const body = err?.body && typeof err.body === 'object' ? err.body : {};
    const out = {
      ok: false,
      status: err?.status ?? null,
      code: body.code || (err?.transient ? 'OFFLINE' : 'ERROR'),
      message: body.error || err?.message || 'Something went wrong.',
      details: body,
    };
    logger().warn('economy.admin.api.refused', { path, method, status: out.status, code: out.code });
    return out;
  }
}

export const economyAdminApi = {
  /* read */
  overview: () => call('overview'),
  kid: (id) => call(`kids/${enc(id)}`),
  ledger: ({ person, type, from, to, ref, cursor, limit } = {}) => call(`ledger${qs({ person, type, from, to, ref, cursor, limit })}`),
  transaction: (txnId) => call(`ledger/${enc(txnId)}`),
  why: ({ person, at } = {}) => call(`why${qs({ person, at })}`),
  rollout: () => call('rollout'),
  /** Run the integrity check now → { problems, checkedAt }. */
  checkIntegrity: () => call('integrity', {}, 'POST'),

  /* settings */
  settings: {
    get: () => call('settings'),
    /** `baseRevision`: the revision the form loaded; the server refuses STALE_DRAFT once it has moved on. */
    draft: (area, patch, baseRevision = null) => call('settings/draft', { area, patch, ...(baseRevision ? { baseRevision } : {}) }, 'POST'),
    discard: () => call('settings/draft', {}, 'DELETE'),
    save: () => call('settings/save', {}, 'POST'),
    history: () => call('settings/history'),
    rollback: (n) => call(`settings/rollback/${enc(n)}`, {}, 'POST'),
  },

  /* earn rules */
  earnRules: {
    get: () => call('earn-rules'),
    replace: (doc) => call('earn-rules', { doc }, 'PUT'),
    history: () => call('earn-rules/history'),
    whatIf: (week) => call(`earn-rules/what-if${qs({ week })}`),
  },

  /* corrections */
  corrections: {
    /** body: { kind: 'adjust'|'reverse'|'backfill'|'reprice', ... } */
    plan: (body) => call('corrections/plan', body, 'POST'),
    apply: (id, confirm = false) => call(`corrections/${enc(id)}/apply`, { confirm: confirm === true }, 'POST'),
    undo: (id) => call(`corrections/${enc(id)}/undo`, {}, 'POST'),
    list: () => call('corrections'),
    get: (id) => call(`corrections/${enc(id)}`),
  },

  /* rollout migration */
  migration: {
    get: () => call('rollout/migration'),
    apply: () => call('rollout/migration/apply', {}, 'POST'),
  },

  /* what is waiting on a grown-up */
  waiting: {
    decide: (id, approve, note = null) => call(`waiting/approvals/${enc(id)}`, { approve: approve === true, note }, 'POST'),
    redeem: (token) => call('waiting/redeem', { token }, 'POST'),
    cashIn: (person, usd) => call('waiting/cash-in', { person, usd }, 'POST'),
    freeGrant: ({ person, product = 'game-time', units, note = null }) => call('waiting/free-grant', { person, product, units, note }, 'POST'),
    familyTime: (device) => call('waiting/family-time', { device }, 'POST'),
    switches: ({ spending_paused }) => call('waiting/switches', { spending_paused }, 'POST'),
  },
};

export default economyAdminApi;
