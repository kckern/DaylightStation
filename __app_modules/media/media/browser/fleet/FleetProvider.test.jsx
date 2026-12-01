import React, { useContext } from 'react';
import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const identity = { clientId: 'observer-browser', displayName: 'Observer browser', registered: null };
const refreshDevices = vi.fn();
const playbackSubscribers = [];
const playbackUnsubscribes = [];
const deviceStateSubscribers = [];
const statusSubscribers = [];
const observerSnapshot = { sessionId: 'observer-session', state: 'idle', currentItem: null };

vi.mock("./useAppScreens.js", () => ({ useAppScreens: () => ({ appScreens: new Map(), status: 'loaded' }) }));
vi.mock("./useDevices.js", () => ({
  // A configured (physical) device row for the liveness/re-render tests
  // below — round-0's browser test only ever asserted absence/shape of
  // browser rows via `some`/`find`/`filter`, unaffected by this extra entry.
  useDevices: () => ({ devices: [{ id: 'tv-1', name: 'Living Room TV' }], loading: false, error: null, refresh: refreshDevices }),
}));
vi.mock("../identity/useClientIdentity.js", () => ({
  useClientIdentity: () => identity,
}));
vi.mock("../controller/useSessionController.js", () => ({
  useSessionController: () => ({ controller: {}, snapshot: observerSnapshot }),
}));
vi.mock("../net/ws.js", () => ({
  topics: { playbackState: 'playback_state' },
  subscribeTopic: vi.fn((topic, callback) => {
    playbackSubscribers.push({ topic, callback });
    const unsubscribe = vi.fn();
    playbackUnsubscribes.push(unsubscribe);
    return unsubscribe;
  }),
  subscribeTopicKind: vi.fn((kind, callback) => {
    deviceStateSubscribers.push({ kind, callback });
    return vi.fn();
  }),
  onStatus: vi.fn((callback) => {
    statusSubscribers.push(callback);
    return vi.fn();
  }),
}));
vi.mock("../logging/mediaLog.js", () => ({ default: new Proxy({}, { get: () => vi.fn() }) }));

import { FleetContext, FleetProvider } from "./FleetProvider.jsx";
import { adoptBrowserDeviceId, getDeviceId, _resetDeviceIdForTests } from "../../../../../frontend/src/lib/deviceIdentity.js";
import { houseApi } from "../house/houseApi.js";
import { bareScreenId } from "../household/householdModel.js";

afterEach(() => {
  // Always restore real timers, even if a test threw before reaching its
  // own `vi.useRealTimers()` — fake timers left active otherwise hang the
  // pool's teardown.
  vi.useRealTimers();
});

function Probe() {
  const { devices, store } = useContext(FleetContext);
  return <output>{JSON.stringify({ devices, entries: [...store.getAll().entries()] })}</output>;
}

describe('FleetProvider browser session feed', () => {
  it('keeps one stable browser row for repeated sender state and removes its shared-topic subscription on unmount', () => {
    const { unmount } = render(<FleetProvider><Probe /></FleetProvider>);
    const feed = playbackSubscribers.find(({ topic }) => topic === 'playback_state');
    expect(feed).toBeTruthy();

    act(() => {
      feed.callback({ topic: 'playback_state', clientId: 'sender-browser', displayName: 'Sender browser', identity: { clientId: 'sender-browser', deviceId: 'browser:sender-browser', name: 'Sender browser', room: 'Kitchen' }, deviceId: 'browser:sender-browser', ownerId: 'sender-browser', revision: 1, origin: { kind: 'routine', name: 'Breakfast' }, sessionId: 's1', state: 'playing', currentItem: { contentId: 'plex:55854', title: 'Arrival' }, queue: { items: [{ queueItemId: 'q1', contentId: 'plex:55854' }], currentIndex: 0 }, position: 12, config: {}, connected: true, lastHeardAt: '2026-09-22T12:00:00.000Z' });
      feed.callback({ topic: 'playback_state', clientId: 'sender-browser', displayName: 'Sender browser', identity: { clientId: 'sender-browser', deviceId: 'browser:sender-browser', name: 'Sender browser', room: 'Kitchen' }, deviceId: 'browser:sender-browser', ownerId: 'sender-browser', revision: 2, origin: { kind: 'device', id: 'browser:sender-browser' }, sessionId: 's1', state: 'paused', currentItem: { contentId: 'plex:55854', title: 'Arrival' }, queue: { items: [{ queueItemId: 'q1', contentId: 'plex:55854' }], currentIndex: 0 }, position: 14, config: {}, connected: true, lastHeardAt: '2026-09-22T12:00:01.000Z' });
    });

    const result = JSON.parse(screen.getByRole('status').textContent);
    expect(result.devices).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'browser:sender-browser', name: 'Sender browser', isLocal: false }),
    ]));
    expect(result.devices.filter(({ id }) => id === 'browser:sender-browser')).toHaveLength(1);
    expect(result.devices.find(({ id }) => id === 'browser:sender-browser')).toMatchObject({ room: 'Kitchen' });
    expect(result.entries).toContainEqual(['browser:sender-browser', expect.objectContaining({
      identity: expect.objectContaining({ deviceId: 'browser:sender-browser' }),
      connected: true,
      snapshot: expect.objectContaining({ queue: expect.objectContaining({ items: [expect.objectContaining({ queueItemId: 'q1' })] }), meta: expect.objectContaining({ revision: 2, origin: { kind: 'device', id: 'browser:sender-browser' } }) }),
    })]);

    // This provider consumes the one authoritative playback publication path;
    // it must not synthesize a second local browser row from controller state.
    expect(result.devices.some(({ id }) => id === 'browser:observer-browser')).toBe(false);

    unmount();
    expect(playbackUnsubscribes).toContainEqual(expect.any(Function));
    expect(playbackUnsubscribes.at(-1)).toHaveBeenCalledTimes(1);
  });
});

