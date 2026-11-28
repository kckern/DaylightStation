import { describe, it, expect } from 'vitest';
import { wholeMediaTimeline } from './wholeMediaTimeline.mjs';
import { FileAdapter } from '../../../../../__backend/src/1_adapters/content/media/files/FileAdapter.mjs';
import { ImmichAdapter } from '../../adapters/providers/gallery/immich/ImmichAdapter.mjs';
import { YouTubeContentSource } from '../../../../../__backend/src/1_adapters/content/media/youtube/YouTubeContentSource.mjs';
import { FreshVideoAdapter } from '../../../../../__app_modules/media/media/server/adapters/providers/freshvideo/FreshVideoAdapter.mjs';
import { StreamAdapter } from '../../../../playback/server/adapters/stream/StreamAdapter.mjs';
import { PlayResponseService } from '../../../../playback/server/application/services/PlayResponseService.mjs';
import {
  readContentPosition, createContentTimeline, validateMovieCompletion,
} from '../../../../playback/browser/player/lib/recovery/contentTimeline.js';

// A known end (the catalog duration) with unknown origins is an "unverified"
// timeline: the screen published the resume point (or 0) as the position for
// the whole play and the natural end could not complete. 2026-11-28 the
// office screen sat at 308 for files:news/tldr_global/20261128.mp4.
const ZERO = { contentTimeline: { rendererStartSeconds: 0, contentStartSeconds: 0 } };

const playResponse = (item, descriptor) => new PlayResponseService({ mediaProgressMemory: null })
  .toPlayResponse(item, null, { descriptor: { mediaType: item.mediaType, ...descriptor } });

describe('wholeMediaTimeline', () => {
  it('a whole video with a known length starts at zero', () => {
    for (const mediaType of ['video', 'hls_video', 'dash_video']) {
      expect(wholeMediaTimeline({ mediaType, duration: 1884 })).toEqual(ZERO);
    }
  });

  it('describes nothing for audio, images, embeds, or a length nobody knows (a live stream)', () => {
    expect(wholeMediaTimeline({ mediaType: 'audio', duration: 300 })).toEqual({});
    expect(wholeMediaTimeline({ mediaType: 'image', duration: 10 })).toEqual({});
    expect(wholeMediaTimeline({ mediaType: 'webview', duration: null })).toEqual({});
    expect(wholeMediaTimeline({ mediaType: 'hls_video', duration: null })).toEqual({});
    expect(wholeMediaTimeline({ mediaType: 'video', duration: 0 })).toEqual({});
    expect(wholeMediaTimeline({ mediaType: 'video', duration: 60, isLive: true })).toEqual({});
    expect(wholeMediaTimeline(null)).toEqual({});
  });
});

describe('whole-file sources describe zero origins (position, stall watch, completion)', () => {
  const newsVideo = { id: 'files:news/tldr_global/20261128.mp4', mediaType: 'video', duration: 1884, resumePosition: 308 };

  it('files: a video reads its native time through the play response', () => {
    const descriptor = FileAdapter.prototype.describePlayback.call(null, newsVideo);
    expect(descriptor).toEqual(ZERO);
    const { contentTimeline } = playResponse(newsVideo, descriptor);
    expect(contentTimeline).toMatchObject({ expectedEndSeconds: 1884, rendererStartSeconds: 0, contentStartSeconds: 0 });
    expect(readContentPosition(308, contentTimeline)).toBe(308);
    expect(readContentPosition(412.5, contentTimeline)).toBe(412.5);
    expect(validateMovieCompletion({ timeline: createContentTimeline({ catalogDurationSeconds: 1884, ...contentTimeline }), nativeSeconds: 1883 }))
      .toEqual({ complete: true, reason: 'content-end' });
  });

  it('files: before this, the same response held the position (the defect)', () => {
    const { contentTimeline } = playResponse(newsVideo, {});
    expect(readContentPosition(412.5, contentTimeline)).toBeNull();
  });

  it('files: a segment (a clip window over the whole file) keeps the file\'s clock, so its window maps and ends', () => {
    // The media route serves the whole file and the Player seeks to the window
    // (QueryAdapter segments, owner-authored play.segment): native time IS file
    // time, so zero origins are the true mapping and the window is in that clock.
    const segment = { ...newsVideo, id: `${newsVideo.id}#seg1`, duration: 300, segment: { start: 600, end: 900 } };
    const descriptor = FileAdapter.prototype.describePlayback.call(null, segment);
    expect(descriptor).toEqual(ZERO);
    const timeline = createContentTimeline({ catalogDurationSeconds: 1884, ...descriptor.contentTimeline, clipStartSeconds: 600, clipEndSeconds: 900 });
    expect(readContentPosition(650, timeline)).toBe(650);
    expect(validateMovieCompletion({ timeline, nativeSeconds: 899 })).toEqual({ complete: true, reason: 'content-end' });
    expect(validateMovieCompletion({ timeline, nativeSeconds: 700 })).toEqual({ complete: false, reason: 'early-eof' });
  });

  it('files: audio and images describe no timeline (the play response builds none for them)', () => {
    expect(FileAdapter.prototype.describePlayback.call(null, { mediaType: 'audio', duration: 200 })).toEqual({});
    expect(FileAdapter.prototype.describePlayback.call(null, { mediaType: 'image', duration: null })).toEqual({});
  });

  it('freshvideo: the newest file it picks is described as the file it is', () => {
    const fresh = new FreshVideoAdapter({ fileAdapter: Object.create(FileAdapter.prototype) });
    expect(fresh.describePlayback(newsVideo)).toEqual(ZERO);
    expect(readContentPosition(412.5, playResponse(newsVideo, fresh.describePlayback(newsVideo)).contentTimeline)).toBe(412.5);
  });

  it('immich: a video asset is the whole file', () => {
    const asset = { id: 'immich:abc', mediaType: 'video', duration: 42 };
    const descriptor = ImmichAdapter.prototype.describePlayback.call(null, asset);
    expect(readContentPosition(17, playResponse(asset, descriptor).contentTimeline)).toBe(17);
    expect(ImmichAdapter.prototype.describePlayback.call(null, { mediaType: 'image', duration: 10 })).toEqual({});
  });

  it('youtube: a resolved stream of the whole video starts at zero; the embed has none', () => {
    const video = { id: 'youtube:abc', mediaType: 'video', duration: 213 };
    const descriptor = YouTubeContentSource.prototype.describePlayback.call(null, video);
    expect(readContentPosition(30, playResponse(video, descriptor).contentTimeline)).toBe(30);
    expect(YouTubeContentSource.prototype.describePlayback.call(null, { mediaType: 'webview', duration: null })).toEqual({});
  });

  it('stream: a resolved recording starts at zero; a stream with no known length (live) has none', () => {
    const vod = { id: 'stream:x', mediaType: 'hls_video', duration: 95 };
    const descriptor = StreamAdapter.prototype.describePlayback.call(null, vod);
    expect(readContentPosition(12, playResponse(vod, descriptor).contentTimeline)).toBe(12);
    expect(StreamAdapter.prototype.describePlayback.call(null, { mediaType: 'hls_video', duration: null })).toEqual({});
  });
});
