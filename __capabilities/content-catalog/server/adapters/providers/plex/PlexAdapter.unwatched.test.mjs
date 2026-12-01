import { describe, it, expect, vi } from 'vitest';
import { PlexAdapter } from './PlexAdapter.mjs';

function adapter(bySection) {
  const a = Object.create(PlexAdapter.prototype);
  a.proxyPath = '/api/v1/proxy/plex';
  a.logger = { warn: vi.fn() };
  a.client = {
    getContainer: vi.fn(async (path) => {
      const id = path.match(/sections\/(\d+)\//)[1];
      if (bySection[id] instanceof Error) throw bySection[id];
      return { MediaContainer: { Metadata: bySection[id] ?? [] } };
    }),
  };
  return a;
}

describe('PlexAdapter.getUnwatched', () => {
  it('films and shows nobody has started, from the named sections only', async () => {
    const a = adapter({
      6: [
        { ratingKey: '1', type: 'movie', title: 'Never', thumb: '/t/1', addedAt: 1764547200 },
        { ratingKey: '2', type: 'movie', title: 'Half', viewOffset: 1200 },
      ],
      8: [
        { ratingKey: '3', type: 'show', title: 'Fresh', viewedLeafCount: 0 },
        { ratingKey: '4', type: 'show', title: 'Started', viewedLeafCount: 2 },
      ],
      5: [{ ratingKey: '9', type: 'artist', title: 'Band' }],
    });
    const { items, failed } = await a.getUnwatched({ libraryIds: [6, '8', 5, 'x'], limit: 10 });
    expect(failed).toBeNull();
    expect(items.map((i) => [i.id, i.type, i.title])).toEqual([['plex:1', 'movie', 'Never'], ['plex:3', 'show', 'Fresh']]);
    expect(items[0].thumbnail).toBe('/api/v1/proxy/plex/t/1');
    expect(a.client.getContainer).toHaveBeenCalledWith(expect.stringContaining('/library/sections/6/all?unwatched=1'));
    expect(a.client.getContainer).toHaveBeenCalledTimes(3);
  });

  it('a failing section is logged, left out and named in `failed`', async () => {
    const a = adapter({ 6: new Error('down'), 8: [{ ratingKey: '3', type: 'show', title: 'Fresh' }] });
    const { items, failed } = await a.getUnwatched({ libraryIds: [6, 8] });
    expect(items.map((i) => i.id)).toEqual(['plex:3']);
    expect(failed).toEqual(['6']);
    expect(a.logger.warn).toHaveBeenCalledWith('plex.unwatched.failed', expect.objectContaining({ libraryId: '6' }));
  });
});

describe('PlexAdapter.getRecentlyAdded strict', () => {
  it('answers [] on a Plex failure, or throws when strict', async () => {
    const a = Object.create(PlexAdapter.prototype);
    a.logger = { warn: vi.fn() };
    a.client = { request: vi.fn(async () => { throw new Error('down'); }) };
    expect(await a.getRecentlyAdded({ since: '2026-11-24T00:00:00.000Z' })).toEqual([]);
    await expect(a.getRecentlyAdded({ since: '2026-11-24T00:00:00.000Z', strict: true })).rejects.toThrow('down');
  });
});
