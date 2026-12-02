import { describe, it, expect, vi } from 'vitest';
import { ShareContentSource } from './ShareContentSource.mjs';
import { PlayableItem, ListableItem } from "../../../../../../__capabilities/content-catalog/server/items.mjs";
import { PlayResponseService } from '../../../../../../__capabilities/playback/server/application/services/PlayResponseService.mjs';
import { readContentPosition } from '../../../../../../__capabilities/playback/browser/player/lib/recovery/contentTimeline.js';

// The handler names a provider's untitled video from its source (PlaySharedMedia.providerLabel); this adapter names none.
const LABELS = { youtube: 'YouTube video' };
const handler = (job) => ({ item: async (id) => (job && id === job.id ? job : null), providerLabel: (p) => LABELS[p] || 'Video' });
const job = (state, extra = {}) => ({ id: 's000000000001', state, provider: 'example', title: 'A video', duration: 30, streamContentId: null, ...extra });
const source = (j, resolveItem) => new ShareContentSource({ jobs: handler(j), resolveItem, logger: { warn() {} } });

describe('ShareContentSource', () => {
  it('answers a playable, ephemeral item while the video is still being fetched (the screen queues it first)', async () => {
    const item = await source(job('downloading')).getItem('share:s000000000001');
    expect(item.id).toBe('share:s000000000001');
    expect(item.mediaType).toBe('video');
    expect(item.mediaUrl).toBe('/api/v1/share/jobs/s000000000001/media');
    expect(item.metadata).toMatchObject({ ephemeral: true, shareState: 'downloading' });
    expect(await source(job('downloading')).resolvePlayables('share:s000000000001')).toHaveLength(1);
  });

  it('a streaming share plays the stream item, under the share id', async () => {
    const stream = { title: 'From the stream', mediaType: 'video', mediaUrl: { kind: 'stream-proxy', sourceUrl: 'x' }, duration: 31, metadata: { contentFormat: 'video' } };
    const item = await source(job('streaming', { streamContentId: 'stream:abc' }), async (cid) => (cid === 'stream:abc' ? stream : null)).getItem('share:s000000000001');
    expect(item.id).toBe('share:s000000000001');
    expect(item.mediaUrl).toEqual({ kind: 'stream-proxy', sourceUrl: 'x' });
    expect(item.metadata).toMatchObject({ ephemeral: true, streamedFrom: 'stream:abc' });
  });

  it('answers nothing for an unknown job, or a stream that will not resolve', async () => {
    expect(await source(null).getItem('share:s000000000002')).toBeNull();
    expect(await source(job('streaming', { streamContentId: 'stream:abc' }), async () => null).getItem('share:s000000000001')).toBeNull();
    expect(await source(null).resolvePlayables('share:s000000000002')).toEqual([]);
  });

  it('carries the job\'s title, thumbnail and duration from the start, not "Shared video"', async () => {
    const j = job('downloading', { title: 'Early title', thumbnail: 'https://img.example/t.jpg', duration: 212, channel: 'A channel' });
    const item = await source(j).getItem('share:s000000000001');
    expect(item.title).toBe('Early title');
    // The backend's own path: the phone only takes backend-origin art for the lock screen and mini player.
    expect(item.thumbnail).toBe('/api/v1/share/jobs/s000000000001/thumbnail');
    expect(item.duration).toBe(212);
    const bare = await source(job('downloading', { title: null, duration: null })).getItem('share:s000000000001');
    expect(bare.title).toBe('Video');
  });

  it('a streaming share keeps the job\'s thumbnail over the stream\'s', async () => {
    const stream = { title: 'S', mediaType: 'video', mediaUrl: 'u', thumbnail: 'https://img.example/s.jpg', metadata: {} };
    const a = await source(job('streaming', { streamContentId: 'stream:abc', thumbnail: 'https://img.example/t.jpg' }), async () => stream).getItem('share:s000000000001');
    expect(a.thumbnail).toBe('/api/v1/share/jobs/s000000000001/thumbnail');
    const b = await source(job('streaming', { streamContentId: 'stream:abc', thumbnail: null }), async () => stream).getItem('share:s000000000001');
    expect(b.thumbnail).toBe('https://img.example/s.jpg');
  });

  describe('what the phone reads', () => {
    it('a ready job: the media route, its MIME type, format video, the state and the channel', async () => {
      const item = await source(job('ready', { channel: 'A channel' })).getItem('share:s000000000001');
      expect(item.mediaType).toBe('video');
      expect(item.mediaUrl).toBe('/api/v1/share/jobs/s000000000001/media');
      expect(item.metadata).toMatchObject({ ephemeral: true, shareState: 'ready', format: 'video', mimeType: 'video/mp4', channel: 'A channel' });
    });

    it('a streaming job: the stream\'s URL and its format, state streaming, no fixed MIME type', async () => {
      const stream = { title: 'S', mediaType: 'video', mediaUrl: 'https://cdn.example/v.m3u8', metadata: { contentFormat: 'hls' } };
      const item = await source(job('streaming', { streamContentId: 'stream:abc' }), async () => stream).getItem('share:s000000000001');
      expect(item.mediaUrl).toBe('https://cdn.example/v.m3u8');
      expect(item.metadata).toMatchObject({ ephemeral: true, shareState: 'streaming', format: 'hls', contentFormat: 'hls' });
      expect(item.metadata.mimeType).toBeUndefined();
    });

    it('a downloading job says so (its media URL answers 404 until ready)', async () => {
      const item = await source(job('downloading')).getItem('share:s000000000001');
      expect(item.metadata).toMatchObject({ shareState: 'downloading', format: 'video' });
      expect(item.metadata.mimeType).toBeUndefined();
    });

    it('a failed job is no item (the handler answers null for it: PlaySharedMedia.item)', async () => {
      expect(await source(null).getItem('share:s000000000001')).toBeNull();
      expect(await source(null).resolvePlayables('share:s000000000001')).toEqual([]);
    });
  });

  describe('a job for the phone never hands out an embed', () => {
    const embed = { title: 'E', mediaType: 'webview', mediaUrl: 'https://www.youtube.com/embed/x', metadata: { contentFormat: 'webview' } };
    const hls = { title: 'H', mediaType: 'video', mediaUrl: 'https://cdn.example/v.m3u8', metadata: { contentFormat: 'hls_video' } };
    const mk = (target, stream) => source(job('streaming', { streamContentId: 'stream:abc', target }), async () => stream).getItem('share:s000000000001');

    it('refuses a webview stream for the phone, keeps it for a screen', async () => {
      expect(await mk('phone', embed)).toBeNull();
      expect((await mk('tv', embed)).mediaUrl).toBe('https://www.youtube.com/embed/x');
    });
    it('a video or hls_video stream still plays on the phone', async () => {
      expect((await mk('phone', hls)).mediaUrl).toBe('https://cdn.example/v.m3u8');
    });
  });

  describe('a title that is not known yet', () => {
    it('is the service\'s name, never "Shared video"', async () => {
      const item = await source(job('downloading', { title: null, provider: 'youtube' })).getItem('share:s000000000001');
      expect(item.title).toBe('YouTube video');
      expect((await source(job('downloading', { title: null, provider: 'other' })).getItem('share:s000000000001')).title).toBe('Video');
      // A handler that names nothing (an older one) still gives a word, never "Shared video".
      const bare = new ShareContentSource({ jobs: { item: async () => job('downloading', { title: null, provider: 'youtube' }) }, logger: { warn() {} } });
      expect((await bare.getItem('share:s000000000001')).title).toBe('Video');
    });
    it('is the real title as soon as the job has it', async () => {
      const item = await source(job('ready', { title: 'The real title', provider: 'youtube' })).getItem('share:s000000000001');
      expect(item.title).toBe('The real title');
    });
  });

  // The screen publishes the playhead through the play response's timeline: a
  // known length (the job's duration) with unknown origins is "unverified", so
  // the published position stayed 0 for the whole share and its end could not
  // complete. A shared video is the whole video from its first second.
  describe('playback timeline (the screen\'s published position)', () => {
    const playResponse = (item, descriptor) => new PlayResponseService({ mediaProgressMemory: null })
      .toPlayResponse(item, null, { descriptor: { mediaType: item.mediaType, ...descriptor } });

    it('a fetched share describes a zero-origin timeline, so native time is content time', async () => {
      const src = source(job('ready', { duration: 1609 }));
      const item = await src.getItem('share:s000000000001');
      expect(src.describePlayback(item)).toEqual({ contentTimeline: { rendererStartSeconds: 0, contentStartSeconds: 0 } });
      const { contentTimeline } = playResponse(item, src.describePlayback(item));
      expect(contentTimeline).toMatchObject({ expectedEndSeconds: 1609, rendererStartSeconds: 0, contentStartSeconds: 0 });
      expect(readContentPosition(53.7, contentTimeline)).toBe(53.7);
    });

    it('a streaming share (an hls stream of the whole video) also starts at zero', async () => {
      const stream = { title: 'S', mediaType: 'hls_video', mediaUrl: 'https://cdn.example/v.m3u8', duration: 31, metadata: { contentFormat: 'hls_video' } };
      const src = source(job('streaming', { streamContentId: 'stream:abc' }), async () => stream);
      const item = await src.getItem('share:s000000000001');
      expect(readContentPosition(12, playResponse(item, src.describePlayback(item)).contentTimeline)).toBe(12);
    });

    it('a quickstart whose file is ready (the swap target) is the file: zero origins, native time is content time', async () => {
      const stream = { title: 'S', mediaType: 'hls_video', mediaUrl: 'https://cdn.example/v.m3u8', duration: 6980, metadata: { contentFormat: 'hls_video' } };
      const src = source(job('streaming', { streamContentId: 'stream:abc', quickstart: true, fileReady: true, duration: 6980 }), async () => stream);
      const item = await src.getItem('share:s000000000001');
      expect(item.metadata).toMatchObject({ fileReady: true, shareState: 'ready' });
      expect(src.describePlayback(item)).toEqual({ contentTimeline: { rendererStartSeconds: 0, contentStartSeconds: 0 } });
      const { contentTimeline } = playResponse(item, src.describePlayback(item));
      expect(contentTimeline).toMatchObject({ expectedEndSeconds: 6980, rendererStartSeconds: 0, contentStartSeconds: 0 });
      expect(readContentPosition(2411.5, contentTimeline)).toBe(2411.5);
    });

    it('an embed (a web page) has no timeline to describe', () => {
      expect(source(null).describePlayback({ mediaType: 'webview' })).toEqual({});
    });
  });

  describe('quickstart: the stream first, the file once it is there', () => {
    const stream = { title: 'S', mediaType: 'video', mediaUrl: 'https://cdn.example/v.m3u8', metadata: { contentFormat: 'hls_video' } };
    const q = (extra) => source(job('streaming', { streamContentId: 'stream:abc', quickstart: true, ...extra }), async () => stream).getItem('share:s000000000001');

    it('before the file is ready the stream plays', async () => {
      const item = await q({ fileReady: false });
      expect(item.mediaUrl).toBe('https://cdn.example/v.m3u8');
      expect(item.metadata).toMatchObject({ shareState: 'streaming' });
    });

    it('once the file is ready an item asked for again is the FILE (a stream failure reloads onto it)', async () => {
      const item = await q({ fileReady: true });
      expect(item.mediaUrl).toBe('/api/v1/share/jobs/s000000000001/media');
      expect(item.metadata).toMatchObject({ shareState: 'ready', mimeType: 'video/mp4', fileReady: true, ephemeral: true });
      expect(item.id).toBe('share:s000000000001');
    });
  });
});

