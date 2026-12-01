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
function plexWith(routes, { failPaths = new Set() } = {}) {
  const logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() };
  const calls = [];
  const httpClient = {
    get: vi.fn(async (url) => {
      const { pathname, search } = new URL(url);
      calls.push(`${pathname}${search.replace(/[?&]X-Plex-Token=[^&]*/, '')}`);
      if (failPaths.has(pathname)) throw new Error(`boom ${pathname}`);
      const hit = routes.find(([prefix]) => pathname === prefix);
      return { status: 200, data: hit ? hit[1] : { MediaContainer: { size: 0 } } };
    }),
    put: vi.fn(), post: vi.fn(),
  };
  const adapter = new PlexAdapter({ host: 'http://plex.test:32400', token: 't', logger }, { httpClient, logger });
  return { adapter, calls, logger };
}

const SEASON_SEARCH = {
  MediaContainer: { size: 1, Metadata: [{
    ratingKey: '649119', title: 'Ancient Philosophy', type: 'season', parentTitle: 'Peterson Academy',
    librarySectionID: 17, librarySectionTitle: 'Lectures', thumb: '/library/metadata/649119/thumb/1',
  }] },
};
const EMPTY_HUB = { MediaContainer: { size: 0, Hub: [] } };

describe('search returns seasons by title (not in /hubs/search)', () => {
  it('finds a season and names its show', async () => {
    const { adapter } = plexWith([['/hubs/search', EMPTY_HUB], ['/search', SEASON_SEARCH]]);
    const { items } = await adapter.search({ text: 'Ancient Philosophy' });
    const season = items.find(i => i.metadata?.type === 'season');
    expect(season.id).toBe('plex:649119');
    expect(season.title).toBe('Peterson Academy: Ancient Philosophy');
    expect(season.itemType).toBe('container');
  });

  it('honours a library filter', async () => {
    const { adapter } = plexWith([['/hubs/search', EMPTY_HUB], ['/search', SEASON_SEARCH]]);
    const { items } = await adapter.search({ text: 'Ancient Philosophy', libraryId: '2' });
    expect(items.find(i => i.metadata?.type === 'season')).toBeUndefined();
  });

  it('still returns hub items when the season endpoint fails', async () => {
    const hubWithShow = { MediaContainer: { size: 1, Hub: [{ type: 'show', Metadata: [
      { ratingKey: '10', title: 'Philosophy Show', type: 'show', librarySectionID: 17 },
    ] }] } };
    const { adapter, logger } = plexWith(
      [['/hubs/search', hubWithShow], ['/search', SEASON_SEARCH]],
      { failPaths: new Set(['/search']) },
    );
    const { items } = await adapter.search({ text: 'x' });
    expect(items.map(i => i.id)).toEqual(['plex:10']);
    expect(logger.error).not.toHaveBeenCalledWith('plex.search.exception', expect.anything());
  });

  it('de-duplicates a season the hub already returned', async () => {
    const hub = { MediaContainer: { size: 1, Hub: [{ type: 'season', Metadata: [
      { ratingKey: '649119', title: 'Ancient Philosophy', type: 'season', parentTitle: 'Peterson Academy', librarySectionID: 17 },
    ] }] } };
    const { adapter } = plexWith([['/hubs/search', hub], ['/search', SEASON_SEARCH]]);
    const { items } = await adapter.search({ text: 'Ancient Philosophy' });
    expect(items.filter(i => i.id === 'plex:649119')).toHaveLength(1);
  });

  it('omits seasons when tier1AllowedTypes excludes them', async () => {
    const { adapter } = plexWith([['/hubs/search', EMPTY_HUB], ['/search', SEASON_SEARCH]]);
    const { items } = await adapter.search({ text: 'Ancient Philosophy', tier1AllowedTypes: ['show'] });
    expect(items.find(i => i.metadata?.type === 'season')).toBeUndefined();
  });

  it('tier 2 returns a season item', async () => {
    const detail = { MediaContainer: { size: 1, Metadata: [{
      ratingKey: '649119', title: 'Ancient Philosophy', type: 'season', parentTitle: 'Peterson Academy',
      parentRatingKey: '649100', librarySectionID: 17, leafCount: 12,
    }] } };
    const { adapter } = plexWith([
      ['/hubs/search', EMPTY_HUB], ['/search', SEASON_SEARCH], ['/library/metadata/649119', detail],
    ]);
    const { items } = await adapter.search({ text: 'Ancient Philosophy', tier: 2 });
    const season = items.find(i => i.id === 'plex:649119');
    expect(season).toBeDefined();
    // Hydrated via getItem, so the title is the season's own, without the show prefix.
    expect(season.title).toBe('Ancient Philosophy');
  });
});
