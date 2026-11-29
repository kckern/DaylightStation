import { describe, it, expect, vi } from 'vitest';
import { PlexAdapter } from "./PlexAdapter.mjs";

// A screen that levels loudness (screen config `audio.leveling`) takes the
// programme loudness Plex declares instead of measuring it: Plex stamps
// `loudness` (LUFS) on an audio stream it has analysed.
function adapter() {
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
  return new PlexAdapter({ host: 'http://plex.test:32400', token: 't', logger }, { httpClient: { get: vi.fn(), post: vi.fn() }, logger });
}
const film = (streams) => ({
  ratingKey: '662169', type: 'movie', title: 'A film', duration: 5895000,
  Media: [{ videoCodec: 'h264', audioCodec: 'aac', container: 'mp4', videoProfile: 'high', bitrate: 4000, width: 1920, height: 1080,
    Part: [{ id: 9, key: '/library/parts/9/1/file.mp4', file: '/data/f.mp4', container: 'mp4', Stream: streams }] }],
});

describe('Plex declared loudness', () => {
  it('carries the selected audio stream\'s loudness as metadata.loudness', () => {
    const item = adapter()._toPlayableItem(film([
      { streamType: 1, id: 1 },
      { streamType: 2, id: 2, loudness: '-27.1' },
      { streamType: 2, id: 3, selected: true, loudness: '-23.4' },
    ]));
    expect(item.metadata.loudness).toBe(-23.4);
  });

  it('the first audio stream when none is selected; nothing when Plex never analysed it', () => {
    expect(adapter()._toPlayableItem(film([{ streamType: 2, id: 2, loudness: '-19' }])).metadata.loudness).toBe(-19);
    expect(adapter()._toPlayableItem(film([{ streamType: 2, id: 2 }])).metadata.loudness).toBeUndefined();
    expect(adapter()._toPlayableItem(film(undefined)).metadata.loudness).toBeUndefined();
  });
});
