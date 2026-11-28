// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { resolveTranscodeCaps, buildClientProfileExtra, canDirectStreamVideo, isHighBitDepthVideo, needsAudioDownmix, expectedConversion } from "../../../../__capabilities/content-catalog/server/adapters/providers/plex/transcodeProfile.mjs";

/**
 * 2026-09-14, plex:697368: AAC-LC 6 channels with `channel_configuration 0` (no
 * standard layout). Plex stream-copied it into DASH and Chromium's MP4 parser
 * rejected the first audio segment, so the film never started.
 */
describe('needsAudioDownmix', () => {
  const audio = (stream) => ({ Media: [{ Part: [{ Stream: [{ streamType: 1, codec: 'h264', bitDepth: 8 }, { streamType: 2, ...stream }] }] }] });

  it('downmixes multichannel AAC that Plex cannot name a layout for', () => {
    expect(needsAudioDownmix(audio({ codec: 'aac', channels: 6 }))).toBe(true);
  });

  it('leaves multichannel AAC with a named layout alone', () => {
    expect(needsAudioDownmix(audio({ codec: 'aac', channels: 6, audioChannelLayout: '5.1(side)' }))).toBe(false);
  });

  it('leaves stereo, non-AAC, and missing audio alone', () => {
    expect(needsAudioDownmix(audio({ codec: 'aac', channels: 2 }))).toBe(false);
    expect(needsAudioDownmix(audio({ codec: 'ac3', channels: 6 }))).toBe(false);
    expect(needsAudioDownmix({ Media: [{ Part: [{ Stream: [{ streamType: 1, codec: 'h264' }] }] }] })).toBe(false);
    expect(needsAudioDownmix(null)).toBe(false);
  });

  it('asks Plex for a two-channel AAC limitation scoped to the audio inside a video session', () => {
    const extra = buildClientProfileExtra({ downmixAudio: true });
    expect(extra.split('+')).toHaveLength(2);
    expect(extra).toContain('add-limitation(scope=videoAudioCodec&scopeName=aac&type=upperBound&name=audio.channels&value=2)');
    expect(buildClientProfileExtra({})).not.toContain('audio.channels');
  });
});

describe('resolveTranscodeCaps', () => {
  it('applies default caps when caller passes nothing', () => {
    const caps = resolveTranscodeCaps({});
    expect(caps).toEqual({ maxVideoBitrate: 8000, maxResolution: '1080', maxFrameRate: 30 });
  });

  it('lets an explicit lower bitrate win but never raises above the default ceiling', () => {
    expect(resolveTranscodeCaps({ maxVideoBitrate: 4000 }).maxVideoBitrate).toBe(4000);
    expect(resolveTranscodeCaps({ maxVideoBitrate: 50000 }).maxVideoBitrate).toBe(8000);
  });

  it('passes through an explicit resolution', () => {
    expect(resolveTranscodeCaps({ maxResolution: '720' }).maxResolution).toBe('720');
  });

  it('clamps an explicit frame rate above the default ceiling down to the cap', () => {
    expect(resolveTranscodeCaps({ maxFrameRate: 60 }).maxFrameRate).toBe(30);
  });

  it('lets an explicit lower frame rate pass through', () => {
    expect(resolveTranscodeCaps({ maxFrameRate: 24 }).maxFrameRate).toBe(24);
  });

  it('falls back to the default bitrate when given a non-finite value', () => {
    expect(resolveTranscodeCaps({ maxVideoBitrate: 'abc' }).maxVideoBitrate).toBe(8000);
  });
});

describe('buildClientProfileExtra', () => {
  it('appends a frame-rate upper-bound limitation to the codec advertisement', () => {
    const extra = buildClientProfileExtra({ maxFrameRate: 30 });
    expect(extra).toContain('videoCodec=h264,hevc');
    expect(extra).toContain('add-limitation(scope=videoCodec&scopeName=*&type=upperBound&name=video.frameRate&value=30)');
    // The two clauses are '+'-joined within the single X-Plex-Client-Profile-Extra value.
    expect(extra.split('+')).toHaveLength(2);
  });

  it('omits the limitation when no frame rate cap is given', () => {
    const extra = buildClientProfileExtra({});
    expect(extra).not.toContain('frameRate');
    expect(extra.split('+')).toHaveLength(1);
  });
});

import { canDirectPlayH264 } from "../../../../__capabilities/content-catalog/server/adapters/providers/plex/transcodeProfile.mjs";

describe('canDirectPlayH264', () => {
  const h264Media = {
    Media: [{ container: 'mp4', videoCodec: 'h264', audioCodec: 'aac',
              Part: [{ container: 'mp4', key: '/library/parts/1/file.mp4' }] }]
  };

  it('allows direct play for h264/aac/mp4', () => {
    expect(canDirectPlayH264(h264Media)).toBe(true);
  });

  it('rejects non-h264 video (the VP9/AV1 mismatch class)', () => {
    expect(canDirectPlayH264({ Media: [{ container: 'webm', videoCodec: 'vp9', audioCodec: 'opus', Part: [{ container: 'webm' }] }] })).toBe(false);
    expect(canDirectPlayH264({ Media: [{ container: 'mkv', videoCodec: 'av1', audioCodec: 'aac', Part: [{ container: 'mkv' }] }] })).toBe(false);
  });

  it('rejects non-mp4 containers and non-aac audio', () => {
    expect(canDirectPlayH264({ Media: [{ container: 'mkv', videoCodec: 'h264', audioCodec: 'aac', Part: [{ container: 'mkv' }] }] })).toBe(false);
    expect(canDirectPlayH264({ Media: [{ container: 'mp4', videoCodec: 'h264', audioCodec: 'ac3', Part: [{ container: 'mp4' }] }] })).toBe(false);
  });

  it('rejects missing/empty metadata', () => {
    expect(canDirectPlayH264(null)).toBe(false);
    expect(canDirectPlayH264({})).toBe(false);
  });
});

