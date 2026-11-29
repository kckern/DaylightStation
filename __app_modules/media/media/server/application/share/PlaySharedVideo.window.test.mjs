/**
 * A shared playlist fetches ahead (the playing item and the next N, in queue order, under the global fetch cap),
 * and an item the service refuses ("Video unavailable") is remembered: reaching it never makes a new job or a
 * second fetch. A made-up provider (`example`), so nothing here depends on one service.
 */
import { describe, it, expect, vi } from 'vitest';
import { PlaySharedVideo, SHARE_PREFETCH_AHEAD } from './PlaySharedVideo.mjs';
import { ShareJobs } from './ShareJobs.mjs';

const flush = async () => { for (let k = 0; k < 4; k += 1) await new Promise((r) => setTimeout(r, 0)); };
const IDS = ['v0', 'v1', 'v2', 'v3', 'v4', 'v5', 'v6', 'v7'];

/** Fetches finish when told: `finish(id)`, `fail(id, reason)`. */
function source() {
  const fetches = [];
  return {
    fetches,
    recognize: (url) => (String(url).startsWith('https://video.example/') ? { provider: 'example', sourceId: null, playlistId: 'L1' } : null),
    contentIdFor: (id) => `example:${id}`,
    listContentIdFor: (l) => `example:list/${l}`,
    playlist: vi.fn(async () => ({ title: 'L', channel: null, thumbnail: null, count: IDS.length, items: IDS.map((id) => ({ sourceId: id, url: null, title: id, durationSec: 30, thumbnail: null })) })),
    fetch: vi.fn((sourceId, { name }) => new Promise((resolve) => {
      fetches.push({ sourceId, name, resolve });
    })),
    stored: vi.fn(async () => null),
    cancel: vi.fn(async (name) => { fetches.find((f) => f.name === name)?.resolve({ kind: 'failed', error: 'cancelled', reason: 'cancelled' }); }),
    streamContentId: () => null,   // nothing to stream: a refused video fails
    finish(id) { fetches.filter((f) => f.sourceId === id).at(-1).resolve({ kind: 'downloaded', title: id, duration: 30, media: { size: 1 } }); },
    fail(id, reason) { fetches.filter((f) => f.sourceId === id).at(-1).resolve({ kind: 'failed', error: reason, reason }); },
    fetchedIds() { return fetches.map((f) => f.sourceId); },
  };
}

function build({ prefetchAhead, maxConcurrentFetches = 2 } = {}) {
  const src = source();
  const notify = vi.fn(async () => {});
  const logger = { info: vi.fn(), warn: vi.fn(), debug: vi.fn() };
  const useCase = new PlaySharedVideo({
    jobs: new ShareJobs(), sources: [src], notify, logger, maxConcurrentFetches,
    ...(prefetchAhead !== undefined ? { prefetchAhead } : {}),
    screens: { load: vi.fn(async () => ({ ok: true })), stop: vi.fn(async () => {}), current: () => null },
    schedule: () => {},
  });
  return { useCase, src, notify, logger };
}

describe('fetch-ahead window', () => {
  it('fetches the playing item and the next 3 by default, in queue order, within the global cap', async () => {
    expect(SHARE_PREFETCH_AHEAD).toBe(3);
    const { useCase, src } = build();
    const out = await useCase.accept({ url: 'https://video.example/list', target: 'tv' });
    await flush();
    expect(src.fetchedIds()).toEqual(['v0', 'v1']);          // the cap: 2 at a time
    src.finish('v0');
    await flush();
    expect(src.fetchedIds()).toEqual(['v0', 'v1', 'v2']);    // as each finishes the next in the window starts
    src.finish('v1');
    await flush();
    expect(src.fetchedIds()).toEqual(['v0', 'v1', 'v2', 'v3']);
    src.finish('v2'); src.finish('v3');
    await flush();
    expect(src.fetchedIds()).toHaveLength(4);                // never past the window
    expect(useCase.playlistStatus(out.playlistId).items.map((i) => Boolean(i.jobId))).toEqual([true, true, true, true, false, false, false, false]);
  });

  it('reaching an item moves the window; items behind it, or past it after a jump, are given up', async () => {
    const { useCase, src } = build({ prefetchAhead: 2, maxConcurrentFetches: 10 });
    const out = await useCase.accept({ url: 'https://video.example/list', target: 'tv' });
    await flush();
    expect(src.fetchedIds()).toEqual(['v0', 'v1', 'v2']);
    useCase.playlistItem(out.playlistId, 5);                 // a jump to item 5
    await flush();
    expect(src.fetchedIds()).toEqual(['v0', 'v1', 'v2', 'v5', 'v6', 'v7']);
    expect(src.cancel).toHaveBeenCalledTimes(3);             // v0, v1, v2 fell behind
    useCase.playlistItem(out.playlistId, 1);                 // back to 1: 5, 6, 7 are more than 2 ahead
    await flush();
    const status = useCase.playlistStatus(out.playlistId).items.map((i) => i.state);
    expect(status.slice(5)).toEqual(['failed', 'failed', 'failed']);   // superseded, given up
  });

  it('a job of the playing item is fetched before items that are only ahead', async () => {
    const { useCase, src } = build({ prefetchAhead: 3, maxConcurrentFetches: 1 });
    const out = await useCase.accept({ url: 'https://video.example/list', target: 'tv' });
    await flush();
    expect(src.fetchedIds()).toEqual(['v0']);
    useCase.playlistItem(out.playlistId, 2);                 // the screen jumped to 2 while 0 still fetched
    await flush();
    // v0 was given up (behind); v2 (playing) goes before v3, v4, v5 (ahead)
    expect(src.fetchedIds()).toEqual(['v0', 'v2']);
  });
});

