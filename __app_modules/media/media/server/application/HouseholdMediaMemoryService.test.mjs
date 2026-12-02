/**
 * Household media memory — acceptance criteria of FIND.9a, FIND.10a,
 * FIND.12a/b, FIND.13a and PLAY.4a as service-level tests.
 */
import { describe, it, expect, vi } from 'vitest';
import { HouseholdMediaMemoryService } from "./HouseholdMediaMemoryService.mjs";

const P = (contentId, over = {}) => ({ namespaceId: 'plex/8_tv-shows', progress: { contentId, playhead: 0, duration: 0, lastPlayed: null, ...over } });

const EPISODES = {
  // season 1 of show 100: 11, 12 ; season 2: 21
  'plex:11': { id: 'plex:11', title: 'S1E1', type: 'episode', thumbnail: '/t/11', metadata: { type: 'episode', parentId: '10', grandparentId: '100', parentTitle: 'Season 1', grandparentTitle: 'Bluey' } },
  'plex:12': { id: 'plex:12', title: 'S1E2', type: 'episode', thumbnail: '/t/12', metadata: { type: 'episode', parentId: '10', grandparentId: '100', parentTitle: 'Season 1', grandparentTitle: 'Bluey' } },
  'plex:21': { id: 'plex:21', title: 'S2E1', type: 'episode', thumbnail: '/t/21', metadata: { type: 'episode', parentId: '20', grandparentId: '100', parentTitle: 'Season 2', parentIndex: 2, itemIndex: 1, grandparentTitle: 'Bluey' } },
  'plex:film': { id: 'plex:film', title: 'Film', type: 'movie', thumbnail: '/t/film', metadata: { type: 'movie' } },
  'plex:doc': { id: 'plex:doc', title: 'Doc', type: 'movie', thumbnail: '/t/doc', metadata: { type: 'movie' } },
};
const LISTS = {
  10: [EPISODES['plex:11'], EPISODES['plex:12']],
  20: [EPISODES['plex:21']],
  100: [{ id: 'plex:10', title: 'Season 1' }, { id: 'plex:20', title: 'Season 2' }],
};

function catalog() {
  return {
    resolveSource: vi.fn((source, id) => ({ source, localId: String(id).replace(/^\w+:/, '') })),
    getItem: vi.fn(async (_r, id) => EPISODES[id] || null),
    getList: vi.fn(async (_r, ref) => LISTS[ref] || []),
  };
}

function listsStore() {
  const favs = new Map();
  const removed = new Map();
  return {
    loadFavourites: vi.fn(async (hid = 'default') => favs.get(hid) || []),
    saveFavourites: vi.fn(async (list, hid = 'default') => { favs.set(hid, list); }),
    loadRemoved: vi.fn(async (hid = 'default') => removed.get(hid) || {}),
    saveRemoved: vi.fn(async (map, hid = 'default') => { removed.set(hid, map); }),
  };
}

function build({ records = [], nowPlaying = [], nowPlayingAvailable = true, progressTimeZone } = {}) {
  let tick = 0;
  const deps = {
    progressMemory: { listAllProgress: vi.fn(async () => records) },
    listsStore: listsStore(),
    contentCatalog: catalog(),
    markContentWatched: { execute: vi.fn(async ({ contentId, watched }) => ({ contentId, watched })) },
    nowPlaying: nowPlayingAvailable ? { list: vi.fn(async () => nowPlaying) } : null,
    nowTimestamp: () => `2026-10-02 23:00:${String(tick++).padStart(2, '0')}`,
    clock: { now: () => 0 },
    logger: { info: vi.fn(), warn: vi.fn(), debug: vi.fn() },
    ...(progressTimeZone ? { progressTimeZone } : {}),
  };
  return { service: new HouseholdMediaMemoryService(deps), deps };
}

const tvSpot = { 'fleet:livingroom-tv': { playhead: 4800, duration: 7200, lastPlayed: '2026-10-01 21:00:00' } };
const kidSpot = { 'browser:kid': { playhead: 720, duration: 7200, lastPlayed: '2026-10-02 08:00:00' } };

describe('recent (FIND.9a)', () => {
  it('a row says when it was last played, ISO with the zone progress stamps are written in (readalong A16)', async () => {
    const { service } = build({ progressTimeZone: 'America/Los_Angeles', records: [
      P('plex:doc', { playhead: 720, duration: 7200, lastPlayed: '2026-11-26 21:15:00', lastDevice: 'browser:kid', spots: kidSpot }),
      P('plex:film', { playhead: 4800, duration: 7200, lastPlayed: '2026-10-01T04:00:00.000Z', lastDevice: 'fleet:livingroom-tv', spots: tvSpot }),
    ] });
    const { items } = await service.recent({ limit: 10 });
    const by = Object.fromEntries(items.map((i) => [i.contentId, i]));
    expect(by['plex:doc'].lastPlayedAt).toBe('2026-11-26T21:15:00-08:00');
    expect(by['plex:doc'].lastPlayed).toBe('2026-11-26 21:15:00');
    expect(by['plex:film'].lastPlayedAt).toBe('2026-09-30T21:00:00-07:00');
  });

  it('with no zone given, a row has no lastPlayedAt (as before)', async () => {
    const { service } = build({ records: [
      P('plex:doc', { playhead: 720, duration: 7200, lastPlayed: '2026-11-26 21:15:00', lastDevice: 'browser:kid', spots: kidSpot }),
    ] });
    const { items } = await service.recent({ limit: 10 });
    expect('lastPlayedAt' in items[0]).toBe(false);
  });

  it('lists items from every screen, newest first, each with where it played and display fields', async () => {
    const { service } = build({ records: [
      P('plex:film', { playhead: 4800, duration: 7200, lastPlayed: '2026-10-01 21:00:00', lastDevice: 'fleet:livingroom-tv', spots: tvSpot }),
      P('plex:doc', { playhead: 720, duration: 7200, lastPlayed: '2026-10-02 08:00:00', lastDevice: 'browser:kid', spots: kidSpot }),
    ] });
    const { items } = await service.recent({ limit: 10 });
    expect(items.map((i) => i.contentId)).toEqual(['plex:doc', 'plex:film']);
    expect(items[1]).toMatchObject({
      title: 'Film', thumbnail: '/t/film', type: 'movie',
      playedOn: { deviceId: 'fleet:livingroom-tv', kind: 'screen', screenId: 'livingroom-tv' },
    });
  });
});

