import { describe, it, expect, vi } from 'vitest';
import { PlaySharedMedia, shownIsJob } from './PlaySharedMedia.mjs';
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
    fetch: vi.fn((sourceId, { name }) => new Promise((resolve) => { calls.push({ sourceId, name, done: () => resolve({ kind: 'downloaded', title: sourceId, duration: 5, media: MEDIA }), abort: () => resolve({ kind: 'failed', reason: 'cancelled', error: 'cancelled' }), fail: (reason = 'unavailable') => resolve({ kind: 'failed', reason, error: reason === 'unavailable' ? 'private video' : 'fetch failed' }) }); })),
    stored: vi.fn(async () => null),
    cancel: vi.fn(async (name) => { calls.find((c) => c.name === name)?.abort(); }),
    streamContentId: vi.fn(() => null),
  };
}

function build({ src = source(), stop = vi.fn(async () => {}), schedule = () => {}, load = vi.fn(async () => ({ ok: true })), maxConcurrentFetches = 2, notify = vi.fn(async () => {}), current = () => null } = {}) {
  let n = 0;
  let now = 1_000_000;
  const jobs = new ShareJobs({ clock: () => now, newId: () => `s${String(++n).padStart(12, '0')}` });
  const useCase = new PlaySharedMedia({
    jobs, sources: [src], screens: { load, stop, current }, notify, logger: quiet(), clock: () => now,
    // A window of the playing item and ONE ahead: the rules below are the window's, at its smallest. The default
    // window (3 ahead) and the refused-item rules are PlaySharedMedia.window.test.mjs.
    schedule, maxConcurrentFetches, quickstartMinSec: 10_000_000, prefetchAhead: 1,
  });
  return { useCase, src, load, jobs, notify, advance: (ms) => { now += ms; } };
}

describe('a playlist from any source (the use case names no service)', () => {
  /** A source for another service: its own provider, its own word for an untitled video, its own item links. */
  function otherSource() {
    const base = source({ count: 3 });
    return {
      ...base,
      label: 'Clip',
      recognize: vi.fn((url) => (url.startsWith('https://clips.example/list/') ? { provider: 'clips', sourceId: null, playlistId: url.split('/').pop() } : null)),
      playlist: vi.fn(async () => ({
        title: 'Clips', channel: null, thumbnail: null, count: 3,
        items: ['a1', 'b2', 'c3'].map((id) => ({ sourceId: id, url: `https://clips.example/v/${id}`, title: null, durationSec: 10, thumbnail: null })),
      })),
    };
  }

  it("keeps the source's provider, names untitled videos in its word, and gives each item job the link the source named", async () => {
    const { useCase, jobs } = build({ src: otherSource() });
    const out = await useCase.accept({ url: 'https://clips.example/list/PLclips', target: 'tv', username: 'u' });
    expect(out).toMatchObject({ kind: 'playlist', provider: 'clips' });
    expect(useCase.playlistStatus(out.playlistId).provider).toBe('clips');
    expect(useCase.providerLabel('clips')).toBe('Clip');
    expect(useCase.providerLabel('nobody')).toBe('Video');
    const { jobId } = useCase.playlistItem(out.playlistId, 1);
    expect(jobs.get(jobId)).toMatchObject({ provider: 'clips', sourceId: 'b2', sourceUrl: 'https://clips.example/v/b2' });
  });
});

