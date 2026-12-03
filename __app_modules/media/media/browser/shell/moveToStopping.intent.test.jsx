// M35: after Move to, the source screen's surfaces show it stopping. The
// claim itself stops the source (`transport stop`, intent "move"), so the
// stop intent opened on the source sends nothing more: its ack is the
// claim's OK, and the source's own report closes it.
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import { MantineProvider } from '@mantine/core';

vi.mock("./NavProvider.jsx", () => ({ useNav: () => ({ push: vi.fn(), view: 'search', params: {} }) }));
vi.mock("../logging/mediaLog.js", () => {
  const stub = new Proxy({}, { get: (t, k) => (t[k] ??= vi.fn()) });
  return { default: stub, mediaLog: stub };
});

const subs = new Map();
const entries = {};
const fleet = {
  getEntry: (id) => entries[id] ?? null,
  subscribeDevice: (id, fn) => {
    if (!subs.has(id)) subs.set(id, new Set());
    subs.get(id).add(fn);
    return () => subs.get(id).delete(fn);
  },
  push(id, entry) {
    entries[id] = entry;
    for (const fn of [...(subs.get(id) ?? [])]) fn(entry);
  },
};
const devices = [{ id: 'kitchen', name: 'Kitchen', type: 'shield-tv' }, { id: 'den', name: 'Den', type: 'shield-tv' }];
vi.mock("../fleet/useFleetContext.js", () => ({ useFleetContext: () => ({ store: fleet, devices }) }));
vi.mock("../fleet/useDevice.js", () => ({
  useDevice: (id) => ({ device: devices.find((d) => d.id === id) ?? null, entry: entries[id] ?? null }),
}));
vi.mock("../cast/useCastTarget.js", () => ({ useCastTarget: () => ({ targetIds: [] }) }));

import { PeekContext } from "../peek/PeekContext.js";
import { DispatchContext } from "../cast/DispatchProvider.jsx";
import { LocalSessionContext } from "../session/LocalSessionContext.js";
import { createIntentStore } from "../peek/intent.js";
import { moveScreenPlayback } from "../cast/screenMove.js";
import { ScreenHandle } from "./ScreenHandle.jsx";

const SCREEN = Date.parse('2026-12-02T10:00:00.000Z');
const iso = (ms) => new Date(ms).toISOString();

function playing() {
  return {
    sessionId: 'sess-a', state: 'playing', position: 100,
    currentItem: { contentId: 'plex:1', title: 'Hospital', duration: 420, format: 'video', queueItemId: 'q1' },
    queue: { items: [{ queueItemId: 'q1', contentId: 'plex:1', title: 'Hospital', format: 'video', duration: 420 }], currentIndex: 0, upNextCount: 0 },
    config: { shuffle: false, repeat: 'off', volume: 50, playbackRate: 1 },
    controls: { notes: [] },
    meta: { ownerId: 'kitchen', updatedAt: iso(SCREEN), playbackOwner: { ownerInstanceId: 'owner-a', playbackRevision: 3, queueRevision: 2, sessionId: 'sess-a', contentId: 'plex:1', queueItemId: 'q1' } },
  };
}

let now;
let store;
beforeEach(() => {
  now = 0;
  subs.clear();
  for (const k of Object.keys(entries)) delete entries[k];
  fleet.push('kitchen', { snapshot: playing(), reportedAt: iso(SCREEN), receivedAt: iso(Date.now()) });
  store = createIntentStore({ fleetStore: fleet, nameOf: (id) => devices.find((d) => d.id === id)?.name ?? id, nowFn: () => now, setIntervalFn: () => 1, clearIntervalFn: () => {} });
});

function mountHandle() {
  const peek = { getController: () => ({ transport: {} }), lastSteeredId: 'kitchen', intents: store };
  const outcomes = { outcomes: new Map(), dispatches: new Map() };
  return render(
    <PeekContext.Provider value={peek}>
      <DispatchContext.Provider value={outcomes}>
        <LocalSessionContext.Provider value={{ controller: null }}>
          <ScreenHandle />
        </LocalSessionContext.Provider>
      </DispatchContext.Provider>
    </PeekContext.Provider>,
    { wrapper: MantineProvider },
  );
}

