// A screen's audio / subtitle tracks, its playback quality and a note's Put it
// back run on the per-device intent store (peek/intent.js,
// peek/intentControls.js): the asked value shows at once and stays until the
// screen reports it; a refusal brings the actual back with words that say why
// (M25, M28, M30).
//
// Real fleet store, ack router, intent store and RemoteSessionController;
// only the HTTP is stubbed. Snapshots use the shape real screens publish.
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, screen, fireEvent } from '@testing-library/react';
import { MantineProvider } from '@mantine/core';

vi.mock("../logging/mediaLog.js", () => {
  const stub = new Proxy({}, { get: (t, k) => (t[k] ??= vi.fn()) });
  return { default: stub, mediaLog: stub };
});
vi.mock("./NavProvider.jsx", () => ({ useNav: () => ({ push: vi.fn(), view: 'home' }) }));
vi.mock("../household/PlayedEarlier.jsx", () => ({ PlayedEarlier: () => null }));
vi.mock("../net/ws.js", () => ({ subscribeTopicKind: () => () => {}, parseDeviceTopic: () => null }));

// The bar as the Remote shows it: TrackButtons sit in TransportBar, which says
// a refused pick's words (Peek passes withTracks={false} to the panel).
import { TransportBar } from "./TransportBar.jsx";
import { SessionControlsPanel } from "./SessionControlsPanel.jsx";
import { RowNotes } from "../house/RowExtras.jsx";
import { PlaybackQualityProvider, usePlaybackQuality } from "../quality/PlaybackQualityProvider.jsx";
import { PeekContext } from "../peek/PeekContext.js";
import { DispatchContext } from "../cast/DispatchProvider.jsx";
import { FleetContext } from "../fleet/FleetProvider.jsx";
import { createFleetStore } from "../fleet/fleetStore.js";
import { createAckRouter } from "../peek/ackRouter.js";
import { createIntentStore } from "../peek/intent.js";
import { createRemoteSessionController } from "../peek/RemoteSessionController.js";

const T0 = Date.parse('2026-12-02T12:00:00.000Z');
const iso = (ms) => new Date(ms).toISOString();
// currentItem as playerSessionBridge publishes it: no queueItemId, the
// quality fields spread on it (qualityOverrides once a change replaced them).
const ITEM = { contentId: 'plex:1', format: 'video', title: 'Hospital', duration: 420, maxResolution: '1080' };
const TRACKS = {
  source: 'plex',
  audio: [{ id: 'a1', language: 'en', label: 'English' }, { id: 'a2', language: 'fr', label: 'French' }],
  subtitles: [{ id: 's1', language: 'en', label: 'English' }, { id: 's2', language: 'es', label: 'Spanish' }],
  selected: { audio: 'a1', subtitle: null },
};
const NOTE = (putBack = { availableUntil: iso(T0 + 60_000) }) => ({
  id: 'n1', kind: 'replaced', origin: { kind: 'device', id: 'kitchen' }, count: 1, at: iso(T0 - 5000),
  label: 'Replaced by Kitchen', putBack,
});
const CONTROLS = {
  addOnly: false, endOfQueue: 'stop', endOfQueueModes: ['stop'], stopAfterCurrent: false,
  sleepTimer: null, sleepResume: null, countdown: null, endOfQueueStatus: null, notes: [],
};
const snap = ({ item = {}, controls = {} } = {}) => ({
  sessionId: 's1', state: 'playing', position: 30, currentItem: { ...ITEM, ...item },
  queue: { items: [{ queueItemId: 'q1', contentId: 'plex:1', title: 'Hospital' }], currentIndex: 0, upNextCount: 0 },
  config: { shuffle: false, repeat: 'off', volume: 50, playbackRate: 1 },
  controls: { ...CONTROLS, tracks: TRACKS, ...controls },
});

let fleetStore; let ackRouter; let intents; let ctl; let http; let n; let outcomes;

