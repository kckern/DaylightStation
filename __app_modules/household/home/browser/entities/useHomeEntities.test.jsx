import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useHomeEntities } from './useHomeEntities.js';

const mocks = vi.hoisted(() => ({ api: vi.fn(), data: null, listeners: new Set() }));
vi.mock('@/lib/api.mjs', () => ({ DaylightAPI: mocks.api }));
vi.mock('@/lib/hooks/useVisibleRefresh.js', () => ({ useVisibleRefresh: () => {} }));
vi.mock('@/lib/hooks/useApiResource.js', async () => {
  const React = await import('react');
  return {
    invalidateApiResources: () => {},
    useApiResource: () => {
      const [, force] = React.useState(0);
      React.useEffect(() => { mocks.listeners.add(force); return () => mocks.listeners.delete(force); }, []);
      return { data: mocks.data, loading: false, error: null, reload: () => {}, revalidating: false, poll: () => {} };
    },
  };
});

const lamp = (stateClass, lastChanged) => ({
  id: 'light.garage', name: 'Garage light', stateClass, state: stateClass, controllable: true, lastChanged,
});
const publish = (stateClass, lastChanged) => {
  mocks.data = { entities: [lamp(stateClass, lastChanged)], rooms: [] };
  act(() => { mocks.listeners.forEach(f => f(n => n + 1)); });
};
const wait = (ms) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse('2026-12-02T10:00:00Z') });
  mocks.api.mockReset().mockResolvedValue({});
  mocks.data = { entities: [lamp('off', '2026-12-02T09:00:00Z')], rooms: [] };
});
afterEach(() => vi.useRealTimers());

const setup = async () => {
  const hook = renderHook(() => useHomeEntities());
  await act(async () => { await hook.result.current.toggle(hook.result.current.entities[0]); });
  return hook;
};

describe('home switch settles', () => {
  it('a 7 s Zigbee lag never flips back', async () => {
    const { result } = await setup();
    expect(mocks.api.mock.calls[0][1]).toEqual({ entityId: 'light.garage', desiredState: 'on' });
    await wait(7000);
    publish('off', '2026-12-02T09:00:00Z'); // lagging read, stale stamp
    expect(result.current.entities[0].stateClass).toBe('on');
    expect(result.current.entities[0].pending).toBe(true);
    publish('on', new Date(Date.now()).toISOString());
    expect(result.current.entities[0].stateClass).toBe('on');
    expect(result.current.entities[0].pending).toBeFalsy();
  });

  it('a timeout names the device and then shows the actual', async () => {
    const { result } = await setup();
    await wait(15_500);
    expect(result.current.entities[0].stateClass).toBe('off');
    expect(result.current.entities[0].intentWords).toBe("The garage light didn't turn on");
    await wait(4500);
    expect(result.current.entities[0].intentWords).toBeUndefined();
  });

  it('already on, commanded on, closes at once on a stale stamp', async () => {
    const { result } = await setup();
    publish('on', '2026-12-02T08:00:00Z');
    expect(result.current.entities[0].pending).toBeFalsy();
    expect(result.current.entities[0].stateClass).toBe('on');
  });

  it('a second press supersedes; the same target is not re-sent', async () => {
    const { result } = await setup();
    await act(async () => { await result.current.toggle(result.current.entities[0]); }); // shows on -> off
    expect(mocks.api.mock.calls.map(c => c[1].desiredState)).toEqual(['on', 'off']);
    expect(result.current.entities[0].stateClass).toBe('off');
    // A caller holding a stale 'on' computes the open intent's own target ('off'): no re-send.
    await act(async () => { await result.current.toggle({ ...result.current.entities[0], stateClass: 'on' }); });
    expect(mocks.api).toHaveBeenCalledTimes(2);
  });
});
