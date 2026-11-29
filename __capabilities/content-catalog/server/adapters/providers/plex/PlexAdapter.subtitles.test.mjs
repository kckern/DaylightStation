import { describe, expect, it, vi } from 'vitest';
import { PlexAdapter } from './PlexAdapter.mjs';

// Sidecar subtitles: the text of a TEXT subtitle stream, read from Plex's
// /library/streams/:id (verified read-only 2026-11-28 on plex:655577 stream
// 1444228: 200, 27 394 bytes of SubRip). Image subtitles are refused here —
// they keep the burn path. Streams mirror that item's real metadata.
const STREAMS = [
  { id: 1444225, streamType: 1, codec: 'hevc' },
  { id: 1444226, streamType: 2, codec: 'aac', languageCode: 'jpn' },
  { id: 1444227, streamType: 3, codec: 'pgs', languageCode: 'eng', displayTitle: 'English', index: 2 },
  { id: 1444228, streamType: 3, codec: 'srt', format: 'srt', key: '/library/streams/1444228', languageCode: 'eng', displayTitle: 'English' },
  { id: 1444231, streamType: 3, codec: 'ass', languageCode: 'eng', index: 3 },
];
const METADATA = { MediaContainer: { Metadata: [{ ratingKey: '655577', Media: [{ Part: [{ id: 825811, Stream: STREAMS }] }] }] } };

function setup({ streamBody = Buffer.from('1\n00:00:01,000 --> 00:00:02,000\nhi\n'), streamStatus = 200 } = {}) {
  const httpClient = {
    get: vi.fn(async (url) => {
      if (url.includes('/library/metadata/')) return { status: 200, data: METADATA };
      if (url.includes('/library/streams/')) {
        if (streamStatus >= 400) { const e = new Error('boom'); e.response = { status: streamStatus }; throw e; }
        return { status: streamStatus, data: streamBody };
      }
      throw new Error(`unexpected ${url}`);
    }),
    put: vi.fn(), post: vi.fn(),
  };
  const logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn() };
  const plex = new PlexAdapter({ host: 'http://plex.test:32400', token: 'tok', protocol: 'hls', logger }, { httpClient, logger });
  return { plex, httpClient, logger };
}

describe('PlexAdapter.getSubtitleStream', () => {
  it('reads an external SubRip from /library/streams/:id with the token server-side', async () => {
    const { plex, httpClient } = setup();
    const result = await plex.getSubtitleStream('655577', '1444228');
    expect(result).toMatchObject({ kind: 'found', codec: 'srt', external: true, language: 'eng' });
    expect(result.bytes.toString()).toContain('00:00:01,000');
    const streamCall = httpClient.get.mock.calls.find(([u]) => u.includes('/library/streams/'));
    expect(streamCall[0]).toBe('http://plex.test:32400/library/streams/1444228?X-Plex-Token=tok');
    expect(streamCall[1]).toMatchObject({ responseType: 'arraybuffer', timeout: 15000 });
    // Read-only: never selects streams or starts a transcode.
    expect(httpClient.put).not.toHaveBeenCalled();
    expect(httpClient.get.mock.calls.some(([u]) => u.includes('/transcode/'))).toBe(false);
  });

  it('gives an embedded text stream (no key) a longer extraction budget', async () => {
    const { plex, httpClient } = setup();
    const result = await plex.getSubtitleStream('655577', '1444231');
    expect(result).toMatchObject({ kind: 'found', codec: 'ass', external: false });
    expect(httpClient.get.mock.calls.at(-1)[1]).toMatchObject({ timeout: 30000 });
  });

  it('refuses an image subtitle without touching the stream', async () => {
    const { plex, httpClient } = setup();
    expect(await plex.getSubtitleStream('655577', '1444227')).toEqual({ kind: 'unsupported', reason: 'image-subtitle' });
    expect(httpClient.get.mock.calls.some(([u]) => u.includes('/library/streams/'))).toBe(false);
  });

  it('refuses a stream that is not a subtitle of this item', async () => {
    const { plex } = setup();
    expect(await plex.getSubtitleStream('655577', '1444226')).toMatchObject({ kind: 'not_found' });
    expect(await plex.getSubtitleStream('655577', '999')).toMatchObject({ kind: 'not_found' });
  });

  it('reports a failed read as transient, a 404 as not found', async () => {
    expect(await setup({ streamStatus: 503 }).plex.getSubtitleStream('655577', '1444228')).toMatchObject({ kind: 'transient' });
    expect(await setup({ streamStatus: 404 }).plex.getSubtitleStream('655577', '1444228')).toMatchObject({ kind: 'not_found' });
  });
});
