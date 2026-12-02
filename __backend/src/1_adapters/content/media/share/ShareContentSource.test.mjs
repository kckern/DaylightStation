import { describe, it, expect, vi } from 'vitest';
import { ShareContentSource } from './ShareContentSource.mjs';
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
