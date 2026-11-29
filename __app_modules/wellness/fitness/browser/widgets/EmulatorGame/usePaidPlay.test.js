// @vitest-environment daylight-dom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';

const api = vi.hoisted(() => ({
  openIntent: vi.fn(), cancelIntent: vi.fn(), openGrant: vi.fn(), reportUsage: vi.fn(), closeGrant: vi.fn(async () => ({ ok: true })),
}));
let waitResult;
vi.mock('../../../../../money/economy/browser/market/marketApi.js', () => ({ marketApi: api, waitForIntent: vi.fn(async () => waitResult) }));
vi.mock('../../../../../money/economy/browser/public.mjs', async () => ({ createGrantMeter: (await vi.importActual('../../../../../money/economy/browser/market/grantMeter.js')).createGrantMeter,
  marketApi: api,
  waitForIntent: vi.fn(async () => waitResult),
}));
const { usePaidPlay } = await import('./usePaidPlay.js');

beforeEach(() => { Object.values(api).forEach((f) => f.mockReset?.()); api.closeGrant.mockImplementation(async () => ({ ok: true })); });

describe('usePaidPlay', () => {
  it('identifies whoever touches the reader, opens a self-metered grant, stops on the market\'s word', async () => {
    api.openIntent.mockResolvedValue({ ok: true, value: { id: 'i1' } });
    waitResult = { state: 'done', intent: { owner: 'kid', state: 'done' } };
    api.openGrant.mockResolvedValue({ ok: true, value: { id: 'g1', remainingMs: 120000 } });
    api.reportUsage.mockResolvedValue({ ok: true, value: { action: 'stop', remainingMs: 0 } });
    const onStop = vi.fn();
    const { result } = renderHook(() => usePaidPlay({ enabled: true, deviceId: 'garage-tv', onStop }));
    let r;
    await act(async () => { r = await result.current.begin(); });
    expect(r).toMatchObject({ ok: true, person: 'kid', grantId: 'g1' });
    expect(api.openIntent).toHaveBeenCalledWith({ owner: '*', action: 'identify', details: { device: 'garage-tv' } });
    expect(api.openGrant).toHaveBeenCalledWith({ intentId: 'i1', product: 'game-time', device: 'garage-tv', consumer: 'arcade', meter: 'self' });
    expect(result.current.state).toMatchObject({ phase: 'playing', remainingMs: 120000 });
    await act(async () => { result.current.attach(() => true); await Promise.resolve(); await Promise.resolve(); });
    expect(onStop).toHaveBeenCalledWith('expired');
    await act(async () => { await result.current.end('expired'); });
    expect(api.closeGrant).toHaveBeenCalledWith('g1', expect.objectContaining({ reason: 'expired' }));
  });
  it('no time left is a child-readable refusal; a cancelled touch does nothing', async () => {
    api.openIntent.mockResolvedValue({ ok: true, value: { id: 'i2' } });
    waitResult = { state: 'done', intent: { owner: 'kid', state: 'done' } };
    api.openGrant.mockResolvedValue({ ok: false, code: 'NO_TIME', message: 'kid has no game-time left' });
    const { result } = renderHook(() => usePaidPlay({ enabled: true, deviceId: 'garage-tv' }));
    let r;
    await act(async () => { r = await result.current.begin(); });
    expect(r).toMatchObject({ ok: false, message: 'No game time left. Buy some at the Bank.' });
    waitResult = { state: 'expired', intent: null };
    await act(async () => { r = await result.current.begin(); });
    expect(r).toMatchObject({ ok: false, cancelled: true });
    expect(api.openGrant).toHaveBeenCalledTimes(1);
  });
  it('disabled paid play lets the caller continue unpaid', async () => {
    const { result } = renderHook(() => usePaidPlay({ enabled: false, deviceId: 'x' }));
    let r;
    await act(async () => { r = await result.current.begin(); });
    expect(r).toMatchObject({ ok: true, unpaid: true });
    expect(api.openIntent).not.toHaveBeenCalled();
  });
});