const bodies = (suffix) => http.mock.calls.filter(([path]) => path.endsWith(suffix)).map(([, body]) => body);
const report = (parts, at) => act(() => { fleetStore.receive({ deviceId: 'office', snapshot: snap(parts), ts: iso(at) }); });
const ack = (id, at) => act(async () => { ackRouter.resolve({ commandId: id, ok: true, appliedAt: iso(at) }); });
// A refusal the way a screen acks one (useCommandAckPublisher: error = result.error ?? result.code, plus code).
const refuse = (id, code) => act(async () => { ackRouter.resolve({ commandId: id, ok: false, error: code, code }); });
const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); });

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

const chip = (kind) => screen.getByTestId(`pf-${kind}`).querySelector('.pf-chip-short').textContent;
const pickSubtitle = (id) => {
  fireEvent.click(screen.getByTestId('pf-subtitles'));
  fireEvent.click(screen.getByTestId(id === 'off' ? 'pf-subtitle-off' : `pf-subtitle-${id}`));
};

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

describe('Subtitles / Audio in the bar (M28)', () => {
  it('picking English shows English on the chip at once', async () => {
    render(<Providers><TransportBar target={{ deviceId: 'office' }} /></Providers>);
    expect(chip('subtitles')).toBe('Off');
    pickSubtitle('s1');
    // Before any ack or report.
    expect(chip('subtitles')).toBe('English');
    expect(screen.getByTestId('pf-subtitles')).toHaveAttribute('data-intent', 'sent');
    await flush();
    expect(bodies('/tracks')).toEqual([expect.objectContaining({ subtitle: 's1' })]);
    // The heartbeat already in flight (stamped before the screen took it) does not put Off back.
    await ack('cmd-1', T0 + 500);
    await report({}, T0 + 400);
    expect(chip('subtitles')).toBe('English');
    // The screen's report closes it, with no words.
    await report({ controls: { tracks: { ...TRACKS, selected: { audio: 'a1', subtitle: 's1' } } } }, T0 + 800);
    expect(intents.view('office', 'tracks').state).toBe('idle');
    expect(chip('subtitles')).toBe('English');
    expect(screen.getByTestId('pf-subtitles')).not.toHaveAttribute('data-intent');
    expect(screen.queryByTestId('pf-track-words')).toBeNull();
  });

  it('a subtitle then an audio pick both show, and each is sent', async () => {
    render(<Providers><TransportBar target={{ deviceId: 'office' }} /></Providers>);
    pickSubtitle('s2');
    fireEvent.click(screen.getByTestId('pf-audio'));
    fireEvent.click(screen.getByTestId('pf-audio-a2'));
    expect(chip('subtitles')).toBe('Spanish');
    expect(chip('audio')).toBe('French');
    await flush();
    expect(bodies('/tracks')).toEqual([
      expect.objectContaining({ subtitle: 's2' }),
      expect.objectContaining({ audio: 'a2' }),
    ]);
  });

  it('a refused track says why in the BAR variant too', async () => {
    render(<Providers><TransportBar target={{ deviceId: 'office' }} /></Providers>);
    pickSubtitle('s2');
    expect(chip('subtitles')).toBe('Spanish');
    await flush();
    await refuse('cmd-1', 'UNKNOWN_TRACK');
    // The chip goes back to what the screen has, and the bar says why.
    expect(chip('subtitles')).toBe('Off');
    expect(screen.getByTestId('pf-track-words')).toHaveTextContent("That track isn't available on Office");
    // The words last the store's words window, then go.
    act(() => { vi.advanceTimersByTime(4_200); });
    expect(screen.queryByTestId('pf-track-words')).toBeNull();
  });

  it('a pending pick carries an announced cue', async () => {
    render(<Providers><TransportBar target={{ deviceId: 'office' }} /></Providers>);
    pickSubtitle('s1');
    act(() => { vi.advanceTimersByTime(400); });
    expect(screen.getByTestId('pf-track-cue')).toHaveTextContent("Changing Office's subtitles…");
  });
});

