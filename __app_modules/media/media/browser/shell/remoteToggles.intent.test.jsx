// A screen's shuffle, repeat, session toggles (Stop after this one, Queue
// what others send), sleep timer and end-of-queue choice run on the
// per-device intent store (peek/intent.js, peek/intentControls.js): the asked
// value shows at once, a second press counts from it, and no control blocks
// another (M17, M18, M22, M23, M26, M27).
//
// Real fleet store, ack router, intent store and RemoteSessionController;
// only the HTTP is stubbed.
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, screen, fireEvent, within } from '@testing-library/react';
import { MantineProvider, Menu } from '@mantine/core';

vi.mock("../logging/mediaLog.js", () => {
  const stub = new Proxy({}, { get: (t, k) => (t[k] ??= vi.fn()) });
  return { default: stub, mediaLog: stub };
});
vi.mock("./NavProvider.jsx", () => ({ useNav: () => ({ push: vi.fn(), view: 'home' }) }));
vi.mock("../household/PlayedEarlier.jsx", () => ({ PlayedEarlier: () => null }));
vi.mock("../net/ws.js", () => ({ subscribeTopicKind: () => () => {}, parseDeviceTopic: () => null }));

import { QueuePanel } from "./QueuePanel.jsx";
import { SessionControlsPanel, SessionControlMenuItems } from "./SessionControlsPanel.jsx";
import { EndOfQueueChoice } from "./EndOfQueueChoice.jsx";
import { PeekContext } from "../peek/PeekContext.js";
import { DispatchContext } from "../cast/DispatchProvider.jsx";
import { FleetContext } from "../fleet/FleetProvider.jsx";
import { createFleetStore } from "../fleet/fleetStore.js";
import { createAckRouter } from "../peek/ackRouter.js";
import { createIntentStore } from "../peek/intent.js";
import { createRemoteSessionController } from "../peek/RemoteSessionController.js";
import mediaLog from "../logging/mediaLog.js";

const T0 = Date.parse('2026-12-02T12:00:00.000Z');
const iso = (ms) => new Date(ms).toISOString();
const ITEM = { contentId: 'plex:1', title: 'Hospital', duration: 420 };
const CONTROLS = {
  addOnly: false, endOfQueue: 'stop', endOfQueueModes: ['stop', 'repeat', 'similar'], stopAfterCurrent: false,
  sleepTimer: null, sleepResume: null, countdown: null, endOfQueueStatus: null, notes: [],
};
const snap = ({ config = {}, controls = {} } = {}) => ({
  sessionId: 's1', state: 'playing', position: 30, currentItem: ITEM,
  queue: {
    items: [{ queueItemId: 'q1', contentId: 'plex:1', title: 'Hospital' }, { queueItemId: 'q2', contentId: 'plex:2', title: 'Keepy Uppy' }],
    currentIndex: 0, upNextCount: 0,
  },
  config: { shuffle: false, repeat: 'off', volume: 50, playbackRate: 1, ...config },
  controls: { ...CONTROLS, ...controls },
});

let fleetStore; let ackRouter; let intents; let ctl; let http; let n; let outcomes;

const bodies = (suffix, key) => http.mock.calls.filter(([path]) => path.endsWith(suffix)).map(([, body]) => body[key]);
const report = (parts, at) => act(() => { fleetStore.receive({ deviceId: 'office', snapshot: snap(parts), ts: iso(at) }); });
const ack = (id, at, ok = true) => act(async () => { ackRouter.resolve({ commandId: id, ok, ...(ok ? { appliedAt: iso(at) } : { error: 'DENIED' }) }); });
const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });

function Providers({ children }) {
  const peek = { getController: (id) => (id === 'office' ? ctl : null), intents };
  return (
    <MantineProvider>
      <DispatchContext.Provider value={outcomes}>
        <FleetContext.Provider value={{ store: fleetStore, devices: [{ id: 'office', name: 'Office' }] }}>
          <PeekContext.Provider value={peek}>{children}</PeekContext.Provider>
        </FleetContext.Provider>
      </DispatchContext.Provider>
    </MantineProvider>
  );
}

function Menus() {
  return (
    <Menu opened>
      <Menu.Target><span /></Menu.Target>
      <Menu.Dropdown><SessionControlMenuItems target={{ deviceId: 'office' }} targetName="Office" /></Menu.Dropdown>
    </Menu>
  );
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
  fleetStore = createFleetStore();
  ackRouter = createAckRouter();
  http = vi.fn(async () => ({ ok: true }));
  n = 0;
  outcomes = { recordLocal: vi.fn(() => 'a1'), resolveLocal: vi.fn() };
  intents = createIntentStore({ fleetStore, nameOf: (id) => (id === 'office' ? 'Office' : id) });
  ctl = createRemoteSessionController({ deviceId: 'office', fleetStore, ackRouter, http, randomUuid: () => `cmd-${++n}`, intentStore: intents });
  fleetStore.receive({ deviceId: 'office', snapshot: snap(), ts: iso(T0 - 1000) });
});

