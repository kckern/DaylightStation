// A play sent to a playback-hub speaker (`speaker-<colour>`): the backend
// answers once the hub takes it; the handle then reads "Starting on <name>…"
// until the speaker's fleet snapshot reads playing, or "Didn't connect" after
// 60 s. Never retried on its own. See speakerStart.js.
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import { MantineProvider } from '@mantine/core';

const DaylightAPI = vi.fn();
vi.mock("../../../../../frontend/src/lib/api.mjs", () => ({ DaylightAPI: (...a) => DaylightAPI(...a) }));
vi.mock("../net/ws.js", () => ({ subscribeTopicKind: () => () => {}, parseDeviceTopic: () => null }));
vi.mock("../logging/mediaLog.js", () => {
  const stub = new Proxy({}, { get: (t, k) => (t[k] ??= vi.fn()) });
  return { default: stub, mediaLog: stub };
});
vi.mock("../shell/NavProvider.jsx", () => ({ useNav: () => ({ push: vi.fn(), view: 'search', params: {} }) }));
vi.mock("./useCastTarget.js", () => ({ useCastTarget: () => ({ targetIds: [] }) }));

import mediaLog from "../logging/mediaLog.js";
import { DispatchProvider, DispatchContext } from "./DispatchProvider.jsx";
import { FleetContext } from "../fleet/FleetProvider.jsx";
import { createFleetStore } from "../fleet/fleetStore.js";
import { PeekContext } from "../peek/PeekContext.js";
import { ScreenHandle } from "../shell/ScreenHandle.jsx";
import { DispatchProgressTray } from "./DispatchProgressTray.jsx";

const playlist = { contentId: 'plex:100001', title: 'Test playlist' };
const devices = [{ id: 'speaker-grey', name: 'Test bulb', type: 'speaker' }, { id: 'test-screen', name: 'Test Screen', type: 'linux-pc' }];
const peek = { getController: () => ({ transport: {} }), lastSteeredId: null };

let ctx;
function Capture() { ctx = React.useContext(DispatchContext); return null; }

function mount() {
  const store = createFleetStore();
  render(
    <FleetContext.Provider value={{ store, devices }}>
      <PeekContext.Provider value={peek}>
        <DispatchProvider>
          <Capture />
          <ScreenHandle />
        </DispatchProvider>
      </PeekContext.Provider>
    </FleetContext.Provider>,
    { wrapper: MantineProvider },
  );
  return store;
}

async function send(targetId = 'speaker-grey') {
  await act(async () => {
    await ctx.dispatchToTarget({ targetIds: [targetId], play: playlist.contentId, mode: 'fork', title: playlist.title });
  });
  await act(async () => { await Promise.resolve(); await Promise.resolve(); });
}

const stateLine = () => screen.getByTestId('screen-handle-state').textContent;

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
});
afterEach(() => vi.useRealTimers());

