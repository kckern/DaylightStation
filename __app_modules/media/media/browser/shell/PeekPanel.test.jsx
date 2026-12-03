import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MantineProvider } from '@mantine/core';
import { FleetContext } from "../fleet/FleetProvider.jsx";
import { CastTargetProvider } from "../cast/CastTargetProvider.jsx";

const transport = {
  play: vi.fn(), pause: vi.fn(), stop: vi.fn(), seekAbs: vi.fn(), seekRel: vi.fn(), skipNext: vi.fn(), skipPrev: vi.fn(),
};
const config = { setShuffle: vi.fn(), setRepeat: vi.fn(), setVolume: vi.fn() };
const queue = { jump: vi.fn(), reorder: vi.fn(), remove: vi.fn(), clear: vi.fn() };
const controller = { position: { get: () => state.position, subscribe: () => () => {} } };
const state = {
  entry: {},
  position: { seconds: 60, ts: 0 },
  snapshot: {
    state: 'playing',
    currentItem: { contentId: 'plex:arrival', title: 'Arrival', duration: 7200 },
    queue: { items: [{ queueItemId: 'q1', contentId: 'plex:arrival', title: 'Arrival' }], currentIndex: 0, upNextCount: 0 },
    config: { shuffle: false, repeat: 'off', volume: 70 },
  },
};
const enterPeek = vi.fn();
const exitPeek = vi.fn();

vi.mock("../controller/useSessionController.js", () => ({
  useSessionController: () => ({
    controller,
    snapshot: state.snapshot,
    // RemoteSessionController retains these methods even while fleet marks a
    // device stale/offline. The consumer must gate them from fleet state.
    transport,
    queue,
    config,
    capabilities: { seekable: true, acked: true },
  }),
}));
vi.mock("../household/PlayedEarlier.jsx", () => ({ PlayedEarlier: () => null }));
vi.mock("../peek/usePeek.js", () => ({ usePeek: () => ({ enterPeek, exitPeek }) }));
vi.mock("../fleet/useDevice.js", () => ({ useDevice: () => ({ device: { id: 'tv-1', name: 'Living Room TV' }, entry: state.entry }) }));
vi.mock("../fleet/deviceDisplay.js", () => ({
  deviceName: () => 'Living Room TV', deviceIcon: () => 'TV', deviceLocation: () => 'Living room',
}));
const startedBy = { info: { startedBy: { kind: 'routine', name: 'Kitchen button' }, at: null } };
vi.mock("../house/useHouseSignals.js", () => ({ useStartedBy: () => startedBy.info }));
const peekPop = vi.fn();
const peekPush = vi.fn();
let backDestination = 'Devices';
vi.mock("./NavProvider.jsx", () => ({ useNav: () => ({ pop: peekPop, push: peekPush, backDestination }) }));
import { PeekPanel } from "./PeekPanel.jsx";

const emptyFleetEntries = new Map();
const peekFleetStore = { subscribeAll: () => () => {}, getAll: () => emptyFleetEntries, getEntry: () => null };
function PeekTestProviders({ deviceId = 'tv-1', extraDevices = [] }) {
  return (
    <FleetContext.Provider value={{ devices: [{ id: 'tv-1', name: 'Office TV', location: 'Office' }, ...extraDevices], store: peekFleetStore }}>
      <CastTargetProvider><MantineProvider><PeekPanel deviceId={deviceId} /></MantineProvider></CastTargetProvider>
    </FleetContext.Provider>
  );
}
function renderPeekPanel() {
  return render(<PeekTestProviders />);
}

function measureSeekTrack(track, { left = 0, width = 200 } = {}) {
  track.getBoundingClientRect = () => ({
    left, width, right: left + width, top: 0, bottom: 8, height: 8, x: left, y: 0,
  });
}

function fireSeekPointer(track, type, clientX) {
  fireEvent(track, new window.MouseEvent(type, { bubbles: true, cancelable: true, clientX }));
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  transport.pause.mockResolvedValue({ ok: true });
  transport.stop.mockResolvedValue({ ok: true });
  transport.seekAbs.mockResolvedValue({ ok: true });
  state.entry = {};
  state.snapshot = {
    state: 'playing',
    currentItem: { contentId: 'plex:arrival', title: 'Arrival', duration: 7200 },
    queue: { items: [{ queueItemId: 'q1', contentId: 'plex:arrival', title: 'Arrival' }], currentIndex: 0, upNextCount: 0 },
    config: { shuffle: false, repeat: 'off', volume: 70 },
  };
});