describe('browser identity matches the fleet store key', () => {
  it('the id a browser sends as X-Daylight-Device (so Now on lists it) is the key its snapshot is stored under', () => {
    localStorage.clear();
    delete window.__DAYLIGHT_DEVICE_ID;
    _resetDeviceIdForTests();
    adoptBrowserDeviceId('sender-browser');
    const nowOnId = getDeviceId();
    const { unmount } = render(<FleetProvider><Probe /></FleetProvider>);
    const feed = playbackSubscribers.at(-1);
    act(() => {
      feed.callback({ topic: 'playback_state', clientId: 'sender-browser', displayName: 'Sender browser', identity: { clientId: 'sender-browser', deviceId: nowOnId, name: 'Sender browser' }, deviceId: nowOnId, ownerId: 'sender-browser', revision: 1, sessionId: 's9', state: 'playing', currentItem: { contentId: 'plex:9' }, queue: [], position: 1, config: {}, connected: true, lastHeardAt: '2026-09-22T12:00:00.000Z' });
    });
    const keys = JSON.parse(screen.getByRole('status').textContent).entries.map(([key]) => key);
    expect(keys).toContain(bareScreenId(nowOnId));
    unmount();
    _resetDeviceIdForTests();
  });
});

describe('FleetProvider configured-device liveness re-render', () => {
  it('trusts a silent configured device for two minutes, then flips to uncertain and re-renders to show it', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-22T12:00:00.000Z'));
    const { unmount } = render(<FleetProvider><Probe /></FleetProvider>);
    const feed = [...deviceStateSubscribers].reverse().find(({ kind }) => kind === 'device-state');
    expect(feed).toBeTruthy();

    act(() => {
      feed.callback({ deviceId: 'tv-1', snapshot: { state: 'playing' }, reason: 'change', ts: '2026-09-22T12:00:00.000Z' });
    });
    let result = JSON.parse(screen.getByRole('status').textContent);
    expect(result.devices.find(({ id }) => id === 'tv-1')).toMatchObject({ state: 'playing' });

    // No further broadcasts arrive — the device just went quiet. Nothing
    // else would re-render this provider without the boundary timer.
    act(() => { vi.advanceTimersByTime(119_999); });
    result = JSON.parse(screen.getByRole('status').textContent);
    expect(result.devices.find(({ id }) => id === 'tv-1')).toMatchObject({ state: 'playing' });

    act(() => { vi.advanceTimersByTime(2); }); // crosses the 120_000ms boundary
    result = JSON.parse(screen.getByRole('status').textContent);
    expect(result.devices.find(({ id }) => id === 'tv-1')).toMatchObject({ state: 'uncertain' });

    unmount();
    vi.useRealTimers();
  });

  it('still flips to uncertain at the two-minute boundary even while the WS itself is down', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-22T12:00:00.000Z'));
    const { unmount } = render(<FleetProvider><Probe /></FleetProvider>);
    const feed = [...deviceStateSubscribers].reverse().find(({ kind }) => kind === 'device-state');
    act(() => {
      feed.callback({ deviceId: 'tv-1', snapshot: { state: 'playing' }, reason: 'change', ts: '2026-09-22T12:00:00.000Z' });
    });

    // The WS drops shortly after — markAllStale marks every non-browser
    // entry stale immediately, but must not itself claim 'uncertain' this
    // early, and must not prevent the boundary re-render from happening.
    act(() => { vi.advanceTimersByTime(5_000); });
    act(() => { statusSubscribers.at(-1)({ connected: false }); });
    let result = JSON.parse(screen.getByRole('status').textContent);
    expect(result.devices.find(({ id }) => id === 'tv-1')).toMatchObject({ state: 'playing' });

    act(() => { vi.advanceTimersByTime(120_000 - 5_000 + 2); }); // total elapsed since last heard now past 2 minutes
    result = JSON.parse(screen.getByRole('status').textContent);
    expect(result.devices.find(({ id }) => id === 'tv-1')).toMatchObject({ state: 'uncertain' });

    unmount();
    vi.useRealTimers();
  });

  it('schedules the two-minute boundary from receipt time when the screen clock is behind', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-22T12:00:00.000Z'));
    const { unmount } = render(<FleetProvider><Probe /></FleetProvider>);
    const feed = [...deviceStateSubscribers].reverse().find(({ kind }) => kind === 'device-state');
    act(() => {
      // Sender clock three minutes behind the observer.
      feed.callback({ deviceId: 'tv-1', snapshot: { state: 'playing' }, reason: 'change', ts: '2026-09-22T11:57:00.000Z' });
    });
    let result = JSON.parse(screen.getByRole('status').textContent);
    expect(result.devices.find(({ id }) => id === 'tv-1')).toMatchObject({ state: 'playing' });

    act(() => { vi.advanceTimersByTime(119_999); });
    result = JSON.parse(screen.getByRole('status').textContent);
    expect(result.devices.find(({ id }) => id === 'tv-1')).toMatchObject({ state: 'playing' });

    act(() => { vi.advanceTimersByTime(2); });
    result = JSON.parse(screen.getByRole('status').textContent);
    expect(result.devices.find(({ id }) => id === 'tv-1')).toMatchObject({ state: 'uncertain' });
    unmount();
  });

  it('shows a ten-minute-old replayed snapshot as uncertain at once, and an offline replay as off', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-22T12:10:00.000Z'));
    const { unmount } = render(<FleetProvider><Probe /></FleetProvider>);
    const feed = [...deviceStateSubscribers].reverse().find(({ kind }) => kind === 'device-state');
    act(() => {
      feed.callback({ deviceId: 'tv-1', snapshot: { state: 'playing' }, reason: 'initial', ts: '2026-09-22T12:00:00.000Z', ageMs: 600_000, timestamp: '2026-09-22 05:10:00 am' });
    });
    let result = JSON.parse(screen.getByRole('status').textContent);
    expect(result.devices.find(({ id }) => id === 'tv-1')).toMatchObject({ state: 'uncertain' });
    expect(result.entries.find(([id]) => id === 'tv-1')[1].isStale).toBe(true);

    act(() => {
      feed.callback({ deviceId: 'tv-1', snapshot: { state: 'playing' }, reason: 'offline', ts: '2026-09-22T12:00:00.000Z', ageMs: 600_000 });
    });
    result = JSON.parse(screen.getByRole('status').textContent);
    expect(result.devices.find(({ id }) => id === 'tv-1')).toMatchObject({ state: 'off' });
    unmount();
  });

  it('keeps a live message from a device whose clock is 20s behind fresh and playing', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-22T12:00:00.000Z'));
    const { unmount } = render(<FleetProvider><Probe /></FleetProvider>);
    const feed = [...deviceStateSubscribers].reverse().find(({ kind }) => kind === 'device-state');
    act(() => {
      feed.callback({ deviceId: 'tv-1', snapshot: { state: 'playing' }, reason: 'heartbeat', ts: '2026-09-22T11:59:40.000Z', timestamp: '2026-09-22 05:00:00 am' });
    });
    const result = JSON.parse(screen.getByRole('status').textContent);
    expect(result.devices.find(({ id }) => id === 'tv-1')).toMatchObject({ state: 'playing' });
    expect(result.entries.find(([id]) => id === 'tv-1')[1].isStale).toBe(false);
    unmount();
  });
});

