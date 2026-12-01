import { describe, it, expect, vi } from 'vitest';
import { reviewMimeType, chooseReviewPlayback, REVIEW_PLAYBACK_REASONS } from './reviewPlayback.js';

const video = { streamType: 1, profile: 'high', level: 40 };
const audio = { streamType: 2, codec: 'aac', profile: 'lc', selected: true };
const makeMedia = (over = {}) => ({
  container: 'mp4', videoCodec: 'h264', audioCodec: 'aac', videoProfile: 'high',
  Part: [{ id: 1, key: '/library/parts/9/1/file.mp4', container: 'mp4', Stream: [{ ...video }, { ...audio }] }],
  ...over,
});
const fixture = {
  mediaType: 'video',
  mediaUrl: '/api/v1/proxy/plex/library/parts/9/1/file.mp4',
  metadata: { Media: [makeMedia()] },
};
const withStreams = (v, a) => ({
  ...makeMedia(),
  Part: [{ id: 1, Stream: [{ ...video, ...v }, { ...audio, ...a }] }],
});
const withVideo = (v) => withStreams(v, {});
const withAudio = (a) => withStreams({}, a);
const withMedia = (m) => ({ ...fixture, metadata: { Media: m } });
const twoVersions = withMedia([makeMedia(), makeMedia()]);
const hi10 = withMedia([withVideo({ profile: 'high 10' })]);
const mkv = {
  mediaType: 'dash_video',
  mediaUrl: '/api/v1/proxy/plex/stream/655107',
  metadata: { Media: [{ ...makeMedia({ container: 'mkv' }) }] },
};
const HEVC = { ...mkv, metadata: { Media: [makeMedia({ container: 'mkv', videoCodec: 'hevc' })] } };

describe('reviewMimeType', () => {
  it('builds the avc1/mp4a MIME string from Plex metadata', () => {
    expect(reviewMimeType(fixture.metadata.Media[0])).toBe('video/mp4; codecs="avc1.640028, mp4a.40.2"');
    expect(reviewMimeType(withVideo({ profile: 'main', level: 41 }))).toBe('video/mp4; codecs="avc1.4D4029, mp4a.40.2"');
    expect(reviewMimeType(withVideo({ profile: 'constrained baseline', level: null }))).toBe('video/mp4; codecs="avc1.42E028, mp4a.40.2"');
    expect(reviewMimeType(withAudio({ profile: 'he-aac' }))).toMatch(/mp4a\.40\.5"$/);
    expect(reviewMimeType(withVideo({ profile: 'high 10' }))).toBeNull();
  });
});

describe('final fix wave', () => {
  it('a 10-bit video stream is refused for stream with high-bit-depth', () => {
    const tenBit = { ...mkv, metadata: { Media: [withVideo({ bitDepth: 10 })].map((m) => ({ ...m, container: 'mkv' })) } };
    expect(chooseReviewPlayback({ media: tenBit, probe: () => 'probably' })).toMatchObject({ mode: 'transcode', reason: 'high-bit-depth' });
    expect(REVIEW_PLAYBACK_REASONS).toContain('high-bit-depth');
  });
  it('an empty or non-positive level is missing and defaults to 28 hex', () => {
    expect(reviewMimeType(withVideo({ level: '' }))).toBe('video/mp4; codecs="avc1.640028, mp4a.40.2"');
    expect(reviewMimeType(withVideo({ level: 0 }))).toBe('video/mp4; codecs="avc1.640028, mp4a.40.2"');
  });
  it('an MKV film streams, probed with the video/mp4 string', () => {
    const probe = vi.fn(() => 'probably');
    expect(chooseReviewPlayback({ media: mkv, probe })).toMatchObject({ mode: 'stream', reason: 'server-no-direct', container: 'mkv', mime: 'video/mp4; codecs="avc1.640028, mp4a.40.2"' });
    expect(probe).toHaveBeenCalledWith('video/mp4; codecs="avc1.640028, mp4a.40.2"');
  });
});

describe('chooseReviewPlayback', () => {
  it('plays direct when the server serves the raw part and the browser says probably', () => {
    const probe = vi.fn(() => 'probably');
    expect(chooseReviewPlayback({ media: fixture, probe })).toMatchObject({ mode: 'direct', reason: 'browser-can-play', mime: 'video/mp4; codecs="avc1.640028, mp4a.40.2"' });
    expect(probe).toHaveBeenCalledWith('video/mp4; codecs="avc1.640028, mp4a.40.2"');
  });
  it('keeps the transcode, with the reason, for each refusal in order', () => {
    expect(chooseReviewPlayback({ media: fixture, probe: () => 'probably', fallenBack: true }).reason).toBe('fell-back');
    expect(chooseReviewPlayback({ media: null, probe: () => 'probably' }).reason).toBe('metadata-unavailable');
    expect(chooseReviewPlayback({ media: twoVersions, probe: () => 'probably' }).reason).toBe('multi-part');
    expect(chooseReviewPlayback({ media: fixture, probe: null }).reason).toBe('probe-unavailable');
    expect(chooseReviewPlayback({ media: hi10, probe: () => 'probably' }).reason).toBe('codec-string-unknown');
    expect(chooseReviewPlayback({ media: fixture, probe: () => 'maybe' }).reason).toBe('browser-cannot-play');
    expect(chooseReviewPlayback({ media: fixture, probe: () => '' }).mode).toBe('transcode');
  });
  it('a probe that throws is browser-cannot-play, not a crash', () => {
    expect(chooseReviewPlayback({ media: fixture, probe: () => { throw new Error('x'); } }).reason).toBe('browser-cannot-play');
  });
  it("streams uncapped ('stream') when the server will not serve raw but the browser can decode", () => {
    expect(chooseReviewPlayback({ media: mkv, probe: () => 'probably' })).toMatchObject({ mode: 'stream', reason: 'server-no-direct', container: 'mkv', videoCodec: 'h264', audioCodec: 'aac' });
    expect(chooseReviewPlayback({ media: mkv, probe: () => 'probably', fallenBack: true }).mode).toBe('transcode');
  });
  it('a non-raw film the browser cannot decode keeps the transcode', () => {
    expect(chooseReviewPlayback({ media: mkv, probe: () => 'maybe' })).toMatchObject({ mode: 'transcode', reason: 'browser-cannot-play' });
    expect(chooseReviewPlayback({ media: HEVC, probe: () => 'probably' })).toMatchObject({ mode: 'transcode', reason: 'codec-string-unknown' });
    expect(chooseReviewPlayback({ media: mkv, probe: null }).reason).toBe('probe-unavailable');
  });
  it('lists the reasons, frozen', () => {
    expect(Object.isFrozen(REVIEW_PLAYBACK_REASONS)).toBe(true);
    expect(REVIEW_PLAYBACK_REASONS).toContain('browser-can-play');
  });
});
