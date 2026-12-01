import { describe, it, expect, vi } from 'vitest';
import { MediaPicksService } from "./MediaPicksService.mjs";

const NOW = Date.parse('2026-12-01T18:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;
const ago = (days) => new Date(NOW - days * DAY).toISOString();

/** A day store shared across "restarts" (new service instances). */
function memoryStore() {
  const files = new Map();
  return {
    files,
    load: vi.fn(async (hid) => (files.has(hid ?? '') ? structuredClone(files.get(hid ?? '')) : null)),
    save: vi.fn(async (hid, day) => { files.set(hid ?? '', structuredClone(day)); }),
  };
}

function build({ rows = [], favourites = [], candidates = [], ranked = [], added = [], unwatched = [], nowPlaying = [], removed = [],
  described = {}, dropped = [], store = null, local: startLocal = '2026-12-01 11:00:00' } = {}) {
  let local = startLocal;
  const memory = {
    listFavourites: vi.fn(async () => ({ items: favourites })),
    carryOnBuild: vi.fn(async () => ({ candidates, nowOn: [] })),
    rankCarryOnBuild: vi.fn(async () => ({ items: ranked, dropped })),
    nowPlaying: vi.fn(async () => ({ known: true, list: nowPlaying })),
    listRemoved: vi.fn(async () => ({ items: removed.map((id) => ({ id })) })),
    describeMany: vi.fn(async (ids) => new Map(ids.map((id) => [id, described[id] ?? null]))),
  };
  const library = {
    recentlyAdded: vi.fn(async () => added),
    unwatched: vi.fn(async () => unwatched),
  };
  const logger = { info: vi.fn(), warn: vi.fn() };
  const service = new MediaPicksService({
    memory, library, logger,
    playLedger: { plays: vi.fn(async () => rows) },
    nowLocal: () => local,
    clock: { now: () => NOW },
    dayStore: store,
  });
  return { service, memory, library, logger, setLocal: (v) => { local = v; } };
}

describe('MediaPicksService', () => {
  it('picks from the household library with one reason each: next, quiet favourite, added this week, not watched', async () => {
    const { service } = build({
      candidates: [
        { contentId: 'plex:ep5', reason: 'next-episode', title: 'Ep 5', grandparentId: '900', grandparentTitle: 'Bluey' },
        { contentId: 'plex:film', reason: 'unfinished', title: 'Film' },
      ],
      favourites: [{ id: 'plex:fav-quiet', kind: 'item', title: 'Quiet' }, { id: 'plex:fav-busy', kind: 'item', title: 'Busy' }],
      rows: [
        { contentId: 'plex:fav-quiet', startedAt: ago(70) },
        { contentId: 'plex:fav-busy', startedAt: ago(3) },
        { contentId: 'plex:new-played', startedAt: ago(1) },
      ],
      added: [
        { id: 'plex:new', type: 'movie', title: 'New', addedAt: ago(2) },
        { id: 'plex:new-played', type: 'movie', title: 'Seen', addedAt: ago(2) },
        { id: 'plex:old', type: 'movie', title: 'Old', addedAt: ago(20) },
      ],
      unwatched: [{ id: 'plex:never', type: 'movie', title: 'Never' }],
    });
    const { date, items } = await service.picks({});
    expect(date).toBe('2026-12-01');
    expect(items.map((p) => [p.id, p.reason.code, p.reason.text])).toEqual([
      ['plex:ep5', 'next', 'Next in Bluey'],
      ['plex:fav-quiet', 'favourite', 'A favourite, last played 70 days ago'],
      ['plex:new', 'added', 'Added this week'],
      ['plex:never', 'unwatched', 'Not watched yet'],
    ]);
  });

  it('never repeats what Carry on shows', async () => {
    const { service } = build({
      candidates: [{ contentId: 'plex:ep5', reason: 'next-episode', grandparentId: '900' }],
      ranked: [{ contentId: 'plex:ep4', grandparentId: '900' }],
    });
    expect((await service.picks({})).items).toEqual([]);
  });

  it('never offers the next part of something last played in an app; a stale series is still offered', async () => {
    const { service } = build({
      candidates: [
        { contentId: 'plex:workout-2', reason: 'next-episode', title: 'Workout 2', grandparentId: '700', grandparentTitle: 'A Programme' },
        { contentId: 'plex:ep9', reason: 'next-episode', title: 'Ep 9', grandparentId: '900', grandparentTitle: 'A Show' },
      ],
      dropped: [{ contentId: 'plex:workout-2', reason: 'kind:app' }, { contentId: 'plex:ep9', reason: 'stale' }],
    });
    expect((await service.picks({})).items.map((p) => p.id)).toEqual(['plex:ep9']);
  });

  it('is the same all day, built once; a new day builds again', async () => {
    const { service, library, setLocal } = build({ unwatched: Array.from({ length: 12 }, (_, i) => ({ id: `plex:u${i}`, type: 'movie' })) });
    const morning = await service.picks({});
    setLocal('2026-12-01 21:00:00');
    expect(await service.picks({})).toEqual(morning);
    expect(library.unwatched).toHaveBeenCalledTimes(1);
    setLocal('2026-12-02 07:00:00');
    const tomorrow = await service.picks({});
    expect(library.unwatched).toHaveBeenCalledTimes(2);
    expect(tomorrow.items.map((p) => p.id)).not.toEqual(morning.items.map((p) => p.id));
  });

  it('applies what is playing and what was removed on every read', async () => {
    const { service, memory } = build({ unwatched: [{ id: 'plex:a', type: 'movie' }, { id: 'plex:b', type: 'movie' }] });
    expect((await service.picks({})).items).toHaveLength(2);
    memory.nowPlaying.mockResolvedValueOnce({ known: true, list: [{ contentId: 'plex:a' }] });
    memory.listRemoved.mockResolvedValueOnce({ items: [{ id: 'plex:b' }] });
    expect((await service.picks({})).items).toEqual([]);
  });

  it('a failing source is logged and left out; the others still come back', async () => {
    const { service, library, logger } = build({ unwatched: [{ id: 'plex:u', type: 'movie' }] });
    library.recentlyAdded.mockRejectedValueOnce(new Error('plex down'));
    const { items } = await service.picks({});
    expect(items.map((p) => p.id)).toEqual(['plex:u']);
    expect(logger.warn).toHaveBeenCalledWith('media.picks.source_failed', expect.objectContaining({ source: 'added' }));
  });

  it('a day whose library failed is not kept: the next read chooses again, and only a whole day is stored', async () => {
    const store = memoryStore();
    const { service, library } = build({ store, unwatched: [{ id: 'plex:u', type: 'movie' }],
      added: [{ id: 'plex:new', type: 'movie', addedAt: ago(1) }] });
    // Plex answered for one library and failed another: not a day to hold until midnight.
    library.unwatched.mockResolvedValueOnce({ items: [], failed: ['6'] });
    expect((await service.picks({})).items.map((p) => p.id)).toEqual(['plex:new']);
    expect(store.save).not.toHaveBeenCalled();
    const again = await service.picks({});
    expect(library.unwatched).toHaveBeenCalledTimes(2);
    expect(again.items.map((p) => p.id).sort()).toEqual(['plex:new', 'plex:u']);
    expect(store.save).toHaveBeenCalledTimes(1);
    await service.picks({});
    expect(library.unwatched).toHaveBeenCalledTimes(2);
  });

  it('a restart on the same day reads the same picks, even when the library changed meanwhile', async () => {
    const store = memoryStore();
    const unwatched = Array.from({ length: 12 }, (_, i) => ({ id: `plex:u${i}`, type: 'movie' }));
    const first = build({ store, unwatched });
    const before = (await first.service.picks({})).items.map((p) => p.id);
    // A new process, later the same day, with a different library answer.
    const second = build({ store, unwatched: unwatched.slice(3).reverse(), local: '2026-12-01 20:00:00' });
    expect((await second.service.picks({})).items.map((p) => p.id)).toEqual(before);
    expect(second.library.unwatched).not.toHaveBeenCalled();
    // The next day is chosen again.
    const third = build({ store, unwatched, local: '2026-12-02 08:00:00' });
    await third.service.picks({});
    expect(third.library.unwatched).toHaveBeenCalledTimes(1);
  });

  it('a watched mark filters the day\'s picks and never chooses them again, across a restart too', async () => {
    const store = memoryStore();
    const unwatched = Array.from({ length: 12 }, (_, i) => ({ id: `plex:u${i}`, type: 'movie' }));
    const { service, library } = build({ store, unwatched });
    const before = (await service.picks({})).items.map((p) => p.id);
    await service.noteWatched(before[1], true);
    const after = (await service.picks({})).items.map((p) => p.id);
    expect(after).toEqual(before.filter((id) => id !== before[1]));
    expect(library.unwatched).toHaveBeenCalledTimes(1);
    const restarted = build({ store, unwatched, local: '2026-12-01 22:00:00' });
    expect((await restarted.service.picks({})).items.map((p) => p.id)).toEqual(after);
    // Unmarking brings it back in its place.
    await restarted.service.noteWatched(before[1], false);
    expect((await restarted.service.picks({})).items.map((p) => p.id)).toEqual(before);
  });

  it('a picked show leaves while one of its episodes is playing', async () => {
    const { service, memory } = build({
      unwatched: [{ id: 'plex:show', type: 'show' }, { id: 'plex:film', type: 'movie' }],
      described: { 'plex:ep3': { parentId: '701', grandparentId: 'show' } },
    });
    memory.nowPlaying.mockResolvedValue({ known: true, list: [{ contentId: 'plex:ep3' }] });
    expect((await service.picks({})).items.map((p) => p.id)).toEqual(['plex:film']);
  });
});