describe('carry on (FIND.10a, PLAY.4a)', () => {
  it('shows where each screen stopped; both spots when they differ', async () => {
    const { service } = build({ records: [
      P('plex:film', { playhead: 720, duration: 7200, lastPlayed: '2026-10-02 08:00:00', lastDevice: 'browser:kid', spots: { ...tvSpot, ...kidSpot } }),
    ] });
    const { items } = await service.carryOn({});
    expect(items).toHaveLength(1);
    expect(items[0].spots.map((s) => [s.deviceId, s.playhead])).toEqual([['browser:kid', 720], ['fleet:livingroom-tv', 4800]]);
    expect(items[0].title).toBe('Film');
  });

  it('offers the next episode of a series, across a season boundary', async () => {
    const { service } = build({ records: [
      P('plex:11', { playhead: 1400, duration: 1400, lastPlayed: '2026-10-01 18:00:00', completedAt: '2026-10-01 18:00:00' }),
      P('plex:12', { playhead: 1400, duration: 1400, lastPlayed: '2026-10-02 18:00:00', completedAt: '2026-10-02 18:00:00' }),
    ] });
    const { items } = await service.carryOn({});
    expect(items).toEqual([expect.objectContaining({ contentId: 'plex:21', reason: 'next-episode', after: 'plex:12', title: 'S2E1', grandparentTitle: 'Bluey' })]);
  });

  it('does not offer a next episode that was already watched', async () => {
    const { service } = build({ records: [
      P('plex:11', { playhead: 1400, duration: 1400, lastPlayed: '2026-10-02 18:00:00', completedAt: 'x' }),
      P('plex:12', { playhead: 1400, duration: 1400, lastPlayed: '2026-09-01 18:00:00', completedAt: 'x' }),
    ] });
    const { items } = await service.carryOn({});
    expect(items.map((i) => i.contentId)).not.toContain('plex:12');
  });

  it('anything playing on a screen right now is shown as "now on" instead', async () => {
    const { service } = build({
      records: [P('plex:film', { playhead: 4800, duration: 7200, lastPlayed: '2026-10-01 21:00:00', lastDevice: 'fleet:livingroom-tv', spots: tvSpot })],
      nowPlaying: [{ deviceId: 'fleet:livingroom-tv', screenId: 'livingroom-tv', contentId: 'plex:film', state: 'playing', position: 4900 }],
    });
    const result = await service.carryOn({});
    expect(result.items).toEqual([]);
    expect(result.nowOn).toEqual([expect.objectContaining({ contentId: 'plex:film', screenId: 'livingroom-tv', title: 'Film' })]);
    expect(result.nowPlayingKnown).toBe(true);
  });

  it('says so when it cannot know what is playing', async () => {
    const { service } = build({ records: [], nowPlayingAvailable: false });
    expect((await service.carryOn({})).nowPlayingKnown).toBe(false);
  });

  it('marking watched/unwatched delegates to the shared completion writer', async () => {
    const { service, deps } = build();
    await service.markWatched('plex:film', true);
    expect(deps.markContentWatched.execute).toHaveBeenCalledWith({ contentId: 'plex:film', watched: true });
  });
});

describe('favourites (FIND.12a/b)', () => {
  it('adds an item or a collection in one step, shared by the household, anyone can remove', async () => {
    const { service } = build();
    await service.addFavourite(undefined, { id: 'plex:film' });
    await service.addFavourite(undefined, { id: 'plex:100', kind: 'collection', title: 'Bluey', thumbnail: '/t/show' });
    let { items } = await service.listFavourites();
    expect(items.map((f) => [f.id, f.kind])).toEqual([['plex:100', 'collection'], ['plex:film', 'item']]);
    // a favourite added without display fields gets them from the catalog (big pictures)
    expect(items[1]).toMatchObject({ title: 'Film', thumbnail: '/t/film' });
    await service.removeFavourite(undefined, 'plex:100');
    ({ items } = await service.listFavourites());
    expect(items.map((f) => f.id)).toEqual(['plex:film']);
  });
});

describe('remove from the household list (FIND.13a)', () => {
  const records = [
    P('plex:film', { playhead: 4800, duration: 7200, lastPlayed: '2026-10-01 21:00:00', lastDevice: 'fleet:livingroom-tv', spots: tvSpot }),
  ];
  it('removes from recent and carry on in one step; restore (undo) brings it back', async () => {
    const { service } = build({ records });
    await service.removeFromList(undefined, 'plex:film');
    expect((await service.recent({})).items).toEqual([]);
    expect((await service.carryOn({})).items).toEqual([]);
    expect((await service.listRemoved()).items.map((r) => r.id)).toEqual(['plex:film']);
    await service.restoreToList(undefined, 'plex:film');
    expect((await service.recent({})).items.map((i) => i.contentId)).toEqual(['plex:film']);
  });
});

describe('slow catalog', () => {
  it('a lookup past its deadline degrades the entry to its id instead of failing the list', async () => {
    const { deps } = build({ records: [P('plex:film', { playhead: 4800, duration: 7200, lastPlayed: '2026-10-01 21:00:00' })] });
    const service = new HouseholdMediaMemoryService({
      ...deps,
      runtime: { withDeadline: vi.fn(() => Promise.reject(new Error('catalog lookup timeout'))) },
    });
    const { items } = await service.recent({});
    expect(items).toEqual([expect.objectContaining({ contentId: 'plex:film', title: null })]);
  });
});

describe('play ledger (per-screen start history)', () => {
  it('recent carries each item\'s starts; plays() queries by screen', async () => {
    const rows = [
      { startedAt: '2026-10-02T15:00:00.000Z', localTime: '2026-10-02 08:00:00', deviceId: 'fleet:livingroom-tv', contentId: 'plex:film', origin: null },
    ];
    const playLedger = { plays: vi.fn(async ({ deviceId }) => rows.filter((r) => !deviceId || r.deviceId === deviceId)) };
    const { deps } = build({ records: [P('plex:film', { playhead: 4800, duration: 7200, lastPlayed: '2026-10-02 09:00:00' })] });
    const service = new HouseholdMediaMemoryService({ ...deps, playLedger });
    const { items } = await service.recent({});
    expect(items[0].playedOn).toEqual({ deviceId: 'fleet:livingroom-tv', kind: 'screen', screenId: 'livingroom-tv' });
    expect(items[0].plays).toHaveLength(1);
    expect((await service.plays({ deviceId: 'browser:x' }))).toEqual({ items: [], ledger: true });
    expect((await service.plays({ deviceId: 'fleet:livingroom-tv' })).items).toHaveLength(1);
  });
  it('without a ledger, plays() says so', async () => {
    const { service } = build();
    expect(await service.plays({})).toEqual({ items: [], ledger: false });
  });
});

describe('carry on ordering and songs', () => {
  it('a recent next episode is not crowded out by older unfinished items', async () => {
    const records = [
      P('plex:12', { playhead: 1400, duration: 1400, lastPlayed: '2026-10-02 18:00:00', completedAt: 'x' }),
      // Older, but not yet stale (a film goes stale after 30 days).
      P('plex:film', { playhead: 4800, duration: 7200, lastPlayed: '2026-09-20 21:00:00' }),
      P('plex:doc', { playhead: 4800, duration: 7200, lastPlayed: '2026-09-21 21:00:00' }),
    ];
    const { service } = build({ records });
    const { items } = await service.carryOn({ limit: 2 });
    expect(items.map((i) => [i.contentId, i.reason])).toEqual([['plex:21', 'next-episode'], ['plex:doc', 'unfinished']]);
    expect(items[0].afterPlayedAt).toBe('2026-10-02 18:00:00');
  });
  it('songs (type track) are never "carry on"', async () => {
    const { deps } = build({ records: [P('plex:song', { playhead: 120, duration: 240, lastPlayed: '2026-10-02 18:00:00' })] });
    deps.contentCatalog.getItem = vi.fn(async () => ({ id: 'plex:song', title: 'Song', metadata: { type: 'track' } }));
    const service = new HouseholdMediaMemoryService(deps);
    expect((await service.carryOn({})).items).toEqual([]);
  });
});

