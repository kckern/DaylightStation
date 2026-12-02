// A screen's position on every remote surface comes from one clock (the
// controller's positionClock, holding a seek intent while it is open):
// the fleet card and Home "Playing now" read it at 1 Hz, Line up seeks
// through the seek intent, and the seek bar's arrows step from the held seek
// (M12, M13, M16 of the remote-controls audit).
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
  useFleetContext: () => ({ store: world.store, devices: world.devices, loading: false, error: null, connected: true, refresh: () => {}, identity: {} }),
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
import { FleetView } from "./FleetView.jsx";
import { PlayingNow } from "../browse/PlayingNow.jsx";
import { LineUpOffer } from "./LineUpOffer.jsx";
import { SeekBar } from "./SeekBar.jsx";

const T0 = Date.parse('2026-12-02T12:00:00.000Z');
const iso = (ms) => new Date(ms).toISOString();
const ITEM = { contentId: 'plex:1', title: 'Bluey', duration: 600 };

let ctl; let intents; let ackRouter; let http; let n;

function report(deviceId, state, position, at) {
  world.store.receive({
    deviceId,
    snapshot: {
      sessionId: `s-${deviceId}`, state, position, currentItem: ITEM,
      queue: { items: [], currentIndex: -1, upNextCount: 0 }, config: { playbackRate: 1 },
    },
    ts: iso(at),
  });
}
const seeks = () => http.mock.calls
  .filter(([path, body]) => path.endsWith('/transport') && body?.action === 'seekAbs')
  .map(([, body]) => body.value);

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
  world.store = createFleetStore();
  world.devices = [{ id: 'office', name: 'Office' }, { id: 'kitchen', name: 'Kitchen' }];
  ackRouter = createAckRouter();
  http = vi.fn(async () => ({ ok: true }));
  n = 0;
  intents = createIntentStore({ fleetStore: world.store, nameOf: (id) => world.devices.find((d) => d.id === id)?.name ?? id });
  ctl = createRemoteSessionController({ deviceId: 'office', fleetStore: world.store, ackRouter, http, randomUuid: () => `cmd-${++n}`, intentStore: intents });
  report('office', 'playing', 10, T0);
});

afterEach(() => {
  ctl.destroy();
  intents.destroy();
  vi.useRealTimers();
});

describe('one position clock on every surface (M16)', () => {
  it("a fleet card's progress advances each second", async () => {
    render(<Providers><FleetView /></Providers>);
    const card = () => screen.getByTestId('fleet-card-office');
    expect(card()).toHaveTextContent('0:10');
    await act(async () => { vi.advanceTimersByTime(1000); });
    expect(card()).toHaveTextContent('0:11');
    await act(async () => { vi.advanceTimersByTime(2000); });
    expect(card()).toHaveTextContent('0:13');
  });

  it("a paused screen's card stands still", async () => {
    report('office', 'paused', 42, T0);
    render(<Providers><FleetView /></Providers>);
    expect(screen.getByTestId('fleet-card-office')).toHaveTextContent('0:42');
    await act(async () => { vi.advanceTimersByTime(3000); });
    expect(screen.getByTestId('fleet-card-office')).toHaveTextContent('0:42');
  });

  it("Home Playing now's progress advances each second", async () => {
    const entries = [{ deviceId: 'office', contentId: 'plex:1', title: 'Bluey' }];
    render(<Providers><PlayingNow entries={entries} nameFor={() => 'Office'} run={() => {}} favourites={new Set()} /></Providers>);
    const bar = () => screen.getByTestId('home-now-office').querySelector('[role="progressbar"]');
    const at = (seconds) => String((100 * seconds) / 600);
    expect(bar()).toHaveAttribute('aria-valuenow', at(10));
    await act(async () => { vi.advanceTimersByTime(1000); });
    expect(bar()).toHaveAttribute('aria-valuenow', at(11));
    await act(async () => { vi.advanceTimersByTime(2000); });
    expect(bar()).toHaveAttribute('aria-valuenow', at(13));
  });
});

describe('Line up (M12)', () => {
  it('Line up seeks through the intent and a double press sends one seek', async () => {
    report('kitchen', 'playing', 100, T0);
    render(<Providers><LineUpOffer target={{ deviceId: 'office' }} targetName="Office" /></Providers>);
    await act(async () => { fireEvent.click(screen.getByTestId('line-up-kitchen')); });
    // The seek is the screen's seek intent: held at the target at once.
    expect(intents.view('office', 'seek')).toMatchObject({ showIntent: true, target: 100 });
    expect(ctl.position.get().seconds).toBe(100);
    await act(async () => { vi.advanceTimersByTime(200); });
    await act(async () => { fireEvent.click(screen.getByTestId('line-up-kitchen')); });
    expect(seeks()).toEqual([100]);
  });

  it('a later press to a different spot sends a new seek', async () => {
    report('kitchen', 'playing', 100, T0);
    render(<Providers><LineUpOffer target={{ deviceId: 'office' }} targetName="Office" /></Providers>);
    await act(async () => { fireEvent.click(screen.getByTestId('line-up-kitchen')); });
    report('kitchen', 'playing', 200, T0);
    await act(async () => { fireEvent.click(screen.getByTestId('line-up-kitchen')); });
    expect(seeks()).toEqual([100, 200]);
  });
});

describe('seek bar arrows (M13)', () => {
  it('three arrow presses during a held seek land at +15 s', async () => {
    render(<Providers><SeekBar target={{ deviceId: 'office' }} /></Providers>);
    const bar = screen.getByTestId('np-seek');
    await act(async () => { fireEvent.keyDown(bar, { key: 'ArrowRight' }); });
    await act(async () => { vi.advanceTimersByTime(1000); });
    await act(async () => { fireEvent.keyDown(bar, { key: 'ArrowRight' }); });
    await act(async () => { vi.advanceTimersByTime(1000); });
    await act(async () => { fireEvent.keyDown(bar, { key: 'ArrowRight' }); });
    expect(seeks()).toEqual([15, 20, 25]);
  });
});