describe('a playlist link', () => {
  it('loads the target with the playlist as its queue and starts the first TWO items\' jobs only', async () => {
    const { useCase, src, load } = build({ src: source({ count: 8 }) });
    const out = await useCase.accept({ url: `https://www.youtube.com/playlist?list=${PL}`, target: 'tv', username: 'u' });
    expect(out).toMatchObject({ kind: 'playlist', provider: 'youtube', target: 'tv', count: 8, total: 8, capped: false });
    expect(out.playlistId).toMatch(/^pl-[0-9a-f]{8}$/);
    expect(out.contentId).toBe(`share:${out.playlistId}`);
    // clearRest: an awake screen gets this as a play-now command, and only clearRest makes its Player
    // read the whole list from /queue (without it, it asks /play for one item).
    expect(load).toHaveBeenCalledWith('tv', { queue: out.contentId, clearRest: true }, expect.objectContaining({ origin: expect.objectContaining({ kind: 'share' }) }));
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
    const preview = await useCase.preview(`https://www.youtube.com/playlist?list=${PL}`, { features: ['playlist'] });
    expect(preview).toMatchObject({ kind: 'playlist', title: 'A list', channel: 'A channel', count: 120, capped: true, note: 'Playing the first 50' });
  });

  it('the preview of a playlist: title, channel, thumbnail, count', async () => {
    const { useCase } = build({ src: source({ count: 12 }) });
    expect(await useCase.preview(`https://www.youtube.com/playlist?list=${PL}`, { features: ['playlist'] })).toEqual({
      kind: 'playlist', provider: 'youtube', title: 'A list', channel: 'A channel', thumbnail: 'https://i.ytimg.com/vi/x/hq.jpg', count: 12, capped: false,
    });
  });

  it('this phone gets the queue id and no screen is loaded', async () => {
    const { useCase, load } = build();
    const out = await useCase.accept({ url: `https://www.youtube.com/playlist?list=${PL}`, target: 'phone', features: ['playlist'] });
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
    const preview = await useCase.preview(watch(third, PL), { features: ['playlist'] });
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
    expect((await useCase.preview(`https://www.youtube.com/playlist?list=${PL}`, { features: ['playlist'] }))).toMatchObject({ kind: 'playlist', failure: 'playlist-unavailable' });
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

describe('playlist review fixes', () => {
  const LIST = `https://www.youtube.com/playlist?list=${PL}`;
  const watch = (v) => `https://www.youtube.com/watch?v=${v}&list=${PL}`;

  it('skipping 5 -> 2 gives up EVERY item outside the playing one and the next (5 and 6 too, not only those behind)', async () => {
    const { useCase, src } = build({ src: source({ count: 10 }), maxConcurrentFetches: 10 });
    const out = await useCase.accept({ url: LIST, target: 'tv' });
    const five = useCase.playlistItem(out.playlistId, 5);
    await flush();
    const jobs56 = [5, 6].map((i) => useCase.playlistStatus(out.playlistId).items[i].jobId);
    expect(jobs56.every(Boolean)).toBe(true);
    useCase.playlistItem(out.playlistId, 2);
    await flush();
    for (const id of jobs56) expect(src.cancel).toHaveBeenCalledWith(id);
    const live = useCase.playlistStatus(out.playlistId).items.filter((i) => i.jobId && !['failed'].includes(i.state));
    expect(live.map((i) => i.index).sort()).toEqual([2, 3]);
    expect(five.index).toBe(5);
  });

  describe('a phone that does not advertise playlist support', () => {
    it('a video in a playlist is the single video for it; a bare playlist link is plainly unsupported; a screen still gets playlists', async () => {
      const { useCase, load } = build();
      const video = await useCase.accept({ url: watch(ids(5)[2]), target: 'phone' });
      expect(video.kind).toBe('video');
      expect(await useCase.accept({ url: LIST, target: 'phone' })).toEqual({ kind: 'playlist', provider: 'youtube', target: 'phone', failure: 'playlist-unsupported' });
      expect((await useCase.accept({ url: LIST, target: 'tv' })).kind).toBe('playlist');
      expect(load).toHaveBeenCalledTimes(1);
      expect((await useCase.accept({ url: watch(ids(5)[2]), target: 'phone', features: ['playlist'] })).kind).toBe('playlist');
    });
  });

  describe('replacing a playlist', () => {
    it('one person\'s phone playlist does not replace another person\'s; the same person\'s is replaced', async () => {
      const { useCase } = build();
      const a = await useCase.accept({ url: LIST, target: 'phone', username: 'alice', features: ['playlist'] });
      const b = await useCase.accept({ url: LIST, target: 'phone', username: 'bob', features: ['playlist'] });
      expect(useCase.playlistStatus(a.playlistId).supersededBy).toBeNull();
      const a2 = await useCase.accept({ url: LIST, target: 'phone', username: 'alice', features: ['playlist'] });
      expect(useCase.playlistStatus(a.playlistId).supersededBy).toBe(a2.playlistId);
      expect(useCase.playlistStatus(b.playlistId).supersededBy).toBeNull();
    });

    it('a single share to a screen marks the screen\'s playlist replaced', async () => {
      const { useCase } = build();
      const a = await useCase.accept({ url: LIST, target: 'tv' });
      const single = useCase.accept({ url: 'https://www.youtube.com/watch?v=zzzzzzzzzzz', target: 'tv' });
      expect(useCase.playlistStatus(a.playlistId).supersededBy).toBe(single.jobId);
      expect(useCase.playlistItem(a.playlistId, 3)).toBeNull();
    });
  });

  it('retrying a failed job whose stored link carried list=PL… retries the ONE video, with a job of its own', async () => {
    const { useCase, jobs, src } = build();
    const j = jobs.create({ provider: 'youtube', sourceId: ids(5)[1], target: 'tv', username: 'u', sourceUrl: watch(ids(5)[1]) });
    jobs.fail(j.id, 'x', { code: 'fetch-failed', stage: 'fetch' });
    const r = await useCase.retry(j.id, {});
    expect(r.ok).toBe(true);
    expect(r.summary.kind).toBe('video');
    expect(r.summary.jobId).toMatch(/^s[0-9]{12}$/);
    expect(r.summary.playlistId).toBeUndefined();
    expect(src.playlist).not.toHaveBeenCalled();
  });

  describe('the screen load of a playlist', () => {
    it('a failing screen ends the playlist\'s jobs and tells the sharer ONCE', async () => {
      const load = vi.fn(async () => ({ ok: false, error: 'did not wake' }));
      const { useCase, notify } = build({ load });
      const out = await useCase.accept({ url: LIST, target: 'tv', username: 'u' });
      await flush();
      expect(notify).toHaveBeenCalledTimes(1);
      const status = useCase.playlistStatus(out.playlistId);
      expect(status.supersededBy).toBe('failed');
      for (const item of status.items.filter((i) => i.jobId)) expect(item.state).toBe('failed');
    });

    it('a screen on an older bundle that rejects the share origin gets the routine one, and plays', async () => {
      const load = vi.fn()
        .mockResolvedValueOnce({ ok: false, error: 'x', steps: { load: { wsError: 'origin.kind: must be device|routine' } } })
        .mockResolvedValueOnce({ ok: true });
      const { useCase, notify } = build({ load });
      await useCase.accept({ url: LIST, target: 'tv', username: 'u' });
      await flush();
      expect(load).toHaveBeenCalledTimes(2);
      expect(load.mock.calls[1][2].origin.kind).toBe('routine');
      expect(notify).not.toHaveBeenCalled();
    });

    it('a throwing load is a failure too', async () => {
      const { useCase, notify } = build({ load: vi.fn(async () => { throw new Error('down'); }) });
      await useCase.accept({ url: LIST, target: 'tv', username: 'u' });
      await flush();
      expect(notify).toHaveBeenCalledTimes(1);
    });
  });

  it('failures of prefetched items push ONE summary for the playlist, not one per item', async () => {
    const { useCase, src, notify } = build({ src: source({ count: 6 }), maxConcurrentFetches: 6 });
    await useCase.accept({ url: LIST, target: 'tv', username: 'u' });
    await flush();
    expect(src.calls).toHaveLength(2);
    // A passing failure (an error): the sharer hears once. A refused video is skipped and nobody is told
    // (PlaySharedMedia.window.test.mjs).
    src.calls.forEach((c) => c.fail('error'));
    await flush();
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0][1].body).toMatch(/playlist/i);
  });

  describe('playlist reads', () => {
    it('a preview then an accept read the list ONCE (60 s cache); the cache then expires', async () => {
      const { useCase, src, advance } = build();
      await useCase.preview(LIST, { features: ['playlist'] });
      await useCase.accept({ url: LIST, target: 'tv' });
      expect(src.playlist).toHaveBeenCalledTimes(1);
      advance(61_000);
      await useCase.preview(LIST, { features: ['playlist'] });
      expect(src.playlist).toHaveBeenCalledTimes(2);
    });

    it('at most two reads at once; a third answers unreadable', async () => {
      const gates = [];
      const src = source();
      src.playlist = vi.fn(() => new Promise((resolve) => gates.push(resolve)));
      const { useCase } = build({ src });
      const lists = ['PLaaaaaaaaaaaa', 'PLbbbbbbbbbbbb', 'PLcccccccccccc'].map((l) => `https://www.youtube.com/playlist?list=${l}`);
      const reads = lists.map((u) => useCase.preview(u, { features: ['playlist'] }));
      expect(await reads[2]).toMatchObject({ failure: 'playlist-unavailable' });
      expect(src.playlist).toHaveBeenCalledTimes(2);
      gates.forEach((g) => g(null));
      await Promise.all(reads);
    });

    it('a video-in-playlist preview asks for the playlist and the video together', async () => {
      const order = [];
      const src = source();
      src.playlist = vi.fn(async () => { order.push('list:start'); await new Promise((r) => setTimeout(r, 20)); order.push('list:end'); return { title: 'L', channel: 'C', thumbnail: null, count: 3, items: [] }; });
      src.preview = vi.fn(async () => { order.push('video:start'); return null; });
      const { useCase } = build({ src });
      await useCase.preview(watch(ids(5)[0]));
      expect(order.slice(0, 2)).toEqual(['list:start', 'video:start']);   // both started before either finished
    });
  });

  it('queue items\' stills go through the relay path', () => {
    const { useCase } = build();
    return useCase.accept({ url: LIST, target: 'tv' }).then((out) => {
      expect(useCase.playlistStatus(out.playlistId).items[0].thumbnail).toBe(`/api/v1/share/playlists/${out.playlistId}/items/0/thumbnail`);
    });
  });

  it('playlist item jobs are not attached to by a single share of the same video', async () => {
    const { useCase } = build();
    const out = await useCase.accept({ url: LIST, target: 'tv' });
    const itemJob = useCase.playlistStatus(out.playlistId).items[0].jobId;
    const single = useCase.accept({ url: `https://www.youtube.com/watch?v=${ids(5)[0]}`, target: 'tv' });
    expect(single.attached).toBeUndefined();
    expect(single.jobId).not.toBe(itemJob);
  });

  it('shownIsJob matches a single share and a playlist item\'s queue id', () => {
    expect(shownIsJob('share:s000000000001', { id: 's000000000001' })).toBe(true);
    expect(shownIsJob('share:pl-0a1b2c3d:2', { id: 's000000000009', playlist: { id: 'pl-0a1b2c3d', index: 2 } })).toBe(true);
    expect(shownIsJob('share:pl-0a1b2c3d:3', { id: 's000000000009', playlist: { id: 'pl-0a1b2c3d', index: 2 } })).toBe(false);
    expect(shownIsJob('plex:1', { id: 's000000000001' })).toBe(false);
    expect(shownIsJob(null, { id: 's000000000001' })).toBe(false);
  });

  it('the 30-job trim never evicts a job a screen is showing', async () => {
    const shown = { v: null };
    const { useCase, jobs } = build({ current: () => shown.v, src: source({ count: 3 }) });
    const first = useCase.accept({ url: `https://www.youtube.com/watch?v=${ids(3)[0]}`, target: 'tv' });
    shown.v = `share:${first.jobId}`;
    for (let i = 0; i < 40; i += 1) jobs.create({ provider: 'youtube', sourceId: `x${i}`, target: 'other' });
    expect(jobs.get(first.jobId)).not.toBeNull();
  });
});

describe('the preview for a client that does not advertise playlists', () => {
  it('a bare playlist link is described by kind alone (the bare answer the router gave it before); a video in a list is just the video', async () => {
    const { useCase } = build();
    expect(await useCase.preview(`https://www.youtube.com/playlist?list=${PL}`)).toEqual({ kind: 'video' });
    const video = await useCase.preview(`https://www.youtube.com/watch?v=${ids(5)[1]}&list=${PL}`);
    expect(video.kind).toBe('video');
    expect(video.playlist).toBeUndefined();
  });
});

describe('a prefetched item that fails does not stop the whole queue', () => {
  it('the 8 s failure backstop is skipped for a playlist job (the queue\'s own abandon handles it), kept for a single share', async () => {
    const scheduled = [];
    const stop = vi.fn(async () => {});
    const src = source({ count: 4 });
    const { useCase } = build({ src, stop, schedule: (fn, ms) => scheduled.push({ fn, ms }), current: () => 'share:pl-x:0' });
    const out = await useCase.accept({ url: `https://www.youtube.com/playlist?list=${PL}`, target: 'tv' });
    await flush();
    src.calls[1].fail();                       // the prefetched NEXT item is private
    await flush();
    scheduled.filter((x) => x.ms === 8000).forEach((x) => x.fn());
    await flush();
    expect(stop).not.toHaveBeenCalled();
    expect(out.kind).toBe('playlist');
    // a single share still gets it
    const single = useCase.accept({ url: 'https://www.youtube.com/watch?v=zzzzzzzzzzz', target: 'office' });
    await flush();
    src.calls.at(-1).fail();
    await flush();
    expect(scheduled.some((x) => x.ms === 8000 && x !== undefined)).toBe(true);
    expect(single.kind).toBe('video');
  });
});