describe('review fixes', () => {
  it('next episode is found even when newer finished items are songs (type filter before the cap)', async () => {
    const songs = Array.from({ length: 12 }, (_, i) => P(`plex:song${i}`, { playhead: 200, duration: 200, lastPlayed: `2026-10-02 20:${String(i).padStart(2, '0')}:00`, completedAt: 'x' }));
    const { deps } = build({ records: [...songs, P('plex:11', { playhead: 1400, duration: 1400, lastPlayed: '2026-10-01 18:00:00', completedAt: 'x' })] });
    const getItem = deps.contentCatalog.getItem;
    deps.contentCatalog.getItem = vi.fn(async (r, id) => (id.startsWith('plex:song') ? { id, title: id, metadata: { type: 'track' } } : getItem(r, id)));
    const service = new HouseholdMediaMemoryService(deps);
    expect((await service.carryOn({})).items.map((i) => i.contentId)).toContain('plex:12');
  });

  it('a failed lookup is not remembered: the next read tries again', async () => {
    const { deps } = build({ records: [P('plex:film', { playhead: 4800, duration: 7200, lastPlayed: '2026-10-01 21:00:00' })] });
    deps.contentCatalog.getItem = vi.fn()
      .mockRejectedValueOnce(new Error('plex down'))
      .mockResolvedValue({ id: 'plex:film', title: 'Film', metadata: { type: 'movie' } });
    const service = new HouseholdMediaMemoryService(deps);
    expect((await service.recent({})).items[0].title).toBeNull();
    expect((await service.recent({})).items[0].title).toBe('Film');
  });

  it('a failed lookup warns through the sampled logger', async () => {
    const { deps } = build({ records: [P('plex:film', { playhead: 4800, duration: 7200, lastPlayed: '2026-10-01 21:00:00' })] });
    deps.contentCatalog.getItem = vi.fn().mockRejectedValue(new Error('plex down'));
    deps.logger.sampled = vi.fn();
    await new HouseholdMediaMemoryService(deps).recent({});
    expect(deps.logger.sampled).toHaveBeenCalledWith('media.household-list.describe_failed', expect.objectContaining({ contentId: 'plex:film' }), expect.objectContaining({ maxPerMinute: expect.any(Number) }));
  });

  it('never runs more than 4 catalog lookups at once', async () => {
    const records = Array.from({ length: 12 }, (_, i) => P(`plex:m${i}`, { playhead: 10, duration: 100, lastPlayed: `2026-10-02 10:00:${String(i).padStart(2, '0')}` }));
    const { deps } = build({ records });
    let inFlight = 0; let peak = 0;
    deps.contentCatalog.getItem = vi.fn(async (_r, id) => {
      inFlight += 1; peak = Math.max(peak, inFlight);
      await new Promise((r) => setImmediate(r));
      inFlight -= 1;
      return { id, title: id, metadata: { type: 'movie' } };
    });
    await new HouseholdMediaMemoryService(deps).recent({ limit: 12 });
    expect(peak).toBeLessThanOrEqual(4);
    expect(peak).toBeGreaterThan(1);
  });

  it('carry on answers within its overall deadline even when the catalog hangs', async () => {
    const { deps } = build({ records: [P('plex:film', { playhead: 4800, duration: 7200, lastPlayed: '2026-10-01 21:00:00' })] });
    deps.contentCatalog.getItem = vi.fn(() => new Promise(() => {}));
    const runtime = { withDeadline: (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('t')), ms))]) };
    const service = new HouseholdMediaMemoryService({ ...deps, clock: Date, runtime, describeTimeoutMs: 60_000, carryOnDeadlineMs: 50 });
    const started = Date.now();
    const { items } = await service.carryOn({});
    expect(Date.now() - started).toBeLessThan(1000);
    expect(items[0]).toMatchObject({ contentId: 'plex:film', title: null });
  });

  it('recent reads only the last 14 days of the ledger', async () => {
    const playLedger = { plays: vi.fn(async () => []) };
    const { deps } = build();
    const now = Date.UTC(2026, 9, 2);
    await new HouseholdMediaMemoryService({ ...deps, playLedger, clock: { now: () => now } }).recent({});
    expect(playLedger.plays).toHaveBeenCalledWith(expect.objectContaining({ from: new Date(now - 14 * 86_400_000).toISOString() }));
  });

  it('says whether marks are available', () => {
    const { deps } = build();
    expect(new HouseholdMediaMemoryService(deps).canMarkWatched).toBe(true);
    expect(new HouseholdMediaMemoryService({ ...deps, markContentWatched: null }).canMarkWatched).toBe(false);
  });

  it('reads app screens from the media config per call; {} when unset or failing', () => {
    const { deps } = build();
    let config = { play_reading: { app_screens: { 'browser:test-a': 'fitness', 'browser:test-b': 'media' } } };
    const service = new HouseholdMediaMemoryService({ ...deps, playReadingConfig: () => config });
    expect(service.appScreens()).toEqual({ 'browser:test-a': 'fitness' });
    config = { play_reading: { app_screens: { 'fleet:test-c': 'piano' } } };
    expect(service.appScreens()).toEqual({ 'fleet:test-c': 'piano' });
    expect(new HouseholdMediaMemoryService(deps).appScreens()).toEqual({});
    expect(new HouseholdMediaMemoryService({ ...deps, playReadingConfig: () => { throw new Error('boom'); } }).appScreens()).toEqual({});
  });
});

describe('shared views for other household lists', () => {
  it('describeMany looks each id up once, through the cache; a miss is null', async () => {
    const { service, deps } = build();
    const first = await service.describeMany(['plex:21', 'plex:21', 'plex:nope', null]);
    expect([...first.keys()]).toEqual(['plex:21', 'plex:nope']);
    expect(first.get('plex:nope')).toBeNull();
    expect(first.get('plex:21')).toEqual(expect.objectContaining({ title: EPISODES['plex:21'].title }));
    // The season's own number and the episode's place ride the display fields (FIND.8b/AC2: "Continue S2E1").
    expect(first.get('plex:21')).toEqual(expect.objectContaining({ parentIndex: 2, itemIndex: 1 }));
    await service.describeMany(['plex:21']);
    expect(deps.contentCatalog.getItem.mock.calls.filter(([, id]) => id === 'plex:21')).toHaveLength(1);
  });
  it('nowPlaying reports what is on screens, or that it cannot know', async () => {
    expect(await build({ nowPlaying: [{ deviceId: 'fleet:tv', contentId: 'plex:1' }] }).service.nowPlaying())
      .toEqual({ known: true, list: [{ deviceId: 'fleet:tv', contentId: 'plex:1' }] });
    expect(await build({ nowPlayingAvailable: false }).service.nowPlaying()).toEqual({ known: false, list: [] });
  });
});