it('reloads the authoritative roster once after a connection is lost and recovered', () => {
  refreshDevices.mockClear();
  render(<FleetProvider><Probe /></FleetProvider>);
  const notify = statusSubscribers.at(-1);
  act(() => notify({ connected: true }));
  expect(refreshDevices).not.toHaveBeenCalled();
  act(() => { notify({ connected: false }); notify({ connected: false }); });
  act(() => { notify({ connected: true }); notify({ connected: true }); });
  expect(refreshDevices).toHaveBeenCalledTimes(1);
});

it('reconciles a newly registered screen and room changes once, skipping matching announcements', async () => {
  const self = { id: 'browser:observer-browser', name: identity.displayName, room: 'Den' };
  let screens = [];
  const list = vi.spyOn(houseApi, 'listScreens').mockImplementation(async () => ({ screens }));
  try {
    const tree = () => <FleetProvider><Probe /></FleetProvider>;
    const { rerender } = render(tree());
    await act(async () => {});
    expect(list).toHaveBeenCalledTimes(1);
    screens = [self];
    identity.registered = self;
    rerender(tree());
    await act(async () => {});
    expect(list).toHaveBeenCalledTimes(2);

    identity.registered = { ...self, lastSeen: new Date().toISOString() };
    rerender(tree());
    expect(list).toHaveBeenCalledTimes(2);

    screens = [{ ...self, room: 'Kitchen' }];
    identity.registered = screens[0];
    rerender(tree());
    await act(async () => {});
    expect(list).toHaveBeenCalledTimes(3);

    screens = [{ ...self, name: 'Renamed browser', room: 'Kitchen' }];
    identity.registered = screens[0];
    identity.displayName = screens[0].name;
    act(() => {
      playbackSubscribers.at(-1).callback({
        identity: { clientId: identity.clientId, name: identity.displayName },
        deviceId: self.id, state: 'idle', ts: new Date().toISOString(),
      });
      rerender(tree());
    });
    await act(async () => {});
    expect(list).toHaveBeenCalledTimes(4);
  } finally {
    identity.displayName = 'Observer browser';
    identity.registered = null;
    list.mockRestore();
  }
});

