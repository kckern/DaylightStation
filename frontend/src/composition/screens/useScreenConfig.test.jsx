import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useScreenConfig } from './useScreenConfig.js';
import {
  prefetchScreenConfig, takePrefetchedScreenConfig, screenIdFromPath, PREFETCH_TTL_MS,
} from './screenConfigPrefetch.js';

const noPrefetch = () => null;
const delays = [100, 200];
const httpError = (status) => Object.assign(new Error(`HTTP ${status}`), { status });
async function flush() { await act(async () => { await Promise.resolve(); await Promise.resolve(); }); }

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe('useScreenConfig', () => {
  it('loads a config', async () => {
    const api = vi.fn(async () => ({ screen: 'office' }));
    const { result } = renderHook(() => useScreenConfig('office', { api, take: noPrefetch, retryDelays: delays }));
    expect(result.current.status).toBe('loading');
    await flush();
    expect(result.current.status).toBe('ready');
    expect(result.current.data).toEqual({ screen: 'office' });
    expect(api).toHaveBeenCalledWith('api/v1/screens/office', {}, 'GET', expect.objectContaining({ signal: expect.anything() }));
  });

  it('a failure retries by itself with backoff, then loads', async () => {
    let calls = 0;
    const api = vi.fn(async () => { calls += 1; if (calls < 3) throw httpError(502); return { screen: 'office' }; });
    const { result } = renderHook(() => useScreenConfig('office', { api, take: noPrefetch, retryDelays: delays }));
    await flush();
    expect(result.current.status).toBe('error');
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    expect(api).toHaveBeenCalledTimes(2);
    expect(result.current.status).toBe('error');
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    expect(api).toHaveBeenCalledTimes(3);
    expect(result.current.status).toBe('ready');
  });

  it('a 404 is not found and waits for a manual retry', async () => {
    const api = vi.fn(async () => { throw httpError(404); });
    const { result } = renderHook(() => useScreenConfig('nope', { api, take: noPrefetch, retryDelays: delays }));
    await flush();
    expect(result.current.status).toBe('not-found');
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(api).toHaveBeenCalledTimes(1);
    await act(async () => { result.current.retry(); });
    await flush();
    expect(api).toHaveBeenCalledTimes(2);
  });

  it('a response for an earlier screen never wins', async () => {
    const resolvers = {};
    const api = vi.fn((path) => new Promise((resolve) => { resolvers[path] = resolve; }));
    const { result, rerender } = renderHook(({ id }) => useScreenConfig(id, { api, take: noPrefetch, retryDelays: delays }), { initialProps: { id: 'office' } });
    rerender({ id: 'living-room' });
    expect(result.current.status).toBe('loading');
    await act(async () => { resolvers['api/v1/screens/office']({ screen: 'office' }); });
    expect(result.current.status).toBe('loading');
    await act(async () => { resolvers['api/v1/screens/living-room']({ screen: 'living-room' }); });
    expect(result.current.data).toEqual({ screen: 'living-room' });
  });

  it('uses the prefetched request instead of fetching again', async () => {
    const api = vi.fn();
    const take = vi.fn(() => ({ promise: Promise.resolve({ screen: 'office' }) }));
    const { result } = renderHook(() => useScreenConfig('office', { api, take, retryDelays: delays }));
    await flush();
    expect(result.current.data).toEqual({ screen: 'office' });
    expect(api).not.toHaveBeenCalled();
  });
});

describe('screenConfigPrefetch', () => {
  it('reads the screen id from the path, a bare /screen being the ad-hoc screen', () => {
    expect(screenIdFromPath('/screen/office-tv')).toBe('office-tv');
    expect(screenIdFromPath('/screens/living-room/party-games/charades')).toBe('living-room');
    expect(screenIdFromPath('/screen')).toBe('adhoc');
    expect(screenIdFromPath('/screens/')).toBe('adhoc');
    expect(screenIdFromPath('/screensaver')).toBeNull();
    expect(screenIdFromPath('/fitness')).toBeNull();
  });

  it('is taken once, only for its own screen, and only while fresh', () => {
    let t = 0;
    const now = () => t;
    const api = vi.fn(() => Promise.resolve({}));
    prefetchScreenConfig('/screen/office', { api, now });
    expect(api).toHaveBeenCalledWith('api/v1/screens/office');
    expect(takePrefetchedScreenConfig('living-room', { now })).toBeNull();
    expect(takePrefetchedScreenConfig('office', { now })).not.toBeNull();
    expect(takePrefetchedScreenConfig('office', { now })).toBeNull();
    prefetchScreenConfig('/screen/office', { api, now });
    t = PREFETCH_TTL_MS + 1;
    expect(takePrefetchedScreenConfig('office', { now })).toBeNull();
  });

  it('does nothing off a screen route', () => {
    const api = vi.fn();
    expect(prefetchScreenConfig('/fitness', { api })).toBeNull();
    expect(api).not.toHaveBeenCalled();
  });
});