describe('list-change listeners and degraded reads (batch A review)', () => {
  it('tells listeners when the household list changes: remove, restore, watched marks', async () => {
    const { service } = build();
    const seen = [];
    const off = service.onListChanged((change) => seen.push(change));
    await service.removeFromList('h1', 'plex:1');
    await service.restoreToList('h1', 'plex:1');
    await service.markWatched('plex:1', true);
    expect(seen).toEqual([
      { householdId: 'h1', reason: 'removed', id: 'plex:1' },
      { householdId: 'h1', reason: 'restored', id: 'plex:1' },
      { householdId: null, reason: 'watched', id: 'plex:1', watched: true },
    ]);
    off();
    await service.removeFromList('h1', 'plex:2');
    expect(seen).toHaveLength(3);
  });

  it('a throwing listener never fails the write', async () => {
    const { service } = build();
    service.onListChanged(() => { throw new Error('boom'); });
    await expect(service.removeFromList(undefined, 'plex:1')).resolves.toMatchObject({ id: 'plex:1' });
  });

  it('carry on and recent say degraded when a catalog lookup ran out of time', async () => {
    const { deps } = build({ records: [P('plex:film', { playhead: 4800, duration: 7200, lastPlayed: '2026-10-01 21:00:00' })] });
    deps.contentCatalog.getItem = vi.fn(() => new Promise(() => {}));
    const runtime = { withDeadline: (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('t')), ms))]) };
    const service = new HouseholdMediaMemoryService({ ...deps, clock: Date, runtime, describeTimeoutMs: 60_000, carryOnDeadlineMs: 50 });
    expect((await service.carryOn({})).degraded).toBe(true);
    expect((await service.recent({})).degraded).toBe(true);
  });

  it('carry on says degraded when only the next-episode lookup ran out of time', async () => {
    const { deps } = build({ records: [
      P('plex:11', { playhead: 1400, duration: 1400, lastPlayed: '2026-10-01 18:00:00', completedAt: '2026-10-01 18:00:00' }),
      P('plex:12', { playhead: 1400, duration: 1400, lastPlayed: '2026-10-02 18:00:00', completedAt: '2026-10-02 18:00:00' }),
    ] });
    deps.contentCatalog.getList = vi.fn(() => new Promise(() => {}));
    const runtime = { withDeadline: (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('t')), ms))]) };
    const service = new HouseholdMediaMemoryService({ ...deps, clock: Date, runtime, describeTimeoutMs: 50, carryOnDeadlineMs: 5000 });
    const result = await service.carryOn({});
    expect(result.items).toEqual([]);
    expect(result.degraded).toBe(true);
  });

  it('is not degraded when every lookup answered (even "not found")', async () => {
    const { service } = build({ records: [P('plex:missing', { playhead: 4800, duration: 7200, lastPlayed: '2026-10-01 21:00:00' })] });
    expect((await service.carryOn({})).degraded).toBe(false);
  });
});

describe('continue listening: text collections (spec 8.4, B9)', () => {
  const T = (contentId, namespaceId, over = {}) => ({ namespaceId, progress: { contentId, playhead: 0, duration: 0, lastPlayed: '2026-10-02 09:00:00', ...over } });
  const ALMA = Array.from({ length: 63 }, (_, i) => ({
    id: i === 31 ? 'readalong:scripture/bom/sebom/34541' : `readalong:scripture/bom/sebom/a${i + 1}`,
    title: `Alma ${i + 1}`, durationSec: 600, chapter: i + 1, playable: true,
  }));
  const TALKS = [11, 12, 13].map((n) => ({ id: `talk:ldsgc/ldsgc202510/${n}`, title: `Talk ${n}`, durationSec: 700, playable: true }));
  const ITEMS = {
    'readalong:scripture/bom/sebom/34541': { id: 'readalong:scripture/bom/sebom/34541', title: 'Alma 32', metadata: { type: 'readalong', textKind: 'scripture' } },
    'text:scripture/bom/alma': { id: 'text:scripture/bom/alma', title: 'Alma', type: 'book', itemType: 'container' },
    'talk:ldsgc202510/12': { id: 'talk:ldsgc/ldsgc202510/12', title: 'Talk 12', metadata: { type: 'talk', textKind: 'talk' } },
    'text:talk/ldsgc/ldsgc202510': { id: 'text:talk/ldsgc/ldsgc202510', title: 'October 2025', type: 'series', itemType: 'container' },
    'singalong:hymn/2': { id: 'singalong:hymn/2', title: 'The Spirit of God', metadata: { type: 'hymn', textKind: 'hymn' } },
    'plex:book1': { id: 'plex:book1', title: 'Chapter 1', metadata: { type: 'track', parentId: 'book', librarySectionTitle: 'Audiobooks' } },
  };
  const LISTS_T = {
    'scripture/bom/alma': { items: ALMA },
    'talk/ldsgc/ldsgc202510': { items: TALKS },
  };
  function buildText(records) {
    const { deps } = build({ records });
    deps.contentCatalog.getItem = vi.fn(async (_r, id) => ITEMS[id] || null);
    deps.contentCatalog.getList = vi.fn(async (_r, ref) => LISTS_T[ref] || []);
    const textCollections = {
      containerOf: vi.fn(async (id) => ({
        'readalong:scripture/bom/sebom/34541': 'text:scripture/bom/alma',
        'readalong:scripture/bom/rex/34541': 'text:scripture/bom/alma',
        'talk:ldsgc202510/12': 'text:talk/ldsgc/ldsgc202510',
      })[id] ?? null),
    };
    return { service: new HouseholdMediaMemoryService({ ...deps, textCollections }), deps, textCollections };
  }

  it('a scripture chapter in progress is its book, at its chapter of 63', async () => {
    const { service } = buildText([
      T('readalong:scripture/bom/sebom/34541', 'scriptures', { playhead: 200, duration: 635, listenedSec: 400 }),
    ]);
    const { items } = await service.continueListening({});
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      contentId: 'text:scripture/bom/alma', title: 'Alma', partTitle: 'Chapter 32', partIndex: 32, partCount: 63,
      playContentId: 'readalong:scripture/bom/sebom/34541', playhead: 200, duration: 635, textKind: 'scripture', type: 'book',
    });
    expect(items[0].remainingSec).toBe(435 + 31 * 600);
  });

  it('a talk under its short id is its conference; the talk is the part', async () => {
    const { service } = buildText([T('talk:ldsgc202510/12', 'talk', { playhead: 120, duration: 700, listenedSec: 360 })]);
    const { items } = await service.continueListening({});
    expect(items[0]).toMatchObject({
      contentId: 'text:talk/ldsgc/ldsgc202510', title: 'October 2025', partTitle: 'Talk 12', partIndex: 2, partCount: 3,
      playContentId: 'talk:ldsgc202510/12', textKind: 'talk',
    });
  });

  it('a hymn never makes a row', async () => {
    const { service } = buildText([T('singalong:hymn/2', 'hymn', { playhead: 60, duration: 180, listenedSec: 600 })]);
    expect((await service.continueListening({})).items).toEqual([]);
  });

  it('a text row is left out of the plain carry-on list (it is Continue\'s)', async () => {
    const { service } = buildText([
      T('readalong:scripture/bom/sebom/34541', 'scriptures', { playhead: 200, duration: 635, listenedSec: 400 }),
    ]);
    const { items } = await service.carryOn({});
    expect(items.map((i) => i.contentId)).toEqual(['text:scripture/bom/alma']);
  });

  it('without a text source, text items are judged as before', async () => {
    const { deps } = build({ records: [T('readalong:scripture/bom/sebom/34541', 'scriptures', { playhead: 200, duration: 635, listenedSec: 400 })] });
    deps.contentCatalog.getItem = vi.fn(async (_r, id) => ITEMS[id] || null);
    const service = new HouseholdMediaMemoryService(deps);
    expect((await service.continueListening({})).items).toEqual([]);
  });
});

