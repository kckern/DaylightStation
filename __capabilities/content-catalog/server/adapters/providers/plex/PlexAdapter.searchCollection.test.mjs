import { describe, expect, it, vi } from 'vitest';
import { PlexAdapter } from './PlexAdapter.mjs';

/**
 * Plex's /hubs/search returns a matching collection in the Collections hub's
 * `Directory` array as a collection TAG (type "tag", tagType 2, id = the tag's
 * index), not in `Metadata` with the collection's ratingKey. Reading only
 * `Metadata` dropped every collection from search: "monsterverse" found
 * nothing on 2026-11-27 although Plex answered with the Monsterverse tag.
 * The shapes below are the real responses from that search.
 */
const HUB_SEARCH = {
  MediaContainer: {
    size: 2,
    Hub: [
      {
        title: 'Collections', type: 'collection', hubIdentifier: 'collection', size: 1,
        Directory: [{
          key: '/library/sections/6/all?collection=63191',
          librarySectionID: 6, librarySectionTitle: 'Movies', librarySectionType: 1,
          reason: 'section', type: 'tag', id: 63191, filter: 'collection=63191',
          tag: 'Monsterverse', tagType: 2, count: 47,
        }],
      },
      { title: 'Movies', type: 'movie', hubIdentifier: 'movie', size: 0 },
    ],
  },
};

const SECTION_COLLECTIONS = {
  MediaContainer: {
    size: 1,
    Metadata: [{
      ratingKey: '81090', title: 'Monsterverse', type: 'collection', subtype: 'movie',
      childCount: 45, thumb: '/library/metadata/81090/thumb/1792295224', index: 63191,
    }],
  },
};

function plexWith(routes) {
  const logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() };
  const calls = [];
  const httpClient = {
    get: vi.fn(async (url) => {
      const { pathname, search } = new URL(url);
      calls.push(`${pathname}${search.replace(/[?&]X-Plex-Token=[^&]*/, '')}`);
      const hit = routes.find(([prefix]) => pathname === prefix);
      return { status: 200, data: hit ? hit[1] : { MediaContainer: { size: 0 } } };
    }),
    put: vi.fn(), post: vi.fn(),
  };
  const adapter = new PlexAdapter({ host: 'http://plex.test:32400', token: 't', logger }, { httpClient, logger });
  return { adapter, calls };
}

describe('search returns Plex collections (hub Directory tags)', () => {
  it('resolves a collection tag from the hub to the collection itself', async () => {
    const { adapter, calls } = plexWith([
      ['/hubs/search', HUB_SEARCH],
      ['/library/sections/6/collections', SECTION_COLLECTIONS],
    ]);

    const { items } = await adapter.search({ text: 'monsterverse', take: 50 });

    const collection = items.find(i => i.metadata?.type === 'collection');
    expect(collection).toBeTruthy();
    expect(collection.id).toBe('plex:81090');
    expect(collection.title).toBe('Monsterverse');
    expect(collection.itemType).toBe('container');
    expect(collection.childCount).toBe(45);
    expect(collection.thumbnail).toContain('/library/metadata/81090/thumb/1792295224');
    expect(collection.metadata.librarySectionTitle).toBe('Movies');
    // One targeted lookup for the tag, never a walk of every section's collections.
    expect(calls.filter(c => c.startsWith('/library/sections'))).toEqual([
      '/library/sections/6/collections?title=Monsterverse',
    ]);
  });

  it('honours a library filter for collection tags', async () => {
    const { adapter, calls } = plexWith([
      ['/hubs/search', HUB_SEARCH],
      ['/library/sections/6/collections', SECTION_COLLECTIONS],
    ]);

    const { items } = await adapter.search({ text: 'monsterverse', libraryId: '2' });

    expect(items.find(i => i.metadata?.type === 'collection')).toBeUndefined();
    expect(calls.some(c => c.startsWith('/library/sections/6/collections'))).toBe(false);
  });

  it('drops a tag whose collection cannot be found rather than inventing one', async () => {
    const { adapter } = plexWith([['/hubs/search', HUB_SEARCH]]);
    const { items } = await adapter.search({ text: 'monsterverse' });
    expect(items.find(i => i.metadata?.type === 'collection')).toBeUndefined();
  });
});