describe('a play sent to a hub speaker', () => {
  it('reads "Starting on <name>…" once the hub took it, then "Didn\'t connect" at 60 s, and is not retried', async () => {
    DaylightAPI.mockResolvedValue({ ok: true, deviceId: 'speaker-grey', delivery: 'playback-hub' });
    mount();
    await send();
    expect(stateLine()).toBe('Starting on Test bulb…');
    expect(screen.getByTestId('screen-handle')).toHaveAttribute('data-status', 'starting');

    await act(async () => { vi.advanceTimersByTime(59_000); });
    expect(stateLine()).toBe('Starting on Test bulb…');

    await act(async () => { vi.advanceTimersByTime(1_500); });
    expect(stateLine()).toBe("Didn't connect");
    expect(screen.getByTestId('screen-handle')).toHaveAttribute('data-status', 'failed');
    expect(screen.getByTestId('screen-handle-retry')).toBeInTheDocument();
    expect(mediaLog.speakerStartResolved).toHaveBeenCalledWith(expect.objectContaining({ targetId: 'speaker-grey', outcome: 'timeout' }));

    await act(async () => { vi.advanceTimersByTime(300_000); });
    expect(DaylightAPI).toHaveBeenCalledTimes(1);
  });

  it('a playing snapshot clears "Starting on…": the handle shows the speaker playing', async () => {
    DaylightAPI.mockResolvedValue({ ok: true, deviceId: 'speaker-grey', delivery: 'playback-hub' });
    const store = mount();
    await send();
    await act(async () => { vi.advanceTimersByTime(20_000); });
    // The hub reports the track it plays, not the playlist that was sent.
    act(() => store.receive({ deviceId: 'speaker-grey', snapshot: { state: 'playing', currentItem: { contentId: 'plex:200002', title: 'A track' } } }));
    expect(screen.getByTestId('screen-handle')).toHaveAttribute('data-status', 'playing');
    expect(stateLine()).not.toMatch(/Starting|connect/);
    expect(mediaLog.speakerStartResolved).toHaveBeenCalledWith(expect.objectContaining({ outcome: 'confirmed' }));

    await act(async () => { vi.advanceTimersByTime(60_000); });
    expect(stateLine()).not.toBe("Didn't connect");
  });

  it('a speaker that connects after "Didn\'t connect" clears it', async () => {
    DaylightAPI.mockResolvedValue({ ok: true, deviceId: 'speaker-grey', delivery: 'playback-hub' });
    const store = mount();
    await send();
    await act(async () => { vi.advanceTimersByTime(61_000); });
    expect(stateLine()).toBe("Didn't connect");
    act(() => store.receive({ deviceId: 'speaker-grey', snapshot: { state: 'playing', currentItem: { contentId: 'plex:200002' } } }));
    expect(screen.getByTestId('screen-handle')).toHaveAttribute('data-status', 'playing');
  });

  it('a refusal shows the hub\'s own words', async () => {
    DaylightAPI.mockResolvedValue({ ok: false, failedStep: 'load', error: 'grey is in use by a schedule' });
    mount();
    await send();
    expect(stateLine()).toBe("Test bulb didn't start · grey is in use by a schedule");
  });

  it('a refusal carrying only a code reads plain words, in the handle and the tray', async () => {
    DaylightAPI.mockResolvedValue({ ok: false, failedStep: 'load', refusal: 'contention', error: 'contention' });
    mount();
    await send();
    expect(stateLine()).toBe("Test bulb didn't start · The speaker is busy with another request");
  });

  it('a hub that did not answer in time is a send: Starting on…, then the speaker decides', async () => {
    DaylightAPI.mockResolvedValue({ ok: true, deviceId: 'speaker-grey', delivery: 'playback-hub', hubAck: 'timeout' });
    const store = mount();
    await send();
    expect(stateLine()).toBe('Starting on Test bulb…');
    act(() => store.receive({ deviceId: 'speaker-grey', snapshot: { state: 'playing', currentItem: { contentId: 'plex:200002' } } }));
    expect(screen.getByTestId('screen-handle')).toHaveAttribute('data-status', 'playing');
  });

  it('the tray row says the same when the handle is not there', async () => {
    DaylightAPI.mockResolvedValue({ ok: true, deviceId: 'speaker-grey', delivery: 'playback-hub' });
    const store = createFleetStore();
    render(
      <FleetContext.Provider value={{ store, devices }}>
        <PeekContext.Provider value={peek}>
          <DispatchProvider><Capture /><DispatchProgressTray /></DispatchProvider>
        </PeekContext.Provider>
      </FleetContext.Provider>,
      { wrapper: MantineProvider },
    );
    await send();
    expect(screen.getByText('Starting on Test bulb…')).toBeInTheDocument();
    await act(async () => { vi.advanceTimersByTime(61_000); });
    expect(screen.getByText("Didn't connect")).toBeInTheDocument();
  });

  it('the tray shows a refusal in plain words, never the code', async () => {
    DaylightAPI.mockResolvedValue({ ok: false, failedStep: 'load', refusal: 'unknown_target', error: 'unknown_target' });
    const store = createFleetStore();
    render(
      <FleetContext.Provider value={{ store, devices }}>
        <PeekContext.Provider value={peek}>
          <DispatchProvider><Capture /><DispatchProgressTray /></DispatchProvider>
        </PeekContext.Provider>
      </FleetContext.Provider>,
      { wrapper: MantineProvider },
    );
    await send();
    expect(screen.getAllByText("The playback hub doesn't know this speaker", { exact: false }).length).toBeGreaterThan(0);
    expect(screen.queryByText(/unknown_target/)).toBeNull();
  });

  it('a screen start is unchanged: "Sent" waits for its watchdog, with no 60 s speaker timeout', async () => {
    DaylightAPI.mockResolvedValue({ ok: true, deviceId: 'test-screen' });
    mount();
    await send('test-screen');
    await act(async () => { vi.advanceTimersByTime(61_000); });
    expect(screen.getByTestId('screen-handle')).toHaveAttribute('data-status', 'starting');
    expect(mediaLog.speakerStartResolved).not.toHaveBeenCalled();
  });
});