describe('a shared playlist: items with no job yet, resolved lazily', () => {
  const PL = 'pl-0a1b2c3d';
  const status = { id: PL, count: 3, title: 'A list', supersededBy: null, items: [0, 1, 2].map((i) => ({ index: i, contentId: `share:${PL}:${i}`, title: `Item ${i}`, thumbnail: `https://i.ytimg.com/vi/${i}/hq.jpg`, durationSec: 100 + i, jobId: null })) };
  const jobFor = { id: 's000000000009', state: 'downloading', provider: 'youtube', title: null, duration: null, thumbnail: null, streamContentId: null, playlist: { id: PL, index: 1, count: 3, title: 'A list' } };
  const make = (over = {}) => {
    const playlistItem = vi.fn((pl, i) => (pl === PL && i < 3 ? { jobId: 's000000000009', index: i, count: 3, item: status.items[i] } : null));
    const handler = { item: async (id) => (id === 's000000000009' ? jobFor : null), playlistItem, playlistStatus: (pl) => (pl === PL ? status : null), ...over };
    return { source: new ShareContentSource({ jobs: handler, logger: { warn() {} } }), playlistItem };
  };

  it('the queue lists every item (title, still, length) and creates no job', async () => {
    const { source, playlistItem } = make();
    const items = await source.resolvePlayables(`share:${PL}`);
    expect(items.map((i) => [i.id, i.title, i.duration])).toEqual([[`share:${PL}:0`, 'Item 0', 100], [`share:${PL}:1`, 'Item 1', 101], [`share:${PL}:2`, 'Item 2', 102]]);
    expect(items[0].thumbnail).toBe('https://i.ytimg.com/vi/0/hq.jpg');
    expect(items[0].mediaUrl).toBe(`/api/v1/share/playlists/${PL}/items/0/media`);
    expect(items[0].metadata).toMatchObject({ ephemeral: true, playlist: { id: PL, index: 0, count: 3 } });
    expect(playlistItem).not.toHaveBeenCalled();
    expect((await source.getList(`share:${PL}`)).length).toBe(3);
  });

  it('an item the queue reaches creates its job now and answers under the queue id, with the playlist\'s own title until the video\'s arrives', async () => {
    const { source, playlistItem } = make();
    const item = await source.getItem(`share:${PL}:1`);
    expect(playlistItem).toHaveBeenCalledWith(PL, 1);
    expect(item.id).toBe(`share:${PL}:1`);
    expect(item.title).toBe('Item 1');
    expect(item.metadata).toMatchObject({ ephemeral: true, jobId: 's000000000009', playlist: { id: PL, index: 1, count: 3 } });
  });

  it('the playlist itself is a container (so /play plays its first item, as for any playlist), and creates no job', async () => {
    const { source, playlistItem } = make();
    const list = await source.getItem(`share:${PL}`);
    expect(list).toMatchObject({ id: `share:${PL}`, source: 'share', title: 'A list', itemType: 'container', childCount: 3 });
    expect(list.thumbnail).toBe(`/api/v1/share/playlists/${PL}/items/0/thumbnail`);
    expect(source.getCapabilities(list)).toEqual(['listable', 'queueable']);
    expect(playlistItem).not.toHaveBeenCalled();
    expect(await source.getItem('share:pl-ffffffff')).toBeNull();
    const replaced = make({ playlistStatus: () => ({ ...status, supersededBy: 'pl-other000' }) });
    expect(await replaced.source.getItem(`share:${PL}`)).toBeNull();
  });

  it('answers the LOCAL ids the catalog gateway passes (no share: prefix): what /play asks with', async () => {
    const { source, playlistItem } = make();
    expect(await source.getItem(PL)).toMatchObject({ id: `share:${PL}`, itemType: 'container' });
    const item = await source.getItem(`${PL}:1`);
    expect(playlistItem).toHaveBeenCalledWith(PL, 1);
    expect(item.id).toBe(`share:${PL}:1`);
    expect((await source.resolvePlayables(PL)).length).toBe(3);
  });

  it('a replaced or unknown playlist, or an item past the end, is no item', async () => {
    const { source } = make();
    expect(await source.getItem(`share:${PL}:7`)).toBeNull();
    expect(await source.getItem('share:pl-ffffffff:0')).toBeNull();
    expect(await source.resolvePlayables('share:pl-ffffffff')).toEqual([]);
    const replaced = make({ playlistStatus: () => ({ ...status, supersededBy: 'pl-other000' }) });
    expect(await replaced.source.resolvePlayables(`share:${PL}`)).toEqual([]);
  });
});

