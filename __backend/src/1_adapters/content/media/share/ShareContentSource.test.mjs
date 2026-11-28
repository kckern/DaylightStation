import { describe, it, expect } from 'vitest';
import { ShareContentSource } from './ShareContentSource.mjs';

const handler = (job) => ({ item: async (id) => (job && id === job.id ? job : null) });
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

    it('a failed job is no item (the handler answers null for it: PlaySharedVideo.item)', async () => {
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
    });
    it('is the real title as soon as the job has it', async () => {
      const item = await source(job('ready', { title: 'The real title', provider: 'youtube' })).getItem('share:s000000000001');
      expect(item.title).toBe('The real title');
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