describe('PeekPanel shared target controls', () => {
  it('keeps the persisted local aim while steering the Office screen; the state reads as a word (the screen is named in the header)', () => {
    localStorage.setItem('media-app.cast-target', JSON.stringify({
      mode: 'transfer', targetIds: [], activityAt: Date.now(), exemptionStartedAt: null,
    }));
    renderPeekPanel();
    expect(screen.getByTestId('aim-label')).toHaveTextContent('Your next Play goes to This device');
    expect(screen.getByTestId('aim-label')).not.toHaveTextContent('Office TV');
    expect(screen.getByTestId('peek-panel').querySelector('.peek-status')).toHaveTextContent(/^Playing$/);
  });

  it('an aim at the steered screen itself is not repeated under the hero (peek UX 2026-11-27)', () => {
    localStorage.setItem('media-app.cast-target', JSON.stringify({
      mode: 'transfer', targetIds: ['tv-1'], activityAt: Date.now(), exemptionStartedAt: null,
    }));
    renderPeekPanel();
    expect(screen.queryByTestId('aim-label')).toBeNull();
    expect(JSON.parse(localStorage.getItem('media-app.cast-target')).targetIds).toEqual(['tv-1']);
  });

  it('HOUSE.5a/AC2: shows who started what plays in the controls header, and nothing when nothing plays', () => {
    const view = renderPeekPanel();
    expect(screen.getByTestId('house-started-by-tv-1')).toHaveTextContent('Started by Kitchen button');
    view.unmount();
    state.snapshot = { ...state.snapshot, state: 'ready', currentItem: null };
    renderPeekPanel();
    expect(screen.queryByTestId('house-started-by-tv-1')).toBeNull();
  });

  it('names the actual prior area on its visible Back control', () => {
    backDestination = 'Browse';
    renderPeekPanel();
    expect(screen.getByTestId('peek-back')).toHaveTextContent('Browse');
    fireEvent.click(screen.getByTestId('peek-back'));
    expect(peekPop).toHaveBeenCalledTimes(1);
  });
  it('shows the kept queue only after Stop is acknowledged and the receiver reports ready with no item', async () => {
    const view = renderPeekPanel();
    fireEvent.click(screen.getByTestId('np-more'));
    fireEvent.click(screen.getByTestId('np-stop'));
    expect(screen.queryByTestId('peek-queue-kept')).toBeNull();

    state.snapshot = {
      ...state.snapshot,
      state: 'ready',
      currentItem: null,
      queue: { ...state.snapshot.queue, currentIndex: 0 },
    };
    view.rerender(<PeekTestProviders />);

    expect(await screen.findByTestId('peek-queue-kept')).toHaveTextContent('Queue kept: 1 item');
    expect(screen.getByTestId('peek-open-queue')).toBeVisible();
  });

  it('does not show a kept-queue receipt after Stop is rejected', async () => {
    transport.stop.mockRejectedValueOnce(new Error('ack timeout'));
    const view = renderPeekPanel();
    fireEvent.click(screen.getByTestId('np-more'));
    fireEvent.click(screen.getByTestId('np-stop'));
    await screen.findByTestId('np-command-feedback');

    state.snapshot = { ...state.snapshot, state: 'ready', currentItem: null };
    view.rerender(<PeekTestProviders />);
    await waitFor(() => expect(screen.queryByTestId('peek-queue-kept')).toBeNull());
  });

  it('does not retain a Stop receipt when its receiver becomes stale or the target switches', async () => {
    const view = renderPeekPanel();
    fireEvent.click(screen.getByTestId('np-more'));
    fireEvent.click(screen.getByTestId('np-stop'));
    state.snapshot = { ...state.snapshot, state: 'ready', currentItem: null };
    await act(async () => { await Promise.resolve(); });
    view.rerender(<PeekTestProviders />);
    await screen.findByTestId('peek-queue-kept');

    state.entry = { isStale: true };
    view.rerender(<PeekTestProviders />);
    await waitFor(() => expect(screen.queryByTestId('peek-queue-kept')).toBeNull());

    view.rerender(<PeekTestProviders deviceId="tv-2" />);
    expect(screen.queryByTestId('peek-queue-kept')).toBeNull();
  });

  it('uses the shared target-bound transport instead of duplicate remote controls', () => {
    renderPeekPanel();

    expect(screen.getByTestId('np-transport')).toBeInTheDocument();
    expect(screen.getByTestId('np-target-label')).toHaveTextContent('Living Room TV');
    expect(screen.queryByTestId('peek-play')).toBeNull();
    expect(screen.queryByTestId('peek-pause')).toBeNull();
    expect(screen.queryByTestId('peek-stop')).toBeNull();
    expect(screen.queryByTestId('peek-volume')).toBeNull();
  });

  // Play/pause is the controller's intent (peek/intent.js, the
  // remotePlayState.intent spec): the panel no longer predicts it through
  // the status overlay, and the button is never disabled while it is open.
  it('sends play/pause to the controller (no overlay prediction) and reports an ambiguous rejection without false success', async () => {
    transport.pause.mockRejectedValueOnce(new Error('ack timeout'));
    renderPeekPanel();

    fireEvent.click(screen.getByTestId('np-toggle'));

    expect(transport.pause).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('np-toggle')).toBeEnabled();
    expect(await screen.findByTestId('np-command-feedback')).toHaveTextContent('Could not confirm change');
    expect(screen.queryByText('Not sent')).toBeNull();
  });

  // The held target is the controller's seek intent (RemoteSessionController
  // tests); the panel no longer routes a seek through the status overlay, and
  // a seek in flight does not disable the bar (a newer drag replaces it).
  it('sends a remote seek as a controller intent and shows a rejected seek', async () => {
    transport.seekAbs.mockRejectedValueOnce(new Error('ack timeout'));
    renderPeekPanel();
    const seek = screen.getByTestId('np-seek');
    measureSeekTrack(seek);

    fireSeekPointer(seek, 'pointerdown', 150);
    fireSeekPointer(seek, 'pointerup', 150);

    expect(transport.seekAbs).toHaveBeenCalledWith(5400);
    expect(seek).not.toHaveAttribute('aria-disabled');
    expect(await screen.findByTestId('np-seek-command-feedback')).toHaveTextContent('Could not confirm change');
  });

  it('keeps target identity and ready-queue controls when the remote has no current item', () => {
    state.snapshot = {
      ...state.snapshot,
      state: 'ready',
      currentItem: null,
      queue: { items: [{ queueItemId: 'q1', contentId: 'plex:arrival', title: 'Arrival' }], currentIndex: -1, upNextCount: 0 },
    };
    renderPeekPanel();

    expect(screen.getByRole('heading', { name: /Living Room TV/ })).toBeInTheDocument();
    expect(screen.getByTestId('np-toggle')).toBeEnabled();
    expect(screen.getByTestId('np-volume')).toBeEnabled();
  });

  it.each([
    ['offline retained playback', { offline: true }, 'This device is offline'],
    ['stale retained playback', { isStale: true }, 'This device state is out of date'],
    ['missing playback state', {}, 'Playback state is unavailable for this device'],
  ])('disables actual remote methods for %s', (_case, entry, reason) => {
    state.entry = entry;
    state.snapshot = _case === 'missing playback state' ? null : {
      state: 'playing',
      currentItem: { contentId: 'plex:arrival', title: 'Arrival', duration: 7200 },
      queue: {
        items: [
          { queueItemId: 'q1', contentId: 'plex:arrival', title: 'Arrival' },
          { queueItemId: 'q2', contentId: 'plex:blade-runner', title: 'Blade Runner' },
        ],
        currentIndex: 0,
        upNextCount: 0,
      },
      config: { shuffle: false, repeat: 'off', volume: 70 },
    };
    renderPeekPanel();

    expect(screen.getByRole('heading', { name: /Living Room TV/ })).toBeInTheDocument();
    expect(screen.getByTestId('np-target-label')).toHaveTextContent('Living Room TV');
    expect(screen.getByTestId('np-toggle')).toBeDisabled();
    fireEvent.click(screen.getByTestId('np-more'));
    expect(screen.getByTestId('np-stop')).toBeDisabled();
    expect(screen.getByTestId('np-volume')).toBeDisabled();
    expect(screen.getByText(reason)).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('np-toggle'));
    fireEvent.click(screen.getByTestId('np-stop'));
    fireEvent.change(screen.getByTestId('np-volume'), { target: { value: '55' } });
    expect(transport.pause).not.toHaveBeenCalled();
    expect(transport.stop).not.toHaveBeenCalled();
    expect(config.setVolume).not.toHaveBeenCalled();
    if (_case !== 'missing playback state') {
      expect(screen.getByTestId('np-seek')).toHaveAttribute('aria-disabled', 'true');
      expect(screen.getByTestId('queue-shuffle')).toBeDisabled();
      expect(screen.getByTestId('queue-repeat')).toBeDisabled();
      expect(screen.getByTestId('queue-clear')).toBeDisabled();
      // A row's edits are in its ⋯; unavailable there too.
      fireEvent.click(screen.getByTestId('queue-menu-q2'));
      expect(screen.getByTestId('queue-jump-q2')).toBeDisabled();
      expect(screen.getByTestId('queue-moveup-q2')).toBeDisabled();
      fireEvent.click(screen.getByTestId('queue-jump-q2'));
      fireEvent.click(screen.getByTestId('queue-moveup-q2'));
      fireEvent.click(screen.getByTestId('queue-menu-q1'));
      expect(screen.getByTestId('queue-movedown-q1')).toBeDisabled();
      expect(screen.getByTestId('queue-remove-q1')).toBeDisabled();
      fireEvent.click(screen.getByTestId('queue-movedown-q1'));
      fireEvent.click(screen.getByTestId('queue-remove-q1'));
      fireEvent.keyDown(screen.getByTestId('np-seek'), { key: 'ArrowRight' });
      fireEvent.click(screen.getByTestId('queue-shuffle'));
      fireEvent.click(screen.getByTestId('queue-repeat'));
      fireEvent.click(screen.getByTestId('queue-clear'));
      expect(transport.seekAbs).not.toHaveBeenCalled();
      expect(config.setShuffle).not.toHaveBeenCalled();
      expect(config.setRepeat).not.toHaveBeenCalled();
      expect(queue.clear).not.toHaveBeenCalled();
      expect(queue.jump).not.toHaveBeenCalled();
      expect(queue.reorder).not.toHaveBeenCalled();
      expect(queue.remove).not.toHaveBeenCalled();
    }
  });
});