describe('continue listening: text items past the newest 60', () => {
  it('a chapter older than 60 newer unfinished items is still looked at', async () => {
    const films = Array.from({ length: 70 }, (_, i) => P(`plex:f${i}`, { playhead: 10, duration: 100, lastPlayed: `2026-10-02 10:${String(i % 60).padStart(2, '0')}:00` }));
    const chapter = { namespaceId: 'scriptures', progress: { contentId: 'readalong:scripture/bom/sebom/34541', playhead: 200, duration: 635, listenedSec: 400, lastPlayed: '2026-10-01 09:00:00' } };
    const { deps } = build({ records: [...films, chapter] });
    deps.contentCatalog.getItem = vi.fn(async (_r, id) => (id.startsWith('plex:')
      ? { id, title: id, metadata: { type: 'movie' } }
      : { id, title: id === 'text:scripture/bom/alma' ? 'Alma' : 'Alma 32', metadata: { type: 'readalong' } }));
    deps.contentCatalog.getList = vi.fn(async () => ({ items: [{ id: 'readalong:scripture/bom/sebom/34541', durationSec: 635, chapter: 32 }] }));
    const textCollections = { containerOf: async () => 'text:scripture/bom/alma' };
    const { items } = await new HouseholdMediaMemoryService({ ...deps, textCollections }).continueListening({});
    expect(items.map((r) => r.contentId)).toEqual(['text:scripture/bom/alma']);
  });
});

describe('continue listening: container-shaped text keys keep their old treatment', () => {
  it('a conference-folder key (talk:ldsgc202510) is not a talk part', async () => {
    const rec = { namespaceId: 'talk', progress: { contentId: 'talk:ldsgc202510', playhead: 100, duration: 0, listenedSec: 900, lastPlayed: '2026-10-01 09:00:00' } };
    const { deps } = build({ records: [rec] });
    deps.contentCatalog.getItem = vi.fn(async (_r, id) => ({ id, title: 'October 2025', itemType: 'container', metadata: { type: 'conference' } }));
    const textCollections = { containerOf: vi.fn(async () => 'text:talk/ldsgc/ldsgc202510') };
    const service = new HouseholdMediaMemoryService({ ...deps, textCollections });
    expect((await service.continueListening({})).items).toEqual([]);
    expect(textCollections.containerOf).not.toHaveBeenCalled();
  });
});

describe('continue listening: text follow-ups (Section N, no legacy, carry-on)', () => {
  const R = (contentId, over = {}) => ({ namespaceId: 'scriptures', progress: { contentId, playhead: 200, duration: 600, lastPlayed: '2026-10-02 09:00:00', ...over } });
  function buildDc(records) {
    const { deps } = build({ records });
    deps.contentCatalog.getItem = vi.fn(async (_r, id) => (id.startsWith('text:')
      ? { id, title: id === 'text:scripture/dc/doctrine-and-covenants' ? 'Doctrine and Covenants' : 'Alma', type: 'book' }
      : { id, title: id, metadata: { type: 'readalong' } }));
    deps.contentCatalog.getList = vi.fn(async (_r, ref) => ({
      items: ref.startsWith('scripture/dc')
        ? [{ id: 'readalong:scripture/dc/rex/38000', durationSec: 600, chapter: 4 }]
        : [{ id: 'readalong:scripture/bom/sebom/34541', durationSec: 600, chapter: 32 }],
    }));
    const textCollections = {
      containerOf: async (id) => (id.includes('/dc/') ? 'text:scripture/dc/doctrine-and-covenants'
        : id.includes('34541') ? 'text:scripture/bom/alma' : null),
    };
    return new HouseholdMediaMemoryService({ ...deps, textCollections });
  }

  it('a Doctrine and Covenants part reads "Section N"', async () => {
    const service = buildDc([R('readalong:scripture/dc/rex/38000', { listenedSec: 400 })]);
    const { items } = await service.continueListening({});
    expect(items[0]).toMatchObject({ contentId: 'text:scripture/dc/doctrine-and-covenants', partTitle: 'Section 4' });
  });

  it('text progress without listened time makes no row, no review entry, and stays in carry on', async () => {
    const service = buildDc([R('readalong:scripture/bom/sebom/34541')]);
    const answer = await service.continueListening({});
    expect(answer.items).toEqual([]);
    expect(answer.reviewCount).toBe(0);
    expect((await service.carryOn({})).items.map((i) => i.contentId)).toEqual(['readalong:scripture/bom/sebom/34541']);
  });

  it('a text item whose collection is not found stays in carry on', async () => {
    const service = buildDc([R('readalong:scripture/bom/sebom/99999', { listenedSec: 400 })]);
    expect((await service.carryOn({})).items.map((i) => i.contentId)).toEqual(['readalong:scripture/bom/sebom/99999']);
  });
});

