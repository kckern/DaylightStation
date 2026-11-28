import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { createIdleSessionSnapshot } from '@shared-contracts/media/shapes.mjs';

vi.mock('../../../../frontend/src/services/WebSocketService.js', () => ({
  wsService: {
    send: vi.fn(),
  },
}));

// Import AFTER mock so the mock is in effect.
import { wsService } from '../../../../frontend/src/services/WebSocketService.js';
import { useSessionStatePublisher } from './useSessionStatePublisher.js';
import { createPlayerSessionRegistry } from '../../../playback/browser/sessions/playerSessionRegistry.js';
import { createPlayerSessionBridge } from '../../../playback/browser/sessions/playerSessionBridge.js';
import { createRegistrySessionSource } from '../../../playback/browser/sessions/registrySessionSource.js';
import { validateSessionSnapshot } from '@shared-contracts/media/shapes.mjs';

function makeSnapshot(overrides = {}) {
  const base = createIdleSessionSnapshot({ sessionId: 's-1', ownerId: 'tv-1' });
  return { ...base, ...overrides };
}

function makeSource(initialSnapshot) {
  let current = initialSnapshot ?? makeSnapshot();
  const handlers = { onChange: null, onStateTransition: null };
  return {
    getSnapshot: vi.fn(() => current),
    setSnapshot: (next) => { current = next; },
    subscribe: vi.fn(({ onChange, onStateTransition }) => {
      handlers.onChange = onChange;
      handlers.onStateTransition = onStateTransition;
      return () => {
        handlers.onChange = null;
        handlers.onStateTransition = null;
      };
    }),
    fireChange: () => handlers.onChange?.(),
    fireState: (state) => handlers.onStateTransition?.(state),
    hasSubscriber: () => handlers.onChange !== null,
  };
}

