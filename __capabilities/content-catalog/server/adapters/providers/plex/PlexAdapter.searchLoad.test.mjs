import { describe, expect, it, vi } from 'vitest';
import { PlexAdapter } from './PlexAdapter.mjs';

/**
 * Media search swamped Plex on 2026-11-30: `/hubs/search?query=ge` ran 35 s
 * twice and every later keystroke queued behind it. Each keystroke cost one
 * hub search PER LIBRARY (Plex ignores sectionId: two sections answered
 * byte-identical bodies), a full `/playlists/all`, an unscoped season search,
 * and nothing cancelled any of it when the browser moved on. These tests pin
 * the cheaper shape: one hub call, a cached playlist list, a season search
 * only where seasons can be, and every request carrying the caller's signal.
 */
function plexWith(routes, { now = () => 0, hang = new Set() } = {}) {
  const logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn(), sampled: vi.fn() };
  const calls = [];
  const httpClient = {
    get: vi.fn((url, options = {}) => {
      const { pathname, search } = new URL(url);
      const call = { path: `${pathname}${search.replace(/[?&]X-Plex-Token=[^&]*/, '')}`, pathname, signal: options.signal };
      calls.push(call);
      if (hang.has(pathname)) {
        // Never answers on its own; only an abort ends it (like a 35 s Plex query).
        return new Promise((_, reject) => {
          options.signal?.addEventListener('abort', () => {
            const error = new Error('canceled');
            error.name = 'CanceledError';
            error.code = 'ERR_CANCELED';
            reject(error);
          }, { once: true });
        });
      }
      const hit = routes.find(([prefix]) => pathname === prefix);
      return Promise.resolve({ status: 200, data: hit ? (typeof hit[1] === 'function' ? hit[1](call) : hit[1]) : { MediaContainer: { size: 0 } } });
    }),
    put: vi.fn(), post: vi.fn(),
  };
  const adapter = new PlexAdapter({ host: 'http://plex.test:32400', token: 't', logger }, { httpClient, logger, clock: now });
  return { adapter, calls, logger, httpClient };
}

const hub = (...metadata) => ({ MediaContainer: { size: metadata.length, Hub: [{ type: 'mixed', Metadata: metadata }] } });
const PLAYLISTS = { MediaContainer: { size: 2, Metadata: [
  { ratingKey: '900', title: 'Gentle Christmas', playlistType: 'audio', leafCount: 40 },
  { ratingKey: '901', title: 'Workout Mix', playlistType: 'audio', leafCount: 20 },
] } };
const SECTIONS = { MediaContainer: { size: 3, Directory: [
  { key: '6', type: 'movie', title: 'Films' },
  { key: '12', type: 'movie', title: 'Kids Films' },
  { key: '2', type: 'show', title: 'Shows' },
] } };
const count = (calls, pathname) => calls.filter(c => c.pathname === pathname).length;

describe('one hub search per keystroke, not one per library', () => {
  it('two library ids make ONE /hubs/search call, still filtered to those libraries', async () => {
    const { adapter, calls } = plexWith([
      ['/hubs/search', hub(
        { ratingKey: '1', title: 'Gentle Film', type: 'movie', librarySectionID: 6 },
        { ratingKey: '2', title: 'Gentle Kid Film', type: 'movie', librarySectionID: 12 },
        { ratingKey: '3', title: 'Gentle Show', type: 'show', librarySectionID: 2 },
      )],
    ]);
    const { items } = await adapter.search({ text: 'gentle', 'plex.libraryId': '6,12' });
    expect(count(calls, '/hubs/search')).toBe(1);
    expect(items.map(i => i.id).filter(id => id !== 'plex:900')).toEqual(['plex:1', 'plex:2']);
  });
});

