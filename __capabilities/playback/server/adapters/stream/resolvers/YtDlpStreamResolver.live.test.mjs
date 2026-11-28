import { describe, it, expect } from 'vitest';
import { YtDlpStreamResolver } from './YtDlpStreamResolver.mjs';
import { StreamAdapter } from '../StreamAdapter.mjs';

// A live stream has no end: yt-dlp says so (`is_live`), and the item must say
// so too, or a duration-bearing live probe would get a whole-file timeline
// (wholeMediaTimeline) and a remote would offer seeking and speed.
describe('yt-dlp live streams', () => {
  const resolverFor = (info) => new YtDlpStreamResolver({ probe: async () => info, logger: { warn() {} } });

  it('passes is_live through as isLive', async () => {
    const live = await resolverFor({ url: 'https://cdn/live.m3u8', protocol: 'm3u8_native', is_live: true, duration: 7200 }).resolve('https://youtu.be/live');
    expect(live.isLive).toBe(true);
    const vod = await resolverFor({ url: 'https://cdn/x.mp4', protocol: 'https', duration: 213 }).resolve('https://youtu.be/vod');
    expect(vod.isLive).toBe(false);
  });

  it('a live stream item is live and describes no timeline; a recording describes zero origins', async () => {
    const adapterFor = (info) => new StreamAdapter({ resolvers: [resolverFor(info)], logger: { warn() {} } });
    const liveItem = await adapterFor({ url: 'https://cdn/live.m3u8', protocol: 'm3u8_native', is_live: true, duration: 7200 }).getItem('stream:aHR0cHM6Ly95b3V0dS5iZS9saXZl');
    expect(liveItem.isLive).toBe(true);
    expect(liveItem.metadata.live).toBe(true);
    expect(StreamAdapter.prototype.describePlayback.call(null, liveItem)).toEqual({});
    const vodItem = await adapterFor({ url: 'https://cdn/x.mp4', protocol: 'https', duration: 213 }).getItem('stream:aHR0cHM6Ly95b3V0dS5iZS92b2Q');
    expect(vodItem.isLive).toBeUndefined();
    expect(StreamAdapter.prototype.describePlayback.call(null, vodItem)).toEqual({ contentTimeline: { rendererStartSeconds: 0, contentStartSeconds: 0 } });
  });
});