describe('a direct share (a Libby book): the container plays its own resumable parts', () => {
  const directJob = { id: 's0123456789ab', state: 'streaming', direct: true, load: 'queue', mediaKind: 'audio', streamContentId: 'libby:loan/1/2', title: 'Book', provider: 'libby', target: 'phone' };
  const part = (key, index) => new PlayableItem({
    id: `libby:loan/1/2/part/${key}`, source: 'libby', title: `Part ${index + 1}`, mediaType: 'audio', mediaUrl: `/api/v1/proxy/libby/h${index}`,
    duration: 1800, resumable: true, metadata: { type: 'track', provider: 'libby', libraryKind: 'books', parentId: 'loan/1/2', partIndex: index },
  });
  const parts = [part('a', 0), part('b', 1), part('c', 2)];
  const book = new ListableItem({
    id: 'libby:loan/1/2', source: 'libby', title: 'The Book', itemType: 'container', childCount: 3, mediaType: 'audio', thumbnail: '/api/v1/libby/cover/1/2',
    metadata: { type: 'audiobook', provider: 'libby', libraryKind: 'books', author: 'An Author' },
  });
  const make = ({ j = directJob, stream = book, playables = parts, resolveItem, logger = { warn: vi.fn(), info: vi.fn() } } = {}) => {
    const resolvePlayables = vi.fn(async (cid) => (cid === 'libby:loan/1/2' ? playables : []));
    const src = new ShareContentSource({
      jobs: handler(j), logger,
      resolveItem: resolveItem ?? (async (cid) => (cid === j?.streamContentId ? stream : null)),
      resolvePlayables,
      storagePath: (cid) => (cid.startsWith('libby:') ? 'libby' : null),
    });
    return { src, resolvePlayables, logger };
  };

  it('share:<job> is a listable container of the book: no ephemeral, streamedFrom, its library kind', async () => {
    const { src } = make();
    const item = await src.getItem('share:s0123456789ab');
    expect(item).toBeInstanceOf(ListableItem);
    expect(item).toMatchObject({ id: 'share:s0123456789ab', source: 'share', itemType: 'container', childCount: 3, mediaType: 'audio', title: 'Book' });
    expect(item.metadata).toMatchObject({ streamedFrom: 'libby:loan/1/2', provider: 'libby', libraryKind: 'books' });
    expect(item.metadata.ephemeral).toBeUndefined();
    expect(src.getCapabilities(item)).toEqual(['listable', 'queueable']);
    // the local id the gateway hands over answers the same
    expect((await src.getItem('s0123456789ab')).id).toBe('share:s0123456789ab');
  });

  it('its list and its playables are the book\'s own parts, as returned (own ids, resumable, not ephemeral)', async () => {
    const { src } = make();
    for (const list of [await src.getList('share:s0123456789ab'), await src.resolvePlayables('share:s0123456789ab'), await src.resolvePlayables('s0123456789ab')]) {
      expect(list).toHaveLength(3);
      expect(list[0]).toBe(parts[0]);
      expect(list.map((p) => p.id)).toEqual(['libby:loan/1/2/part/a', 'libby:loan/1/2/part/b', 'libby:loan/1/2/part/c']);
      expect(list.every((p) => p.resumable && !p.metadata.ephemeral && p.metadata.libraryKind === 'books' && p.metadata.parentId === 'loan/1/2')).toBe(true);
    }
  });

  it('a direct stream that is one playable is that item, unchanged', async () => {
    const { src } = make({ stream: parts[1], playables: [] });
    expect(await src.getItem('share:s0123456789ab')).toBe(parts[1]);
    expect(await src.resolvePlayables('share:s0123456789ab')).toEqual([parts[1]]);
  });

  it('a one-playable stream whose source throws on listing it still plays that item (a container that throws stays empty)', async () => {
    const leaf = make({ stream: parts[1] });
    leaf.resolvePlayables.mockRejectedValue(new Error('not a container'));
    expect(await leaf.src.resolvePlayables('share:s0123456789ab')).toEqual([parts[1]]);
    expect(leaf.logger.warn).toHaveBeenCalledWith('share.stream.resolve-failed', expect.objectContaining({ jobId: 's0123456789ab' }));
    const shelf = make();
    shelf.resolvePlayables.mockRejectedValue(new Error('loan returned'));
    expect(await shelf.src.resolvePlayables('share:s0123456789ab')).toEqual([]);
  });

  it('an audio stream on the phone is not refused (the phone guard is for fetched jobs)', async () => {
    const { src, logger } = make({ stream: parts[0] });
    expect(await src.getItem('share:s0123456789ab')).toBe(parts[0]);
    expect(logger.info).not.toHaveBeenCalledWith('share.stream.unplayable-on-phone', expect.anything());
  });

  it('a failed/unknown job is no item; a stream that throws is null with share.stream.resolve-failed', async () => {
    const none = make({ j: null });
    expect(await none.src.getItem('share:s0123456789ab')).toBeNull();
    expect(await none.src.resolvePlayables('share:s0123456789ab')).toEqual([]);
    expect(await none.src.getList('share:s0123456789ab')).toEqual([]);
    const broken = make({ resolveItem: async () => { throw new Error('lease refused'); }, playables: [] });
    expect(await broken.src.getItem('share:s0123456789ab')).toBeNull();
    expect(broken.logger.warn).toHaveBeenCalledWith('share.stream.resolve-failed', { jobId: 's0123456789ab', error: 'lease refused' });
    expect(await broken.src.resolvePlayables('share:s0123456789ab')).toEqual([]);
  });

  it('a stream that resolves to nothing (no throw) is no item, logged share.stream.missing', async () => {
    const gone = make({ resolveItem: async () => null, playables: [] });
    expect(await gone.src.getItem('share:s0123456789ab')).toBeNull();
    expect(gone.logger.warn).toHaveBeenCalledWith('share.stream.missing', { jobId: 's0123456789ab', streamContentId: 'libby:loan/1/2' });
  });

  it('listing the book asks for its playables once and does not read the container item again', async () => {
    const resolveItem = vi.fn(async () => book);
    const { src, resolvePlayables } = make({ resolveItem });
    expect(await src.resolvePlayables('share:s0123456789ab')).toHaveLength(3);
    expect(await src.getList('share:s0123456789ab')).toHaveLength(3);
    expect(resolveItem).not.toHaveBeenCalled();
    expect(resolvePlayables).toHaveBeenCalledTimes(2);
  });

  it('a part keeps its place under its own source; a share item under share', () => {
    const { src } = make();
    expect(src.getStoragePath('libby:loan/1/2/part/a')).toBe('libby');
    expect(src.getStoragePath('share:s0123456789ab')).toBe('share');
    expect(src.getStoragePath('s0123456789ab')).toBe('share');
  });

  describe('through the real catalog path (registry gateway, /queue router, /play read service)', () => {
    const quiet = { info() {}, warn() {}, debug() {}, error() {} };
    const libby = {
      source: 'libby', prefixes: [{ prefix: 'libby' }],
      getItem: async (id) => (id.replace(/^libby:/, '') === 'loan/1/2' ? book : parts.find((p) => p.id === `libby:${id.replace(/^libby:/, '')}`) ?? null),
      resolvePlayables: async (id) => (id.replace(/^libby:/, '') === 'loan/1/2' ? parts : []),
      getList: async (id) => libby.resolvePlayables(id),
      getStoragePath: () => 'libby',
      getCapabilities: (item) => (item?.itemType === 'container' ? ['listable', 'queueable'] : ['playable']),
    };
    const rig = async ({ progress = [] } = {}) => {
      const { ContentSourceRegistry } = await import('../../../../../../__capabilities/content-catalog/server/adapters/ContentSourceRegistry.mjs');
      const { RegistryContentCatalogGateway } = await import('../../../../../../__capabilities/content-catalog/server/adapters/RegistryContentCatalogGateway.mjs');
      const { ContentAccessService } = await import('../../../../../../__capabilities/content-catalog/server/application/ContentAccessService.mjs');
      const { QueuePresentationService } = await import('../../../../../../__capabilities/playback/server/application/QueuePresentationService.mjs');
      const { QueueService } = await import('../../../../../../__capabilities/playback/server/application/services/QueueService.mjs');
      const { PlaybackReadService } = await import('../../../../../../__capabilities/playback/server/application/services/PlaybackReadService.mjs');
      const { createQueueRouter } = await import('../../../../../../__capabilities/playback/server/api/queue.mjs');
      const express = (await import('express')).default;
      const request = (await import('supertest')).default;

      const registry = new ContentSourceRegistry();
      registry.register(libby, { category: 'media', provider: 'libby' });
      // the composition's wiring (share.mjs), over this registry
      registry.register(new ShareContentSource({
        jobs: handler(directJob), logger: quiet,
        resolveItem: async (cid) => { const f = registry.resolve(cid); return f?.adapter?.getItem ? f.adapter.getItem(cid) : null; },
        resolvePlayables: async (cid) => { const f = registry.resolve(cid); return f?.adapter?.resolvePlayables ? f.adapter.resolvePlayables(cid) : []; },
        storagePath: (cid) => registry.resolve(cid)?.adapter?.getStoragePath?.(cid) ?? null,
      }), { category: 'media', provider: 'share' });
      const gateway = new RegistryContentCatalogGateway({ registry });
      const namespaces = [];
      const sources = [];
      const saved = [];
      const mediaProgressMemory = {
        saveProgress: async (state, ns) => { saved.push({ id: state.contentId, ns }); },
        findProgress: async (id, ns) => { namespaces.push(ns); return progress.find((p) => p.contentId === id) ?? null; },
        listSourceProgress: async (src) => { sources.push(src); return src === 'libby' ? progress : []; },
        listProgress: async () => progress,
      };
      const queueService = new QueueService({ mediaProgressMemory });
      const access = new ContentAccessService({ contentIdResolver: { resolve: (id) => gateway.resolve(id) }, contentCatalog: gateway, queueService });
      const app = express();
      app.use('/api/v1/queue', createQueueRouter({
        contentExpression: { fromQuery: () => ({ options: {} }) }, contentAccessService: access, queuePresentationService: new QueuePresentationService(), logger: quiet,
      }));
      const read = new PlaybackReadService({
        contentIdResolver: { resolve: (id) => gateway.resolve(id) }, contentCatalog: gateway,
        playResponseService: new PlayResponseService({ mediaProgressMemory }),
        isOrderedWork: (p) => queueService.isOrderedWork(p), pickOrderedStart: (p, s) => queueService.orderedStart(p, s), logger: quiet,
      });
      const { RecordPlaybackProgress } = await import('../../../../../../__capabilities/playback/server/application/usecases/RecordPlaybackProgress.mjs');
      const record = new RecordPlaybackProgress({
        contentCatalog: gateway, mediaProgressMemory,
        nowTimestamp: () => '2026-12-01 07:15:00', nowEpoch: () => 0, nowIso: () => new Date(0).toISOString(), logger: quiet,
      });
      return { http: request(app), read, record, namespaces, sources, saved };
    };

    it('/queue share:<job> answers the book\'s parts under their libby: ids, in order, read from libby progress', async () => {
      const { http, sources } = await rig();
      const res = await http.get('/api/v1/queue/share:s0123456789ab').expect(200);
      expect(res.body.items.map((i) => i.id)).toEqual(['libby:loan/1/2/part/a', 'libby:loan/1/2/part/b', 'libby:loan/1/2/part/c']);
      expect(sources).toContain('libby');
      expect(sources).not.toContain('share');
    });

    it('a part\'s progress report saves under libby (reported as libby or as share); share:<job> itself saves nothing', async () => {
      const { record, saved } = await rig();
      await record.execute({ type: 'libby', assetId: 'libby:loan/1/2/part/b', seconds: 600, percent: 33 });
      await record.execute({ type: 'share', assetId: 'libby:loan/1/2/part/c', seconds: 60, percent: 3 });
      await record.execute({ type: 'share', assetId: 'share:s0123456789ab', seconds: 60, percent: 3 });
      expect(saved).toEqual([
        { id: 'libby:loan/1/2/part/b', ns: 'libby' },
        { id: 'libby:loan/1/2/part/c', ns: 'libby' },
      ]);
    });

    it('/play share:<job> answers the part in progress, at its place, from the libby namespace', async () => {
      const progress = [
        { contentId: 'libby:loan/1/2/part/a', playhead: 1790, duration: 1800, percent: 99, lastPlayed: '2026-11-30T10:00:00Z' },
        { contentId: 'libby:loan/1/2/part/b', playhead: 600, duration: 1800, percent: 33, lastPlayed: '2026-11-30T11:00:00Z' },
      ];
      const { read, namespaces } = await rig({ progress });
      const out = await read.resolve({ compoundId: 'share:s0123456789ab' });
      expect(out.kind).toBe('found');
      expect(out.body.id).toBe('libby:loan/1/2/part/b');
      expect(out.body.mediaUrl).toBe('/api/v1/proxy/libby/h1');
      expect(namespaces).toEqual(['libby']);
      expect(out.body.resume_position ?? out.body.resumePosition ?? out.body.playhead).toBe(600);
    });
  });
});
