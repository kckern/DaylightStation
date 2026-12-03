// Item changes on a screen — Next, Previous, a queue jump and the countdown's
// Play now / Cancel — run on the per-device intent store (peek/intent.js,
// CONTROL_SPECS.item / .countdown): the item asked for shows at once, a
// second Next steps from it, and only the screen's report of that item (or,
// when the next one cannot be known, of any other item) closes it
// (M5, M10, M21, M24; Review Focus 4).
//
// Real fleet store, ack router, intent store and RemoteSessionController;
// only the HTTP and the surroundings are stubbed.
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
vi.mock("../household/PlayedEarlier.jsx", () => ({ PlayedEarlier: () => null }));
vi.mock("../net/ws.js", () => ({ subscribeTopicKind: () => () => {}, parseDeviceTopic: () => null }));
vi.mock("../peek/usePeek.js", () => ({ usePeek: () => ({ enterPeek() {}, exitPeek() {} }) }));
vi.mock("../house/useHouseSignals.js", () => ({ useStartedBy: () => null }));

import { createFleetStore } from "../fleet/fleetStore.js";
import { FleetContext } from "../fleet/FleetProvider.jsx";
import { createAckRouter } from "../peek/ackRouter.js";
import { createIntentStore } from "../peek/intent.js";
import { createRemoteSessionController } from "../peek/RemoteSessionController.js";
import { PeekContext } from "../peek/PeekContext.js";
import { DispatchContext } from "../cast/DispatchProvider.jsx";
import { ScreenHandle } from "./ScreenHandle.jsx";
import { QueuePanel } from "./QueuePanel.jsx";
import { SessionControlsPanel } from "./SessionControlsPanel.jsx";
import { PeekPanel } from "./PeekPanel.jsx";
import { PlayerFeatureControls } from "./PlayerFeatureControls.jsx";
import { handleStops } from "./handleStop.js";

const T0 = Date.parse('2026-12-02T12:00:00.000Z');
const iso = (ms) => new Date(ms).toISOString();
const TITLES = ['One', 'Two', 'Three', 'Four', 'Five'];
const ITEMS = TITLES.map((title, i) => ({ queueItemId: `q${i + 1}`, contentId: `plex:${i + 1}`, title }));
const CONTROLS = {
  addOnly: false, endOfQueue: 'stop', endOfQueueModes: ['stop'], stopAfterCurrent: false,
  sleepTimer: null, sleepResume: null, countdown: null, endOfQueueStatus: null, notes: [],
};

// `bare`: the shape a real screen publishes (playerSessionBridge's
// normalizePlayableItem): currentItem carries no queueItemId.
const snap = ({ index = 0, current = {}, controls = {}, state = 'playing', bare = false } = {}) => ({
  sessionId: 's1', state, position: 30,
  currentItem: (({ queueItemId, ...rest }) => (bare ? rest : { queueItemId, ...rest }))({ ...ITEMS[index], duration: 600, ...current }),
  queue: { items: ITEMS, currentIndex: index, upNextCount: 0 },
  config: { shuffle: false, repeat: 'off', volume: 50, playbackRate: 1 },
  controls: { ...CONTROLS, ...controls },
});

let ctl; let intents; let ackRouter; let http; let n; let outcomes;

const report = (parts, at) => act(() => { world.store.receive({ deviceId: 'office', snapshot: snap(parts), ts: iso(at) }); });
const ack = (id, at, ok = true) => act(async () => { ackRouter.resolve({ commandId: id, ok, ...(ok ? { appliedAt: iso(at) } : { error: 'DENIED' }) }); });
const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });
const transportActions = () => http.mock.calls.filter(([path]) => path.endsWith('/transport')).map(([, body]) => body.action);

function Providers({ children }) {
  const peek = { getController: (id) => (id === 'office' ? ctl : null), intents, lastSteeredId: 'office', enterPeek() {}, exitPeek() {} };
  return (
    <MantineProvider>
      <DispatchContext.Provider value={outcomes}>
        <FleetContext.Provider value={{ store: world.store, devices: world.devices, identity: {} }}>
          <PeekContext.Provider value={peek}>{children}</PeekContext.Provider>
        </FleetContext.Provider>
      </DispatchContext.Provider>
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
  outcomes = { recordLocal: vi.fn(() => 'a1'), resolveLocal: vi.fn() };
  intents = createIntentStore({ fleetStore: world.store, nameOf: (id) => world.devices.find((d) => d.id === id)?.name ?? id });
  ctl = createRemoteSessionController({ deviceId: 'office', fleetStore: world.store, ackRouter, http, randomUuid: () => `cmd-${++n}`, intentStore: intents });
  world.store.receive({ deviceId: 'office', snapshot: snap(), ts: iso(T0 - 1000) });
});

