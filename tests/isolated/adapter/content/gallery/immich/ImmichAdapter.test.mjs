import { vi, describe, test, expect, beforeEach } from 'vitest';
import { ImmichAdapter } from "../../../../../../__capabilities/content-catalog/server/adapters/providers/gallery/immich/ImmichAdapter.mjs";
import { toQueueItem } from "../../../../../../__capabilities/playback/server/api/queue.mjs";
import { createContentTimeline, validateMovieCompletion, readContentPosition } from "../../../../../../__capabilities/playback/browser/player/lib/recovery/contentTimeline.js";

describe('ImmichAdapter', () => {
  const mockHttpClient = {
    get: vi.fn(),
    post: vi.fn()
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('constructor', () => {
    test('resolves tag names and retrieves every page without date constraints', async () => {
      mockHttpClient.get.mockResolvedValue({ data: [{ id: 'tag-id', value: 'MiloBirthday' }] });
      mockHttpClient.post
        .mockResolvedValueOnce({ data: { assets: { items: [{ id: 'a', type: 'IMAGE', originalFileName: 'a.jpg' }], nextPage: '2' } } })
        .mockResolvedValueOnce({ data: { assets: { items: [{ id: 'b', type: 'IMAGE', originalFileName: 'b.jpg' }], nextPage: null } } });
      const adapter = new ImmichAdapter({ host: 'http://immich', apiKey: 'key' }, { httpClient: mockHttpClient });
      const result = await adapter.search({ tags: ['MiloBirthday'] });
      expect(result.items.map(i => i.id)).toEqual(['immich:a', 'immich:b']);
      expect(mockHttpClient.post.mock.calls[0][1]).toMatchObject({ tagIds: ['tag-id'], page: 1 });
      expect(mockHttpClient.post.mock.calls[1][1]).toMatchObject({ tagIds: ['tag-id'], page: 2 });
      expect(mockHttpClient.post.mock.calls[0][1]).not.toHaveProperty('takenAfter');
    });

    test('a named instance searches person ids across every page under its own prefix and proxy', async () => {
      mockHttpClient.post
        .mockResolvedValueOnce({ data: { assets: { items: [{ id: 'a', type: 'IMAGE', originalFileName: 'a.jpg' }], nextPage: '2' } } })
        .mockResolvedValueOnce({ data: { assets: { items: [{ id: 'b', type: 'IMAGE', originalFileName: 'b.jpg' }], nextPage: null } } });
      const adapter = new ImmichAdapter(
        { source: 'familyphotos', host: 'http://family', apiKey: 'key' },
        { httpClient: mockHttpClient }
      );
      const result = await adapter.search({ personIds: ['person-1'] });
      expect(result.items.map(i => i.id)).toEqual(['familyphotos:a', 'familyphotos:b']);
      expect(result.items[0].source).toBe('familyphotos');
      expect(result.items[0].mediaUrl).toBe('/api/v1/proxy/familyphotos/assets/a/thumbnail?size=preview');
      expect(mockHttpClient.post.mock.calls[0][1]).toMatchObject({ personIds: ['person-1'], page: 1, withPeople: true });
      expect(mockHttpClient.post.mock.calls[1][1]).toMatchObject({ personIds: ['person-1'], page: 2 });
    });

    test('an unknown tag never falls back to an unfiltered library search', async () => {
      mockHttpClient.get.mockResolvedValue({ data: [] });
      const adapter = new ImmichAdapter({ host: 'http://immich', apiKey: 'key' }, { httpClient: mockHttpClient });
      expect((await adapter.search({ tags: ['Missing'] })).items).toEqual([]);
      expect(mockHttpClient.post).not.toHaveBeenCalled();
    });

    test('has correct source and prefixes', () => {
      const adapter = new ImmichAdapter(
        { host: 'http://localhost:2283', apiKey: 'test-key' },
        { httpClient: mockHttpClient }
      );
      expect(adapter.source).toBe('immich');
      expect(adapter.prefixes).toContainEqual({ prefix: 'immich' });
    });

    test('throws error when host is missing', () => {
      expect(() => new ImmichAdapter({}, { httpClient: mockHttpClient }))
        .toThrow('ImmichAdapter requires host');
    });
  });

  describe('getItem', () => {
    test('returns ListableItem for image asset', async () => {
      mockHttpClient.get.mockResolvedValue({
        data: {
          id: 'abc-123',
          type: 'IMAGE',
          originalFileName: 'beach.jpg',
          localDateTime: '2025-12-25T18:00:00.000Z',
          width: 1920,
          height: 1080,
          thumbhash: 'abc',
          isFavorite: false,
          exifInfo: {
            dateTimeOriginal: '2025-12-25T10:00:00Z',
            city: 'Seattle',
            timeZone: 'America/Los_Angeles'
          }
        }
      });

      const adapter = new ImmichAdapter(
        { host: 'http://localhost:2283', apiKey: 'test-key' },
        { httpClient: mockHttpClient }
      );

      const result = await adapter.getItem('immich:abc-123');

      expect(result.id).toBe('immich:abc-123');
      expect(result.source).toBe('immich');
      expect(result.title).toBe('beach.jpg');
      expect(result.itemType).toBe('leaf');
      expect(result.thumbnail).toBe('/api/v1/proxy/immich/assets/abc-123/thumbnail');
      expect(result.metadata.localDateTime).toBe('2025-12-25T18:00:00.000Z');
      expect(result.metadata.captureTimeZone).toBe('America/Los_Angeles');
    });

    test('returns PlayableItem for video asset', async () => {
      mockHttpClient.get.mockResolvedValue({
        data: {
          id: 'video-123',
          type: 'VIDEO',
          originalFileName: '2018-10-08 16.08.28.mp4',
          duration: '00:01:30.000',
          localDateTime: '2018-10-08T07:09:20.000Z',
          exifInfo: { timeZone: 'UTC', dateTimeOriginal: '2018-10-08T07:09:20.000Z' },
          width: 1920,
          height: 1080
        }
      });

      const adapter = new ImmichAdapter(
        { host: 'http://localhost:2283', apiKey: 'test-key' },
        { httpClient: mockHttpClient }
      );

      const result = await adapter.getItem('immich:video-123');

      expect(result.id).toBe('immich:video-123');
      expect(result.mediaType).toBe('video');
      expect(result.duration).toBe(90);
      expect(result.mediaUrl).toBe('/api/v1/proxy/immich/assets/video-123/video/playback');
      expect(result.metadata.localDateTime).toBe('2018-10-08T16:08:28');
      expect(result.metadata.captureTimeZone).toBe('UTC');
    });

    // A queued Immich video plays straight from its queue entry (SinglePlayer's
    // resolved-Immich direct path skips /play), so describePlayback never runs:
    // the item itself carries its whole-file timeline into the queue entry.
    test('a video carries its whole-file timeline into the queue entry, so it reaches content-end', async () => {
      mockHttpClient.get.mockResolvedValue({ data: { id: 'x', type: 'VIDEO', originalFileName: 'x.mp4', duration: '00:00:30.000' } });
      const adapter = new ImmichAdapter({ host: 'http://localhost:2283', apiKey: 'test-key' }, { httpClient: mockHttpClient });
      const item = await adapter.getItem('immich:x');
      expect(item.contentTimeline).toEqual({
        expectedEndSeconds: 30, provenance: 'catalog', clipStartSeconds: null, clipEndSeconds: null,
        rendererStartSeconds: 0, contentStartSeconds: 0,
      });
      const entry = toQueueItem(item);
      expect(entry).toMatchObject({ contentId: 'immich:x', format: 'video', duration: 30 });
      // As SinglePlayer builds it for the direct path (withTracks).
      const t = entry.contentTimeline;
      const timeline = createContentTimeline({ catalogDurationSeconds: t.expectedEndSeconds, rendererStartSeconds: t.rendererStartSeconds, contentStartSeconds: t.contentStartSeconds });
      expect(readContentPosition(12, timeline)).toBe(12);
      expect(validateMovieCompletion({ timeline, nativeSeconds: 29.6 })).toEqual({ complete: true, reason: 'content-end' });
    });

    test('an image carries no timeline', async () => {
      mockHttpClient.get.mockResolvedValue({ data: { id: 'p', type: 'IMAGE', originalFileName: 'p.jpg' } });
      const adapter = new ImmichAdapter({ host: 'http://localhost:2283', apiKey: 'test-key' }, { httpClient: mockHttpClient });
      const item = await adapter.getItem('immich:p');
      expect(item.contentTimeline).toBeUndefined();
    });

    test('returns null for non-existent asset', async () => {
      mockHttpClient.get.mockRejectedValue(new Error('Not found'));

      const adapter = new ImmichAdapter(
        { host: 'http://localhost:2283', apiKey: 'test-key' },
        { httpClient: mockHttpClient }
      );

      const result = await adapter.getItem('immich:not-found');
      expect(result).toBeNull();
    });
  });

  describe('getList', () => {
    test('returns albums when id is empty', async () => {
      mockHttpClient.get.mockResolvedValue({
        data: [
          { id: 'album-1', albumName: 'Vacation', assetCount: 50, albumThumbnailAssetId: 'thumb-1' },
          { id: 'album-2', albumName: 'Family', assetCount: 100, albumThumbnailAssetId: 'thumb-2' }
        ]
      });

      const adapter = new ImmichAdapter(
        { host: 'http://localhost:2283', apiKey: 'test-key' },
        { httpClient: mockHttpClient }
      );

      const result = await adapter.getList('');

      expect(result).toHaveLength(2);
      expect(result[0].id).toBe('immich:album:album-1');
      expect(result[0].title).toBe('Vacation');
      expect(result[0].itemType).toBe('container');
      expect(result[0].childCount).toBe(50);
    });

    test('returns assets for album id', async () => {
      mockHttpClient.get.mockResolvedValue({
        data: {
          id: 'album-1',
          albumName: 'Vacation',
          assets: [
            { id: 'asset-1', type: 'IMAGE', originalFileName: 'photo1.jpg' },
            { id: 'asset-2', type: 'VIDEO', originalFileName: 'video1.mp4', duration: '00:00:30.000' }
          ]
        }
      });

      const adapter = new ImmichAdapter(
        { host: 'http://localhost:2283', apiKey: 'test-key' },
        { httpClient: mockHttpClient }
      );

      const result = await adapter.getList('immich:album:album-1');

      expect(result).toHaveLength(2);
      expect(result[0].id).toBe('immich:asset-1');
      expect(result[1].id).toBe('immich:asset-2');
    });
  });

  describe('getViewable', () => {
    test('returns DisplayableItem for image', async () => {
      mockHttpClient.get.mockResolvedValue({
        data: {
          id: 'abc-123',
          type: 'IMAGE',
          originalFileName: 'photo.jpg',
          originalMimeType: 'image/jpeg',
          width: 4000,
          height: 3000,
          exifInfo: { iso: 200, city: 'Seattle' },
          people: [{ id: 'p1', name: 'User_2' }]
        }
      });

      const adapter = new ImmichAdapter(
        { host: 'http://localhost:2283', apiKey: 'test-key' },
        { httpClient: mockHttpClient }
      );

      const result = await adapter.getViewable('immich:abc-123');

      expect(result.id).toBe('immich:abc-123');
      // Display renditions come from ?size=preview, not /original: originals
      // are often HEIC, which only Safari decodes, so /original rendered blank
      // on our surfaces. See ImmichAdapter#displayImageUrl.
      expect(result.imageUrl).toBe('/api/v1/proxy/immich/assets/abc-123/thumbnail?size=preview');
      expect(result.thumbnail).toBe('/api/v1/proxy/immich/assets/abc-123/thumbnail');
      expect(result.width).toBe(4000);
      expect(result.height).toBe(3000);
      expect(result.mimeType).toBe('image/jpeg');
      expect(result.isDisplayable()).toBe(true);
    });
  });

  describe('search', () => {
    test('searches with people filter', async () => {
      // Mock getPeople for name->ID resolution
      mockHttpClient.get.mockResolvedValueOnce({
        data: [
          { id: 'person-1', name: 'User_2' },
          { id: 'person-2', name: 'User_3' }
        ]
      });

      // Mock searchMetadata
      mockHttpClient.post.mockResolvedValue({
        data: {
          assets: {
            items: [{ id: 'abc-123', type: 'IMAGE', originalFileName: 'photo.jpg' }],
            total: 1
          }
        }
      });

      const adapter = new ImmichAdapter(
        { host: 'http://localhost:2283', apiKey: 'test-key' },
        { httpClient: mockHttpClient }
      );

      const result = await adapter.search({ people: ['User_2'], mediaType: 'image' });

      expect(result.items).toHaveLength(1);
      expect(result.total).toBe(1);
      expect(mockHttpClient.post).toHaveBeenCalledWith(
        expect.stringContaining('/api/search/metadata'),
        expect.objectContaining({ personIds: ['person-1'], type: 'IMAGE' }),
        expect.any(Object)
      );
    });
  });

  describe('free-text asset search', () => {
    // `/api/search/metadata` has no `query` field. Sending one narrowed
    // nothing — Immich dropped it and answered with the newest N assets, so
    // every search returned the same recent photos no matter what was typed.
    test('sends free text as originalFileName, never as query', async () => {
      mockHttpClient.get.mockResolvedValue({ data: [] });
      mockHttpClient.post.mockResolvedValue({ data: { assets: { items: [], total: 0 } } });
      const adapter = new ImmichAdapter(
        { host: 'http://localhost:2283', apiKey: 'test-key' },
        { httpClient: mockHttpClient }
      );

      await adapter.search({ text: 'esther' });

      const metadataCall = mockHttpClient.post.mock.calls
        .find(([url]) => url.includes('/api/search/metadata'));
      expect(metadataCall).toBeDefined();
      expect(metadataCall[1].originalFileName).toBe('esther');
      expect(metadataCall[1]).not.toHaveProperty('query');
    });
  });

  describe('search date + enrichment passthrough', () => {
    test('forwards takenAfter/takenBefore and withExif/withPeople to Immich', async () => {
      mockHttpClient.post.mockResolvedValue({ data: { assets: { items: [], total: 0 } } });
      const adapter = new ImmichAdapter(
        { host: 'http://localhost:2283', apiKey: 'test-key' },
        { httpClient: mockHttpClient }
      );

      // Shape the adapter receives AFTER ContentQueryService translation (no text → assets-only path).
      await adapter.search({
        takenAfter: '2025-12-25',
        takenBefore: '2025-12-26',
        withExif: true,
        withPeople: true,
      });

      expect(mockHttpClient.post).toHaveBeenCalledTimes(1);
      const [url, body] = mockHttpClient.post.mock.calls[0];
      expect(url).toContain('/api/search/metadata');
      expect(body.takenAfter).toBe('2025-12-25');
      expect(body.takenBefore).toBe('2025-12-26');
      expect(body.withExif).toBe(true);
      expect(body.withPeople).toBe(true);
    });
  });

  describe('getSearchCapabilities', () => {
    test('returns supported search fields', () => {
      const adapter = new ImmichAdapter(
        { host: 'http://localhost:2283', apiKey: 'test-key' },
        { httpClient: mockHttpClient }
      );

      const caps = adapter.getSearchCapabilities();

      // Production returns { canonical: [...], specific: [...] } — not a flat array
      expect(caps.canonical).toContain('text');
      expect(caps.canonical).toContain('person');
      expect(caps.canonical).toContain('time');
      expect(caps.canonical).toContain('mediaType');
      expect(caps.canonical).toContain('favorites');
      expect(caps.specific).toContain('location');
      expect(caps.specific).toContain('tags');
    });
  });

  describe('getStoragePath', () => {
    test('returns immich as storage path', async () => {
      const adapter = new ImmichAdapter(
        { host: 'http://localhost:2283', apiKey: 'test-key' },
        { httpClient: mockHttpClient }
      );

      const result = await adapter.getStoragePath('abc-123');
      expect(result).toBe('immich');
    });
  });

  describe('curated exif block', () => {
    const FULL_EXIF = {
      dateTimeOriginal: '2025-12-25T15:11:57.000Z',
      city: 'Lakeland South', state: 'Washington', country: 'United States of America',
      latitude: 47.292154, longitude: -122.310757,
      make: 'samsung', model: 'Galaxy S24', lensModel: null,
      fNumber: 1.8, iso: 160, exposureTime: '1/120', focalLength: 5.4,
      fileSizeInByte: 123456, orientation: '1', projectionType: null, // noise — must be dropped
    };

    test('getItem maps a curated exif subset (and drops noise fields)', async () => {
      mockHttpClient.get.mockResolvedValue({
        data: { id: 'abc-123', type: 'IMAGE', originalFileName: 'beach.jpg', width: 4624, height: 2604, exifInfo: FULL_EXIF, people: [] }
      });
      const adapter = new ImmichAdapter(
        { host: 'http://localhost:2283', apiKey: 'test-key' },
        { httpClient: mockHttpClient }
      );

      const result = await adapter.getItem('immich:abc-123');
      const exif = result.metadata.exif;

      expect(exif).toMatchObject({
        capturedAt: '2025-12-25T15:11:57.000Z',
        city: 'Lakeland South', state: 'Washington', country: 'United States of America',
        latitude: 47.292154, longitude: -122.310757,
        make: 'samsung', model: 'Galaxy S24',
        fNumber: 1.8, iso: 160, exposureTime: '1/120', focalLength: 5.4,
      });
      // Noise fields must NOT appear in the curated block.
      expect(exif.fileSizeInByte).toBeUndefined();
      expect(exif.projectionType).toBeUndefined();
    });

    test('omits exif block entirely when Immich returns no exifInfo', async () => {
      mockHttpClient.get.mockResolvedValue({
        data: { id: 'no-exif', type: 'IMAGE', originalFileName: 'x.jpg', width: 1, height: 1 }
      });
      const adapter = new ImmichAdapter(
        { host: 'http://localhost:2283', apiKey: 'test-key' },
        { httpClient: mockHttpClient }
      );
      const result = await adapter.getItem('immich:no-exif');
      expect(result.metadata.exif).toBeUndefined();
    });
  });

  // 2026-11-27: every text search fetched the people list with one statistics
  // request per named person (~145), plus every tag and album: 1.6 s cold, so
  // the first search after a restart missed the 3 s budget. The lists are
  // loaded once (prepareSearch at boot) and reused.
  describe('search name lists', () => {
    test('prepareSearch loads people, tags and albums once; searches reuse them', async () => {
      mockHttpClient.get.mockImplementation(async (url) => {
        if (url.endsWith('/api/people')) return { data: { people: [{ id: 'p-1', name: 'Hymn Choir' }] } };
        if (url.includes('/statistics')) return { data: { assets: 12 } };
        if (url.endsWith('/api/tags')) return { data: [{ id: 't-1', name: 'hymnal' }] };
        if (url.endsWith('/api/albums')) return { data: [{ id: 'al-1', albumName: 'Hymn night', assetCount: 3 }] };
        throw new Error(`unexpected ${url}`);
      });
      mockHttpClient.post.mockResolvedValue({ data: { assets: { items: [], nextPage: null } } });
      const adapter = new ImmichAdapter({ host: 'http://immich', apiKey: 'key' }, { httpClient: mockHttpClient });

      expect(await adapter.prepareSearch()).toEqual({ entries: 3 });
      mockHttpClient.get.mockClear();

      const first = await adapter.search({ text: 'hymn' });
      await adapter.search({ text: 'choir' });
      expect(mockHttpClient.get).not.toHaveBeenCalled();
      expect(first.items.map((i) => i.title)).toEqual(['Hymn Choir', 'hymnal', 'Hymn night']);
    });
  });
});
