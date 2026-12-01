import { describe, it, expect, vi } from 'vitest';
import { MediaPicksService } from "./MediaPicksService.mjs";

const NOW = Date.parse('2026-12-01T18:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;
const ago = (days) => new Date(NOW - days * DAY).toISOString();

function build({ rows = [], favourites = [], candidates = [], ranked = [], added = [], unwatched = [], nowPlaying = [], removed = [] } = {}) {
  let local = '2026-12-01 11:00:00';
  const memory = {
    listFavourites: vi.fn(async () => ({ items: favourites })),
    carryOnBuild: vi.fn(async () => ({ candidates, nowOn: [] })),
    rankCarryOnBuild: vi.fn(async () => ({ items: ranked })),
    nowPlaying: vi.fn(async () => ({ known: true, list: nowPlaying })),
    listRemoved: vi.fn(async () => ({ items: removed.map((id) => ({ id })) })),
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
});