afterEach(() => {
  ctl.destroy();
  intents.destroy();
  handleStops.dismiss('office');
  vi.useRealTimers();
});

describe('Next and Previous (M5, M10)', () => {
  it('Next shows the next title at once and a second Next steps from it', async () => {
    render(<Providers><ScreenHandle /></Providers>);
    const title = () => screen.getByTestId('screen-handle-title');
    expect(title()).toHaveTextContent('One');

    fireEvent.click(screen.getByTestId('screen-handle-next'));
    // Before the screen says anything.
    expect(title()).toHaveTextContent('Two');
    expect(screen.getByTestId('screen-handle-next')).toHaveAttribute('data-intent', 'sent');
    // Never disabled while pending: a second press steps on from the asked item.
    expect(screen.getByTestId('screen-handle-next')).toBeEnabled();
    fireEvent.click(screen.getByTestId('screen-handle-next'));
    expect(title()).toHaveTextContent('Three');
    expect(intents.view('office', 'item').value).toMatchObject({ queueItemId: 'q3', title: 'Three', fromQueueItemId: 'q2' });
    // Both presses go out: each Next counts.
    await flush();
    expect(transportActions()).toEqual(['skipNext', 'skipNext']);

    // Pending after 300 ms: a quiet cue naming the item.
    await act(async () => { vi.advanceTimersByTime(400); });
    expect(screen.getByTestId('screen-handle-state')).toHaveTextContent('Starting Three…');

    // The screen passes through Two (the first Next) without closing it, then lands on Three.
    await ack('cmd-1', T0 + 300);
    await ack('cmd-2', T0 + 350);
    await report({ index: 1 }, T0 + 600);
    expect(title()).toHaveTextContent('Three');
    await report({ index: 2 }, T0 + 900);
    expect(intents.view('office', 'item').state).toBe('idle');
    expect(title()).toHaveTextContent('Three');
  });

  it('a duration-only change to the old item does not close the Next intent', async () => {
    render(<Providers><ScreenHandle /></Providers>);
    fireEvent.click(screen.getByTestId('screen-handle-next'));
    await ack('cmd-1', T0 + 5);
    // The old overlay unlocked on any deep change of currentItem (M10).
    await report({ index: 0, current: { duration: 615, thumbnail: 'x.jpg' } }, T0 + 200);
    expect(intents.view('office', 'item').showIntent).toBe(true);
    expect(screen.getByTestId('screen-handle-title')).toHaveTextContent('Two');
    await report({ index: 1 }, T0 + 1200);
    expect(intents.view('office', 'item').state).toBe('idle');
  });

  it('a Next the screen does not carry out says it stayed on the old item', async () => {
    render(<Providers><ScreenHandle /></Providers>);
    fireEvent.click(screen.getByTestId('screen-handle-next'));
    await ack('cmd-1', T0 + 5, false);
    await flush();
    expect(screen.getByTestId('screen-handle-title')).toHaveTextContent('One');
    expect(screen.getByTestId('screen-handle-state')).toHaveTextContent('Office stayed on One');
  });

  it('Previous asks for the item before the one shown', async () => {
    world.store.receive({ deviceId: 'office', snapshot: snap({ index: 2 }), ts: iso(T0) });
    ctl.transport.skipPrev();
    expect(intents.view('office', 'item').value).toMatchObject({ queueItemId: 'q2', title: 'Two', fromQueueItemId: 'q3' });
    ctl.transport.skipPrev();
    expect(intents.view('office', 'item').value).toMatchObject({ queueItemId: 'q1', title: 'One', fromQueueItemId: 'q2' });
    await flush();
    expect(transportActions()).toEqual(['skipPrev', 'skipPrev']);
  });
});