afterEach(() => {
  ctl?.destroy();
  intents?.destroy();
  vi.useRealTimers();
});

describe('Shuffle and Repeat (M17, M18)', () => {
  it('two Shuffle taps send true then false', async () => {
    render(<Providers><QueuePanel target={{ deviceId: 'office' }} /></Providers>);
    const shuffle = () => screen.getByTestId('queue-shuffle');
    fireEvent.click(shuffle());
    expect(shuffle()).toHaveAttribute('aria-pressed', 'true');
    // Never disabled while pending: a press opens a newer intent.
    expect(shuffle()).toBeEnabled();
    fireEvent.click(shuffle());
    expect(shuffle()).toHaveAttribute('aria-pressed', 'false');
    expect(bodies('/shuffle', 'enabled')).toEqual([true]);
    await ack('cmd-1', T0 + 5);
    await flush();
    // The old code sent `!snapshot.shuffle` twice: true, true.
    expect(bodies('/shuffle', 'enabled')).toEqual([true, false]);
  });

  it('two Repeat taps send all then one', async () => {
    render(<Providers><QueuePanel target={{ deviceId: 'office' }} /></Providers>);
    const repeat = () => screen.getByTestId('queue-repeat');
    fireEvent.click(repeat());
    expect(repeat()).toHaveTextContent('Repeat all');
    fireEvent.click(repeat());
    expect(repeat()).toHaveTextContent('Repeat one');
    await ack('cmd-1', T0 + 5);
    await flush();
    expect(bodies('/repeat', 'mode')).toEqual(['all', 'one']);
  });

  it('a pending shuffle is announced and marked; a refused one names the screen', async () => {
    render(<Providers><QueuePanel target={{ deviceId: 'office' }} /></Providers>);
    fireEvent.click(screen.getByTestId('queue-shuffle'));
    await act(async () => { vi.advanceTimersByTime(400); });
    expect(screen.getByTestId('queue-shuffle')).toHaveAttribute('data-intent', 'pending');
    expect(screen.getByTestId('queue-toggle-cue')).toHaveTextContent('Turning shuffle on for Office…');
    await ack('cmd-1', T0 + 400, false);
    await flush();
    expect(screen.getByTestId('queue-shuffle')).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByTestId('queue-toggle-words')).toHaveTextContent("Office didn't change shuffle");
  });
});

describe('Stop after this one and Queue what others send (M22)', () => {
  it('a press replaced in the queue before it was sent is logged superseded, never as a result', async () => {
    mediaLog.sessionControlResult.mockClear();
    mediaLog.sessionControlSuperseded?.mockClear?.();
    render(<Providers><Menus /></Providers>);
    const toggle = () => screen.getByTestId('stop-after-current');
    fireEvent.click(toggle()); // sent: true
    fireEvent.click(toggle()); // queued: false
    fireEvent.click(toggle()); // replaces it: true, never sent false
    await flush();
    expect(mediaLog.sessionControlSuperseded).toHaveBeenCalledWith(expect.objectContaining({ target: 'office', action: 'setStopAfterCurrent', value: false }));
    expect(mediaLog.sessionControlResult).not.toHaveBeenCalledWith(expect.objectContaining({ value: false }));
    expect(mediaLog.sessionControlResult.mock.calls.filter(([e]) => e.action === 'setStopAfterCurrent')).toHaveLength(0);
  });

  it('Stop after this one shows the check at once; a second tap sends the opposite', async () => {
    render(<Providers><Menus /></Providers>);
    const toggle = () => screen.getByTestId('stop-after-current');
    fireEvent.click(toggle());
    expect(toggle()).toHaveAttribute('aria-checked', 'true');
    expect(toggle()).not.toHaveAttribute('data-disabled');
    fireEvent.click(toggle());
    expect(toggle()).toHaveAttribute('aria-checked', 'false');
    await ack('cmd-1', T0 + 5);
    await flush();
    expect(bodies('/stop-after-current', 'enabled')).toEqual([true, false]);
  });

  it('Queue what others send shows the check at once, and stays on under a stale report', async () => {
    render(<Providers><Menus /></Providers>);
    fireEvent.click(screen.getByTestId('add-only-toggle'));
    expect(screen.getByTestId('add-only-toggle')).toHaveAttribute('aria-checked', 'true');
    await ack('cmd-1', T0 + 500);
    act(() => { vi.advanceTimersByTime(4_500); });
    // The heartbeat in flight when the command landed (Review Focus 3).
    report({}, T0 + 400);
    expect(screen.getByTestId('add-only-toggle')).toHaveAttribute('aria-checked', 'true');
    report({ controls: { addOnly: true } }, T0 + 5_000);
    expect(screen.getByTestId('add-only-toggle')).toHaveAttribute('aria-checked', 'true');
    expect(intents.view('office', 'toggle:addOnly').state).toBe('idle');
  });
});

