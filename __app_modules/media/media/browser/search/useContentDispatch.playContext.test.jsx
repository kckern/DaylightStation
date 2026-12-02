import React from "react";
// Every play the Media app starts carries how it started (media tech doc,
// "The item channel"): surface media, the initiation, where the tap was and
// the container it was started as part of.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';

vi.mock("../shell/NavProvider.jsx", () => ({ useNav: () => ({ view: 'home', params: {}, push: vi.fn() }) }));
const dispatchToTarget = vi.fn(() => Promise.resolve(['d-1']));
vi.mock("../cast/useDispatch.js", () => ({
  useDispatch: () => ({ dispatchToTarget, dispatches: new Map(), retry: vi.fn(), recordLocal: vi.fn(() => 'a-1'), resolveLocal: vi.fn() }),
}));
let controller;
// An older embedder: a queue facade with no session owner (runAction's fallback).
let facadeOnly = null;
vi.mock("../controller/useSessionController.js", () => ({
  useSessionController: () => (facadeOnly
    ? { controller: null, queue: facadeOnly.queue, config: facadeOnly.config }
    : { controller, queue: controller?.queue, config: controller?.config }),
}));
let aim = { targetIds: [], mode: 'fork' };
vi.mock("../cast/useCastTarget.js", () => ({ useCastTarget: () => aim }));
const playSent = vi.fn();
vi.mock("../logging/mediaLog.js", () => {
  const stub = new Proxy({}, { get: (t, k) => (k === 'playSent' ? playSent : (t[k] ??= vi.fn())) });
  return { default: stub, mediaLog: stub };
});

import { createLocalSessionController } from "../session/LocalSessionController.js";
import { useContentDispatch } from "./useContentDispatch.js";
import { FleetContext } from "../fleet/FleetProvider.jsx";
import { buildDispatchUrl } from "../cast/dispatchUrl.js";
import { decodeItemAction } from '@shared-contracts/media/item-action.mjs';

const DEVICES = [{ id: 'office-tv', name: 'Office TV', content_control: { type: 'websocket' } }];
const withFleet = ({ children }) => <FleetContext.Provider value={{ devices: DEVICES, store: null }}>{children}</FleetContext.Provider>;
const HOME = { point: 'home', section: 'carry-on', position: 0 };

beforeEach(() => {
  vi.clearAllMocks();
  facadeOnly = null;
  aim = { targetIds: [], mode: 'fork' };
  controller = createLocalSessionController({ clientId: 'ctx-client' });
  controller.setPlayerHandle({ play: vi.fn(), pause: vi.fn(), seek: vi.fn() });
});

async function play(verb, id, item, opts) {
  const { result } = renderHook(() => useContentDispatch(), { wrapper: withFleet });
  await act(async () => { result.current.dispatchLeafVerb(verb, id, item, opts); await Promise.resolve(); });
}

describe('the context of a play from the Media app', () => {
  it('a local play from a home tile: picked, with the tile it came from', async () => {
    await play('playNow', 'plex:1', { title: 'Arrival' }, { entry: HOME });
    const current = controller.getSnapshot().currentItem;
    expect(current.playContext).toEqual({ surface: 'media', initiation: 'picked', entry: HOME });
  });

  it('a play continuing a saved spot is resumed', async () => {
    await play('playNow', 'plex:1', { title: 'Arrival' }, { startAt: 4800, entry: HOME });
    expect(controller.getSnapshot().currentItem.playContext.initiation).toBe('resumed');
  });

  it('a play sent to a screen is sent, on the item action the screen applies', async () => {
    aim = { targetIds: ['office-tv'], mode: 'fork' };
    await play('playNow', 'plex:1', { title: 'Arrival' }, { entry: { point: 'search', position: 3 } });
    const call = dispatchToTarget.mock.calls.at(-1)[0];
    expect(call.itemAction.item.playContext).toEqual({
      surface: 'media', initiation: 'sent', entry: { point: 'search', section: null, position: 3 },
    });
  });

  it('a whole container played names itself as what it was launched from', async () => {
    aim = { targetIds: ['office-tv'], mode: 'fork' };
    const { result } = renderHook(() => useContentDispatch(), { wrapper: withFleet });
    await act(async () => {
      result.current.playContainerAsQueue('plex:900', { title: 'An Album', type: 'album' }, { entry: { point: 'browse' } });
      await Promise.resolve();
    });
    const call = dispatchToTarget.mock.calls.at(-1)[0];
    expect(call.itemAction.item.playContext).toEqual({
      surface: 'media', initiation: 'sent',
      entry: { point: 'browse', section: null, position: null },
      launchedFrom: { kind: 'album', id: 'plex:900', name: 'An Album' },
    });
  });

  it('an item started from inside a container page carries that container', async () => {
    const from = { kind: 'playlist', id: 'plex:77', name: 'Road Trip' };
    await play('playNow', 'plex:1', { title: 'Song' }, { entry: { point: 'browse' }, launchedFrom: from });
    expect(controller.getSnapshot().currentItem.playContext.launchedFrom).toEqual(from);
  });

  it('logs the entry with the play, so plays can be counted by section', async () => {
    await play('playNow', 'plex:1', { title: 'Arrival' }, { entry: HOME });
    expect(playSent).toHaveBeenCalledWith(expect.objectContaining({ contentId: 'plex:1', initiation: 'picked', entry: HOME }));
  });
});

