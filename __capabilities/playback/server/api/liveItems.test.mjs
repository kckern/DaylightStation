import { describe, it, expect } from 'vitest';
import { toQueueItem } from './queue.mjs';
import { PlayResponseService } from '../application/services/PlayResponseService.mjs';

// A live item (plex-live channels: metadata.live; a yt-dlp live stream:
// isLive) must reach the screen as `isLive: true`, or the Player treats it as
// on demand: Go to live refuses NOT_LIVE, a remote's speed is applied to a
// live stream, and the snapshot never shows LIVE (STEER.4a/AC3).
const channel = { id: 'plex-live:news', mediaType: 'hls_video', mediaUrl: '/api/v1/proxy/plex-live/x.m3u8', duration: null, metadata: { contentFormat: 'hls_video', live: true } };
const streamLive = { id: 'stream:abc', mediaType: 'hls_video', mediaUrl: 'x', duration: 7200, isLive: true, metadata: { contentFormat: 'hls_video', live: true } };
const vod = { id: 'plex:1', mediaType: 'video', mediaUrl: '/v', duration: 600, metadata: {} };
const play = (item) => new PlayResponseService({ mediaProgressMemory: null }).toPlayResponse(item, null, { descriptor: {} });

describe('live items say so', () => {
  it('the play response carries isLive for a live item, and nothing for one on demand', () => {
    expect(play(channel).isLive).toBe(true);
    expect(play(streamLive).isLive).toBe(true);
    expect(play(vod).isLive).toBeUndefined();
  });

  it('a queue entry carries isLive the same way', () => {
    expect(toQueueItem(channel).isLive).toBe(true);
    expect(toQueueItem(streamLive).isLive).toBe(true);
    expect(toQueueItem(vod).isLive).toBeUndefined();
  });
});