describe('One owner of the item cue in Peek (cues announced once per gap)', () => {
  const statuses = (re) => screen.queryAllByRole('status').filter((el) => re.test(el.textContent));

  it('a Next in Peek is announced by exactly one live region', async () => {
    render(<Providers><PeekPanel deviceId="office" /></Providers>);
    fireEvent.click(screen.getByTestId('np-next'));
    await act(async () => { vi.advanceTimersByTime(400); });
    expect(intents.view('office', 'item').state).toBe('pending');
    expect(statuses(/Starting/)).toHaveLength(1);
  });

  it('a refused Next in Peek shows and announces its words once', async () => {
    render(<Providers><PeekPanel deviceId="office" /></Providers>);
    fireEvent.click(screen.getByTestId('np-next'));
    await flush();
    await ack('cmd-1', T0 + 5, false);
    await flush();
    expect(statuses(/stayed on One/)).toHaveLength(1);
    expect(screen.getByTestId('peek-status')).toHaveTextContent('Office stayed on One');
    expect(screen.queryByTestId('queue-item-words')).toBeNull();
  });

  it('Play now in Peek is announced once, by the countdown banner', async () => {
    const COUNTDOWN = { seconds: 10, endsAt: iso(T0 + 7000), remainingSeconds: 7, next: { contentId: 'plex:2', title: 'Two', queueItemId: 'q2' } };
    world.store.receive({ deviceId: 'office', snapshot: snap({ controls: { countdown: COUNTDOWN } }), ts: iso(T0) });
    render(<Providers><PeekPanel deviceId="office" /></Providers>);
    fireEvent.click(screen.getByTestId('countdown-start-now'));
    await act(async () => { vi.advanceTimersByTime(400); });
    expect(statuses(/Starting Two/)).toHaveLength(1);
    expect(screen.getByTestId('countdown-cue')).toHaveTextContent('Starting Two');
  });
});

describe('Stop ends an open Next or queue edit quietly', () => {
  it('Next and a queue edit, then Stop before the report: no "stayed on" words once the screen stops', async () => {
    render(<Providers><PeekPanel deviceId="office" /></Providers>);
    ctl.transport.skipNext();
    ctl.queue.remove('q3');
    ctl.transport.stop();
    expect(intents.view('office', 'item')).toMatchObject({ state: 'idle', cue: null });
    expect(intents.view('office', 'queue')).toMatchObject({ state: 'idle', cue: null });
    await flush();
    await ack('cmd-1', T0 + 5);
    await ack('cmd-2', T0 + 6);
    await ack('cmd-3', T0 + 7);
    // The screen stops on the item it was on, with the queue unedited.
    await report({ state: 'stopped' }, T0 + 600);
    await act(async () => { vi.advanceTimersByTime(5000); });
    await report({ state: 'stopped' }, T0 + 5600);
    expect(intents.view('office', 'item').cue).toBeNull();
    expect(intents.view('office', 'queue').cue).toBeNull();
    expect(screen.queryAllByText(/stayed on/)).toHaveLength(0);
  });
});

describe('Queue jump (M21)', () => {
  it('jump to row 4 shows row 4 as now playing', async () => {
    render(<Providers><QueuePanel target={{ deviceId: 'office' }} /></Providers>);
    expect(screen.getByTestId('queue-item-q1')).toHaveAttribute('aria-current', 'true');
    fireEvent.click(screen.getByTestId('queue-menu-q4'));
    fireEvent.click(screen.getByTestId('queue-jump-q4'));
    expect(screen.getByTestId('queue-item-q4')).toHaveAttribute('aria-current', 'true');
    expect(screen.getByTestId('queue-item-q4')).toHaveAttribute('data-intent', 'sent');
    expect(screen.getByTestId('queue-item-q1')).not.toHaveAttribute('aria-current');
    await flush();
    expect(http).toHaveBeenCalledWith('api/v1/device/office/session/queue/jump', expect.objectContaining({ queueItemId: 'q4' }), 'POST');

    // A refusal puts "Now" back with the words.
    await ack('cmd-1', T0 + 5, false);
    await flush();
    expect(screen.getByTestId('queue-item-q1')).toHaveAttribute('aria-current', 'true');
    // The words belong to Peek's status line (one owner); the queue only marks the rows.
    expect(screen.queryByTestId('queue-item-words')).toBeNull();
    expect(intents.view('office', 'item').cue).toBe('Office stayed on One');
  });
});

