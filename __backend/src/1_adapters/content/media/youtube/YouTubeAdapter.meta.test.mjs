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

  it('never picks the Odysee mirror Piped lists first for a video also on Odysee', async () => {
    const get = vi.fn(async () => ({ data: { title: 'Tears of Steel', duration: 734, audioStreams: [], videoStreams: [
      { quality: 'LBRY', videoOnly: false, mimeType: 'video/mp4', url: 'https://player.odycdn.com/v6/streams/fbf74f/abc.mp4' },
      { quality: '1080p', videoOnly: true, mimeType: 'video/mp4', url: 'https://pipedproxy.example/videoplayback?itag=137' },
      { quality: '360p', videoOnly: false, mimeType: 'video/mp4', url: 'https://pipedproxy.example/videoplayback?itag=18' },
    ] } }));
    const yt = new YouTubeAdapter({ host: 'http://piped.invalid', httpClient: { get }, logger: quiet });
    const info = await yt.getStreamInfo('R6MlUcmOul8');
    expect(info.url).toBe('https://pipedproxy.example/videoplayback?itag=18');
    expect(YouTubeAdapter.isMirrorStream({ quality: '360p', url: 'https://cdn.lbry.tv/x.mp4' })).toBe(true);
    expect(YouTubeAdapter.isMirrorStream({ quality: '360p', url: 'https://rr1---sn.googlevideo.com/videoplayback' })).toBe(false);
  });

  it('a video only on its Odysee mirror has no stream (the cascade goes on to the next way)', async () => {
    const get = vi.fn(async () => ({ data: { title: 'T', duration: 60, audioStreams: [], videoStreams: [
      { quality: 'LBRY', videoOnly: false, mimeType: 'video/mp4', url: 'https://player.odycdn.com/v6/streams/x.mp4' },
    ] } }));
    const yt = new YouTubeAdapter({ host: 'http://piped.invalid', httpClient: { get }, logger: quiet });
    expect(await yt.getStreamInfo('abcdefghijk')).toBeNull();
  });

  it('is null when Piped fails', async () => {
    const yt = new YouTubeAdapter({ host: 'http://piped.invalid', httpClient: { get: async () => { throw new Error('down'); } }, logger: quiet });
    expect(await yt.getVideoMeta('dQw4w9WgXcQ')).toBeNull();
  });
});