// Regression guard for the 2026-09-12 stall: a 10-bit HEVC source was reported as
// direct-streamable, which makes PlexAdapter drop the transcode caps. Plex then
// re-encoded it anyway, uncapped (CRF 16 / 20 Mbps), at ~0.5x realtime.
describe('canDirectStreamVideo bit-depth gate', () => {
  const media = (overrides = {}) => ({
    videoCodec: 'hevc',
    Part: [{ Stream: [{ streamType: 1, codec: 'hevc', bitDepth: 8, profile: 'main' }] }],
    ...overrides,
  });

  it('allows 8-bit hevc to direct-stream', () => {
    expect(canDirectStreamVideo({ Media: [media()] })).toBe(true);
  });

  it('allows 8-bit h264 to direct-stream', () => {
    expect(canDirectStreamVideo({
      Media: [media({ videoCodec: 'h264', Part: [{ Stream: [{ streamType: 1, bitDepth: 8 }] }] })],
    })).toBe(true);
  });

  it('refuses 10-bit hevc (Main 10) — Plex re-encodes it, so caps must stay on', () => {
    expect(canDirectStreamVideo({
      Media: [media({
        videoProfile: 'main 10',
        Part: [{ Stream: [{ streamType: 1, codec: 'hevc', bitDepth: 10, profile: 'main 10' }] }],
      })],
    })).toBe(false);
  });

  it('refuses 10-bit h264 (Hi10P)', () => {
    expect(canDirectStreamVideo({
      Media: [media({
        videoCodec: 'h264',
        Part: [{ Stream: [{ streamType: 1, bitDepth: 10, profile: 'high 10' }] }],
      })],
    })).toBe(false);
  });

  it('falls back to the profile string when bitDepth is absent', () => {
    expect(isHighBitDepthVideo({ videoProfile: 'main 10', Part: [{ Stream: [{ streamType: 1 }] }] })).toBe(true);
    expect(isHighBitDepthVideo({ videoProfile: 'main', Part: [{ Stream: [{ streamType: 1 }] }] })).toBe(false);
    expect(isHighBitDepthVideo({ videoProfile: 'high', Part: [{ Stream: [{ streamType: 1 }] }] })).toBe(false);
  });

  it('does not mistake an 8-bit profile that merely contains digits for 10-bit', () => {
    expect(isHighBitDepthVideo({ videoProfile: 'high 4:2:2', Part: [{ Stream: [{ streamType: 1, bitDepth: 8 }] }] })).toBe(false);
  });

  it('still refuses codecs that are never copyable, regardless of depth', () => {
    expect(canDirectStreamVideo({ Media: [media({ videoCodec: 'av1' })] })).toBe(false);
    expect(canDirectStreamVideo({ Media: [media({ videoCodec: 'vp9' })] })).toBe(false);
  });
});

/**
 * What the play response tells the client about delivery, so the automatic
 * quality ladder (shared/contracts/media/qualityLadder.mjs) runs only where a
 * lower rung can make the encode cheaper. 2026-11-27, plex:778763: HEVC Main 10
 * 1080p MKV, re-encoded at ~0.68x real time.
 */
describe('expectedConversion', () => {
  const item = ({ videoCodec, audioCodec = 'aac', container = 'mp4', bitDepth = 8, profile }) => ({
    Media: [{ videoCodec, audioCodec, container, Part: [{ container, Stream: [{ streamType: 1, codec: videoCodec, bitDepth, profile }, { streamType: 2, codec: audioCodec, channels: 2 }] }] }],
  });
  const mainTen = item({ videoCodec: 'hevc', audioCodec: 'eac3', container: 'mkv', bitDepth: 10, profile: 'main 10' });

  it('a 10-bit HEVC source is a video re-encode (the 2026-11-27 film)', () => {
    expect(expectedConversion(mainTen, { protocol: 'hls' })).toBe('video');
  });
  it('an h264/aac mp4 plays the original file', () => {
    expect(expectedConversion(item({ videoCodec: 'h264' }), { protocol: 'hls' })).toBe('none');
  });
  it('an 8-bit HEVC mkv copies its video (remux)', () => {
    expect(expectedConversion(item({ videoCodec: 'hevc', audioCodec: 'eac3', container: 'mkv' }), { protocol: 'hls' })).toBe('remux');
  });
  it('DASH never copies video, so a copyable source is still an encode', () => {
    expect(expectedConversion(item({ videoCodec: 'hevc', audioCodec: 'eac3', container: 'mkv' }), { protocol: 'dash' })).toBe('video');
  });
  it('explicit caps force an encode', () => {
    expect(expectedConversion(item({ videoCodec: 'h264' }), { protocol: 'hls', quality: { maxResolution: '720' } })).toBe('video');
    expect(expectedConversion(item({ videoCodec: 'h264' }), { protocol: 'hls', quality: { transcode: 'force' } })).toBe('video');
  });
  it('unknown media is reported as unknown, not guessed', () => {
    expect(expectedConversion(null, { protocol: 'hls' })).toBe(null);
    expect(expectedConversion({ Media: [] }, { protocol: 'hls' })).toBe(null);
  });
});