describe('continue listening: text polish (versions, poems, the cap, the budget)', () => {
  const R = (contentId, namespaceId, over = {}) => ({ namespaceId, progress: { contentId, playhead: 100, duration: 600, lastPlayed: '2026-10-02 09:00:00', ...over } });
  function svc(records, { items = {}, lists = {}, containerOf, extra = {} } = {}) {
    const { deps } = build({ records });
    deps.contentCatalog.getItem = vi.fn(async (_r, id) => items[id] ?? { id, title: id, metadata: { type: id.startsWith('plex:') ? 'movie' : 'readalong' } });
    deps.contentCatalog.getList = vi.fn(async (_r, ref) => lists[ref] ?? { items: [] });
    const textCollections = { containerOf: vi.fn(containerOf) };
    return { service: new HouseholdMediaMemoryService({ ...deps, textCollections, ...extra }), textCollections, deps };
  }

  it('one chapter heard in two versions is one row, its listened time counted once', async () => {
    const { service } = svc([
      R('readalong:scripture/bom/sebom/34541', 'scriptures', { playhead: 600, duration: 600, listenedSec: 500, lastPlayed: '2026-10-01 09:00:00' }),
      R('readalong:scripture/bom/rex/34541', 'scriptures', { playhead: 200, duration: 635, listenedSec: 300 }),
    ], {
      items: { 'text:scripture/bom/alma': { id: 'text:scripture/bom/alma', title: 'Alma', type: 'book' } },
      lists: { 'scripture/bom/alma': { items: [
        { id: 'readalong:scripture/bom/sebom/34540', durationSec: 600, chapter: 31 },
        { id: 'readalong:scripture/bom/sebom/34541', durationSec: 600, chapter: 32 },
      ] } },
      containerOf: async () => 'text:scripture/bom/alma',
    });
    const { items } = await service.continueListening({});
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      contentId: 'text:scripture/bom/alma', playContentId: 'readalong:scripture/bom/rex/34541',
      partTitle: 'Chapter 32', partIndex: 2, partCount: 2, listenedSec: 500,
    });
  });

  it('a poem collection is a row', async () => {
    const { service } = svc([R('readalong:poetry/remedy/02', 'poetry', { playhead: 20, duration: 60, listenedSec: 360 })], {
      items: { 'text:poem/remedy': { id: 'text:poem/remedy', title: 'Remedy', type: 'series' },
        'readalong:poetry/remedy/02': { id: 'readalong:poetry/remedy/02', title: 'i thank You God', metadata: { type: 'readalong' } } },
      lists: { 'poem/remedy': { items: [{ id: 'readalong:poetry/remedy/01', durationSec: 63 }, { id: 'readalong:poetry/remedy/02', durationSec: 60 }] } },
      containerOf: async () => 'text:poem/remedy',
    });
    const { items } = await service.continueListening({});
    expect(items[0]).toMatchObject({ contentId: 'text:poem/remedy', title: 'Remedy', partTitle: 'i thank You God', partIndex: 2, partCount: 2, textKind: 'poem', type: 'series' });
  });

  it('looks at 24 text items past the newest 60; the 25th is left out', async () => {
    const films = Array.from({ length: 60 }, (_, i) => R(`plex:f${i}`, 'plex/6_movies', { lastPlayed: `2026-10-03 10:${String(i).padStart(2, '0')}:00` }));
    const poems = Array.from({ length: 25 }, (_, i) => R(`readalong:poetry/c${i}/01`, 'poetry', {
      listenedSec: 400, lastPlayed: `2026-10-02 09:${String(59 - i).padStart(2, '0')}:00`,
    }));
    const { service, textCollections } = svc([...films, ...poems], {
      lists: Object.fromEntries(poems.map((_, i) => [`poem/c${i}`, { items: [{ id: `readalong:poetry/c${i}/01`, durationSec: 60 }] }])),
      containerOf: async (id) => `text:poem/${id.split('/')[1]}`,
    });
    const { items } = await service.continueListening({ limit: 50 });
    expect(items).toHaveLength(24);
    expect(items.map((r) => r.contentId)).not.toContain('text:poem/c24');
    expect(textCollections.containerOf).toHaveBeenCalledTimes(24);
  });

  it('a talk not in its conference\'s list (a non-talk) still rows under the conference, with no part index', async () => {
    const { service } = svc([R('talk:ldsgc/ldsgc202510/11', 'talk', { playhead: 100, duration: 400, listenedSec: 360 })], {
      items: { 'text:talk/ldsgc/ldsgc202510': { id: 'text:talk/ldsgc/ldsgc202510', title: 'October 2025', type: 'series' },
        'talk:ldsgc/ldsgc202510/11': { id: 'talk:ldsgc/ldsgc202510/11', title: 'Sustaining of General Authorities', metadata: { type: 'talk' } } },
      lists: { 'talk/ldsgc/ldsgc202510': { items: [{ id: 'talk:ldsgc/ldsgc202510/12', durationSec: 700 }, { id: 'talk:ldsgc/ldsgc202510/13', durationSec: 600 }] } },
      containerOf: async () => 'text:talk/ldsgc/ldsgc202510',
    });
    const { items } = await service.continueListening({});
    expect(items[0]).toMatchObject({ contentId: 'text:talk/ldsgc/ldsgc202510', partTitle: 'Sustaining of General Authorities', partIndex: null, partCount: 2, remainingSec: 300 });
  });

  it('a text-source lookup is bounded by the request deadline', async () => {
    const runtime = { withDeadline: (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('t')), ms))]) };
    const { service } = svc([R('readalong:poetry/remedy/02', 'poetry', { listenedSec: 400 })], {
      containerOf: () => new Promise(() => {}),
      extra: { clock: Date, runtime, describeTimeoutMs: 60_000, carryOnDeadlineMs: 50 },
    });
    const started = Date.now();
    const answer = await service.continueListening({});
    expect(Date.now() - started).toBeLessThan(1000);
    expect(answer.items).toEqual([]);
    expect(answer.degraded).toBe(true);
  });

  it('a text-source lookup is not made once the request deadline has passed', async () => {
    let now = 0;
    const { deps } = build({ records: [R('readalong:poetry/remedy/02', 'poetry', { listenedSec: 400 })] });
    // The lookup answers in time; the clock passes the deadline just after it.
    deps.contentCatalog.getItem = vi.fn(async (_r, id) => { queueMicrotask(() => { now = 10_000; }); return { id, title: id, metadata: { type: 'readalong' } }; });
    const textCollections = { containerOf: vi.fn(async () => 'text:poem/remedy') };
    const service = new HouseholdMediaMemoryService({ ...deps, textCollections, clock: { now: () => now }, carryOnDeadlineMs: 5000 });
    const answer = await service.continueListening({});
    expect(textCollections.containerOf).not.toHaveBeenCalled();
    expect(answer.degraded).toBe(true);
  });
});