describe('the playlist list is cached for a minute', () => {
  it('fetches /playlists/all once across keystrokes inside the TTL, again after it', async () => {
    let t = 0;
    const { adapter, calls } = plexWith([['/hubs/search', hub()], ['/playlists/all', PLAYLISTS]], { now: () => t });
    await adapter.search({ text: 'ge' });
    t = 30_000;
    const { items } = await adapter.search({ text: 'gentle chr' });
    expect(count(calls, '/playlists/all')).toBe(1);
    expect(items.map(i => i.id)).toEqual(['plex:900']);
    t = 61_000;
    await adapter.search({ text: 'gentle christmas' });
    expect(count(calls, '/playlists/all')).toBe(2);
  });

  it('concurrent keystrokes share one in-flight playlist fetch', async () => {
    const { adapter, calls } = plexWith([['/hubs/search', hub()], ['/playlists/all', PLAYLISTS]]);
    await Promise.all([adapter.search({ text: 'ge' }), adapter.search({ text: 'gen' }), adapter.search({ text: 'gent' })]);
    expect(count(calls, '/playlists/all')).toBe(1);
  });

  it('a failed playlist fetch is not cached', async () => {
    let fail = true;
    const { adapter, calls } = plexWith([['/hubs/search', hub()], ['/playlists/all', () => {
      if (fail) throw new Error('plex down');
      return PLAYLISTS;
    }]]);
    await adapter.search({ text: 'ge' });
    fail = false;
    const { items } = await adapter.search({ text: 'gentle' });
    expect(count(calls, '/playlists/all')).toBe(2);
    expect(items.map(i => i.id)).toEqual(['plex:900']);
  });
});

describe('the season search runs only where a season can be', () => {
  it('is skipped for a scope whose libraries are all film libraries (sections known)', async () => {
    const { adapter, calls } = plexWith([['/hubs/search', hub()], ['/library/sections', SECTIONS]]);
    await adapter.search({ text: 'ge', 'plex.libraryId': '6,12' });       // cold: runs, warms the section list
    await adapter.search({ text: 'gen', 'plex.libraryId': '6,12' });      // warm: skipped
    expect(count(calls, '/search')).toBe(1);
    expect(count(calls, '/library/sections')).toBe(1);
  });

  it('a failing section list is not retried on every keystroke', async () => {
    let t = 0;
    const { adapter, calls } = plexWith([['/hubs/search', hub()], ['/library/sections', () => { throw new Error('plex busy'); }]], { now: () => t });
    await adapter.search({ text: 'ge', 'plex.libraryId': '6,12' });
    t = 5_000;
    await adapter.search({ text: 'gen', 'plex.libraryId': '6,12' });
    t = 10_000;
    await adapter.search({ text: 'gent', 'plex.libraryId': '6,12' });
    expect(count(calls, '/library/sections')).toBe(1);
    expect(count(calls, '/search')).toBe(3); // unknown types: seasons still searched
    t = 70_000;
    await adapter.search({ text: 'gentl', 'plex.libraryId': '6,12' });
    expect(count(calls, '/library/sections')).toBe(2);
  });

  it('the section list fetch carries a deadline', async () => {
    const { adapter, httpClient } = plexWith([['/hubs/search', hub()], ['/library/sections', SECTIONS]]);
    await adapter.search({ text: 'ge', 'plex.libraryId': '6,12' });
    const call = httpClient.get.mock.calls.find(([url]) => new URL(url).pathname === '/library/sections');
    expect(call[1].signal).toBeDefined();
  });

  it('still runs when a scoped library is a TV library', async () => {
    const { adapter, calls } = plexWith([['/hubs/search', hub()], ['/library/sections', SECTIONS]]);
    await adapter.search({ text: 'ge', 'plex.libraryId': '6,2' });
    await adapter.search({ text: 'gen', 'plex.libraryId': '6,2' });
    expect(count(calls, '/search')).toBe(2);
  });

  it('still runs unscoped', async () => {
    const { adapter, calls } = plexWith([['/hubs/search', hub()]]);
    await adapter.search({ text: 'ge' });
    expect(count(calls, '/search')).toBe(1);
    expect(count(calls, '/library/sections')).toBe(0);
  });

  it('is skipped for audio and for a tier-1 surface without seasons', async () => {
    const { adapter, calls } = plexWith([['/hubs/search', hub()]]);
    await adapter.search({ text: 'ge', mediaType: 'audio' });
    await adapter.search({ text: 'ge', tier1AllowedTypes: ['movie', 'show'] });
    expect(count(calls, '/search')).toBe(0);
  });

  it('still runs for mediaTypes the season filter does not exclude (video, image, unknown)', async () => {
    // search() only filters by mediaType when its typeMap has types for it:
    // `image` maps to none and an unknown type to none, so seasons survive.
    const { adapter, calls } = plexWith([['/hubs/search', hub()]]);
    await adapter.search({ text: 'ge', mediaType: 'video' });
    await adapter.search({ text: 'ge', mediaType: 'image' });
    await adapter.search({ text: 'ge', mediaType: 'dance' });
    expect(count(calls, '/search')).toBe(3);
  });
});

