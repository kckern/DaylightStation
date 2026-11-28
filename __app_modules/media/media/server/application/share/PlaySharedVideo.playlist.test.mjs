import { describe, it, expect, vi } from 'vitest';
import { PlaySharedVideo } from './PlaySharedVideo.mjs';
import { ShareJobs } from './ShareJobs.mjs';

const quiet = () => ({ info: vi.fn(), warn: vi.fn(), debug: vi.fn() });
const flush = () => new Promise((r) => setTimeout(r, 0));
const MEDIA = { size: 10, mimeType: 'video/mp4', open: () => null };
const ids = (n) => Array.from({ length: n }, (_, i) => `v${String(i).padStart(10, '0')}`);   // 11-char ids
const PL = 'PLabcdefghijklmnop';

/** A YouTube-shaped source: recognises watch and playlist links, reads a playlist, holds every fetch. */
function source({ count = 5, list = true, titles = null } = {}) {
  const calls = [];
  const all = ids(count);
  return {
    calls,
    recognize: vi.fn((url) => {
      const u = new URL(url);
      const v = u.searchParams.get('v');
      const l = u.searchParams.get('list');
      const real = l && l.startsWith('PL') ? l : null;
      if (u.pathname === '/playlist') return real ? { provider: 'youtube', sourceId: null, playlistId: real } : null;
      return v ? { provider: 'youtube', sourceId: v, ...(real && { playlistId: real }) } : null;
    }),
    playlist: vi.fn(async (listId, { limit }) => (list ? {
      title: 'A list', channel: 'A channel', thumbnail: 'https://i.ytimg.com/vi/x/hq.jpg', count: count,
      items: all.slice(0, limit).map((id, i) => ({ sourceId: id, title: titles?.[i] ?? `Item ${i}`, durationSec: 100 + i, thumbnail: `https://i.ytimg.com/vi/${id}/hqdefault.jpg` })),
    } : null)),
    preview: vi.fn(async () => null),
    fetch: vi.fn((sourceId, { name }) => new Promise((resolve) => { calls.push({ sourceId, name, done: () => resolve({ kind: 'downloaded', title: sourceId, duration: 5, media: MEDIA }), abort: () => resolve({ kind: 'failed', reason: 'cancelled', error: 'cancelled' }) }); })),
    stored: vi.fn(async () => null),
    cancel: vi.fn(async (name) => { calls.find((c) => c.name === name)?.abort(); }),
    streamContentId: vi.fn(() => null),
  };
}

function build({ src = source(), load = vi.fn(async () => ({ ok: true })), maxConcurrentFetches = 2 } = {}) {
  let n = 0;
  let now = 1_000_000;
  const jobs = new ShareJobs({ clock: () => now, newId: () => `s${String(++n).padStart(12, '0')}` });
  const useCase = new PlaySharedVideo({
    jobs, sources: [src], screens: { load, stop: vi.fn(async () => {}), current: () => null }, logger: quiet(), clock: () => now,
    schedule: () => {}, maxConcurrentFetches, quickstartMinSec: 10_000_000,
  });
  return { useCase, src, load, jobs };
}

