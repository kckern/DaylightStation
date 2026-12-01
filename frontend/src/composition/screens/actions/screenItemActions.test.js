import { describe, it, expect, vi } from 'vitest';
import { createScreenItemActions } from './screenItemActions.js';
import { createLocalSessionController } from "../../../../../__app_modules/media/media/browser/session/LocalSessionController.js";
import { buildDispatchUrl } from "../../../../../__app_modules/media/media/browser/cast/dispatchUrl.js";
import { decodeItemAction } from "@shared-contracts/media/item-action.mjs";

describe('screen item actions', () => {
  it('a play sent from the Media app keeps its context on the screen queue, through the wire (media tech doc, "The item channel")', async () => {
    const playContext = { surface: 'media', initiation: 'sent', entry: { point: 'home', section: 'carry-on', position: 0 },
      launchedFrom: { kind: 'album', id: 'plex:900', name: 'An Album' } };
    const sent = { kind: 'playNow', clearRest: true, operationId: 'ctx-op', tappedAt: Date.now(),
      item: { contentId: 'plex:900', title: 'An Album', itemType: 'container', playContext },
      collectionItems: [{ contentId: 'plex:1', format: 'audio', playContext }, { contentId: 'plex:2', format: 'audio', playContext }] };
    // The sender's URL, as the backend reads it and hands it to the screen.
    const url = buildDispatchUrl({ deviceId: 'office-tv', play: 'plex:900', dispatchId: 'd-1', itemAction: sent });
    const received = decodeItemAction(new URLSearchParams(url.split('?')[1]).get('itemAction'));
    const c = createLocalSessionController({ clientId: 'screen' });
    // The snapshot handed to the screen's Player (the local controller here
    // stands in for its capture; its own adopt would mark a move `resumed`).
    const adopted = [];
    const actions = createScreenItemActions({ source: {
      capture: c.portability.capture,
      applyQueue: queue => { c.store.replace({ ...c.getSnapshot(), queue }); return { ok: true }; },
      adopt: (snapshot, options) => { adopted.push(structuredClone(snapshot)); return c.portability.adopt(snapshot, options); },
    }, targetId: 'screen' });
    expect(await actions.execute(received)).toMatchObject({ ok: true });
    const snap = adopted.at(-1);
    // The item the screen's Player plays carries what it was sent…
    expect(snap.currentItem.playContext).toEqual(playContext);
    // …and the one its queue reaches next says the queue reached it.
    expect(snap.queue.items.map(item => item.playContext.initiation)).toEqual(['sent', 'queue']);
    expect(snap.queue.items[1].playContext.launchedFrom).toEqual(playContext.launchedFrom);
  });
  it('serializes rapid queue mutations across the actual asynchronous owner commit', async () => {
    const c = createLocalSessionController({ clientId: 'screen' });
    c.queue.playNow({ contentId: 'old', format: 'video' });
    const commits = [];
    const actions = createScreenItemActions({ source: {
      capture: c.portability.capture,
      applyQueue: queue => { commits.push(() => c.store.replace({ ...c.getSnapshot(), queue })); return { ok: true }; },
      adopt: c.portability.adopt,
    }, targetId: 'screen' });
    const command = id => ({ kind: 'playNext', item: { contentId: id }, operationId: id, tappedAt: Date.now() });
    const first = actions.execute(command('first'));
    const second = actions.execute(command('second'));
    const concurrentCommits = commits.length;
    commits[0]();
    await first;
    await vi.waitFor(() => expect(commits).toHaveLength(2));
    commits[1]();
    await second;
    expect(concurrentCommits).toBe(1);
    expect(c.getSnapshot().queue.items.map(item => item.contentId)).toEqual(['old', 'first', 'second']);
  });
  it('replaces an existing playback owner through validated adoption and preserves its tail', async () => {
    const c = createLocalSessionController({ clientId: 'screen' });
    c.queue.playNow({ contentId: 'old', format: 'video' });
    c.queue.add({ contentId: 'tail', format: 'video' });
    const actions = createScreenItemActions({ source: {
      capture: c.portability.capture,
      applyQueue: queue => { c.store.replace({ ...c.getSnapshot(), queue }); return { ok: true }; },
      adopt: c.portability.adopt,
    }, targetId: 'screen' });
    const result = await actions.execute({ kind: 'playNow', item: { contentId: 'new', format: 'video' }, clearRest: false, operationId: 'replace', tappedAt: Date.now() });
    expect(result).toMatchObject({ ok: true });
    expect(c.getSnapshot().queue.items.map(x => x.contentId)).toEqual(['new', 'tail']);
  });
  it('starts a playNow at the item\'s chosen seconds when resume:false replaces a playing item (2026-11-28 office-tv)', async () => {
    // The Media app sends { seconds, resume:false } = "start here, not at the
    // server's resume". The adopted snapshot's position becomes the Player's
    // renderer-operation targetSeconds, which alone owns the start seek.
    const c = createLocalSessionController({ clientId: 'screen' });
    c.queue.playNow({ contentId: 'plex:673813', format: 'video' });
    const adopted = [];
    const actions = createScreenItemActions({ source: {
      capture: c.portability.capture,
      applyQueue: queue => { c.store.replace({ ...c.getSnapshot(), queue }); return { ok: true }; },
      adopt: (snapshot, options) => { adopted.push(structuredClone(snapshot)); return c.portability.adopt(snapshot, options); },
    }, targetId: 'screen' });
    const result = await actions.execute({ kind: 'playNow', clearRest: false, operationId: 'resume-at-668', tappedAt: Date.now(),
      item: { contentId: 'plex:778763', type: 'movie', duration: 10473, seconds: 668, resume: false } });
    expect(result).toMatchObject({ ok: true });
    expect(adopted).toHaveLength(1);
    expect(adopted[0].currentItem).toMatchObject({ contentId: 'plex:778763', seconds: 668, resume: false });
    expect(adopted[0].position).toBe(668);
  });
  it('starts a playNow without chosen seconds at the beginning', async () => {
    const c = createLocalSessionController({ clientId: 'screen' });
    c.queue.playNow({ contentId: 'old', format: 'video' });
    const adopted = [];
    const actions = createScreenItemActions({ source: {
      capture: c.portability.capture,
      applyQueue: queue => { c.store.replace({ ...c.getSnapshot(), queue }); return { ok: true }; },
      adopt: (snapshot, options) => { adopted.push(structuredClone(snapshot)); return c.portability.adopt(snapshot, options); },
    }, targetId: 'screen' });
    await actions.execute({ kind: 'playNow', item: { contentId: 'new', format: 'video' }, operationId: 'from-zero', tappedAt: Date.now() });
    expect(adopted[0].position).toBe(0);
  });
  it('executes FIFO next and undo against the actual source without replacing current playback', async () => {
    const c = createLocalSessionController({ clientId: 'screen' });
    c.queue.playNow({ contentId: 'old', format: 'video' });
    let playbackReplaced = false;
    const source = {
      capture: c.portability.capture,
      applyQueue: (queue) => { c.store.replace({ ...c.getSnapshot(), queue }); return { ok: true }; },
      adopt: (snapshot) => { playbackReplaced = true; return c.portability.adopt(snapshot); },
    };
    const actions = createScreenItemActions({ source, targetId: 'screen' });
    for (const id of ['a', 'b']) {
      expect((await actions.execute({ kind: 'playNext', item: { contentId: id }, operationId: id, tappedAt: Date.now() })).ok).toBe(true);
    }
    expect(c.getSnapshot().queue.items.map(x => x.contentId)).toEqual(['old', 'a', 'b']);
    expect(playbackReplaced).toBe(false);
    expect((await actions.undo('b')).ok).toBe(true);
    expect(c.getSnapshot().queue.items.map(x => x.contentId)).toEqual(['old', 'a']);
    expect(playbackReplaced).toBe(false);
  });
  it('fails explicitly when the receiver has no owner', async () => {
    const actions = createScreenItemActions({ source: null, targetId: 'screen' });
    expect(await actions.execute({ kind: 'add', operationId: 'op' })).toMatchObject({ ok: false, code: 'ITEM_ACTION_UNSUPPORTED', reason: expect.any(String) });
  });
  it('guards idle held-queue undo with the action owner even without playback identity', async () => {
    const c = createLocalSessionController({ clientId: 'screen' });
    let queueRevision = 0;
    const source = {
      capture: () => ({ snapshot: c.getSnapshot(), identity: null }),
      getActionOwner: () => ({ ownerInstanceId: 'mounted', queueRevision }),
      applyQueue: queue => { queueRevision++; c.store.replace({ ...c.getSnapshot(), queue }); return { ok: true }; },
      adopt: snapshot => { queueRevision++; c.store.replace(snapshot); return { ok: true }; },
    };
    const actions = createScreenItemActions({ source, targetId: 'screen' });
    await actions.execute({ kind: 'add', item: { contentId: 'held' }, operationId: 'held', tappedAt: Date.now() });
    queueRevision++; // A newer owner action must invalidate the old Undo.
    expect(await actions.undo('held')).toMatchObject({ ok: false, code: 'UNDO_SUPERSEDED' });
  });

  it('uses snapshot adoption only for Undo of Clear that unlinked the paused current visit', async () => {
    const c = createLocalSessionController({ clientId: 'screen' });
    c.queue.playNow({ contentId: 'old', format: 'video' });
    c.queue.add({ contentId: 'tail', format: 'video' });
    const node = { currentTime: 37, paused: true };
    c.setPlayerHandle({ getMediaElement: () => node, getMountedContentId: () => 'old' });
    c.onPlayerStateChange('paused', 'old');
    const originalVisit = c.getSnapshot().queue.items[0].queueItemId;
    let queueRevision = 0;
    const adopt = vi.fn(snapshot => {
      queueRevision += 1;
      c.store.replace(snapshot);
      return { ok: true };
    });
    const actions = createScreenItemActions({ source: {
      capture: c.portability.capture,
      getActionOwner: () => ({ ownerInstanceId: 'screen', queueRevision, stopRevision: 0 }),
      applyQueue: queue => {
        queueRevision += 1;
        c.store.replace({ ...c.getSnapshot(), queue });
        return { ok: true };
      },
      adopt,
    }, targetId: 'screen' });

    expect((await actions.execute({ kind: 'clear', operationId: 'clear-current', tappedAt: Date.now() })).ok).toBe(true);
    expect(adopt).not.toHaveBeenCalled();
    node.currentTime = 0;
    c.onPlayerPositionTick(0, 'old');
    expect((await actions.undo('clear-current')).ok).toBe(true);
    const [adopted, options] = adopt.mock.calls[0];
    expect(adopted).toMatchObject({ state: 'paused', position: 37, queue: { currentIndex: 0 } });
    expect(adopted.queue.items[0].queueItemId).toBe(originalVisit);
    expect(options).toMatchObject({ autoplay: false });
  });
});
