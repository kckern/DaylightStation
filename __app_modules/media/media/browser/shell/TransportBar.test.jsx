import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render as rtlRender, screen, fireEvent } from '@testing-library/react';
import { MantineProvider } from '@mantine/core';

const render = (ui) => rtlRender(ui, { wrapper: MantineProvider });
const openMore = (i = 0) => fireEvent.click(screen.getAllByTestId('np-more')[i]);
const openSettings = (i = 0) => fireEvent.click(screen.getAllByTestId('np-settings')[i]);
function withPointer(coarse, run) {
  const original = window.matchMedia;
  window.matchMedia = (query) => ({ matches: coarse && query.includes('coarse'), media: query, addEventListener() {}, removeEventListener() {} });
  try { return run(); } finally { window.matchMedia = original; }
}

const transport = {
  play: vi.fn(),
  pause: vi.fn(),
  stop: vi.fn(),
  seekAbs: vi.fn(),
  seekRel: vi.fn(),
  skipNext: vi.fn(),
  skipPrev: vi.fn(),
};
const config = { setShuffle: vi.fn(), setRepeat: vi.fn(), setVolume: vi.fn(), setPlaybackRate: vi.fn() };
const state = {
  controller: null,
  snapshot: null,
  capabilities: { seekable: true, live: false, reason: null, acked: false },
};
vi.mock("../controller/useSessionController.js", () => ({
  useSessionController: () => ({
    snapshot: state.snapshot,
    transport,
    config: state.controller?.config ?? config,
    capabilities: state.capabilities,
  }),
}));

// The fling control itself is covered in FlingButton.test.jsx.
vi.mock("./FlingButton.jsx", () => ({ FlingButton: () => <span data-testid="fling-stub" /> }));

import { TransportBar } from "./TransportBar.jsx";
import { PeekContext } from "../peek/PeekContext.js";
import { createFleetStore } from "../fleet/fleetStore.js";
import { createAckRouter } from "../peek/ackRouter.js";
import { createRemoteSessionController } from "../peek/RemoteSessionController.js";

function makeSnapshot({
  playerState = 'playing',
  index = 1,
  count = 3,
  repeat = 'off',
  shuffle = false,
  volume = 80,
  playbackRate = 1,
  item,
} = {}) {
  return {
    state: playerState,
    position: 0,
    currentItem: item ?? { contentId: 'plex:100', title: 'Track', duration: 240 },
    queue: {
      items: Array.from({ length: count }, (_, i) => ({
        queueItemId: `q${i}`, contentId: `plex:${i}`, title: `T${i}`, priority: 'queue',
      })),
      currentIndex: index,
      upNextCount: 0,
    },
    config: { shuffle, repeat, volume, playbackRate, shader: null },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  config.setPlaybackRate = vi.fn();
  state.snapshot = makeSnapshot();
  state.capabilities = { seekable: true, live: false, reason: null, acked: false };
});