describe('several leaf items as one queue (History ▶)', () => {
  const items = [
    { id: 'plex:a', title: 'Song A', itemType: 'leaf' },
    { id: 'plex:b', title: 'Song B', itemType: 'leaf' },
    { id: 'plex:c', title: 'Song C', itemType: 'leaf' },
  ];
  const HISTORY = { point: 'history', position: 0 };

  it('here: one action replaces the queue with the items, in played order', async () => {
    const { result } = renderHook(() => useContentDispatch(), { wrapper: withFleet });
    await act(async () => { result.current.playItemsAsQueue(items, { entry: HISTORY }); await Promise.resolve(); await Promise.resolve(); });
    const snap = controller.getSnapshot();
    expect(snap.queue.items.map((entry) => entry.contentId)).toEqual(['plex:a', 'plex:b', 'plex:c']);
    expect(snap.currentItem.contentId).toBe('plex:a');
    expect(snap.currentItem.playContext.entry).toMatchObject(HISTORY);
  });

  it('on a screen: the item action carries the ids as collectionItems, and never a container', async () => {
    aim = { targetIds: ['office-tv'], mode: 'fork' };
    const { result } = renderHook(() => useContentDispatch(), { wrapper: withFleet });
    await act(async () => { result.current.playItemsAsQueue(items, { entry: HISTORY }); await Promise.resolve(); });
    const call = dispatchToTarget.mock.calls.at(-1)[0];
    expect(call.play).toBe('plex:a');
    expect(call.itemAction.clearRest).toBe(true);
    expect(call.itemAction.collectionItems).toEqual([
      { contentId: 'plex:a', title: 'Song A' }, { contentId: 'plex:b', title: 'Song B' }, { contentId: 'plex:c', title: 'Song C' },
    ]);
    expect(call.itemAction.collectionPlayContext).toMatchObject({ surface: 'media', initiation: 'sent' });
  });

  it('a 50-item History replay fits a dispatch URL under 7,000 characters, and the screen gets every entry\'s context back', async () => {
    aim = { targetIds: ['office-tv'], mode: 'fork' };
    // Realistic History items: long ids and titles, pictures and kinds, as historyModel builds them.
    const fifty = Array.from({ length: 50 }, (_, i) => ({
      id: `plex:${700000 + i}`, title: `A fairly long song title, number ${i} (Live)`, itemType: 'leaf', type: 'track',
      thumbnail: `/api/v1/display/plex/${700000 + i}?width=300&height=300`,
    }));
    const { result } = renderHook(() => useContentDispatch(), { wrapper: withFleet });
    await act(async () => { result.current.playItemsAsQueue(fifty, { entry: HISTORY }); await Promise.resolve(); });
    const { itemAction } = dispatchToTarget.mock.calls.at(-1)[0];
    const sent = { ...itemAction, operationId: '6f1c2d3e-4a5b-4c6d-8e7f-901234567890', tappedAt: Date.now() };
    const url = buildDispatchUrl({ deviceId: 'office-tv', play: 'plex:700000', dispatchId: '6f1c2d3e-4a5b-4c6d-8e7f-901234567891', itemAction: sent, manualRetryOnly: true });
    expect(url.length).toBeLessThan(7000);
    const received = decodeItemAction(new URLSearchParams(url.split('?')[1]).get('itemAction'));
    expect(received.collectionItems).toHaveLength(50);
    expect(received.collectionItems.every((entry) => entry.playContext?.surface === 'media')).toBe(true);
    expect(received.collectionItems.map((entry) => entry.contentId)).toEqual(fifty.map((entry) => entry.id));
    expect(received.collectionItems[0].title).toBe('A fairly long song title, number 0 (Live)');
  });

  it('without a session owner, the fallback plays the items in order with shuffle off, as the owner does', async () => {
    const calls = [];
    const setShuffle = vi.fn((on) => calls.push(['shuffle', on]));
    facadeOnly = {
      queue: {
        playNow: (input, opts) => calls.push(['playNow', input.contentId, opts]),
        add: (input) => calls.push(['add', input.contentId]),
      },
      config: { setShuffle },
    };
    const { result } = renderHook(() => useContentDispatch(), { wrapper: withFleet });
    await act(async () => { result.current.playItemsAsQueue(items, { entry: HISTORY }); await Promise.resolve(); });
    expect(calls).toEqual([
      ['shuffle', false], ['playNow', 'plex:a', { clearRest: true }], ['add', 'plex:b'], ['add', 'plex:c'],
    ]);
  });

  it('sends at most 50 items', async () => {
    aim = { targetIds: ['office-tv'], mode: 'fork' };
    const many = Array.from({ length: 60 }, (_, i) => ({ id: `plex:${i}`, title: `S${i}`, itemType: 'leaf' }));
    const { result } = renderHook(() => useContentDispatch(), { wrapper: withFleet });
    await act(async () => { result.current.playItemsAsQueue(many, {}); await Promise.resolve(); });
    expect(dispatchToTarget.mock.calls.at(-1)[0].itemAction.collectionItems).toHaveLength(50);
  });
});