describe('PeekPanel screen switcher (STEER.1b/AC3)', () => {
  it('lists the other screens and switches the Remote to one in a single tap', async () => {
    render(<PeekTestProviders extraDevices={[{ id: 'kitchen', name: 'Kitchen' }]} />);
    fireEvent.click(screen.getByTestId('peek-switch'));
    expect(screen.queryByTestId('peek-switch-tv-1')).toBeNull();
    fireEvent.click(await screen.findByTestId('peek-switch-kitchen'));
    expect(peekPush).toHaveBeenCalledWith('peek', { deviceId: 'kitchen' });
  });

  it('lists every screen with something on plus three more; the rest under More', async () => {
    const extra = [
      ...['a', 'b', 'c', 'd', 'e', 'f'].map((x) => ({ id: `idle-${x}`, name: x, displayState: 'idle' })),
      { id: 'on-1', name: 'p', displayState: 'playing' },
      { id: 'on-2', name: 'q', displayState: 'paused' },
    ];
    render(<PeekTestProviders extraDevices={extra} />);
    fireEvent.click(screen.getByTestId('peek-switch'));
    await screen.findByTestId('peek-switch-on-1');
    const shown = screen.getAllByTestId(/^peek-switch-(on|idle)-/).map((el) => el.dataset.testid.replace('peek-switch-', ''));
    expect(shown).toEqual(['on-1', 'on-2', 'idle-a', 'idle-b', 'idle-c']);
    expect(screen.getByTestId('peek-switch-more')).toHaveTextContent('More (3)');
  });

  it('offers no switcher when this is the only screen', () => {
    render(<PeekTestProviders />);
    expect(screen.queryByTestId('peek-switch')).toBeNull();
  });
});

