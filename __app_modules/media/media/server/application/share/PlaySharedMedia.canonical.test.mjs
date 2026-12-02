/**
 * Shares play the video's own content id; the share is metadata (ops:docs/superpowers/specs/2026-11-28-share-canonical-content-ids.md).
 * The source here is a made-up provider (`example`), so nothing below depends on any one service: the use case
 * gets the ids from the source (`contentIdFor` / `listContentIdFor`) and never formats one itself.
 */
import { describe, it, expect, vi } from 'vitest';
import { PlaySharedMedia, shownIsJob } from './PlaySharedMedia.mjs';
import { ShareJobs } from './ShareJobs.mjs';

const quiet = () => ({ info: vi.fn(), warn: vi.fn(), debug: vi.fn() });
const flush = () => new Promise((r) => setTimeout(r, 0));
const media = (name) => ({ size: 10, mimeType: 'video/mp4', name, open: () => null });

/** An index like the on-disk one, in memory: what a restart keeps is this object. */
function memoryIndex() {
  const entries = new Map();
  return {
    entries,
    record: vi.fn(({ provider, sourceId, name, height = null, title = null, duration = null }) => { entries.set(`${provider}:${sourceId}`, { name, height, title, duration }); }),
    lookup: vi.fn((provider, sourceId) => entries.get(`${provider}:${sourceId}`) ?? null),
    forget: vi.fn((name) => { for (const [k, v] of entries) if (v.name === name) entries.delete(k); }),
  };
}

/** A non-YouTube source: links `https://video.example/watch?v=<id>[&list=<list>]`. Fetches finish when released. */
function exampleSource({ held = new Map() } = {}) {
  const fetches = [];
  return {
    fetches,
    held,
    label: 'Example video',
    recognize: vi.fn((url) => {
      if (!String(url).startsWith('https://video.example/')) return null;
      const u = new URL(url);
      const sourceId = u.searchParams.get('v');
      const playlistId = u.searchParams.get('list');
      return { provider: 'example', sourceId, ...(playlistId ? { playlistId } : {}) };
    }),
    contentIdFor: vi.fn((id) => (id ? `example:${id}` : null)),
    listContentIdFor: vi.fn((list, { from = null } = {}) => `example:list/${list}${from ? `/${from}` : ''}`),
    fetch: vi.fn((sourceId, { name, onProgress }) => new Promise((resolve) => {
      fetches.push({
        sourceId, name,
        finish: () => { const m = media(name); held.set(name, m); resolve({ kind: 'downloaded', title: `Title ${sourceId}`, duration: 60, height: 720, media: m }); },
        fail: () => resolve({ kind: 'failed', error: 'nope', reason: 'error' }),
        cancelled: () => resolve({ kind: 'failed', error: 'cancelled', reason: 'cancelled' }),
      });
      onProgress?.(0.1);
    })),
    // What the fetchers still hold on disk under a name (survives a restart of the use case).
    stored: vi.fn(async (name) => (held.has(name) ? { provider: 'example', title: 'Held', duration: 60, media: held.get(name) } : null)),
    cancel: vi.fn(async (name) => { held.delete(name); fetches.find((f) => f.name === name)?.cancelled(); }),
    streamContentId: vi.fn((id) => `example:${id}`),
    playlist: vi.fn(async () => ({
      title: 'A list', channel: null, thumbnail: null, count: 3,
      items: ['v1', 'v2', 'v3'].map((id) => ({ sourceId: id, url: `https://video.example/watch?v=${id}`, title: id, durationSec: 30, thumbnail: null })),
    })),
  };
}

function build({ source = exampleSource(), fileIndex = memoryIndex(), shown = {} } = {}) {
  let n = 0;
  const jobs = new ShareJobs({ newId: () => `s${String(++n).padStart(12, '0')}` });
  const load = vi.fn(async () => ({ ok: true }));
  const stop = vi.fn(async () => {});
  const useCase = new PlaySharedMedia({
    jobs, sources: [source], fileIndex,
    screens: { load, stop, current: (device) => shown[device] ?? null },
    presentation: (provider) => ({ provider, logo: `/logo/${provider}`, accent: null }),
    logger: quiet(), schedule: () => {},
  });
  return { useCase, jobs, source, fileIndex, load, stop, shown };
}