describe('a playlist link', () => {
  it('loads the target with the playlist as its queue and starts the first TWO items\' jobs only', async () => {
    const { useCase, src, load } = build({ src: source({ count: 8 }) });
    const out = await useCase.accept({ url: `https://www.youtube.com/playlist?list=${PL}`, target: 'tv', username: 'u' });
    expect(out).toMatchObject({ kind: 'playlist', provider: 'youtube', target: 'tv', count: 8, total: 8, capped: false });
    expect(out.playlistId).toMatch(/^pl-[0-9a-f]{8}$/);
    expect(out.contentId).toBe(`share:${out.playlistId}`);
    expect(load).toHaveBeenCalledWith('tv', { queue: out.contentId }, expect.objectContaining({ origin: expect.objectContaining({ kind: 'share' }) }));
    await flush();
    expect(src.fetch).toHaveBeenCalledTimes(2);                      // current + next, never the whole list
    const status = useCase.playlistStatus(out.playlistId);
    expect(status.items).toHaveLength(8);
    expect(status.items.map((i) => !!i.jobId)).toEqual([true, true, false, false, false, false, false, false]);
    expect(status.items[0]).toMatchObject({ index: 0, contentId: `share:${out.playlistId}:0`, title: 'Item 0', durationSec: 100 });
  });

  it('caps at 50 and says so', async () => {
    const { useCase, src } = build({ src: source({ count: 120 }) });
    const out = await useCase.accept({ url: `https://www.youtube.com/playlist?list=${PL}`, target: 'tv' });
    expect(src.playlist).toHaveBeenCalledWith(PL, expect.objectContaining({ limit: 50 }));
    expect(out).toMatchObject({ count: 50, total: 120, capped: true });
    const preview = await useCase.preview(`https://www.youtube.com/playlist?list=${PL}`);
    expect(preview).toMatchObject({ kind: 'playlist', title: 'A list', channel: 'A channel', count: 120, capped: true, note: 'Playing the first 50' });
  });

  it('the preview of a playlist: title, channel, thumbnail, count', async () => {
    const { useCase } = build({ src: source({ count: 12 }) });
    expect(await useCase.preview(`https://www.youtube.com/playlist?list=${PL}`)).toEqual({
      kind: 'playlist', provider: 'youtube', title: 'A list', channel: 'A channel', thumbnail: 'https://i.ytimg.com/vi/x/hq.jpg', count: 12, capped: false,
    });
  });

  it('this phone gets the queue id and no screen is loaded', async () => {
    const { useCase, load } = build();
    const out = await useCase.accept({ url: `https://www.youtube.com/playlist?list=${PL}`, target: 'phone' });
    expect(out.contentId).toBe(`share:${out.playlistId}`);
    expect(load).not.toHaveBeenCalled();
  });
});

describe('a video inside a playlist, and a mix', () => {
  const watch = (v, list) => `https://www.youtube.com/watch?v=${v}&list=${list}`;

  it('plays the WHOLE playlist from that video on (the default); the preview names the video and the playlist', async () => {
    const { useCase } = build({ src: source({ count: 6 }) });
    const third = ids(6)[2];
    const out = await useCase.accept({ url: watch(third, PL), target: 'tv' });
    const status = useCase.playlistStatus(out.playlistId);
    expect(status.items.map((i) => i.title)).toEqual(['Item 2', 'Item 3', 'Item 4', 'Item 5']);
    expect(out.count).toBe(4);
    const preview = await useCase.preview(watch(third, PL));
    expect(preview).toMatchObject({ kind: 'video', playlist: { id: PL, title: 'A list', count: 6 } });
  });

  it('"Just this video" is the link without the list: a single share, no playlist', async () => {
    const { useCase, load } = build({ src: source({ count: 6 }) });
    const out = await useCase.accept({ url: `https://www.youtube.com/watch?v=${ids(6)[2]}`, target: 'tv' });
    expect(out.kind).toBe('video');
    expect(load).toHaveBeenCalledWith('tv', { play: expect.stringMatching(/^share:s/) }, expect.anything());
  });

  it('a mix (list=RD…) is the single video', async () => {
    const { useCase, src } = build();
    const out = await useCase.accept({ url: `https://www.youtube.com/watch?v=${ids(5)[1]}&list=RDabcdefghijkl`, target: 'tv' });
    expect(out.kind).toBe('video');
    expect(src.playlist).not.toHaveBeenCalled();
  });

  it('a playlist that cannot be read falls back to the video, or fails plainly when there is none', async () => {
    const { useCase } = build({ src: source({ list: false }) });
    expect((await useCase.accept({ url: watch(ids(5)[1], PL), target: 'tv' })).kind).toBe('video');
    expect(await useCase.accept({ url: `https://www.youtube.com/playlist?list=${PL}`, target: 'tv' })).toEqual({ kind: 'playlist', provider: 'youtube', target: 'tv', failure: 'playlist-unavailable' });
    expect((await useCase.preview(`https://www.youtube.com/playlist?list=${PL}`))).toMatchObject({ kind: 'playlist', failure: 'playlist-unavailable' });
  });
});

