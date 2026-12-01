import { describe, expect, it, vi } from 'vitest';
import { ContentAccessService } from "./ContentAccessService.mjs";

describe('ContentAccessService', () => {
  it('resolves display metadata without exposing the adapter to HTTP', async () => {
    const contentCatalog = {
      getThumbnailUrl: vi.fn().mockResolvedValue(null),
      getItem: vi.fn().mockResolvedValue({ title: 'Work', thumbnail: 'https://host/thumb' }),
    };
    const service = new ContentAccessService({
      contentIdResolver: { resolve: () => ({ source: 'plex', localId: '7' }) },
      contentCatalog,
    });
    await expect(service.display('plex:7', 'plex', '7')).resolves.toEqual({
      kind: 'found', source: 'plex', localId: '7', thumbnailUrl: 'https://host/thumb', title: 'Work',
    });
    expect(contentCatalog.getItem).toHaveBeenCalledWith({ source: 'plex', localId: '7' }, 'plex:7');
  });

  it('preserves queue fallback order and delegates queue resolution', async () => {
    const contentCatalog = {
      getItem: vi.fn(),
      resolvePlayables: vi.fn().mockResolvedValue({ items: ['raw'], audio: { mode: 'stereo' } }),
    };
    const resolver = { resolve: vi.fn((id) => id === 'query:fhe' ? { source: 'query', localId: 'fhe' } : null) };
    const queueService = { resolveQueue: vi.fn().mockResolvedValue([{ id: 'plex:1' }]) };
    const service = new ContentAccessService({ contentIdResolver: resolver, contentCatalog, queueService });
    const result = await service.queue({ compoundId: 'fhe', parsedSource: 'fhe', localId: null, shuffle: true });
    expect(resolver.resolve.mock.calls.map(([id]) => id)).toEqual(['fhe', 'fhe', 'query:fhe']);
    expect(result).toMatchObject({ kind: 'found', source: 'query', finalId: 'query:fhe', audio: { mode: 'stereo' } });
    expect(queueService.resolveQueue).toHaveBeenCalledWith({ items: ['raw'], audio: { mode: 'stereo' } }, 'query', { shuffle: true });
  });

  it('asks for an ordered queue when the source marks its playables an ordered work', async () => {
    const chapters = Object.assign([{ id: 'readalong:scripture/bom/sebom/33578' }], { orderedWork: true });
    const queueService = { resolveQueue: vi.fn().mockResolvedValue(Object.assign([...chapters], { startIndex: 0 })) };
    const service = new ContentAccessService({
      contentIdResolver: { resolve: () => ({ source: 'text', localId: 'scripture/bom/alma' }) },
      contentCatalog: { getItem: vi.fn(), resolvePlayables: async () => chapters },
      queueService,
    });
    const result = await service.queue({ compoundId: 'text:scripture/bom/alma', shuffle: true });
    expect(queueService.resolveQueue).toHaveBeenCalledWith(chapters, 'text', { shuffle: true, ordered: true });
    expect(result.startId).toBe('readalong:scripture/bom/sebom/33578');
  });

  it('projects mixed lists to native audio and declared audio renditions', async () => {
    const audio = { id: 'files:a', mediaType: 'audio', mediaUrl: '/audio' };
    const video = { id: 'files:v', mediaType: 'video', mediaUrl: '/video',
      metadata: { audioRendition: { mediaUrl: '/video?stream=audio', format: 'mp3' } } };
    const image = { id: 'files:p', mediaType: 'image', mediaUrl: '/image' };
    const silent = { id: 'files:s', mediaType: 'video', mediaUrl: '/silent' };
    const service = new ContentAccessService({
      contentIdResolver: { resolve: () => ({ source: 'list', localId: 'menu:mixed' }) },
      contentCatalog: { getItem: vi.fn(), resolvePlayables: async () => [audio, video, image, silent] },
      queueService: { resolveQueue: async items => items },
    });
    const args = { compoundId: 'menu:mixed' };
    const projected = await service.queue({ ...args, profile: 'audio-only' });
    expect(projected.items).toEqual([audio, {
      ...video, mediaType: 'audio', mediaUrl: '/video?stream=audio', resumable: false, resumePosition: null,
      metadata: { ...video.metadata, contentFormat: 'mp3' },
    }]);
    expect((await service.queue(args)).items).toEqual([audio, video, image, silent]);
  });

  describe('a spoken item with a picture (a talk) in the audio-only profile', () => {
    const talk = { id: 'talk:ldsgc/ldsgc202410/12', mediaType: 'video',
      mediaUrl: '/api/v1/proxy/local-content/stream/talk/ldsgc/ldsgc202410/12',
      resumable: true, resumePosition: 120, metadata: { textKind: 'talk', picture: true } };
    const build = (items, audioRendition) => new ContentAccessService({
      contentIdResolver: { resolve: () => ({ source: 'talk', localId: 'ldsgc/ldsgc202410' }) },
      contentCatalog: { getItem: vi.fn(), resolvePlayables: async () => items, ...(audioRendition && { audioRendition }) },
      queueService: { resolveQueue: async items => items },
    });

    it('keeps the talk whole (mp4 url, video, resumable) and still drops a picture-less video with no rendition', async () => {
      const film = { id: 'plex:9', mediaType: 'video', mediaUrl: '/v/9', metadata: {} };
      const out = await build([talk, film]).queue({ compoundId: 'talk:ldsgc/ldsgc202410', profile: 'audio-only' });
      expect(out.items).toEqual([talk]);
    });

    it('does not ask for an audio rendition of a talk, but still renders a Plex video as audio', async () => {
      const film = { id: 'plex:9', mediaType: 'video', mediaUrl: '/v/9', resumable: true, resumePosition: 30, metadata: {} };
      const audioRendition = vi.fn(async () => ({ mediaUrl: '/v/9?audio', format: 'mp3' }));
      const out = await build([talk, film], audioRendition).queue({ compoundId: 'x', profile: 'audio-only' });
      expect(audioRendition).toHaveBeenCalledTimes(1);
      expect(audioRendition).toHaveBeenCalledWith(film);
      expect(out.items).toEqual([talk, {
        ...film, mediaType: 'audio', mediaUrl: '/v/9?audio', resumable: false, resumePosition: null,
        metadata: { contentFormat: 'mp3' },
      }]);
    });

    it('leaves the queue untouched outside the audio-only profile', async () => {
      const film = { id: 'plex:9', mediaType: 'video', mediaUrl: '/v/9', metadata: {} };
      const out = await build([talk, film]).queue({ compoundId: 'x' });
      expect(out.items).toEqual([talk, film]);
    });

    it('drops a picture item with no media url', async () => {
      const bare = { ...talk, mediaUrl: null };
      const out = await build([bare]).queue({ compoundId: 'x', profile: 'audio-only' });
      expect(out.items).toEqual([]);
    });
  });

  describe('station sequences', () => {
    const track = (id) => ({ id, source: 'plex' });
    const ids = (items) => items.map((it) => it.id);
    const playlist = () => Object.assign(['plex:j1', 'plex:s1', 'plex:s2', 'plex:s3', 'plex:s4'].map(track), { audio: null });

    function build({ sequence = { head: 1, idents: { every: [2, 2], pool: ['plex:j2'] } }, store, catalogExtra = {} } = {}) {
      const logger = { info: vi.fn(), warn: vi.fn() };
      const contentCatalog = {
        getItem: vi.fn(),
        resolvePlayables: vi.fn(async (resolved, id) => {
          if (id === 'plex:757556') return playlist();
          if (id in catalogExtra) return catalogExtra[id];
          return [track(id)];
        }),
      };
      const resolver = { resolve: vi.fn((id) => {
        const [source, localId] = String(id).split(':');
        return localId ? { source, localId } : null;
      }) };
      // A watch-aware shuffle stand-in: reverses, so a jingle in its input would move.
      const queueService = { resolveQueue: vi.fn(async (items) => [...items].reverse()) };
      const sequenceStore = store ?? { lookup: vi.fn(() => sequence) };
      const service = new ContentAccessService({
        contentIdResolver: resolver, contentCatalog, queueService, sequenceStore, random: () => 0, logger,
      });
      return { service, queueService, logger, sequenceStore };
    }

    const run = (service) => service.queue({ compoundId: 'plex:757556', parsedSource: 'plex', localId: '757556', shuffle: true });

    it('pins the jingle, orders only the songs, and interleaves station IDs', async () => {
      const { service, queueService, logger } = build();
      const result = await run(service);
      const [restArg, source, opts] = queueService.resolveQueue.mock.calls[0];
      expect(ids(restArg)).toEqual(['plex:s1', 'plex:s2', 'plex:s3', 'plex:s4']);
      expect(source).toBe('plex');
      expect(opts).toEqual({ shuffle: true });
      expect(ids(result.items)).toEqual(['plex:j1', 'plex:s4', 'plex:s3', 'plex:j2', 'plex:s2', 'plex:s1']);
      expect(logger.info).toHaveBeenCalledWith('station.sequence.applied', {
        containerId: 'plex:757556', path: 'queue', shuffle: true, head: 1, songs: 4, idents: 1,
      });
    });

    it('takes every item of a pool container as a break, not only its first', async () => {
      const { service } = build({
        sequence: { head: 1, idents: { every: [1, 1], pool: ['plex:ads'] } },
        catalogExtra: { 'plex:ads': [track('plex:c1'), track('plex:c2')] },
      });
      const result = await run(service);
      const breaks = ids(result.items).filter((id) => id.startsWith('plex:c'));
      expect(breaks).toHaveLength(3);
      expect(new Set(breaks)).toEqual(new Set(['plex:c1', 'plex:c2']));
    });

    it('drops an unresolvable station ID with a warn and still plays', async () => {
      const { service, logger } = build({
        sequence: { head: 1, idents: { every: [2, 2], pool: ['plex:gone'] } },
        catalogExtra: { 'plex:gone': [] },
      });
      const result = await run(service);
      expect(ids(result.items)).toEqual(['plex:j1', 'plex:s4', 'plex:s3', 'plex:s2', 'plex:s1']);
      expect(logger.warn).toHaveBeenCalledWith('station.ident.unresolved', { containerId: 'plex:757556', id: 'plex:gone' });
    });

    it('falls back to the plain queue when the store throws', async () => {
      const { service, queueService } = build({ store: { lookup: () => { throw new Error('boom'); } } });
      const result = await run(service);
      expect(ids(queueService.resolveQueue.mock.calls[0][0])).toHaveLength(5);
      expect(ids(result.items)[4]).toBe('plex:j1');
    });

    it('falls back to the plain queue when sequencing fails midway', async () => {
      const { service, logger } = build();
      service.queueService.resolveQueue
        .mockRejectedValueOnce(new Error('memory down'))
        .mockImplementationOnce(async (items) => items);
      const result = await run(service);
      expect(ids(result.items)).toEqual(['plex:j1', 'plex:s1', 'plex:s2', 'plex:s3', 'plex:s4']);
      expect(logger.warn).toHaveBeenCalledWith('station.sequence.failed', { containerId: 'plex:757556', error: 'memory down' });
    });

    it('leaves a container with no sequence exactly as before', async () => {
      const { service, queueService } = build({ sequence: null });
      const result = await run(service);
      expect(queueService.resolveQueue.mock.calls[0][0]).toHaveLength(5);
      expect(ids(result.items)[0]).toBe('plex:s4');
    });
  });
});