describe('carry on keeps only plays someone would resume, ranked (Phase 4)', () => {
  // now = 2026-10-02 23:00 (build's nowTimestamp)
  const filmRecord = (over = {}) => P('plex:film', { playhead: 2400, duration: 7200, lastPlayed: '2026-10-01 21:00:00', lastDevice: 'fleet:livingroom-tv', spots: tvSpot, ...over });
  const row = (over) => ({ startedAt: '2026-10-02T04:00:00.000Z', localTime: '2026-10-01 21:00:00', deviceId: 'fleet:livingroom-tv', contentId: 'plex:film', kind: 'movie', context: null, origin: null, ...over });
  const withLedger = (records, rows, extra = {}) => {
    const { deps } = build({ records, ...extra });
    const playLedger = { plays: vi.fn(async () => rows) };
    return { service: new HouseholdMediaMemoryService({ ...deps, playLedger, ...extra.deps }), deps, playLedger };
  };

  it('leaves out an item whose newest play was in an app (context.surface fitness)', async () => {
    const { service, deps } = withLedger([filmRecord()], [row({ deviceId: 'browser:test-garage', context: { surface: 'fitness' } })]);
    expect((await service.carryOn({})).items).toEqual([]);
    expect(deps.logger.info).toHaveBeenCalledWith('media.carry-on.ranked', expect.objectContaining({ kept: 0, dropped: { 'kind:app': 1 } }));
  });

  it('a play recorded before contexts on a configured app screen is an app play; a later Media play brings it back', async () => {
    const config = { play_reading: { app_screens: { 'browser:test-garage': 'fitness' } } };
    const appRow = row({ deviceId: 'browser:test-garage', startedAt: '2026-10-02T03:00:00.000Z', localTime: '2026-10-01 20:00:00' });
    const app = withLedger([filmRecord()], [appRow], { deps: { playReadingConfig: () => config } });
    expect((await app.service.carryOn({})).items).toEqual([]);

    const later = row({ context: { surface: 'media' } });
    const media = withLedger([filmRecord()], [appRow, later], { deps: { playReadingConfig: () => config } });
    expect((await media.service.carryOn({})).items.map((i) => i.contentId)).toEqual(['plex:film']);
  });

  it('three unfinished episodes of one show return one entry', async () => {
    const ep = (id, lastPlayed) => P(id, { playhead: 600, duration: 1400, lastPlayed });
    const { service } = build({ records: [ep('plex:11', '2026-10-01 18:00:00'), ep('plex:12', '2026-10-02 18:00:00'), ep('plex:21', '2026-09-30 18:00:00')] });
    const { items } = await service.carryOn({});
    expect(items.map((i) => i.contentId)).toEqual(['plex:12']);
  });

  it('with no ledger at all, a half-watched film is still returned (unknown kind is kept)', async () => {
    const { service } = build({ records: [filmRecord()] });
    expect((await service.carryOn({})).items.map((i) => i.contentId)).toEqual(['plex:film']);
  });

  it('nowOn still lists an app play that is on a screen now', async () => {
    const { service } = withLedger([filmRecord()], [row({ deviceId: 'browser:test-garage', context: { surface: 'fitness' } })], {
      nowPlaying: [{ deviceId: 'browser:test-garage', screenId: null, contentId: 'plex:film', state: 'playing', position: 2500 }],
    });
    const result = await service.carryOn({});
    expect(result.items).toEqual([]);
    expect(result.nowOn).toEqual([expect.objectContaining({ contentId: 'plex:film', deviceId: 'browser:test-garage' })]);
  });

  it('this screen (by any of its aliases) breaks a tie', async () => {
    const records = [
      P('plex:film', { playhead: 2400, duration: 7200, lastPlayed: '2026-10-01 21:00:00', spots: { 'browser:test-old-tab': { playhead: 2400, duration: 7200, lastPlayed: '2026-10-01 21:00:00' } } }),
      P('plex:doc', { playhead: 2400, duration: 7200, lastPlayed: '2026-10-01 21:00:00', spots: { 'fleet:test-other': { playhead: 2400, duration: 7200, lastPlayed: '2026-10-01 21:00:00' } } }),
    ];
    const screenAliases = vi.fn(async (id) => (id === 'fleet:test-here' ? [id, 'browser:test-old-tab'] : [id]));
    const { deps } = build({ records });
    const here = await new HouseholdMediaMemoryService({ ...deps, screenAliases }).carryOn({ deviceId: 'fleet:test-here' });
    expect(screenAliases).toHaveBeenCalledWith('fleet:test-here', undefined);
    expect(here.items.map((i) => i.contentId)).toEqual(['plex:film', 'plex:doc']);
    const other = await new HouseholdMediaMemoryService({ ...deps, screenAliases }).carryOn({ deviceId: 'fleet:test-other' });
    expect(other.items.map((i) => i.contentId)).toEqual(['plex:doc', 'plex:film']);
  });

  it('logs the ranking at info only when something was dropped', async () => {
    const { service, deps } = withLedger([filmRecord()], [row({ context: { surface: 'media' } })]);
    await service.carryOn({});
    expect(deps.logger.info).not.toHaveBeenCalledWith('media.carry-on.ranked', expect.anything());
    expect(deps.logger.debug).toHaveBeenCalledWith('media.carry-on.ranked', expect.objectContaining({ kept: 1, dropped: {} }));
  });

  it('a drop that is not about the play\'s kind (barely started) is not worth an info', async () => {
    const { service, deps } = withLedger([filmRecord({ playhead: 20, percent: 0 })], [row({ context: { surface: 'media' } })]);
    const result = await service.carryOn({});
    expect(result.items).toEqual([]);
    expect(deps.logger.info).not.toHaveBeenCalledWith('media.carry-on.ranked', expect.anything());
    expect(deps.logger.debug).toHaveBeenCalledWith('media.carry-on.ranked', expect.objectContaining({ dropped: { 'barely-started': 1 } }));
  });

  it('one build ranks for many screens without new catalog lookups', async () => {
    const records = [
      P('plex:film', { playhead: 2400, duration: 7200, lastPlayed: '2026-10-01 21:00:00', spots: { 'fleet:test-a': { playhead: 2400, duration: 7200, lastPlayed: '2026-10-01 21:00:00' } } }),
      P('plex:doc', { playhead: 2400, duration: 7200, lastPlayed: '2026-10-01 21:00:00', spots: { 'fleet:test-b': { playhead: 2400, duration: 7200, lastPlayed: '2026-10-01 21:00:00' } } }),
    ];
    const { service, deps } = build({ records });
    const built = await service.carryOnBuild({});
    const lookups = deps.contentCatalog.getItem.mock.calls.length;
    expect((await service.rankCarryOnBuild(built, { deviceId: 'fleet:test-a' })).items.map((i) => i.contentId)).toEqual(['plex:film', 'plex:doc']);
    expect((await service.rankCarryOnBuild(built, { deviceId: 'fleet:test-b' })).items.map((i) => i.contentId)).toEqual(['plex:doc', 'plex:film']);
    expect(deps.contentCatalog.getItem.mock.calls.length).toBe(lookups);
  });

  it('reads 45 days of the ledger and at least 40 candidates before cutting to the limit', async () => {
    const { service, playLedger } = withLedger([filmRecord()], []);
    await service.carryOn({ limit: 1 });
    expect(playLedger.plays).toHaveBeenCalledWith(expect.objectContaining({ from: new Date(0 - 45 * 86_400_000).toISOString() }));
  });
});