describe('a share plays the video\'s own content id', () => {
  it('loads the screen with the canonical id and the share as metadata', async () => {
    const { useCase, load } = build();
    const out = useCase.accept({ url: 'https://video.example/watch?v=abc', target: 'office', username: 'u' });
    expect(out).toMatchObject({ kind: 'video', provider: 'example', jobId: 's000000000001', canonicalContentId: 'example:abc' });
    await flush();
    expect(load).toHaveBeenCalledWith('office', { play: 'example:abc' }, { origin: { kind: 'share', device: 'phone' }, share: { jobId: 's000000000001' } });
    // No length known here: it may already be streaming first (quickstart); the id is what this test is about.
    expect(await useCase.status(out.jobId)).toMatchObject({ canonicalContentId: 'example:abc' });
  });

  it('the same id names the fetched file once it is there, and nothing before', async () => {
    const { useCase, source, fileIndex } = build();
    const { jobId } = useCase.accept({ url: 'https://video.example/watch?v=abc', target: 'office' });
    await flush();
    expect(await useCase.localFile('example', 'abc')).toBeNull();   // still downloading: the stream is what plays
    source.fetches[0].finish();
    await flush();
    expect(fileIndex.record).toHaveBeenCalledWith(expect.objectContaining({ provider: 'example', sourceId: 'abc', name: jobId, height: 720 }));
    expect(await useCase.localFile('example', 'abc')).toEqual({ jobId, height: 720, title: 'Title abc', duration: 60 });
  });

  it('after a restart (a fresh use case over the same index and the same held files) the id still finds the file', async () => {
    const held = new Map();
    const fileIndex = memoryIndex();
    const before = build({ source: exampleSource({ held }), fileIndex });
    const { jobId } = before.useCase.accept({ url: 'https://video.example/watch?v=abc', target: 'office' });
    await flush();
    before.source.fetches[0].finish();
    await flush();

    const after = build({ source: exampleSource({ held }), fileIndex });   // nothing in memory: no job, no record
    const file = await after.useCase.localFile('example', 'abc');
    expect(file).toMatchObject({ jobId });
    expect(await after.useCase.media(jobId)).toBe(held.get(jobId));        // the media route serves it (adopted)
    expect(after.source.fetch).not.toHaveBeenCalled();
  });

  it('a file nobody holds any more is forgotten, and the id streams', async () => {
    const fileIndex = memoryIndex();
    fileIndex.entries.set('example:abc', { name: 's0000000000aa', height: null, title: null, duration: null });
    const { useCase } = build({ fileIndex });
    expect(await useCase.localFile('example', 'abc')).toBeNull();
    expect(fileIndex.forget).toHaveBeenCalledWith('s0000000000aa');
  });

  it('sharing the same video twice fetches it once: the second share takes the file', async () => {
    const { useCase, source, shown } = build();
    const first = useCase.accept({ url: 'https://video.example/watch?v=abc', target: 'office' });
    await flush();
    source.fetches[0].finish();
    await flush();
    shown.office = { contentId: 'plex:1', share: null };   // the office moved on: the next share is a new job
    const second = useCase.accept({ url: 'https://video.example/watch?v=abc', target: 'livingroom' });
    await flush();
    expect(second.jobId).not.toBe(first.jobId);
    expect(source.fetch).toHaveBeenCalledTimes(1);
    expect(await useCase.status(second.jobId)).toMatchObject({ state: 'ready', progress: 1 });
    expect(await useCase.media(second.jobId)).toBe(await useCase.media(first.jobId));
  });

  it('asking for the local file never starts a fetch (a plain play of the id downloads nothing)', async () => {
    const { useCase, source } = build();
    expect(await useCase.localFile('example', 'never-shared')).toBeNull();
    expect(source.fetch).not.toHaveBeenCalled();
  });

  it('a source with no canonical id keeps the legacy share: id (and no share metadata)', async () => {
    const source = exampleSource();
    delete source.contentIdFor;
    const { useCase, load } = build({ source });
    const out = useCase.accept({ url: 'https://video.example/watch?v=abc', target: 'office' });
    await flush();
    expect(out.canonicalContentId).toBeUndefined();
    expect(load).toHaveBeenCalledWith('office', { play: `share:${out.jobId}` }, { origin: { kind: 'share', device: 'phone' } });
  });
});