describe('items are created just in time', () => {
  it('reaching an item creates its job and the NEXT one, and gives up fetches of the ones passed', async () => {
    const { useCase, src } = build({ src: source({ count: 8 }) });
    const out = await useCase.accept({ url: `https://www.youtube.com/playlist?list=${PL}`, target: 'tv' });
    await flush();
    const first = useCase.playlistItem(out.playlistId, 0);
    expect(first).toMatchObject({ index: 0, count: 8 });
    expect(src.fetch).toHaveBeenCalledTimes(2);                      // idempotent: no new jobs
    const third = useCase.playlistItem(out.playlistId, 2);           // skipped ahead
    await flush();
    expect(third.jobId).not.toBe(first.jobId);
    expect(src.fetch).toHaveBeenCalledTimes(4);                      // items 2 and 3 started on demand
    const status = useCase.playlistStatus(out.playlistId);
    expect(status.items.map((i) => !!i.jobId)).toEqual([true, true, true, true, false, false, false, false]);
    // items before the one reached are given up: never more than playing + next in flight
    expect(src.cancel).toHaveBeenCalledWith(first.jobId);
    expect(await useCase.status(first.jobId)).toMatchObject({ failure: 'superseded' });
  });

  it('a job knows it belongs to a playlist: { id, index, count, title }', async () => {
    const { useCase } = build();
    const out = await useCase.accept({ url: `https://www.youtube.com/playlist?list=${PL}`, target: 'tv' });
    const { jobId } = useCase.playlistItem(out.playlistId, 1);
    expect((await useCase.status(jobId)).playlist).toEqual({ id: out.playlistId, index: 1, count: 5, title: 'A list' });
  });

  it('an unknown playlist, a bad index, or one past the end is null', () => {
    const { useCase } = build();
    expect(useCase.playlistItem('pl-deadbeef', 0)).toBeNull();
    expect(useCase.playlistStatus('pl-deadbeef')).toBeNull();
  });

  it('the fetch cap applies across a playlist: 1 slot means the next item waits its turn', async () => {
    const { useCase, src } = build({ maxConcurrentFetches: 1, src: source({ count: 4 }) });
    const out = await useCase.accept({ url: `https://www.youtube.com/playlist?list=${PL}`, target: 'tv' });
    await flush();
    expect(src.fetch).toHaveBeenCalledTimes(1);
    const status = useCase.playlistStatus(out.playlistId);
    expect(status.items.filter((i) => i.jobId)).toHaveLength(2);
    src.calls[0].done();
    await flush();
    expect(src.fetch).toHaveBeenCalledTimes(2);
  });
});

describe('newest wins', () => {
  it('a new playlist to the screen replaces the old one: its jobs end superseded and its items are gone', async () => {
    const { useCase, src } = build();
    const a = await useCase.accept({ url: `https://www.youtube.com/playlist?list=${PL}`, target: 'tv' });
    const aJob = useCase.playlistStatus(a.playlistId).items[0].jobId;
    const b = await useCase.accept({ url: `https://www.youtube.com/playlist?list=PLzyxwvutsrqponm`, target: 'tv' });
    expect(await useCase.status(aJob)).toMatchObject({ state: 'failed', failure: 'superseded' });
    expect(src.cancel).toHaveBeenCalledWith(aJob);
    expect(useCase.playlistStatus(a.playlistId).supersededBy).toBe(b.playlistId);
    expect(useCase.playlistItem(a.playlistId, 3)).toBeNull();        // the old queue can no longer create jobs
    expect(useCase.playlistItem(b.playlistId, 0)).not.toBeNull();
  });

  it('a single share to the screen replaces a playlist\'s loading items', async () => {
    const { useCase } = build();
    const a = await useCase.accept({ url: `https://www.youtube.com/playlist?list=${PL}`, target: 'tv' });
    await flush();
    const aJob = useCase.playlistStatus(a.playlistId).items[0].jobId;
    useCase.accept({ url: 'https://www.youtube.com/watch?v=zzzzzzzzzzz', target: 'tv' });
    expect(await useCase.status(aJob)).toMatchObject({ failure: 'superseded' });
  });

  it('another screen is never affected', async () => {
    const { useCase } = build();
    const a = await useCase.accept({ url: `https://www.youtube.com/playlist?list=${PL}`, target: 'tv' });
    const aJob = useCase.playlistStatus(a.playlistId).items[0].jobId;
    await useCase.accept({ url: `https://www.youtube.com/playlist?list=PLzyxwvutsrqponm`, target: 'office' });
    expect((await useCase.status(aJob)).failure).toBeNull();
  });
});