describe('history in sittings (Phase 5)', () => {
  // clock.now() = 2026-12-01 18:00 UTC
  const NOW = Date.UTC(2026, 11, 1, 18, 0);
  const song = (minute, extra = {}) => ({
    deviceId: 'fleet:test-phone', contentId: `plex:song${minute}`, title: `Song ${minute}`, kind: 'track', origin: null,
    context: { surface: 'car' }, startedAt: new Date(Date.UTC(2026, 11, 1, 16, minute)).toISOString(),
    localTime: `2026-12-01 08:${String(minute).padStart(2, '0')}:00`, ...extra,
  });
  const withLedger = (rows, extra = {}) => {
    const { deps } = build();
    const playLedger = { plays: vi.fn(async () => rows) };
    const service = new HouseholdMediaMemoryService({ ...deps, clock: { now: () => NOW }, playLedger, ...extra });
    return { service, deps, playLedger };
  };

  it('twenty songs in the car come back as one sitting labelled "In the car"', async () => {
    const { service, playLedger } = withLedger(Array.from({ length: 20 }, (_, i) => song(i * 2)));
    const { sittings, degraded } = await service.history({});
    expect(playLedger.plays).toHaveBeenCalledWith(expect.objectContaining({ from: new Date(NOW - 14 * 86_400_000).toISOString() }));
    expect(degraded).toBe(false);
    expect(sittings).toHaveLength(1);
    expect(sittings[0]).toMatchObject({
      id: `fleet:test-phone|${song(0).startedAt}`, deviceId: 'fleet:test-phone', screenId: 'test-phone',
      kind: 'ambient', surface: 'car', count: 20, label: 'In the car',
      startedAt: song(0).startedAt, lastStartedAt: song(38).startedAt, audience: [],
    });
    expect(sittings[0].items).toHaveLength(20);
    expect(sittings[0].items[0]).toEqual({ contentId: 'plex:song0', title: 'Song 0', thumbnail: null, type: 'track',
      startedAt: song(0).startedAt, localTime: song(0).localTime, parentId: null, grandparentId: null });
  });

  it('a development-tagged play is absent', async () => {
    const { service } = withLedger([song(0), song(50, { contentId: 'plex:demo', deviceId: 'fleet:test-tv', context: { surface: 'media', tags: ['development'] } })]);
    const { sittings } = await service.history({});
    expect(sittings.map((s) => s.deviceId)).toEqual(['fleet:test-phone']);
    expect(sittings.flatMap((s) => s.items.map((i) => i.contentId))).not.toContain('plex:demo');
  });

  it('an FHE sitting is labelled by its list, and its first items are described', async () => {
    const fhe = { surface: 'screen-menu', launchedFrom: { kind: 'list', id: 'menu:fhe', name: 'Family Home Evening' } };
    const { service } = withLedger([
      song(0, { deviceId: 'fleet:test-tv', contentId: 'plex:11', kind: 'episode', context: fhe }),
      song(5, { deviceId: 'fleet:test-tv', contentId: 'plex:film', kind: 'movie', context: fhe }),
    ]);
    const [sitting] = (await service.history({})).sittings;
    expect(sitting).toMatchObject({ kind: 'occasion', label: 'Family Home Evening', count: 2, launchedFrom: fhe.launchedFrom });
    expect(sitting.items[0]).toMatchObject({ contentId: 'plex:11', title: 'S1E1', thumbnail: '/t/11', type: 'episode' });
  });

  it('app plays from a configured app screen read as their app, with the people named', async () => {
    const config = { play_reading: { app_screens: { 'browser:test-piano': 'piano' } } };
    const { service } = withLedger(
      [song(0, { deviceId: 'browser:test-piano', contentId: 'plex:film', kind: 'movie', context: null }),
        song(3, { deviceId: 'browser:test-piano', contentId: 'plex:doc', kind: 'movie', context: { audience: ['user-a'] } })],
      { playReadingConfig: () => config, householdMember: (id) => (id === 'user-a' ? { name: 'Person A' } : null) },
    );
    const [sitting] = (await service.history({})).sittings;
    expect(sitting).toMatchObject({ kind: 'app', surface: 'piano', label: 'Piano lesson · Person A', screenId: null,
      audience: [{ id: 'user-a', name: 'Person A' }] });
  });

  it('names only members of this household: a foreign or unknown id is dropped from audience and label', async () => {
    const members = { 'user-a': { name: 'Person A', household: 'test-home' }, 'user-f': { name: 'Person F', household: 'other-home' } };
    const householdMember = vi.fn((id, householdId) => {
      const m = members[id];
      return m && m.household === (householdId ?? 'test-home') ? { name: m.name } : null;
    });
    const { service } = withLedger([song(0, { context: { surface: 'car', audience: ['user-f', 'user-a', 'user-unknown'] } })], { householdMember });
    const [sitting] = (await service.history({})).sittings;
    expect(sitting.audience).toEqual([{ id: 'user-a', name: 'Person A' }]);
    expect(sitting.label).toBe('In the car · Person A');
    expect(householdMember).toHaveBeenCalledWith('user-f', null);
    const { service: none } = withLedger([song(0, { context: { surface: 'car', audience: ['user-b'] } })]);
    const [alone] = (await none.history({})).sittings;
    expect(alone.audience).toEqual([]);
    expect(alone.label).toBe('In the car');
  });

  it('sends the timezone the ledger\'s local times are written in', async () => {
    const { service } = withLedger([song(0)], { timezone: () => 'Pacific/Kiritimati' });
    expect((await service.history({})).tz).toBe('Pacific/Kiritimati');
    const { service: plain } = withLedger([song(0)]);
    expect((await plain.history({})).tz).toBe(null);
  });

  it('describes the newest sittings first and each item once', async () => {
    const { service, deps } = withLedger([
      song(0, { deviceId: 'fleet:test-old', contentId: 'plex:11', localTime: '2026-12-01 07:00:00', startedAt: '2026-12-01T15:00:00.000Z' }),
      song(0, { deviceId: 'fleet:test-new', contentId: 'plex:12', localTime: '2026-12-01 09:00:00', startedAt: '2026-12-01T17:00:00.000Z' }),
      song(0, { deviceId: 'fleet:test-new2', contentId: 'plex:12', localTime: '2026-12-01 09:01:00', startedAt: '2026-12-01T17:01:00.000Z' }),
    ]);
    await service.history({});
    const asked = deps.contentCatalog.getItem.mock.calls.map((c) => c[1]);
    expect(asked).toEqual(['plex:12', 'plex:11']);
  });

  it('drops a removed item from its sitting without splitting the sitting; a sitting left empty goes', async () => {
    // 0, 30, 60 minutes apart: the middle song holds the sitting together.
    const rows = [song(0), song(30), { ...song(0), contentId: 'plex:late', startedAt: new Date(Date.UTC(2026, 11, 1, 17, 0)).toISOString(), localTime: '2026-12-01 09:00:00' }];
    const { service, deps } = withLedger([...rows, song(0, { deviceId: 'fleet:test-tv', contentId: 'plex:gone', context: { surface: 'media' } })]);
    await deps.listsStore.saveRemoved({
      'plex:song30': { removedAt: '2026-12-01 08:45:00' },
      'plex:gone': { removedAt: '2026-12-01 08:45:00' },
      'plex:late': { removedAt: '2026-12-01 08:45:00' }, // removed before it was played: kept
    }, undefined);
    const { sittings } = await service.history({});
    expect(sittings).toHaveLength(1);
    expect(sittings[0].items.map((i) => i.contentId)).toEqual(['plex:song0', 'plex:late']);
    expect(sittings[0].count).toBe(2);
  });

  it('rows from before contexts (null kind, string origin, no title) still read as words', async () => {
    const { service } = withLedger([song(0, { contentId: 'plex:gone', kind: null, title: null, origin: 'office-tv', context: null, deviceId: 'fleet:test-tv' })]);
    const [sitting] = (await service.history({})).sittings;
    expect(sitting.label).toBe('Something played');
    expect(JSON.stringify(sitting)).not.toMatch(/undefined/);
  });

  it('caps days and the number of sittings; no ledger is an empty answer', async () => {
    const rows = [0, 1, 2].map((d) => song(0, { deviceId: `fleet:test-${d}` }));
    const { service, playLedger } = withLedger(rows);
    expect((await service.history({ days: '400', limit: '2' })).sittings).toHaveLength(2);
    expect(playLedger.plays).toHaveBeenLastCalledWith(expect.objectContaining({ from: new Date(NOW - 90 * 86_400_000).toISOString() }));
    expect(await build().service.history({})).toEqual({ sittings: [], tz: null, degraded: false });
  });
});