describe('No session control blocks another (M23)', () => {
  it('Cancel countdown while Play now is pending is not dropped', async () => {
    const endsAt = iso(T0 + 7000);
    fleetStore.receive({
      deviceId: 'office',
      snapshot: snap({ controls: { countdown: { seconds: 10, endsAt, remainingSeconds: 7, next: { contentId: 'plex:2', title: 'Keepy Uppy', queueItemId: 'q2' } } } }),
      ts: iso(T0),
    });
    render(<Providers><SessionControlsPanel target={{ deviceId: 'office' }} targetName="Office" /></Providers>);
    fireEvent.click(screen.getByTestId('countdown-start-now'));
    // Play now hides this banner at once (an item intent, M24), so the Cancel
    // comes from another surface for the same screen while Play now's ack has
    // not come; the old single `busy` slot dropped this.
    expect(screen.queryByTestId('countdown-banner')).toBeNull();
    act(() => { ctl.sessionControls.cancelCountdown(); });
    await flush();
    const paths = http.mock.calls.map(([path]) => path);
    expect(paths).toContain('api/v1/device/office/session/countdown/start-now');
    expect(paths).toContain('api/v1/device/office/session/countdown/cancel');
  });
});

describe('When the queue ends (M27)', () => {
  it('end-of-queue radio shows the chosen dot without snapping back', async () => {
    render(<Providers><EndOfQueueChoice target={{ deviceId: 'office' }} targetName="Office" /></Providers>);
    const checked = (value) => within(screen.getByTestId(`queue-end-${value}`)).getByRole('radio').checked;
    fireEvent.click(screen.getByTestId('queue-end-similar'));
    expect(checked('similar')).toBe(true);
    expect(checked('stop')).toBe(false);
    // Not disabled while pending: another choice opens a newer intent.
    expect(within(screen.getByTestId('queue-end-repeat')).getByRole('radio')).toBeEnabled();
    await ack('cmd-1', T0 + 500);
    // After the ack, before the report: the old code snapped back to Stop here.
    expect(checked('similar')).toBe(true);
    act(() => { vi.advanceTimersByTime(4_500); });
    report({}, T0 + 400);
    expect(checked('similar')).toBe(true);
    report({ controls: { endOfQueue: 'similar' } }, T0 + 5_000);
    expect(checked('similar')).toBe(true);
    expect(intents.view('office', 'endOfQueue').state).toBe('idle');
    expect(bodies('/end-of-queue', 'mode')).toEqual(['similar']);
  });
});

describe('Sleep timer (M26)', () => {
  it("sleep shows 'Sleep in 30:00' at once", async () => {
    render(<Providers><Menus /></Providers>);
    fireEvent.click(screen.getByTestId('sleep-timer-button'));
    fireEvent.click(screen.getByTestId('sleep-option-30'));
    // Before any ack or report: the asked timer, counting from now.
    expect(screen.getByTestId('sleep-timer-left')).toHaveTextContent('Sleep in 30:00');
    expect(bodies('/sleep-timer', 'minutes')).toEqual([30]);
    await ack('cmd-1', T0 + 5);
    report({ controls: { sleepTimer: { mode: 'minutes', minutes: 30, setAt: iso(T0), endsAt: iso(T0 + 30 * 60_000), remainingSeconds: 1800, fading: false } } }, T0 + 1_000);
    expect(intents.view('office', 'sleep').state).toBe('idle');
    expect(screen.getByTestId('sleep-timer-left')).toHaveTextContent(/Sleep in (30:00|29:59)/);
  });

  it('turning the timer off shows "Sleep timer" at once', async () => {
    fleetStore.receive({
      deviceId: 'office',
      snapshot: snap({ controls: { sleepTimer: { mode: 'atEnd', atEnd: 'item', setAt: iso(T0), fading: false } } }),
      ts: iso(T0),
    });
    render(<Providers><Menus /></Providers>);
    expect(screen.getByTestId('sleep-timer-left')).toHaveTextContent('Sleep at end of this item');
    fireEvent.click(screen.getByTestId('sleep-timer-button'));
    fireEvent.click(screen.getByTestId('sleep-option-off'));
    expect(screen.queryByTestId('sleep-timer-left')).toBeNull();
    expect(screen.getByTestId('sleep-timer-button')).toHaveTextContent('Sleep timer');
    expect(http.mock.calls.map(([path]) => path)).toContain('api/v1/device/office/session/sleep-timer/cancel');
  });
});