describe('The countdown (M24)', () => {
  const COUNTDOWN = { seconds: 10, endsAt: iso(T0 + 7000), remainingSeconds: 7, next: { contentId: 'plex:2', title: 'Two', queueItemId: 'q2' } };

  it('countdown Cancel hides the banner at once', async () => {
    world.store.receive({ deviceId: 'office', snapshot: snap({ controls: { countdown: COUNTDOWN } }), ts: iso(T0) });
    render(<Providers><SessionControlsPanel target={{ deviceId: 'office' }} targetName="Office" /></Providers>);
    expect(screen.getByTestId('countdown-banner')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('countdown-cancel'));
    expect(screen.queryByTestId('countdown-banner')).toBeNull();
    await flush();
    expect(http).toHaveBeenCalledWith('api/v1/device/office/session/countdown/cancel', expect.any(Object), 'POST');
    // A stale heartbeat (stamped before the screen took it) does not bring it back.
    await ack('cmd-1', T0 + 500);
    await report({ controls: { countdown: COUNTDOWN } }, T0 + 400);
    expect(screen.queryByTestId('countdown-banner')).toBeNull();
    await report({}, T0 + 900);
    expect(intents.view('office', 'countdown').state).toBe('idle');
    expect(screen.queryByTestId('countdown-banner')).toBeNull();
  });

  it('a refused Cancel brings the banner back with words', async () => {
    world.store.receive({ deviceId: 'office', snapshot: snap({ controls: { countdown: COUNTDOWN } }), ts: iso(T0) });
    render(<Providers><SessionControlsPanel target={{ deviceId: 'office' }} targetName="Office" /></Providers>);
    fireEvent.click(screen.getByTestId('countdown-cancel'));
    await ack('cmd-1', T0 + 5, false);
    await flush();
    expect(screen.getByTestId('countdown-banner')).toBeInTheDocument();
    expect(screen.getByTestId('countdown-words')).toHaveTextContent("Office didn't cancel the countdown");
  });

  it('Play now hides the banner and asks for the next item', async () => {
    world.store.receive({ deviceId: 'office', snapshot: snap({ controls: { countdown: COUNTDOWN } }), ts: iso(T0) });
    render(<Providers><SessionControlsPanel target={{ deviceId: 'office' }} targetName="Office" /></Providers>);
    fireEvent.click(screen.getByTestId('countdown-start-now'));
    expect(screen.queryByTestId('countdown-banner')).toBeNull();
    expect(intents.view('office', 'item').value).toMatchObject({ queueItemId: 'q2', title: 'Two', fromQueueItemId: 'q1' });
    await flush();
    expect(http).toHaveBeenCalledWith('api/v1/device/office/session/countdown/start-now', expect.any(Object), 'POST');
  });
});

describe('A new item (Review Focus 4)', () => {
  it('a new item resets an open seek intent with no words', async () => {
    const reset = vi.spyOn(intents, 'reset');
    ctl.transport.pause();
    ctl.transport.seekAbs(300);
    ctl.transport.skipNext();
    await ack('cmd-1', T0 + 5);
    await ack('cmd-2', T0 + 6);
    await ack('cmd-3', T0 + 7);
    expect(intents.view('office', 'seek').showIntent).toBe(true);
    await act(async () => { vi.advanceTimersByTime(100); });
    // The screen lands on the next item, still playing (the pause has not been reported).
    await report({ index: 1 }, T0 + 200);
    expect(intents.view('office', 'item').state).toBe('idle');
    // Seek for the old item: dropped silently, no "didn't move to" words.
    expect(intents.view('office', 'seek').state).toBe('idle');
    expect(intents.view('office', 'seek').cue).toBeNull();
    expect(reset).toHaveBeenCalledWith('office', 'tracks');
    expect(reset).toHaveBeenCalledWith('office', 'quality');
    // Open play/volume intents stay.
    expect(intents.view('office', 'playState').showIntent).toBe(true);
  });
});

describe('A real screen: currentItem without a queueItemId', () => {
  beforeEach(() => { world.store.receive({ deviceId: 'office', snapshot: snap({ bare: true }), ts: iso(T0) }); });

  it('Next steps from the queue row and closes on the next item', async () => {
    ctl.transport.skipNext();
    expect(intents.view('office', 'item').value).toMatchObject({ queueItemId: 'q2', fromQueueItemId: 'q1' });
    await ack('cmd-1', T0 + 5);
    await report({ index: 1, bare: true }, T0 + 600);
    expect(intents.view('office', 'item').state).toBe('idle');
  });

  it('a jump closes on the row asked for, not contradicted', async () => {
    ctl.queue.jump('q4');
    await ack('cmd-1', T0 + 5);
    await report({ index: 3, bare: true }, T0 + 600);
    expect(intents.view('office', 'item').state).toBe('idle');
  });

  it('Play now closes on the countdown next', async () => {
    const COUNTDOWN = { seconds: 10, endsAt: iso(T0 + 7000), remainingSeconds: 7, next: { contentId: 'plex:2', title: 'Two', queueItemId: 'q2' } };
    world.store.receive({ deviceId: 'office', snapshot: snap({ bare: true, controls: { countdown: COUNTDOWN } }), ts: iso(T0 + 1) });
    ctl.sessionControls.startNextNow();
    expect(intents.view('office', 'item').value).toMatchObject({ queueItemId: 'q2', fromQueueItemId: 'q1' });
    await ack('cmd-1', T0 + 5);
    await report({ index: 1, bare: true }, T0 + 600);
    expect(intents.view('office', 'item').state).toBe('idle');
  });

  it('a new queue row of the same content still resets the old seek', async () => {
    // The same content queued twice: the screen moves to the second row.
    const twice = (s) => ({ ...s, queue: { ...s.queue, items: s.queue.items.map((it) => (it.queueItemId === 'q2' ? { ...it, contentId: 'plex:1' } : it)) } });
    act(() => { world.store.receive({ deviceId: 'office', snapshot: twice(snap({ bare: true })), ts: iso(T0 + 2) }); });
    ctl.transport.seekAbs(300);
    await ack('cmd-1', T0 + 5);
    act(() => { world.store.receive({ deviceId: 'office', snapshot: twice(snap({ index: 1, bare: true, current: { contentId: 'plex:1', title: 'One' } })), ts: iso(T0 + 200) }); });
    expect(intents.view('office', 'seek').state).toBe('idle');
  });
});

