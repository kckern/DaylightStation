import { describe, it, expect, vi, beforeEach } from 'vitest';

const api = vi.hoisted(() => vi.fn());
vi.mock('@/lib/api.mjs', () => ({ DaylightAPI: (...a) => api(...a) }));
vi.mock('@/lib/logging/Logger.js', () => ({ default: () => ({ child: () => ({ info() {}, warn() {}, debug() {}, error() {} }) }) }));

import { economyAdminApi } from './economyAdminApi.js';

const refuse = (status, body) => Object.assign(new Error(`HTTP ${status}`), { status, body });

beforeEach(() => api.mockReset());

describe('economyAdminApi', () => {
  it('resolves a success to { ok: true, value }', async () => {
    api.mockResolvedValueOnce({ mode: 'live' });
    await expect(economyAdminApi.overview()).resolves.toEqual({ ok: true, value: { mode: 'live' } });
    expect(api).toHaveBeenCalledWith('api/v1/admin/economy/overview', {}, 'GET');
  });

  it('maps a 409 refusal to { ok: false, code } with the server message', async () => {
    api.mockRejectedValueOnce(refuse(409, { error: 'that transaction cannot be reversed', code: 'NOT_REVERSIBLE' }));
    const r = await economyAdminApi.corrections.plan({ kind: 'reverse', txnId: 't1', reason: 'oops' });
    expect(r).toMatchObject({ ok: false, status: 409, code: 'NOT_REVERSIBLE', message: 'that transaction cannot be reversed' });
    expect(api).toHaveBeenCalledWith('api/v1/admin/economy/corrections/plan', { kind: 'reverse', txnId: 't1', reason: 'oops' }, 'POST');
  });

  it('carries NEEDS_CONFIRM details and sends confirm only as a boolean', async () => {
    api.mockRejectedValueOnce(refuse(428, { error: 'confirm to apply', code: 'NEEDS_CONFIRM', over: [{ person: 'kid-one' }] }));
    const r = await economyAdminApi.corrections.apply('b1');
    expect(r.code).toBe('NEEDS_CONFIRM');
    expect(r.details.over).toEqual([{ person: 'kid-one' }]);
    expect(api).toHaveBeenCalledWith('api/v1/admin/economy/corrections/b1/apply', { confirm: false }, 'POST');
  });

  it('builds the ledger query from the filters that are set', async () => {
    api.mockResolvedValueOnce({ items: [], nextCursor: null, total: 0 });
    await economyAdminApi.ledger({ person: 'kid-one', type: '', ref: null, cursor: 50, limit: 50 });
    expect(api).toHaveBeenCalledWith('api/v1/admin/economy/ledger?person=kid-one&cursor=50&limit=50', {}, 'GET');
  });

  it('runs the integrity check with a POST, and sends settings and earn-rule calls to their routes', async () => {
    api.mockResolvedValue({});
    await economyAdminApi.checkIntegrity();
    expect(api).toHaveBeenLastCalledWith('api/v1/admin/economy/integrity', {}, 'POST');
    await economyAdminApi.settings.draft('rates', { price_sources: {} });
    expect(api).toHaveBeenLastCalledWith('api/v1/admin/economy/settings/draft', { area: 'rates', patch: { price_sources: {} } }, 'POST');
    await economyAdminApi.settings.rollback(3);
    expect(api).toHaveBeenLastCalledWith('api/v1/admin/economy/settings/rollback/3', {}, 'POST');
    await economyAdminApi.earnRules.whatIf('2026-11-23');
    expect(api).toHaveBeenLastCalledWith('api/v1/admin/economy/earn-rules/what-if?week=2026-11-23', {}, 'GET');
  });

  it('names a transient failure OFFLINE', async () => {
    api.mockRejectedValueOnce(Object.assign(new Error('network'), { transient: true }));
    await expect(economyAdminApi.kid('kid-one')).resolves.toMatchObject({ ok: false, code: 'OFFLINE' });
  });
});