describe('PeekPanel Stop feedback (STEER.3a/AC3)', () => {
  // "Stopping <screen>…" is the controller's stop intent now
  // (remotePlayState.intent spec); the overlay's state lock is retired.
  it('sends Stop at once through the controller, without the overlay state lock', () => {
    render(<PeekTestProviders />);
    fireEvent.click(screen.getByTestId('np-more'));
    fireEvent.click(screen.getByTestId('np-stop'));
    expect(transport.stop).toHaveBeenCalled();
  });
});

describe('PeekPanel item intent (M10)', () => {
  it('a Next whose item cannot be known keeps the current hero and says it is starting the next item', async () => {
    const { createIntentStore } = await import('../peek/intent.js');
    const { CONTROL_SPECS } = await import('../peek/intentControls.js');
    const { PeekContext } = await import('../peek/PeekContext.js');
    const fleet = { getEntry: () => ({ snapshot: state.snapshot }), subscribeDevice: () => () => {} };
    let now = 1_000_000;
    const intents = createIntentStore({ fleetStore: fleet, nameOf: () => 'Office TV', nowFn: () => now, setIntervalFn: () => 1, clearIntervalFn: () => {} });
    render(<PeekContext.Provider value={{ intents }}><PeekTestProviders /></PeekContext.Provider>);
    act(() => {
      intents.open('tv-1', 'item', {
        ...CONTROL_SPECS.item,
        value: { queueItemId: null, contentId: null, title: null, fromQueueItemId: 'q1', fromContentId: 'plex:arrival' },
        send: () => new Promise(() => {}),
      });
    });
    expect(screen.getByTestId('peek-item-title')).toHaveTextContent('Arrival');
    act(() => { now += 400; intents.refresh('tv-1'); });
    expect(screen.getByTestId('peek-status')).toHaveTextContent('Starting the next item on Office TV…');
    intents.destroy();
  });

  it('the hero shows the item asked for at once, and the words when the screen stayed', async () => {
    const { createIntentStore } = await import('../peek/intent.js');
    const { CONTROL_SPECS } = await import('../peek/intentControls.js');
    const { PeekContext } = await import('../peek/PeekContext.js');
    const fleet = { getEntry: () => ({ snapshot: state.snapshot }), subscribeDevice: () => () => {} };
    const intents = createIntentStore({ fleetStore: fleet, nameOf: () => 'Office TV', setIntervalFn: () => 1, clearIntervalFn: () => {} });
    let refuse;
    render(
      <PeekContext.Provider value={{ intents }}><PeekTestProviders /></PeekContext.Provider>,
    );
    expect(screen.getByTestId('peek-item-title')).toHaveTextContent('Arrival');
    act(() => {
      intents.open('tv-1', 'item', {
        ...CONTROL_SPECS.item,
        value: { queueItemId: 'q9', contentId: 'plex:sicario', title: 'Sicario', fromQueueItemId: 'q1', fromContentId: 'plex:arrival' },
        send: () => new Promise((_, reject) => { refuse = reject; }),
      }).catch(() => {});
    });
    expect(screen.getByTestId('peek-item-title')).toHaveTextContent('Sicario');
    expect(screen.getByTestId('peek-item-title')).toHaveAttribute('data-intent', 'sent');
    await act(async () => { refuse(new Error('DENIED')); await Promise.resolve(); await Promise.resolve(); });
    expect(screen.getByTestId('peek-item-title')).toHaveTextContent('Arrival');
    // Shown in the status line and announced once (the line's own live region).
    expect(screen.getByTestId('peek-status')).toHaveTextContent('Office TV stayed on Arrival');
    expect(screen.getAllByRole('status').filter((el) => /stayed on Arrival/.test(el.textContent))).toHaveLength(1);
    intents.destroy();
  });
});

describe('PeekPanel filter rehearsal', () => {
  it('shows the rehearsal while the screen filters the film it plays, and not otherwise', async () => {
    const fetchSpy = vi.fn(() => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({
      rows: [{ id: 'r1', in: 10, out: 12, effect: 'mute', label: 'Word' }], audit: { fresh: true }, job: null, copyPart: null,
    }) }));
    const savedFetch = globalThis.fetch;
    globalThis.fetch = fetchSpy;
    try {
      const view = renderPeekPanel();
      expect(screen.queryByTestId('cf-rehearsal')).toBeNull();
      view.unmount();
      state.snapshot = { ...state.snapshot, filter: { contentId: 'plex:arrival', on: true, profile: 'Family', level: 'machine', part: null } };
      renderPeekPanel();
      expect(await screen.findByTestId('cf-rehearsal-row-r1')).toBeInTheDocument();
      expect(fetchSpy.mock.calls.some(([url]) => String(url).includes('/api/v1/content-filter/arrival/review'))).toBe(true);
    } finally {
      globalThis.fetch = savedFetch;
    }
  });
});