describe('The music behind: Next song (M29)', () => {
  const MUSIC = { contentId: 'plex:500', title: 'Album', state: 'playing', trackTitle: 'Faith' };

  it('Next song is an intent met by any other song; a second Next during the gap still steps from the first song', async () => {
    world.store.receive({ deviceId: 'office', snapshot: snap({ controls: { musicBehind: MUSIC } }), ts: iso(T0) });
    ctl.sessionControls.musicBehind('next');
    ctl.sessionControls.musicBehind('next');
    expect(intents.view('office', 'musicTrack')).toMatchObject({ showIntent: true, value: { fromTrack: 'Faith' } });
    await flush();
    expect(http.mock.calls.filter(([path]) => path.endsWith('/music-behind')).map(([, body]) => body.op)).toEqual(['next', 'next']);
    await ack('cmd-2', T0 + 5);
    await report({ controls: { musicBehind: MUSIC } }, T0 + 100);
    expect(intents.view('office', 'musicTrack').showIntent).toBe(true);
    await report({ controls: { musicBehind: { ...MUSIC, trackTitle: 'Hope' } } }, T0 + 600);
    expect(intents.view('office', 'musicTrack').state).toBe('idle');
  });
});

describe('The music behind: play/pause (M29)', () => {
  const MUSIC = { contentId: 'plex:500', title: 'Album', state: 'paused', trackTitle: 'Faith' };
  const toggle = () => screen.getByTestId('pf-music-toggle');

  it('a reported loading/buffering state reads as playing: the button offers Pause', () => {
    world.store.receive({ deviceId: 'office', snapshot: snap({ controls: { musicBehind: { ...MUSIC, state: 'loading' } } }), ts: iso(T0) });
    render(<Providers><PlayerFeatureControls target={{ deviceId: 'office' }} /></Providers>);
    expect(toggle()).toHaveAttribute('aria-label', 'Pause music');
  });

  it('Play stays Pause while the music loads, and the report of loading closes the intent', async () => {
    world.store.receive({ deviceId: 'office', snapshot: snap({ controls: { musicBehind: MUSIC } }), ts: iso(T0) });
    render(<Providers><PlayerFeatureControls target={{ deviceId: 'office' }} /></Providers>);
    expect(toggle()).toHaveAttribute('aria-label', 'Play music');
    fireEvent.click(toggle());
    expect(toggle()).toHaveAttribute('aria-label', 'Pause music');
    await flush();
    await ack('cmd-1', T0 + 5);
    await report({ controls: { musicBehind: { ...MUSIC, state: 'loading' } } }, T0 + 600);
    expect(intents.view('office', 'music').state).toBe('idle');
    expect(toggle()).toHaveAttribute('aria-label', 'Pause music');
  });

  it('a pending press is announced only (sr-only), like the other control panels', async () => {
    world.store.receive({ deviceId: 'office', snapshot: snap({ controls: { musicBehind: MUSIC } }), ts: iso(T0) });
    render(<Providers><PlayerFeatureControls target={{ deviceId: 'office' }} /></Providers>);
    fireEvent.click(toggle());
    await act(async () => { vi.advanceTimersByTime(400); });
    expect(intents.view('office', 'music').state).toBe('pending');
    expect(screen.queryByTestId('pf-music-words')).toBeNull();
    expect(screen.getByTestId('pf-music-cue')).toHaveClass('media-sr-only');
    expect(screen.getByTestId('pf-music-cue')).toHaveTextContent('Resuming the music on Office…');
  });
});