describe('which screen shows a share: the session\'s currentItem.share, not the content id', () => {
  const job = { id: 's000000000001', playlist: null };
  const item = { id: 's000000000002', playlist: { id: 'pl-0000aaaa', index: 1 } };

  it('matches the job id, or the playlist item, from the session', () => {
    expect(shownIsJob({ contentId: 'example:abc', share: { jobId: 's000000000001' } }, job)).toBe(true);
    expect(shownIsJob({ contentId: 'example:v2', share: { jobId: null, playlist: { id: 'pl-0000aaaa', index: 1 } } }, item)).toBe(true);
    expect(shownIsJob({ contentId: 'example:v3', share: { jobId: null, playlist: { id: 'pl-0000aaaa', index: 2 } } }, item)).toBe(false);
  });

  it('the same video from a menu (no share metadata) is not the share', () => {
    expect(shownIsJob({ contentId: 'example:abc', share: null }, job)).toBe(false);
    expect(shownIsJob('example:abc', job)).toBe(false);
  });

  it('still understands the legacy ids', () => {
    expect(shownIsJob('share:s000000000001', job)).toBe(true);
    expect(shownIsJob({ contentId: 'share:pl-0000aaaa:1', share: null }, item)).toBe(true);
  });

  it('attaches a second share of the same video to the job the screen is playing, by its share metadata', async () => {
    const { useCase, source, shown } = build();
    const first = useCase.accept({ url: 'https://video.example/watch?v=abc', target: 'office' });
    await flush();
    source.fetches[0].finish();
    await flush();
    shown.office = { contentId: 'example:abc', share: { jobId: first.jobId } };
    const again = useCase.accept({ url: 'https://video.example/watch?v=abc', target: 'office' });
    expect(again).toMatchObject({ jobId: first.jobId, attached: true, canonicalContentId: 'example:abc' });
  });

  it('a retarget stops the old screen only while it shows this share', async () => {
    const { useCase, source, shown, stop } = build();
    const { jobId } = useCase.accept({ url: 'https://video.example/watch?v=abc', target: 'office' });
    await flush();
    source.fetches[0].finish();
    await flush();
    shown.office = { contentId: 'example:abc', share: null };   // the same video, played from a menu
    await useCase.retry(jobId, { target: 'livingroom' });
    await flush();
    expect(stop).not.toHaveBeenCalled();
    shown.livingroom = { contentId: 'example:abc', share: { jobId } };
    await useCase.retry(jobId, { target: 'office' });
    await flush();
    expect(stop).toHaveBeenCalledWith('livingroom');
  });
});

