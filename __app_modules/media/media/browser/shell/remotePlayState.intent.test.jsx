// Play/pause and Stop on a screen run on the per-device intent store
// (peek/intent.js, peek/intentControls.js): every surface that shows the
// screen draws the same intent, a press on any surface supersedes the
// others', and the screen's own answer closes it (Review Focus 1–3).
//
// Real fleet store, ack router, intent store and RemoteSessionController;
// only the transport (HTTP) and the surroundings are stubbed.
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, screen, fireEvent } from '@testing-library/react';
import { MantineProvider } from '@mantine/core';

vi.mock("../logging/mediaLog.js", () => {
  const stub = new Proxy({}, { get: (t, k) => (t[k] ??= vi.fn()) });
  return { default: stub, mediaLog: stub };
});
const nav = { push: vi.fn(), view: 'home', params: {} };
vi.mock("./NavProvider.jsx", () => ({ useNav: () => nav }));

const world = { store: null, devices: [] };
vi.mock("../fleet/useFleetContext.js", () => ({
  useFleetContext: () => ({ store: world.store, devices: world.devices, loading: false, error: null, connected: true, refresh: () => {} }),
}));
vi.mock("../cast/useCastTarget.js", () => ({ useCastTarget: () => ({ targetIds: [] }) }));
vi.mock("../household/useMoveHere.js", () => ({ useMoveHere: () => vi.fn() }));
vi.mock("../house/useHouseSignals.js", () => ({
  useStartStatuses: () => new Map(), useStartedByAll: () => new Map(), useStartedBy: () => null,
}));
vi.mock("../house/HouseQuietControls.jsx", () => ({ HouseQuietBar: () => null }));
vi.mock("../fleet/FleetPlayPicker.jsx", () => ({ FleetPlayPicker: () => null }));
vi.mock("../cast/useStartingOn.js", () => ({ useStartingOn: () => ({ startingList: () => [] }) }));
vi.mock("../household/ItemMenu.jsx", () => ({ ItemMenu: () => null }));

import { createFleetStore } from "../fleet/fleetStore.js";
import { FleetContext } from "../fleet/FleetProvider.jsx";
import { createAckRouter } from "../peek/ackRouter.js";
import { createIntentStore } from "../peek/intent.js";
import { createRemoteSessionController } from "../peek/RemoteSessionController.js";
import { PeekContext } from "../peek/PeekContext.js";
import { ScreenHandle } from "./ScreenHandle.jsx";
import { FleetView } from "./FleetView.jsx";
import { PlayingNow } from "../browse/PlayingNow.jsx";
import { handleStops } from "./handleStop.js";

const T0 = Date.parse('2026-12-02T12:00:00.000Z');
const iso = (ms) => new Date(ms).toISOString();
const ITEM = { contentId: 'plex:1', title: 'Bluey', duration: 600 };

let ctl; let intents; let ackRouter; let http; let n;

function report(state, at, extra = {}) {
  world.store.receive({ deviceId: 'office', snapshot: { sessionId: 's1', state, position: 10, currentItem: ITEM, ...extra }, ts: iso(at) });
}
const actions = () => http.mock.calls.filter(([path]) => path.endsWith('/transport')).map(([, body]) => body.action);
const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });

function Providers({ children }) {
  const peek = { getController: (id) => (id === 'office' ? ctl : null), intents, lastSteeredId: 'office', enterPeek() {}, exitPeek() {} };
  return (
    <MantineProvider>
      <FleetContext.Provider value={{ store: world.store, devices: world.devices, identity: {} }}>
        <PeekContext.Provider value={peek}>{children}</PeekContext.Provider>
      </FleetContext.Provider>
    </MantineProvider>
  );
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
  nav.view = 'home'; nav.params = {};
  world.store = createFleetStore();
  world.devices = [{ id: 'office', name: 'Office' }];
  ackRouter = createAckRouter();
  http = vi.fn(async () => ({ ok: true }));
  n = 0;
  intents = createIntentStore({ fleetStore: world.store, nameOf: (id) => world.devices.find((d) => d.id === id)?.name ?? id });
  ctl = createRemoteSessionController({ deviceId: 'office', fleetStore: world.store, ackRouter, http, randomUuid: () => `cmd-${++n}`, intentStore: intents });
  report('playing', T0 - 1000);
});

afterEach(() => {
  ctl.destroy();
  intents.destroy();
  handleStops.dismiss('office');
  vi.useRealTimers();
});