it('shares the first list read with an unchanged startup announcement', async () => {
  const self = { id: 'browser:observer-browser', name: identity.displayName };
  let finishList;
  const list = vi.spyOn(houseApi, 'listScreens').mockImplementation(() => new Promise(resolve => { finishList = resolve; }));
  try {
    const tree = () => <FleetProvider><Probe /></FleetProvider>;
    const { rerender } = render(tree());
    identity.registered = self;
    rerender(tree());
    await act(async () => finishList({ screens: [self] }));
    expect(list).toHaveBeenCalledTimes(1);
  } finally {
    identity.registered = null;
    list.mockRestore();
  }
});

it('reconciles a confirmed retirement of this browser', async () => {
  const self = { id: 'browser:observer-browser', name: identity.displayName };
  const retired = { ...self, retiredAt: '2026-11-19T10:00:00Z' };
  const list = vi.spyOn(houseApi, 'listScreens')
    .mockResolvedValueOnce({ screens: [self] })
    .mockResolvedValueOnce({ retired: [retired] });
  try {
    const tree = () => <FleetProvider><Probe /></FleetProvider>;
    const { rerender } = render(tree());
    await act(async () => {});
    identity.registered = retired;
    rerender(tree());
    await act(async () => {});
    expect(list).toHaveBeenCalledTimes(2);
  } finally {
    identity.registered = null;
    list.mockRestore();
  }
});

it('refreshes a confirmed self room change while the initial list is still pending', async () => {
  const list = vi.spyOn(houseApi, 'listScreens').mockImplementation(() => new Promise(() => {}));
  try {
    const tree = () => <FleetProvider><Probe /></FleetProvider>;
    const { rerender } = render(tree());
    identity.room = 'Pantry';
    identity.registered = { id: 'browser:observer-browser', name: identity.displayName, room: identity.room };
    rerender(tree());
    expect(list).toHaveBeenCalledTimes(2);
  } finally {
    delete identity.room;
    identity.registered = null;
    list.mockRestore();
  }
});