describe('Quality… (M30)', () => {
  let quality;
  function Probe() { quality = usePlaybackQuality(); return null; }

  it('a reopened quality sheet shows the asked quality', async () => {
    render(<Providers><PlaybackQualityProvider><Probe /></PlaybackQualityProvider></Providers>);
    act(() => { quality.openForPlayback({ controller: ctl, snapshot: ctl.getSnapshot(), targetLabel: 'Office' }); });
    expect(quality.request.initial).toEqual({ maxResolution: '1080' });
    let applied;
    act(() => { applied = quality.apply({ maxResolution: '720' }); });
    await flush();
    expect(bodies('/quality')).toEqual([expect.objectContaining({ contentId: 'plex:1', quality: { maxResolution: '720' } })]);
    await ack('cmd-1', T0 + 500);
    await act(async () => { await applied; });
    // The sheet closed on the ack; the screen has not reported the change yet.
    expect(quality.request).toBeNull();
    act(() => { quality.openForPlayback({ controller: ctl, snapshot: ctl.getSnapshot(), targetLabel: 'Office' }); });
    expect(quality.request.initial).toEqual({ maxResolution: '720' });
    act(() => { quality.close(); });
    // The screen reports it: closed, and a reopened sheet reads the report.
    await report({ item: { maxResolution: '720', qualityOverrides: { maxResolution: '720' } } }, T0 + 900);
    expect(intents.view('office', 'quality').state).toBe('idle');
    act(() => { quality.openForPlayback({ controller: ctl, snapshot: ctl.getSnapshot(), targetLabel: 'Office' }); });
    expect(quality.request.initial).toEqual({ maxResolution: '720' });
  });
});

describe('Put it back (M25)', () => {
  beforeEach(() => {
    fleetStore.receive({ deviceId: 'office', snapshot: snap({ controls: { notes: [NOTE()] } }), ts: iso(T0 - 500) });
  });

  it('Put it back hides its button at once', async () => {
    render(<Providers><SessionControlsPanel target={{ deviceId: 'office' }} targetName="Office" /></Providers>);
    fireEvent.click(screen.getByTestId('remote-note-put-back'));
    // Before the ack: no second press is offered.
    expect(screen.queryByTestId('remote-note-put-back')).toBeNull();
    await flush();
    expect(bodies('/put-back')).toEqual([expect.objectContaining({ noteId: 'n1' })]);
    await ack('cmd-1', T0 + 500);
    // A report from before the screen restored still offers it: the button stays hidden.
    await report({ controls: { notes: [NOTE()] } }, T0 + 400);
    expect(screen.queryByTestId('remote-note-put-back')).toBeNull();
    // The screen's note drops its offer: closed, no words.
    await report({ controls: { notes: [NOTE(null)] } }, T0 + 900);
    expect(intents.view('office', 'putBack:n1').state).toBe('idle');
    expect(screen.queryByTestId('remote-note-put-back')).toBeNull();
    expect(screen.queryByTestId('screen-note-words-n1')).toBeNull();
  });

  it('a refused Put it back brings the button back with words, and the outcome says why', async () => {
    render(<Providers><SessionControlsPanel target={{ deviceId: 'office' }} targetName="Office" /></Providers>);
    fireEvent.click(screen.getByTestId('remote-note-put-back'));
    await flush();
    // As a screen refuses it (screenSessionControls putBack): its own error text plus the code.
    await act(async () => {
      ackRouter.resolve({ commandId: 'cmd-1', ok: false, error: 'Nothing to put back', code: 'PUT_BACK_UNAVAILABLE' });
    });
    await flush();
    expect(screen.getByTestId('remote-note-put-back')).toBeInTheDocument();
    expect(screen.getByTestId('screen-note-words-n1')).toHaveTextContent(
      "Can't put it back on Office: something newer is playing there, or it was too long ago",
    );
    expect(outcomes.recordLocal).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'control', phase: 'failed', reason: 'Something newer is playing there, or it was too long ago',
    }));
  });

  it('the house row hides its Put it back at once too', async () => {
    render(<Providers><RowNotes deviceId="office" name="Office" controls={snap({ controls: { notes: [NOTE()] } }).controls} /></Providers>);
    fireEvent.click(screen.getByTestId('house-put-back-office-n1'));
    expect(screen.queryByTestId('house-put-back-office-n1')).toBeNull();
    await flush();
    expect(bodies('/put-back')).toEqual([expect.objectContaining({ noteId: 'n1' })]);
  });
});