describe('TransportBar', () => {
  it('has no device control of its own: Play on… / Move to… is the caller\'s slot, in the end group', () => {
    const { unmount } = render(<TransportBar target="local" playOn={<span data-testid="play-on-slot" />} />);
    expect(screen.getByTestId('play-on-slot').closest('.np-bar-end')).not.toBeNull();
    expect(screen.queryByTestId('fling-stub')).toBeNull();
    unmount();
    render(<TransportBar target={{ deviceId: 'den-tv' }} />);
    expect(screen.queryByTestId('play-on-slot')).toBeNull();
  });

  it('three zones: the title lead (when given), the transport centre, the settings end', () => {
    render(<TransportBar target="local" lead={<span data-testid="lead" />} />);
    expect(screen.getByTestId('lead').closest('.np-bar-lead')).not.toBeNull();
    expect(screen.getByTestId('np-toggle').closest('.np-bar-centre')).not.toBeNull();
    expect(screen.getByTestId('np-more').closest('.np-bar-end')).not.toBeNull();
    expect(screen.getByTestId('np-settings').closest('.np-bar-end')).not.toBeNull();
  });

  it('pauses while playing and plays while paused', () => {
    render(<TransportBar target="local" />);
    fireEvent.click(screen.getByTestId('np-toggle'));
    expect(transport.pause).toHaveBeenCalledTimes(1);

    state.snapshot = makeSnapshot({ playerState: 'paused' });
    render(<TransportBar target="local" />);
    fireEvent.click(screen.getAllByTestId('np-toggle')[1]);
    expect(transport.play).toHaveBeenCalledTimes(1);
  });

  it('rewinds and fast-forwards 10 seconds via seekRel', () => {
    render(<TransportBar target="local" />);
    fireEvent.click(screen.getByTestId('np-rew'));
    expect(transport.seekRel).toHaveBeenCalledWith(-10);
    fireEvent.click(screen.getByTestId('np-ffw'));
    expect(transport.seekRel).toHaveBeenCalledWith(10);
  });

  it('skips with prev/next and stops with stop', () => {
    render(<TransportBar target="local" />);
    fireEvent.click(screen.getByTestId('np-prev'));
    expect(transport.skipPrev).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId('np-next'));
    expect(transport.skipNext).toHaveBeenCalledTimes(1);
    // Stop lives in More ⋯ (Now Playing ruling 2026-11-27).
    openMore();
    fireEvent.click(screen.getByTestId('np-stop'));
    expect(transport.stop).toHaveBeenCalledTimes(1);
  });

  it('disables prev at the head of the queue', () => {
    state.snapshot = makeSnapshot({ index: 0 });
    render(<TransportBar target="local" />);
    expect(screen.getByTestId('np-prev')).toBeDisabled();
    expect(screen.getByTestId('np-next')).toBeEnabled();
  });

  it('disables next at the tail of the queue (repeat off)', () => {
    state.snapshot = makeSnapshot({ index: 2, count: 3 });
    render(<TransportBar target="local" />);
    expect(screen.getByTestId('np-next')).toBeDisabled();
    expect(screen.getByTestId('np-prev')).toBeEnabled();
    fireEvent.click(screen.getByTestId('np-next'));
    expect(transport.skipNext).not.toHaveBeenCalled();
  });

  it('keeps next enabled at the tail when repeat=all wraps the queue', () => {
    state.snapshot = makeSnapshot({ index: 2, count: 3, repeat: 'all' });
    render(<TransportBar target="local" />);
    expect(screen.getByTestId('np-next')).toBeEnabled();
  });

  it('hides rew/ffw for live content (no seek contract)', () => {
    state.snapshot = makeSnapshot({
      item: { contentId: 'tv:5', title: 'Live Feed', isLive: true },
    });
    state.capabilities = {
      seekable: false, live: true, reason: 'Live playback has no seekable position', acked: false,
    };
    render(<TransportBar target="local" />);
    expect(screen.queryByTestId('np-rew')).toBeNull();
    expect(screen.queryByTestId('np-ffw')).toBeNull();
    expect(screen.getByTestId('np-toggle')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Live playback has no seekable position');
  });

  it('disables rew/ffw and suppresses commands when duration is not seekable', () => {
    state.snapshot = makeSnapshot({
      item: { contentId: 'plex:100', title: 'Unknown length', duration: null, isLive: false },
    });
    state.capabilities = { seekable: false, acked: false };
    render(<TransportBar target="local" />);

    expect(screen.getByTestId('np-rew')).toBeDisabled();
    expect(screen.getByTestId('np-ffw')).toBeDisabled();
    fireEvent.click(screen.getByTestId('np-rew'));
    fireEvent.click(screen.getByTestId('np-ffw'));
    expect(transport.seekRel).not.toHaveBeenCalled();
  });

  it('does not repeat Shuffle and Repeat: the queue header owns them', () => {
    render(<TransportBar target="local" />);
    expect(screen.queryByTestId('np-shuffle')).toBeNull();
    expect(screen.queryByTestId('np-repeat')).toBeNull();
  });

  it('sets volume through config.setVolume', () => {
    render(<TransportBar target="local" />);
    fireEvent.change(screen.getByTestId('np-volume'), { target: { value: '55' } });
    expect(config.setVolume).toHaveBeenCalledWith(55);
  });

  it('on touch: −/+ steps and no slider; the level is for assistive tech, not printed', () => {
    withPointer(true, () => {
      render(<TransportBar target="local" />);
      expect(screen.queryByRole('slider')).toBeNull();
      expect(screen.getByTestId('np-volume-level')).toHaveTextContent('80%');
      expect(screen.getByTestId('np-volume-level')).toHaveClass('media-sr-only');
      fireEvent.click(screen.getByRole('button', { name: 'Decrease volume' }));
      expect(config.setVolume).toHaveBeenCalledWith(70);
      fireEvent.click(screen.getByRole('button', { name: 'Increase volume' }));
      expect(config.setVolume).toHaveBeenCalledWith(90);
    });
  });

  it('on a pointer device: a slider and no −/+ (never both)', () => {
    withPointer(false, () => {
      render(<TransportBar target="local" />);
      expect(screen.getByRole('slider', { name: 'Volume' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Decrease volume' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Increase volume' })).toBeNull();
    });
  });

  it('speed sits behind ⚙; the bar shows it only when it is not 1×', () => {
    const { unmount } = render(<TransportBar target="local" />);
    expect(screen.queryByTestId('np-rate')).toBeNull();
    expect(screen.queryByTestId('np-rate-chip')).toBeNull();
    unmount();
    state.snapshot = makeSnapshot({ playbackRate: 1.5 });
    render(<TransportBar target="local" />);
    expect(screen.getByTestId('np-rate-chip')).toHaveTextContent('1.5');
  });

  it('changes rate through selected controller config, never a media element', () => {
    render(<TransportBar target="local" />);
    openSettings();
    fireEvent.click(screen.getByTestId('np-rate'));
    expect(config.setPlaybackRate).toHaveBeenCalledWith(1.25);
  });

  // 2026-12-02: three Speed presses inside a second from the peek view all sent
  // 1.25, because the screen's published snapshot still said 1×. A screen's
  // speed is an intent (peek/intent.js) in the store PeekProvider owns: the
  // asked rate shows, and the next press steps from it, until the screen
  // reports it. These run on a real remote controller and store.
  describe('a screen (remote) Speed change', () => {
    const remote = { deviceId: 'tv-1' };
    const screenAt = (ms) => new Date(Date.now() + 3_600_000 + ms).toISOString();
    let rig;
    function makeRig() {
      const fleetStore = createFleetStore();
      const ackRouter = createAckRouter();
      let n = 0;
      const http = vi.fn(async () => ({ ok: true }));
      const ctl = createRemoteSessionController({ deviceId: 'tv-1', fleetStore, ackRouter, http, randomUuid: () => `cmd-${++n}` });
      fleetStore.receive({ deviceId: 'tv-1', ts: screenAt(-1000), snapshot: makeSnapshot({ playbackRate: 1 }) });
      const sent = () => http.mock.calls.filter(([, body]) => body.action === 'rate').map(([, body]) => body.value);
      return { fleetStore, ackRouter, ctl, sent };
    }
    const renderRemote = (snap = makeSnapshot({ playbackRate: 1 })) => render(
      <PeekContext.Provider value={{ intents: rig.ctl.intents }}>
        <TransportBar target={remote} snapshot={snap} />
      </PeekContext.Provider>,
    );
    const pressSpeed = async () => {
      fireEvent.click(screen.getByTestId('np-rate'));
      await act(async () => {});
    };
    const label = () => screen.getByTestId('np-rate').getAttribute('aria-label');

    beforeEach(() => {
      rig = makeRig();
      state.controller = rig.ctl;
    });
    afterEach(() => {
      state.controller = null;
      rig.ctl.destroy();
    });

    it('three fast presses send 1.25, 1.5, 2 and the label shows the asked rate', async () => {
      renderRemote();
      openSettings();
      await pressSpeed();
      await pressSpeed();
      await pressSpeed();
      expect(rig.sent()).toEqual([1.25, 1.5, 2]);
      expect(label()).toBe('Playback speed: 2×');
    });

    it('a fresh report at the asked rate closes the intent; the snapshot rules again', async () => {
      const { rerender } = renderRemote();
      openSettings();
      await pressSpeed();
      await pressSpeed();
      await act(async () => {
        rig.ackRouter.resolve({ commandId: 'cmd-1', ok: true, appliedAt: screenAt(0) });
        rig.ackRouter.resolve({ commandId: 'cmd-2', ok: true, appliedAt: screenAt(5) });
      });
      expect(label()).toBe('Playback speed: 1.5×');
      act(() => { rig.fleetStore.receive({ deviceId: 'tv-1', ts: screenAt(600), snapshot: makeSnapshot({ playbackRate: 1.5 }) }); });
      expect(rig.ctl.intents.view('tv-1', 'rate')).toMatchObject({ state: 'idle', showIntent: false });
      // Later the screen changes speed itself: the snapshot rules.
      rerender(
        <PeekContext.Provider value={{ intents: rig.ctl.intents }}>
          <TransportBar target={remote} snapshot={makeSnapshot({ playbackRate: 0.75 })} />
        </PeekContext.Provider>,
      );
      expect(label()).toBe('Playback speed: 0.75×');
    });

    it('with no confirmation it times out at 15 s and says so for 4 s', async () => {
      vi.useFakeTimers();
      try {
        rig.ctl.destroy();
        rig = makeRig();
        state.controller = rig.ctl;
        renderRemote();
        openSettings();
        await pressSpeed();
        expect(label()).toBe('Playback speed: 1.25×');
        // The screen keeps heartbeating at 1× and never acks the change.
        const heartbeat = () => rig.fleetStore.receive({ deviceId: 'tv-1', ts: screenAt(0), snapshot: makeSnapshot({ playbackRate: 1 }) });
        for (let i = 0; i < 2; i += 1) act(() => { vi.advanceTimersByTime(5000); heartbeat(); });
        act(() => { vi.advanceTimersByTime(4_900); });
        expect(label()).toBe('Playback speed: 1.25×');
        act(() => { heartbeat(); vi.advanceTimersByTime(200); });
        expect(label()).toBe('Playback speed: 1×');
        expect(screen.getByTestId('np-rate-words')).toHaveTextContent("tv-1 didn't change speed");
        act(() => { vi.advanceTimersByTime(4000); });
        expect(screen.queryByTestId('np-rate-words')).toBeNull();
      } finally {
        vi.useRealTimers();
      }
    });

    it('a refused rate shows the actual and the failure copy, not both messages', async () => {
      renderRemote();
      openSettings();
      fireEvent.click(screen.getByTestId('np-rate'));
      await act(async () => { rig.ackRouter.resolve({ commandId: 'cmd-1', ok: false, error: 'RATE_UNSUPPORTED' }); });
      expect(label()).toBe('Playback speed: 1×');
      expect(screen.getByTestId('np-command-feedback')).toBeInTheDocument();
      expect(screen.queryByTestId('np-rate-words')).toBeNull();
    });

    it('Lost shows visibly: the asked rate greyed and "Can\'t reach … · trying"; Pending stays quiet', async () => {
      vi.useFakeTimers();
      try {
        rig.ctl.destroy();
        rig = makeRig();
        state.controller = rig.ctl;
        renderRemote();
        openSettings();
        await pressSpeed();
        act(() => { vi.advanceTimersByTime(400); });
        expect(screen.getByTestId('np-rate-cue')).toHaveTextContent('Setting speed to 1.25×…');
        expect(screen.getByTestId('np-rate-cue')).toHaveClass('media-sr-only');
        expect(screen.queryByTestId('np-rate-words')).toBeNull();
        act(() => { rig.fleetStore.markAllStale(); vi.advanceTimersByTime(200); });
        expect(label()).toBe('Playback speed: 1.25×');
        expect(screen.getByTestId('np-rate-words')).toHaveTextContent("Can't reach tv-1 · trying");
        expect(screen.getByTestId('np-rate-chip')).toHaveAttribute('data-intent', 'lost');
      } finally {
        vi.useRealTimers();
      }
    });

    it('this device keeps reading its own snapshot only', async () => {
      state.controller = null;
      config.setPlaybackRate = vi.fn(() => Promise.resolve({ ok: true }));
      render(<TransportBar target="local" />);
      openSettings();
      await pressSpeed();
      await pressSpeed();
      expect(config.setPlaybackRate.mock.calls.map(([v]) => v)).toEqual([1.25, 1.25]);
      expect(label()).toBe('Playback speed: 1×');
    });
  });

  it('keeps speed visible but disabled with the controller-provided unsupported reason', () => {
    state.capabilities = {
      ...state.capabilities,
      speed: { available: false, reason: 'Playback speed is not supported by Office TV' },
    };
    render(<TransportBar target={{ deviceId: 'tv-1' }} />);

    openSettings();
    expect(screen.getByTestId('np-rate')).toBeDisabled();
    expect(screen.getByText('Playback speed is not supported by Office TV')).toBeInTheDocument();
  });

  it('reports ambiguous remote command rejection without claiming it was not sent', async () => {
    const onCommand = vi.fn(() => Promise.reject(new Error('ack timeout')));
    render(<TransportBar target={{ deviceId: 'tv-1' }} onCommand={onCommand} />);

    fireEvent.click(screen.getByTestId('np-toggle'));
    expect(onCommand).toHaveBeenCalledWith('pause', expect.any(Function));
    expect(await screen.findByTestId('np-command-feedback')).toHaveTextContent('Could not confirm change');
    expect(screen.queryByText('Not sent')).toBeNull();
  });

  it('labels an explicit DEVICE_OFFLINE rejection as not sent, without treating an ack timeout as delivery failure', async () => {
    const onCommand = vi.fn(() => Promise.reject(new Error('HTTP 409: Conflict - {"code":"DEVICE_OFFLINE"}')));
    render(<TransportBar target={{ deviceId: 'tv-1' }} onCommand={onCommand} />);

    fireEvent.click(screen.getByTestId('np-toggle'));
    expect(await screen.findByTestId('np-command-feedback')).toHaveTextContent('Not sent');
  });

  it('keeps a target-labelled Play and volume surface for a ready retained queue', () => {
    state.snapshot = {
      ...makeSnapshot({ playerState: 'ready', index: -1, count: 1 }),
      currentItem: null,
    };
    render(<TransportBar target={{ deviceId: 'tv-1' }} targetLabel="Living Room TV" />);

    expect(screen.getByTestId('np-target-label')).toHaveTextContent('Living Room TV');
    expect(screen.getByTestId('np-toggle')).toBeEnabled();
    expect(screen.getByTestId('np-volume')).toBeEnabled();
  });

  it('does not show an old rejected target command after the target changes', async () => {
    let rejectOld;
    const onCommand = vi.fn(() => new Promise((_, reject) => { rejectOld = reject; }));
    const { rerender } = render(<TransportBar target={{ deviceId: 'tv-1' }} onCommand={onCommand} />);
    fireEvent.click(screen.getByTestId('np-toggle'));
    rerender(<TransportBar target={{ deviceId: 'tv-2' }} onCommand={onCommand} />);
    await act(async () => { rejectOld(new Error('late ack timeout')); });
    expect(screen.queryByTestId('np-command-feedback')).toBeNull();
  });

  it('does not let an older rejection overwrite a newer command result', async () => {
    let rejectOld;
    const onCommand = vi.fn()
      .mockImplementationOnce(() => new Promise((_, reject) => { rejectOld = reject; }))
      .mockResolvedValueOnce({ ok: true });
    render(<TransportBar target={{ deviceId: 'tv-1' }} onCommand={onCommand} />);
    fireEvent.click(screen.getByTestId('np-toggle'));
    fireEvent.click(screen.getByTestId('np-toggle'));
    await act(async () => { rejectOld(new Error('late ack timeout')); });
    expect(screen.queryByTestId('np-command-feedback')).toBeNull();
  });

  it('reports a synchronous current-target command failure', () => {
    render(<TransportBar target={{ deviceId: 'tv-1' }} onCommand={() => { throw new Error('offline'); }} />);
    fireEvent.click(screen.getByTestId('np-toggle'));
    expect(screen.getByTestId('np-command-feedback')).toHaveTextContent('Could not confirm change');
  });

  it('keeps identity but disables unsupported controls for an offline target', () => {
    state.snapshot = null;
    const original = { ...config };
    Object.keys(config).forEach((key) => { config[key] = undefined; });
    transport.play = undefined;
    try {
      render(<TransportBar target={{ deviceId: 'tv-1' }} targetLabel="Living Room TV" />);
      expect(screen.getByTestId('np-target-label')).toHaveTextContent('Living Room TV');
      expect(screen.getByTestId('np-toggle')).toBeDisabled();
      expect(screen.getByTestId('np-volume')).toBeDisabled();
      expect(screen.getByText('Playback controls are unavailable for this screen')).toBeInTheDocument();
    } finally {
      Object.assign(config, original);
      transport.play = vi.fn();
    }
  });

  it('labels every control for assistive tech', () => {
    render(<TransportBar target="local" />);
    openMore();
    for (const label of ['Previous', 'Next', 'Pause', 'Back 10 seconds', 'Forward 10 seconds', 'Stop', 'Volume', 'More', 'Playback settings']) {
      expect(screen.getByLabelText(label)).toBeInTheDocument();
    }
  });

  it('explains unavailable seek rather than issuing a command', () => {
    state.snapshot = makeSnapshot({
      item: { contentId: 'plex:100', title: 'Unknown length', duration: null, isLive: false },
    });
    state.capabilities = { seekable: false, acked: false };
    render(<TransportBar target="local" />);

    expect(screen.getByText('Seeking is not available for this playback')).toBeInTheDocument();
  });
});
