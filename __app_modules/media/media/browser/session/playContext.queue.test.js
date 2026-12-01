// The context of a play rides each queue entry to the Player (media tech doc,
// "The item channel"). An entry reached by the queue rather than by the tap
// that queued it says `initiation: 'queue'`, so the ledger keeps it in the
// started-by run of the play before it.
import { describe, it, expect, vi } from 'vitest';
import { createIdleSessionSnapshot } from '@shared-contracts/media/shapes.mjs';
import * as q from "./queueOps.js";
import { expandContainerInput } from "./containerExpansion.js";
import { createLocalSessionController } from "./LocalSessionController.js";

const picked = { surface: 'media', initiation: 'picked', entry: { point: 'home', section: 'carry-on', position: 0 } };
const idle = () => createIdleSessionSnapshot({ sessionId: 's1', ownerId: 'c1' });
const input = (id, extra = {}) => ({ contentId: `plex:${id}`, title: id, format: 'video', playContext: picked, ...extra });

describe('queueOps: the context on queue entries', () => {
  it('the started entry keeps the tap context, and the Player sees it on the current item', () => {
    const next = q.playNow(idle(), input('a'), { clearRest: true });
    expect(next.queue.items[0].playContext).toEqual(picked);
    expect(next.currentItem.playContext).toEqual(picked);
  });

  it('entries queued behind the started one are reached by the queue', () => {
    const next = q.playNowMany(idle(), [input('a'), input('b'), input('c')], { clearRest: true });
    expect(next.queue.items.map((item) => item.playContext.initiation)).toEqual(['picked', 'queue', 'queue']);
    // Everything else about the context is kept.
    expect(next.queue.items[1].playContext).toEqual({ ...picked, initiation: 'queue' });
  });

  it('a book that starts at a later part: only that part keeps the tap', () => {
    const next = q.playNowMany(idle(), [input('p1'), input('p2'), input('p3')], { clearRest: true, startIndex: 1 });
    expect(next.queue.items.map((item) => item.playContext.initiation)).toEqual(['queue', 'picked', 'queue']);
    expect(next.currentItem.playContext.initiation).toBe('picked');
  });

  it('Add, Play next and Add to Up Next queue their entries', () => {
    const playing = q.playNow(idle(), input('a'), { clearRest: true });
    for (const op of [q.addMany, q.playNextMany, q.addUpNextMany]) {
      const next = op(playing, [input('b')]);
      const added = next.queue.items.find((item) => item.contentId === 'plex:b');
      expect(added.playContext.initiation).toBe('queue');
    }
  });

  it('an entry with no context gets none', () => {
    const next = q.playNowMany(idle(), [{ contentId: 'plex:a' }, { contentId: 'plex:b' }], { clearRest: true });
    expect(next.queue.items.every((item) => !('playContext' in item))).toBe(true);
    expect(next.currentItem).not.toHaveProperty('playContext');
  });
});

describe('container expansion keeps the context on every child', () => {
  it('copies the container input context to its children', async () => {
    const fetchImpl = vi.fn(async () => ({ ok: true, json: async () => ({ items: [
      { id: 'plex:1', title: 'One', itemType: 'leaf', type: 'track' },
      { id: 'plex:2', title: 'Two', itemType: 'leaf', type: 'track' },
    ] }) }));
    const ctx = { ...picked, launchedFrom: { kind: 'album', id: 'plex:900', name: 'An Album' } };
    const children = await expandContainerInput({ contentId: 'plex:900', title: 'An Album', itemType: 'container', playContext: ctx }, { fetchImpl });
    expect(children.map((child) => child.playContext)).toEqual([ctx, ctx]);
  });
});

describe('the local session: a queued second item reached by advancing', () => {
  it('plays the first with the tap context and the second with initiation queue', () => {
    const controller = createLocalSessionController({ clientId: 'ctx-client' });
    controller.setPlayerHandle({ play: vi.fn(), pause: vi.fn(), seek: vi.fn() });
    controller.queue.playNow(input('a'), { clearRest: true });
    controller.queue.add(input('b'));
    expect(controller.getSnapshot().currentItem.playContext.initiation).toBe('picked');
    controller.transport.skipNext();
    const current = controller.getSnapshot().currentItem;
    expect(current.contentId).toBe('plex:b');
    expect(current.playContext).toEqual({ ...picked, initiation: 'queue' });
  });
});
