import { describe, it, expect, vi } from 'vitest';
import { YouTubeAdapter } from './YouTubeAdapter.mjs';

const quiet = { debug() {}, info() {}, warn() {}, error() {} };

describe('YouTubeAdapter.getVideoMeta', () => {
  it('describes a video even when it has no combined stream, and shares the stream cache', async () => {
    const get = vi.fn(async () => ({ data: { title: 'T', uploader: 'U', thumbnailUrl: 'https://img.example/t.jpg', duration: 90, videoStreams: [{ videoOnly: true, url: 'x' }], audioStreams: [] } }));
    const yt = new YouTubeAdapter({ host: 'http://piped.invalid', httpClient: { get }, logger: quiet });
    expect(await yt.getVideoMeta('dQw4w9WgXcQ')).toEqual({ title: 'T', uploader: 'U', thumbnailUrl: 'https://img.example/t.jpg', duration: 90 });
    expect(await yt.getStreamInfo('dQw4w9WgXcQ')).toBeNull();
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('is null when Piped fails', async () => {
    const yt = new YouTubeAdapter({ host: 'http://piped.invalid', httpClient: { get: async () => { throw new Error('down'); } }, logger: quiet });
    expect(await yt.getVideoMeta('dQw4w9WgXcQ')).toBeNull();
  });
});
