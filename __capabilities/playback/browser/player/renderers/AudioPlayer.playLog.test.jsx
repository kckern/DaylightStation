import React from 'react';
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AudioPlayer } from './AudioPlayer.jsx';
import { useCommonMediaController } from '../hooks/useCommonMediaController.js';
import { DaylightAPI } from '../../../../../frontend/src/lib/api.mjs';

vi.mock('../../../../../frontend/src/lib/api.mjs', () => ({ DaylightAPI: vi.fn().mockResolvedValue({}) }));

beforeEach(() => {
  vi.useFakeTimers();
  DaylightAPI.mockClear();
  useCommonMediaController.__appliedStartByKey = Object.create(null);
  useCommonMediaController.__lastPosByKey = Object.create(null);
  useCommonMediaController.__lastSeekByKey = Object.create(null);
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); });

// What GET api/v1/play/plex:<track> answers for a Plex track (PlayResponseService):
// no top-level `type` (the Plex PlayableItem carries none), the artist as the legacy
// `grandparentTitle`, and the album only in `metadata.album` (a track has no parentTitle).
const plexTrack = {
  id: 'plex:9001', assetId: 'plex:9001', plex: '9001',
  title: 'Test Song', mediaUrl: '/api/v1/proxy/plex/stream/9001', mediaType: 'audio', format: 'audio',
  duration: 200, grandparentTitle: 'Test Artist',
  metadata: { type: 'track', artist: 'Test Artist', albumArtist: 'Test Artist', album: 'Test Album',
    albumId: '9000', artistId: '8000', grandparentTitle: 'Test Artist' },
};

function mount(media) {
  const view = render(<AudioPlayer media={media} advance={vi.fn()} clear={() => {}} />);
  const node = view.container.querySelector('audio');
  Object.defineProperties(node, {
    currentTime: { configurable: true, writable: true, value: 0 },
    duration: { configurable: true, value: media.duration },
    readyState: { configurable: true, value: 4 },
    paused: { configurable: true, value: false },
    ended: { configurable: true, writable: true, value: false },
  });
  act(() => { node.dispatchEvent(new Event('durationchange')); node.dispatchEvent(new Event('loadedmetadata')); });
  return { ...view, node };
}
const tick = (node, seconds) => act(() => {
  node.currentTime = seconds;
  node.dispatchEvent(new Event('timeupdate'));
});
const playLogs = () => DaylightAPI.mock.calls.filter(([path]) => path === 'api/v1/play/log').map(([, body]) => body);

describe('a Plex track reported from the shared AudioPlayer', () => {
  it('names its own source, so the server can look the track up', () => {
    const { node } = mount(plexTrack);
    tick(node, 30);
    expect(playLogs()).toHaveLength(1);
    expect(playLogs()[0]).toMatchObject({ type: 'plex', assetId: 'plex:9001' });
  });

  it('carries a title with the album, never "undefined"', () => {
    const { node } = mount(plexTrack);
    tick(node, 30);
    expect(playLogs()[0].title).toBe('Test Song (Test Artist - Test Album)');
  });

  it('keeps a local file reported as files', () => {
    const { node } = mount({ id: 'files:audio/test.mp3', assetId: 'files:audio/test.mp3', title: 'Local file',
      mediaUrl: '/test.mp3', mediaType: 'audio', format: 'audio', duration: 200 });
    tick(node, 30);
    expect(playLogs()[0]).toMatchObject({ type: 'files', title: 'Local file' });
  });
});

describe('other sources reported from the shared AudioPlayer', () => {
  it('a Libby part reports libby', () => {
    const { node } = mount({ id: 'libby:loan/c1/t1/part/p1', assetId: 'libby:loan/c1/t1/part/p1', title: 'Part 1',
      mediaUrl: '/libby/part', mediaType: 'audio', format: 'audio', duration: 200,
      metadata: { type: 'track', provider: 'libby', parentTitle: 'Test Book' } });
    tick(node, 30);
    expect(playLogs()[0]).toMatchObject({ type: 'libby' });
  });
  it('an Audiobookshelf book still reports files', () => {
    const { node } = mount({ id: 'abs:book-1', assetId: 'abs:book-1', title: 'Test Book',
      mediaUrl: '/abs/items/book-1/file/1', mediaType: 'audio', format: 'audio', duration: 200 });
    tick(node, 30);
    expect(playLogs()[0]).toMatchObject({ type: 'files' });
  });
});