describe('useSessionStatePublisher', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    wsService.send.mockClear();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('publishes an initial device-state broadcast on mount', () => {
    const source = makeSource();
    renderHook(() => useSessionStatePublisher({
      deviceId: 'tv-1',
      getSnapshot: source.getSnapshot,
      subscribe: source.subscribe,
    }));

    expect(wsService.send).toHaveBeenCalledTimes(1);
    const sent = wsService.send.mock.calls[0][0];
    expect(sent.topic).toBe('device-state');
    expect(sent.deviceId).toBe('tv-1');
    expect(sent.reason).toBe('initial');
    expect(sent.snapshot).toBeTruthy();
    expect(typeof sent.ts).toBe('string');
  });

  it('is a no-op when deviceId is null', () => {
    const source = makeSource();
    renderHook(() => useSessionStatePublisher({
      deviceId: null,
      getSnapshot: source.getSnapshot,
      subscribe: source.subscribe,
    }));
    expect(wsService.send).not.toHaveBeenCalled();
    expect(source.subscribe).not.toHaveBeenCalled();
  });

  it('is a no-op when deviceId is undefined', () => {
    const source = makeSource();
    renderHook(() => useSessionStatePublisher({
      getSnapshot: source.getSnapshot,
      subscribe: source.subscribe,
    }));
    expect(wsService.send).not.toHaveBeenCalled();
  });

  it('debounces onChange: publishes reason=change after 500ms', () => {
    const source = makeSource();
    renderHook(() => useSessionStatePublisher({
      deviceId: 'tv-1',
      getSnapshot: source.getSnapshot,
      subscribe: source.subscribe,
    }));
    wsService.send.mockClear(); // drop the initial publish

    act(() => source.fireChange());
    expect(wsService.send).not.toHaveBeenCalled();

    act(() => { vi.advanceTimersByTime(499); });
    expect(wsService.send).not.toHaveBeenCalled();

    act(() => { vi.advanceTimersByTime(1); });
    expect(wsService.send).toHaveBeenCalledTimes(1);
    expect(wsService.send.mock.calls[0][0].reason).toBe('change');
  });

  it('coalesces multiple rapid onChange calls into a single publish', () => {
    const source = makeSource();
    renderHook(() => useSessionStatePublisher({
      deviceId: 'tv-1',
      getSnapshot: source.getSnapshot,
      subscribe: source.subscribe,
    }));
    wsService.send.mockClear();

    act(() => source.fireChange());
    act(() => { vi.advanceTimersByTime(100); });
    act(() => source.fireChange());
    act(() => { vi.advanceTimersByTime(100); });
    act(() => source.fireChange());

    // Nothing published yet.
    expect(wsService.send).not.toHaveBeenCalled();

    // After the final 500ms window closes, exactly one publish.
    act(() => { vi.advanceTimersByTime(500); });
    expect(wsService.send).toHaveBeenCalledTimes(1);
    expect(wsService.send.mock.calls[0][0].reason).toBe('change');
  });

  it('starts a 5s heartbeat on non-idle transition', () => {
    const source = makeSource(makeSnapshot({ state: 'playing' }));
    renderHook(() => useSessionStatePublisher({
      deviceId: 'tv-1',
      getSnapshot: source.getSnapshot,
      subscribe: source.subscribe,
    }));
    wsService.send.mockClear();

    act(() => source.fireState('playing'));

    act(() => { vi.advanceTimersByTime(499); });
    expect(wsService.send).not.toHaveBeenCalled();

    act(() => { vi.advanceTimersByTime(1); });
    expect(wsService.send).toHaveBeenCalledTimes(1);
    expect(wsService.send.mock.calls[0][0]).toMatchObject({ reason: 'change', snapshot: { state: 'playing' } });

    wsService.send.mockClear();
    act(() => { vi.advanceTimersByTime(4499); });
    expect(wsService.send).not.toHaveBeenCalled();

    act(() => { vi.advanceTimersByTime(1); });
    expect(wsService.send).toHaveBeenCalledTimes(1);
    expect(wsService.send.mock.calls[0][0].reason).toBe('heartbeat');
  });

  it('keeps heartbeating while idle — always-on kiosks must always report', () => {
    const source = makeSource(makeSnapshot({ state: 'playing' }));
    renderHook(() => useSessionStatePublisher({
      deviceId: 'tv-1',
      getSnapshot: source.getSnapshot,
      subscribe: source.subscribe,
    }));
    wsService.send.mockClear();

    act(() => source.fireState('playing'));
    act(() => { vi.advanceTimersByTime(5000); });
    expect(wsService.send.mock.calls.map(([message]) => message.reason)).toEqual(['change', 'heartbeat']);

    // Going idle must NOT silence the device — an idle-but-on kiosk aging
    // out reads as "Not reporting"/"Off" in the fleet, which is reserved for
    // devices that are truly dark.
    act(() => source.fireState('idle'));
    wsService.send.mockClear();

    act(() => { vi.advanceTimersByTime(500); });
    expect(wsService.send).toHaveBeenCalledTimes(1);
    expect(wsService.send.mock.calls[0][0].reason).toBe('change');
    wsService.send.mockClear();

    act(() => { vi.advanceTimersByTime(15000); });
    expect(wsService.send.mock.calls.length).toBeGreaterThanOrEqual(3); // ~every 5s
    expect(wsService.send.mock.calls[0][0].reason).toBe('heartbeat');
  });

  it('unmount cancels debounce and heartbeat and unsubscribes', () => {
    const source = makeSource(makeSnapshot({ state: 'playing' }));
    const { unmount } = renderHook(() => useSessionStatePublisher({
      deviceId: 'tv-1',
      getSnapshot: source.getSnapshot,
      subscribe: source.subscribe,
    }));
    wsService.send.mockClear();

    act(() => source.fireState('playing'));  // start heartbeat
    act(() => source.fireChange());           // arm debounce

    unmount();

    // Subscribe handle should be released.
    expect(source.hasSubscriber()).toBe(false);

    // Neither the pending debounce nor the heartbeat should fire.
    act(() => { vi.advanceTimersByTime(10000); });
    expect(wsService.send).not.toHaveBeenCalled();
  });

  it('skips initial publish when getSnapshot returns null', () => {
    const source = makeSource();
    source.getSnapshot.mockReturnValue(null);
    renderHook(() => useSessionStatePublisher({
      deviceId: 'tv-1',
      getSnapshot: source.getSnapshot,
      subscribe: source.subscribe,
    }));
    expect(wsService.send).not.toHaveBeenCalled();
  });

  // The office screen, 2026-11-28: a YouTube share published `playing` at 0
  // for the whole share. While the intro holds the request the broadcast says
  // `loading` with the fetch on the item; once it plays, the element's time.
  describe('a shared video through the real bridge', () => {
    const queue = { items: [{ queueItemId: 'q-share', contentId: 'share:s000000000001', format: 'video', priority: 'queue' }], currentIndex: 0, upNextCount: 0 };
    function publishFrom(handle) {
      const registry = createPlayerSessionRegistry();
      const bridge = createPlayerSessionBridge({ getPlayerHandle: () => handle, registry, pollMs: 1000 });
      bridge.start();
      const source = createRegistrySessionSource({ registry, ownerId: 'office-tv', audience: null });
      renderHook(() => useSessionStatePublisher({ deviceId: 'office-tv', getSnapshot: source.getSnapshot, subscribe: source.subscribe }));
      return bridge;
    }
    const baseHandle = (over) => ({
      getMediaElement: () => ({ paused: false, ended: false }),
      getNowPlaying: () => ({ item: { contentId: 'share:s000000000001', format: 'video', title: 'A shared video', duration: 1609 } }),
      getQueueSnapshot: () => queue,
      getDuration: () => 1609,
      getMountedContentId: () => 'share:s000000000001',
      ...over,
    });

    it('broadcasts loading at 0 with currentItem.share while the intro holds the request', () => {
      const bridge = publishFrom(baseHandle({
        getContentTime: () => 33,
        getRequestHold: () => ({ contentId: 'share:s000000000001', kind: 'share', jobId: 's000000000001', state: 'downloading', progress: 0.5 }),
      }));
      const sent = wsService.send.mock.calls.at(-1)[0].snapshot;
      expect(sent).toMatchObject({ state: 'loading', position: 0, currentItem: { share: { jobId: 's000000000001', state: 'downloading', progress: 0.5 } } });
      expect(validateSessionSnapshot(sent).valid).toBe(true);
      bridge.stop();
    });

    it('broadcasts the element\'s time once the share plays', () => {
      let t = 53.7;
      const bridge = publishFrom(baseHandle({ getContentTime: () => t, getRequestHold: () => null }));
      expect(wsService.send.mock.calls.at(-1)[0].snapshot.position).toBe(53.7);
      t = 58.7;
      act(() => { vi.advanceTimersByTime(5000); });
      const sent = wsService.send.mock.calls.at(-1)[0].snapshot;
      expect(sent.position).toBe(58.7);
      expect(sent.currentItem.share).toBeUndefined();
      bridge.stop();
    });
  });
});