describe('one play/pause intent on every surface (Review Focus 1)', () => {
  it('ScreenHandle and FleetView show the same pending intent; a tap on either supersedes the other', async () => {
    render(<Providers><ScreenHandle /><FleetView /></Providers>);
    expect(screen.getByTestId('screen-handle-toggle')).toHaveAttribute('aria-label', 'Pause Office');
    expect(screen.getByTestId('fleet-pause-office')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('screen-handle-toggle'));
    // Both show the asked state at once, before the screen says anything.
    expect(screen.getByTestId('screen-handle-toggle')).toHaveAttribute('aria-label', 'Resume Office');
    expect(screen.getByTestId('fleet-resume-office')).toBeInTheDocument();
    expect(screen.getByTestId('fleet-state-office')).toHaveTextContent('Paused');
    expect(actions()).toEqual(['pause']);

    // The fleet card supersedes it: both flip back to the newest press.
    await act(async () => { ackRouter.resolve({ commandId: 'cmd-1', ok: true, appliedAt: iso(T0 + 5) }); });
    fireEvent.click(screen.getByTestId('fleet-resume-office'));
    expect(screen.getByTestId('screen-handle-toggle')).toHaveAttribute('aria-label', 'Pause Office');
    expect(screen.getByTestId('fleet-pause-office')).toBeInTheDocument();
    await flush();
    expect(actions()).toEqual(['pause', 'play']);

    // Pending after 300 ms: a quiet cue naming the screen.
    await act(async () => { vi.advanceTimersByTime(400); });
    expect(screen.getByTestId('fleet-intent-office')).toHaveTextContent('Resuming Office…');
  });

  it('a refused pause says "Office is still playing" on both, then shows the actual', async () => {
    render(<Providers><ScreenHandle /><FleetView /></Providers>);
    fireEvent.click(screen.getByTestId('fleet-pause-office'));
    await act(async () => { ackRouter.resolve({ commandId: 'cmd-1', ok: false, error: 'DENIED' }); });
    await flush();
    expect(screen.getByTestId('fleet-intent-office')).toHaveTextContent('Office is still playing');
    expect(screen.getByTestId('screen-handle-state')).toHaveTextContent('Office is still playing');
    expect(screen.getByTestId('fleet-pause-office')).toBeInTheDocument();
    expect(screen.getByTestId('screen-handle-toggle')).toHaveAttribute('aria-label', 'Pause Office');
  });
});

describe('Stop', () => {
  const entries = [{ deviceId: 'office', contentId: 'plex:1', title: 'Bluey' }];
  const mountRow = () => render(
    <Providers><PlayingNow entries={entries} nameFor={() => 'Office'} run={() => {}} favourites={new Set()} /></Providers>,
  );

  it('hides the row at once and says "Office didn\'t stop" on contradiction', async () => {
    mountRow();
    expect(screen.getByTestId('home-now-office')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('home-now-office-stop'));
    expect(screen.queryByTestId('home-now-office')).toBeNull();
    expect(actions()).toEqual(['stop']);

    await act(async () => { ackRouter.resolve({ commandId: 'cmd-1', ok: true, appliedAt: iso(T0 + 5) }); });
    // The screen keeps playing past one heartbeat after the ack.
    await act(async () => { vi.advanceTimersByTime(4_100); report('playing', T0 + 4_200); });
    expect(screen.getByTestId('home-now-office')).toBeInTheDocument();
    expect(screen.getByTestId('home-now-office-intent')).toHaveTextContent("Office didn't stop");
  });

  it('closes once the screen reports it stopped', async () => {
    mountRow();
    fireEvent.click(screen.getByTestId('home-now-office-stop'));
    await act(async () => { ackRouter.resolve({ commandId: 'cmd-1', ok: true, appliedAt: iso(T0 + 5) }); });
    await act(async () => { vi.advanceTimersByTime(600); world.store.receive({ deviceId: 'office', snapshot: { sessionId: 's1', state: 'idle', currentItem: null }, ts: iso(T0 + 600) }); });
    expect(intents.view('office', 'stop')).toMatchObject({ state: 'idle', value: true });
  });
});

describe('a screen that goes offline mid-intent (Review Focus 2)', () => {
  it('reads lost, then a reconnect report closes it', async () => {
    render(<Providers><ScreenHandle /></Providers>);
    fireEvent.click(screen.getByTestId('screen-handle-toggle'));
    await act(async () => { ackRouter.resolve({ commandId: 'cmd-1', ok: true, appliedAt: iso(T0 + 5) }); });
    await act(async () => { vi.advanceTimersByTime(500); world.store.receive({ deviceId: 'office', snapshot: null, reason: 'offline' }); });
    expect(intents.view('office', 'playState')).toMatchObject({ state: 'lost', value: 'paused' });
    expect(screen.getByTestId('screen-handle-state')).toHaveTextContent("Can't reach Office · trying");
    expect(screen.getByTestId('screen-handle-toggle')).toHaveAttribute('data-intent', 'lost');

    // The clock waits for contact: long past the 15 s timeout, still lost.
    await act(async () => { vi.advanceTimersByTime(20_000); });
    expect(intents.view('office', 'playState')).toMatchObject({ state: 'lost' });

    await act(async () => { report('paused', T0 + 21_000); });
    expect(intents.view('office', 'playState')).toMatchObject({ state: 'idle', value: 'paused' });
    expect(screen.getByTestId('screen-handle-state')).toHaveTextContent('Paused');
    expect(screen.getByTestId('screen-handle-toggle')).toHaveAttribute('aria-label', 'Resume Office');
  });
});

describe('a report stamped before the command (Review Focus 3)', () => {
  it('arriving after the ack neither closes nor contradicts the play intent', async () => {
    report('paused', T0 - 500);
    render(<Providers><ScreenHandle /></Providers>);
    fireEvent.click(screen.getByTestId('screen-handle-toggle'));
    expect(actions()).toEqual(['play']);
    await act(async () => { ackRouter.resolve({ commandId: 'cmd-1', ok: true, appliedAt: iso(T0 + 50) }); });
    // The heartbeat already in flight: stamped T0+20 (before appliedAt), still paused.
    await act(async () => { vi.advanceTimersByTime(4_500); report('paused', T0 + 20); });
    expect(intents.view('office', 'playState')).toMatchObject({ state: 'pending', value: 'playing' });
    expect(screen.getByTestId('screen-handle-toggle')).toHaveAttribute('aria-label', 'Pause Office');
    await act(async () => { report('playing', T0 + 4_600); });
    expect(intents.view('office', 'playState')).toMatchObject({ state: 'idle', value: 'playing' });
  });
});