describe('playlists do not wait for the hub search', () => {
  it('hands matching playlists to onPartial before the hub search answers', async () => {
    const { adapter, calls } = plexWith([['/playlists/all', PLAYLISTS]], { hang: new Set(['/hubs/search']) });
    const controller = new AbortController();
    const partials = [];
    const done = adapter.search({ text: 'gentle' }, { signal: controller.signal, onPartial: (r) => partials.push(r) });
    await vi.waitFor(() => expect(partials).toHaveLength(1));
    expect(partials[0].items.map(i => i.id)).toEqual(['plex:900']);
    expect(count(calls, '/hubs/search')).toBe(1);
    controller.abort();
    await expect(done).rejects.toMatchObject({ name: 'AbortError' });
  });
});

describe('an abandoned search cancels its Plex requests', () => {
  it('every Plex request of a search carries the caller signal (hub, seasons, collection tags)', async () => {
    const hubWithTag = { MediaContainer: { size: 1, Hub: [{ type: 'collection', Directory: [
      { tag: 'Gentle Set', tagType: 2, id: 77, librarySectionID: 6, type: 'tag' },
    ] }] } };
    const { adapter, calls } = plexWith([
      ['/hubs/search', hubWithTag],
      ['/library/sections/6/collections', { MediaContainer: { Metadata: [{ ratingKey: '55', index: 77, title: 'Gentle Set' }] } }],
    ]);
    const controller = new AbortController();
    await adapter.search({ text: 'gentle' }, { signal: controller.signal });
    for (const pathname of ['/hubs/search', '/search', '/library/sections/6/collections']) {
      const call = calls.find(c => c.pathname === pathname);
      expect(call, pathname).toBeDefined();
      expect(call.signal, pathname).toBeDefined();
      controller.abort();
      expect(call.signal.aborted, pathname).toBe(true);
    }
  });

  it('aborting mid-search rejects with AbortError and logs no error', async () => {
    const { adapter, calls, logger } = plexWith([['/playlists/all', PLAYLISTS]], { hang: new Set(['/hubs/search', '/search']) });
    const controller = new AbortController();
    const done = adapter.search({ text: 'ge' }, { signal: controller.signal });
    await vi.waitFor(() => expect(count(calls, '/hubs/search')).toBe(1));
    controller.abort();
    await expect(done).rejects.toMatchObject({ name: 'AbortError' });
    expect(calls.find(c => c.pathname === '/hubs/search').signal.aborted).toBe(true);
    expect(logger.error).not.toHaveBeenCalled();
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('a search without a signal still works (callers that pass none)', async () => {
    const { adapter } = plexWith([['/hubs/search', hub({ ratingKey: '1', title: 'Gentle Film', type: 'movie', librarySectionID: 6 })]]);
    const { items } = await adapter.search({ text: 'gentle' });
    expect(items.map(i => i.id)).toEqual(['plex:1']);
  });
});