describe('Move to stops the source visibly', () => {
  it('after Move to, the source\'s handle shows Stopping… until its report', async () => {
    const http = vi.fn(async () => ({ ok: true, stoppedAt: iso(SCREEN + 50) }));
    const destination = { adopt: async () => ({ status: 'adopted' }) };
    mountHandle();
    const result = await moveScreenPlayback({ sourceId: 'kitchen', destinationId: 'den', fleetStore: fleet, http, destination, intentStore: store, operationId: 'op1' });
    expect(result.ok).toBe(true);
    // The claim stopped it: no second stop is sent.
    expect(http).toHaveBeenCalledTimes(1);
    expect(http.mock.calls[0][0]).toBe('api/v1/device/kitchen/session/claim');

    await act(async () => { now = 400; store.refresh('kitchen'); });
    expect(store.view('kitchen', 'stop')).toMatchObject({ state: 'pending', cue: 'Stopping Kitchen…' });
    expect(screen.getByTestId('screen-handle-state')).toHaveTextContent('Stopping Kitchen…');

    // The source's own report closes it; with nothing current the handle goes.
    await act(async () => {
      now = 900;
      fleet.push('kitchen', { snapshot: { ...playing(), state: 'stopped', currentItem: null, queue: { items: [], currentIndex: -1 } }, reportedAt: iso(SCREEN + 900) });
    });
    expect(store.view('kitchen', 'stop')).toMatchObject({ state: 'idle' });
    expect(screen.queryByTestId('screen-handle')).toBeNull();
  });

  it('a source that does not stop says so on its handle', async () => {
    const http = vi.fn(async () => ({ ok: true }));
    mountHandle();
    await moveScreenPlayback({ sourceId: 'kitchen', destinationId: 'den', fleetStore: fleet, http, destination: { adopt: async () => ({ status: 'adopted' }) }, intentStore: store });
    await act(async () => { now = 15_000; store.refresh('kitchen'); });
    expect(screen.getByTestId('screen-handle-state')).toHaveTextContent("Kitchen didn't stop");
  });

  it('opens nothing when the source already reports stopped by the time the claim answers', async () => {
    const http = vi.fn(async () => {
      fleet.push('kitchen', { snapshot: { ...playing(), state: 'stopped', currentItem: null }, reportedAt: iso(SCREEN + 300) });
      return { ok: true };
    });
    await moveScreenPlayback({ sourceId: 'kitchen', destinationId: 'den', fleetStore: fleet, http, destination: { adopt: async () => ({ status: 'adopted' }) }, intentStore: store });
    expect(store.view('kitchen', 'stop')).toMatchObject({ state: 'idle' });
  });

  it('a refused claim opens no stop intent (the source kept playing, as the move says)', async () => {
    const http = vi.fn(async () => ({ ok: false, code: 'DEVICE_OFFLINE' }));
    await moveScreenPlayback({ sourceId: 'kitchen', destinationId: 'den', fleetStore: fleet, http, destination: { adopt: async () => ({ status: 'adopted' }) }, intentStore: store });
    expect(store.view('kitchen', 'stop')).toMatchObject({ state: 'idle' });
  });

  it('an item or queue intent still open on the source ends quietly, not as a refusal', async () => {
    const http = vi.fn(async () => ({ ok: true }));
    store.open('kitchen', 'item', { read: () => null, matches: () => false, value: { queueItemId: 'q9' }, send: () => new Promise(() => {}), words: {} });
    store.open('kitchen', 'queue', { read: () => null, matches: () => false, value: { items: [] }, send: () => new Promise(() => {}), words: {} });
    expect(store.view('kitchen', 'item').showIntent).toBe(true);
    await moveScreenPlayback({ sourceId: 'kitchen', destinationId: 'den', fleetStore: fleet, http, destination: { adopt: async () => ({ status: 'adopted' }) }, intentStore: store });
    expect(store.view('kitchen', 'item')).toMatchObject({ state: 'idle' });
    expect(store.view('kitchen', 'queue')).toMatchObject({ state: 'idle' });
    expect(store.view('kitchen', 'stop').showIntent).toBe(true);
  });
});