describe('an item the service refuses', () => {
  it('is remembered when the prefetch finds it: reaching it makes no new job and fetches nothing', async () => {
    const { useCase, src, logger } = build({ prefetchAhead: 3, maxConcurrentFetches: 10 });
    const out = await useCase.accept({ url: 'https://video.example/list', target: 'tv' });
    await flush();
    src.fail('v2', 'unavailable');
    await flush();
    const before = src.fetchedIds().length;
    const reached = useCase.playlistItem(out.playlistId, 2);
    await flush();
    expect(reached).toMatchObject({ index: 2, jobId: null, unavailable: true });
    expect(src.fetchedIds().filter((id) => id === 'v2')).toHaveLength(1);
    expect(src.fetchedIds().slice(before)).toEqual(['v4', 'v5']);   // only the window's new tail
    expect(logger.info).toHaveBeenCalledWith('share.playlist.item-skipped', { playlist: out.playlistId, index: 2, reason: 'unavailable' });
    // The phone reads it greyed out; the screen learns every known one at once.
    const item = useCase.playlistStatus(out.playlistId).items[2];
    expect(item).toMatchObject({ state: 'failed', failure: 'unavailable' });
    expect(useCase.playlistItem(out.playlistId, 1).unavailable).toBeUndefined();
    expect(useCase.playlistItem(out.playlistId, 1).unavailableIds).toEqual(['example:v2']);
  });

  it('is remembered per video across shares (a bounded time): a new share of the list does not fetch it', async () => {
    const { useCase, src } = build({ prefetchAhead: 3, maxConcurrentFetches: 10 });
    await useCase.accept({ url: 'https://video.example/list', target: 'tv' });
    await flush();
    src.fail('v1', 'unavailable');
    await flush();
    await useCase.accept({ url: 'https://video.example/list', target: 'tv' });   // newest wins: a fresh record
    await flush();
    expect(src.fetchedIds().filter((id) => id === 'v1')).toHaveLength(1);
  });

  it('consecutive refused items are each answered unavailable', async () => {
    const { useCase, src } = build({ prefetchAhead: 3, maxConcurrentFetches: 10 });
    const out = await useCase.accept({ url: 'https://video.example/list', target: 'tv' });
    await flush();
    src.fail('v1', 'unavailable'); src.fail('v2', 'unavailable');
    await flush();
    expect(useCase.playlistItem(out.playlistId, 1)).toMatchObject({ unavailable: true });
    expect(useCase.playlistItem(out.playlistId, 2)).toMatchObject({ unavailable: true });
    expect(useCase.playlistItem(out.playlistId, 3).unavailable).toBeUndefined();
  });

  it('does not tell the sharer a prefetched item was refused (the screen skips it)', async () => {
    const { useCase, src, notify } = build({ prefetchAhead: 3, maxConcurrentFetches: 10 });
    await useCase.accept({ url: 'https://video.example/list', target: 'tv', username: 'u' });
    await flush();
    src.fail('v3', 'unavailable');
    await flush();
    expect(notify).not.toHaveBeenCalled();
  });

  it('a transient failure is fetched again ONCE when the item is reached, then left failed', async () => {
    const { useCase, src } = build({ prefetchAhead: 3, maxConcurrentFetches: 10 });
    const out = await useCase.accept({ url: 'https://video.example/list', target: 'tv' });
    await flush();
    src.fail('v2', 'error');
    await flush();
    const first = useCase.playlistItem(out.playlistId, 2);
    await flush();
    expect(first.unavailable).toBeUndefined();
    expect(src.fetchedIds().filter((id) => id === 'v2')).toHaveLength(2);   // the one retry
    src.fail('v2', 'stalled');
    await flush();
    useCase.playlistItem(out.playlistId, 2);
    await flush();
    expect(src.fetchedIds().filter((id) => id === 'v2')).toHaveLength(2);   // no second retry
  });
});