describe('a shared playlist plays the playlist\'s own id', () => {
  it('loads the list\'s canonical id with the playlist as share metadata; the queue items are the videos\' ids', async () => {
    const { useCase, load } = build();
    const out = await useCase.accept({ url: 'https://video.example/watch?v=v2&list=L1', target: 'office' });
    expect(out).toMatchObject({ kind: 'playlist', contentId: `share:${out.playlistId}`, canonicalContentId: 'example:list/L1/v2', count: 2 });
    await flush();
    expect(load).toHaveBeenCalledWith('office', { queue: 'example:list/L1/v2', clearRest: true }, expect.objectContaining({ share: { playlist: out.playlistId } }));
    const status = useCase.playlistStatus(out.playlistId);
    expect(status.canonicalContentId).toBe('example:list/L1/v2');
    expect(status.items.map((i) => i.canonicalContentId)).toEqual(['example:v2', 'example:v3']);
  });

  it('just in time follows the session\'s share: the item the screen reached and the next, never more', async () => {
    const source = exampleSource();
    source.playlist = vi.fn(async () => ({
      title: 'A list', channel: null, thumbnail: null, count: 4,
      items: ['v1', 'v2', 'v3', 'v4'].map((id) => ({ sourceId: id, url: null, title: id, durationSec: 30, thumbnail: null })),
    }));
    const { useCase } = build({ source });
    const out = await useCase.accept({ url: 'https://video.example/watch?list=L1', target: 'office' });
    await flush();
    expect(source.fetches.map((f) => f.sourceId)).toEqual(['v1', 'v2']);
    // The screen's intro asks with the session's currentItem.share.playlist ({ id, index: 2 }).
    const reached = useCase.playlistItem(out.playlistId, 2);
    expect(reached.item.sourceId).toBe('v3');
    await flush();
    expect(source.fetches.map((f) => f.sourceId)).toEqual(['v1', 'v2', 'v3', 'v4']);
    expect(source.cancel).toHaveBeenCalledTimes(2);   // v1 and v2 given up
  });
});

describe('review fixes', () => {
  it('a stale index hit that resolves after the job went quickstart still fetches the file (the share gets its file)', async () => {
    const fileIndex = memoryIndex();
    fileIndex.entries.set('example:abc', { name: 's0000000000aa', height: null, title: null, duration: null });
    const source = exampleSource();
    let answer;
    source.stored = vi.fn(() => new Promise((r) => { answer = r; }));     // the store is slow to say "gone"
    source.preview = vi.fn(async () => ({ title: 'Long', channel: null, thumbnail: null, durationSec: 3600 }));
    const { useCase } = build({ source, fileIndex });
    const { jobId } = useCase.accept({ url: 'https://video.example/watch?v=abc', target: 'office' });
    await flush();
    answer(null);
    await flush(); await flush();
    expect(await useCase.status(jobId)).toMatchObject({ state: 'streaming', quickstart: true });   // went quickstart meanwhile
    expect(source.fetch).toHaveBeenCalledTimes(1);
    expect((await useCase.status(jobId)).backgroundFetch).toBe('running');
  });

  it('a menu play looking for the file never adds a job to the store (it could evict a live share)', async () => {
    const held = new Map([['s0000000000aa', media('s0000000000aa')]]);
    const fileIndex = memoryIndex();
    fileIndex.entries.set('example:abc', { name: 's0000000000aa', height: null, title: null, duration: null });
    const { useCase, jobs } = build({ source: exampleSource({ held }), fileIndex });
    expect(await useCase.localFile('example', 'abc')).toMatchObject({ jobId: 's0000000000aa' });
    expect(await useCase.media('s0000000000aa')).toBe(held.get('s0000000000aa'));   // the media route serves it
    expect(jobs.get('s0000000000aa')).toBeNull();                                   // read-only: nothing adopted
  });

  it('the screen\'s item is found by its video id, not its position: a reordered queue never follows the wrong video', async () => {
    const { useCase } = build();
    const out = await useCase.accept({ url: 'https://video.example/watch?list=L1', target: 'office' });   // v1, v2, v3
    await flush();
    // The screen's item at position 1 is v3 (its queue was reordered): it asks with its own id.
    const reached = useCase.playlistItem(out.playlistId, 1, { contentId: 'example:v3' });
    expect(reached).toMatchObject({ index: 2 });
    expect(reached.item.sourceId).toBe('v3');
    expect(useCase.playlistItem(out.playlistId, 1, { contentId: 'example:nope' })).toBeNull();
    // The screen showing v3 (tagged index 1) is v3's job, not v2's: matched by the video id.
    const shown = { contentId: 'example:v3', share: { jobId: null, playlist: { id: out.playlistId, index: 1 } } };
    expect(shownIsJob(shown, { id: 's3', playlist: { id: out.playlistId, index: 2 } }, 'example:v3')).toBe(true);
    expect(shownIsJob(shown, { id: 's2', playlist: { id: out.playlistId, index: 1 } }, 'example:v2')).toBe(false);
  });
});
