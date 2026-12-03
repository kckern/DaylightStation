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

const world = { store: null, devices: [], identity: {} };
vi.mock("../fleet/useFleetContext.js", () => ({
  useFleetContext: () => ({ store: world.store, devices: world.devices, loading: false, error: null, connected: true, refresh: () => {}, identity: world.identity }),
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
import { createBrowserSessionController } from "../peek/BrowserSessionController.js";

const T0 = Date.parse('2026-12-02T12:00:00.000Z');
const iso = (ms) => new Date(ms).toISOString();
const ITEM = { contentId: 'plex:1', title: 'Bluey', duration: 600 };

let ctl; let intents; let ackRouter; let http; let n; let browserCtl; let correlator; let getController;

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
  const peek = { getController, intents, lastSteeredId: 'office', enterPeek() {}, exitPeek() {} };
  return (
    <MantineProvider>
      <FleetContext.Provider value={{ store: world.store, devices: world.devices, identity: world.identity }}>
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
  correlator = { send: vi.fn(async () => ({ ok: true })) };
  browserCtl = createBrowserSessionController({
    deviceId: 'browser:den', callerDeviceId: 'browser:me', fleetStore: world.store, correlator, intentStore: intents,
  });
  getController = vi.fn((id) => (id === 'office' ? ctl : id === 'browser:den' ? browserCtl : null));
  world.identity = {};
  report('office', 'playing', 10, T0);
});

afterEach(() => {
  browserCtl.destroy();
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

const browserSeeks = () => correlator.send.mock.calls
  .map(([input]) => input.command)
  .filter((c) => c.command === 'transport' && c.params?.action === 'seekAbs')
  .map((c) => c.params.value);

describe('another browser as the target (review fix 1)', () => {
  it('Line up on a browser target seeks through the intent and a double press sends one seek', async () => {
    report('browser:den', 'playing', 40, T0);
    report('kitchen', 'playing', 100, T0);
    render(<Providers><LineUpOffer target={{ deviceId: 'browser:den' }} targetName="Den" /></Providers>);
    await act(async () => { fireEvent.click(screen.getByTestId('line-up-kitchen')); });
    expect(intents.view('browser:den', 'seek')).toMatchObject({ showIntent: true, target: 100 });
    expect(browserCtl.position.get().seconds).toBe(100);
    await act(async () => { vi.advanceTimersByTime(200); });
    await act(async () => { fireEvent.click(screen.getByTestId('line-up-kitchen')); });
    expect(browserSeeks()).toEqual([100]);
  });

  it('arrows on a browser target step from the held seek', async () => {
    report('browser:den', 'playing', 10, T0);
    render(<Providers><SeekBar target={{ deviceId: 'browser:den' }} /></Providers>);
    const bar = screen.getByTestId('np-seek');
    await act(async () => { fireEvent.keyDown(bar, { key: 'ArrowRight' }); });
    await act(async () => { vi.advanceTimersByTime(1000); });
    await act(async () => { fireEvent.keyDown(bar, { key: 'ArrowRight' }); });
    await act(async () => { vi.advanceTimersByTime(1000); });
    await act(async () => { fireEvent.keyDown(bar, { key: 'ArrowRight' }); });
    expect(browserSeeks()).toEqual([15, 20, 25]);
  });

  // As a screen's Remote: from the held target, counted on while it plays.
  it('a ±10 s on a browser target steps from the held seek, counted on while playing', async () => {
    report('browser:den', 'playing', 10, T0);
    browserCtl.transport.seekRel(10);
    vi.advanceTimersByTime(1000);
    browserCtl.transport.seekRel(10);
    await act(async () => { await Promise.resolve(); });
    expect(correlator.send.mock.calls.map(([i]) => i.command.params)).toEqual([
      { action: 'seekRel', value: 10 }, { action: 'seekRel', value: 10 },
    ]);
    expect(intents.view('browser:den', 'seek')).toMatchObject({ showIntent: true, target: 31 });
  });

  it("a ±10 s steps the same on a screen's Remote", async () => {
    ctl.transport.seekRel(10);
    vi.advanceTimersByTime(1000);
    ctl.transport.seekRel(10);
    await act(async () => { await Promise.resolve(); });
    expect(intents.view('office', 'seek')).toMatchObject({ showIntent: true, target: 31 });
  });
});

describe('the fleet card asks for a clock only when it has one to read (review fixes 2, 3)', () => {
  // Other card parts bind a controller of their own (useSessionController),
  // so the clock's own read is what is checked here.
  it('an idle card reads no clock', async () => {
    const idleRead = vi.fn(() => 0);
    const idle = { clock: { read: idleRead }, getSnapshot: () => null, subscribe: () => () => {}, transport: {} };
    getController.mockImplementation((id) => (id === 'office' ? ctl : id === 'den-tv' ? idle : null));
    const officeRead = vi.spyOn(ctl.clock, 'read');
    world.devices = [...world.devices, { id: 'den-tv', name: 'Den TV' }];
    render(<Providers><FleetView /></Providers>);
    await act(async () => { vi.advanceTimersByTime(2000); });
    expect(idleRead).not.toHaveBeenCalled();
    expect(officeRead).toHaveBeenCalled();
  });

  it("this device's own card (by identity) never reads a remote controller's clock", async () => {
    world.identity = { deviceId: 'browser:den' };
    world.devices = [{ id: 'browser:den', name: 'This browser' }];
    report('browser:den', 'playing', 10, T0);
    const read = vi.spyOn(browserCtl.clock, 'read');
    render(<Providers><FleetView /></Providers>);
    expect(screen.getByTestId('fleet-card-browser:den')).toHaveTextContent('0:10');
    await act(async () => { vi.advanceTimersByTime(2000); });
    expect(screen.getByTestId('fleet-card-browser:den')).toHaveTextContent('0:12');
    expect(read).not.toHaveBeenCalled();
  });
});

describe('a screen out of touch (review fix 4)', () => {
  it("the Remote's clock holds while the screen is offline", () => {
    vi.advanceTimersByTime(2000);
    expect(ctl.clock.read(Date.now())).toBeCloseTo(12, 1);
    world.store.receive({ deviceId: 'office', reason: 'offline' });
    vi.advanceTimersByTime(5000);
    expect(ctl.clock.read(Date.now())).toBeCloseTo(12, 1);
    // Heard again: the report is the clock.
    report('office', 'playing', 30, Date.now());
    vi.advanceTimersByTime(1000);
    expect(ctl.clock.read(Date.now())).toBeCloseTo(31, 0);
  });
});

describe('a held seek on a paused screen (review fix 5)', () => {
  it('the card shows a new held spot at once', async () => {
    report('office', 'paused', 42, T0);
    render(<Providers><FleetView /></Providers>);
    expect(screen.getByTestId('fleet-card-office')).toHaveTextContent('0:42');
    await act(async () => { ctl.transport.seekAbs(100); });
    expect(screen.getByTestId('fleet-card-office')).toHaveTextContent('1:40');
  });
});

describe('position unsubscribers (review fix 6)', () => {
  it.each([['remote', () => ctl], ['browser', () => browserCtl]])('a %s unsubscriber called twice leaves the other watcher ticking', (_kind, get) => {
    report('browser:den', 'playing', 10, T0);
    const controller = get();
    const first = controller.position.subscribe(() => {});
    const seen = [];
    controller.position.subscribe((p) => seen.push(p.seconds));
    first();
    first();
    vi.advanceTimersByTime(1000);
    expect(seen.length).toBeGreaterThan(0);
  });
});
