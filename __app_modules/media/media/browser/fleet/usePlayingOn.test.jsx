// "Already playing" Pause / Resume (usePlayingOn) runs on the screen's
// play/pause intent: the label is the asked state, a second tap toggles from
// it, and the sends are serialized (Ser).
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, renderHook } from '@testing-library/react';

vi.mock("../logging/mediaLog.js", () => {
  const stub = new Proxy({}, { get: (t, k) => (t[k] ??= vi.fn()) });
  return { default: stub, mediaLog: stub };
});

import { createFleetStore } from "./fleetStore.js";
import { FleetContext } from "./FleetProvider.jsx";
import { createAckRouter } from "../peek/ackRouter.js";
import { createIntentStore } from "../peek/intent.js";
import { createRemoteSessionController } from "../peek/RemoteSessionController.js";
import { PeekContext } from "../peek/PeekContext.js";
import { usePlayingOn } from "./usePlayingOn.js";

const T0 = Date.parse('2026-12-02T12:00:00.000Z');
let fleetStore; let ackRouter; let http; let intents; let ctl; let n;
const devices = [{ id: 'office', name: 'Office' }];

function wrapper({ children }) {
  return (
    <FleetContext.Provider value={{ store: fleetStore, devices, identity: {} }}>
      <PeekContext.Provider value={{ getController: () => ctl, intents }}>{children}</PeekContext.Provider>
    </FleetContext.Provider>
  );
}
const actions = () => http.mock.calls.map(([, body]) => body.action);

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
  fleetStore = createFleetStore();
  ackRouter = createAckRouter();
  http = vi.fn(async () => ({ ok: true }));
  n = 0;
  intents = createIntentStore({ fleetStore, nameOf: () => 'Office' });
  ctl = createRemoteSessionController({ deviceId: 'office', fleetStore, ackRouter, http, randomUuid: () => `cmd-${++n}`, intentStore: intents });
  fleetStore.receive({ deviceId: 'office', snapshot: { state: 'playing', currentItem: { contentId: 'plex:1' } }, ts: new Date(T0 - 1000).toISOString() });
});
afterEach(() => { ctl.destroy(); intents.destroy(); vi.useRealTimers(); });

describe('usePlayingOn on the play/pause intent', () => {
  it('two taps within 300 ms send pause then play, toggling from the intent', async () => {
    const { result } = renderHook(() => usePlayingOn(), { wrapper });
    expect(result.current.playingOnFor('plex:1')).toMatchObject({ deviceId: 'office', paused: false });

    act(() => { result.current.toggle(result.current.playingOnFor('plex:1'), 'plex:1'); });
    expect(result.current.playingOnFor('plex:1')).toMatchObject({ paused: true });
    act(() => { vi.advanceTimersByTime(100); result.current.toggle(result.current.playingOnFor('plex:1'), 'plex:1'); });
    expect(result.current.playingOnFor('plex:1')).toMatchObject({ paused: false });
    // Ser: the second waits for the first to be taken.
    expect(actions()).toEqual(['pause']);
    await act(async () => { ackRouter.resolve({ commandId: 'cmd-1', ok: true }); await Promise.resolve(); await Promise.resolve(); });
    expect(actions()).toEqual(['pause', 'play']);
  });

  it('a stale `on` (taken before the first tap) still toggles from the intent', () => {
    const { result } = renderHook(() => usePlayingOn(), { wrapper });
    const on = result.current.playingOnFor('plex:1');
    act(() => { result.current.toggle(on, 'plex:1'); });
    act(() => { result.current.toggle(on, 'plex:1'); });
    expect(intents.view('office', 'playState')).toMatchObject({ value: 'playing', showIntent: true });
  });

  it('a refused pause is not swallowed: the intent says why', async () => {
    const { result } = renderHook(() => usePlayingOn(), { wrapper });
    let outcome;
    act(() => { outcome = result.current.toggle(result.current.playingOnFor('plex:1'), 'plex:1'); });
    await act(async () => { ackRouter.resolve({ commandId: 'cmd-1', ok: false, error: 'DENIED' }); });
    await expect(outcome).resolves.toMatchObject({ ok: false });
    expect(result.current.playingOnFor('plex:1')).toMatchObject({ paused: false, cue: 'Office is still playing' });
  });
});
