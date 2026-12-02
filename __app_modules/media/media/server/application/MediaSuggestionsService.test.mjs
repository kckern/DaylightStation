import { describe, it, expect, vi } from 'vitest';
import { MediaSuggestionsService } from "./MediaSuggestionsService.mjs";
import { selectPlays } from "../domain/playLedger.mjs";

const NOW = Date.parse('2026-10-03T14:30:00.000Z'); // 07:30 local in the fixtures below
const local = (day, time) => `2026-10-${String(day).padStart(2, '0')} ${time}`;
const iso = (day) => `2026-10-${String(day).padStart(2, '0')}T14:00:00.000Z`;

function build({ rows = [], favourites = [], carry = [], nowPlaying = [], removed = [] } = {}) {
  let now = NOW;
  const memory = {
    listFavourites: vi.fn(async () => ({ items: favourites })),
    carryOnBuild: vi.fn(async () => ({ candidates: carry, nowOn: [], nowPlayingKnown: true, degraded: false })),
    rankCarryOnBuild: vi.fn(async (built) => ({ items: built.candidates, nowOn: [], nowPlayingKnown: true, degraded: built.degraded === true })),
    listRemoved: vi.fn(async () => ({ items: removed.map((id) => ({ id, removedAt: 't' })) })),
    nowPlaying: vi.fn(async () => ({ known: true, list: nowPlaying })),
    describeMany: vi.fn(async (ids) => new Map(ids.map((id) => [id, { title: `Title ${id}`, thumbnail: `/t/${id}`, type: id === 'plex:bluey' ? 'show' : 'movie' }]))),
  };
  const service = new MediaSuggestionsService({
    memory,
    playLedger: { plays: vi.fn(async (q) => selectPlays(rows, q)) },
    clock: { now: () => now },
    logger: { info: vi.fn(), warn: vi.fn() },
  });
  return { service, memory, advance: (ms) => { now += ms; } };
}

const blueyRows = (deviceId) => [1, 2, 3].map((d) => ({
  deviceId, contentId: `plex:e${d}`, title: `S1E${d}`, kind: 'episode', parentId: 'plex:s1', grandparentId: 'plex:bluey',
  localTime: local(d, '07:10:00'), startedAt: iso(d),
}));

describe('MediaSuggestionsService', () => {
  it('builds carry on then favourites, and nothing else (no time-of-day, no new)', async () => {
    const { service } = build({
      rows: blueyRows('fleet:livingroom-tv'),
      favourites: [{ id: 'plex:fav', kind: 'collection', title: 'Fav' }],
      carry: [{ contentId: 'plex:film', title: 'Film', type: 'movie', percent: 40, reason: 'unfinished' }],
    });
    const result = await service.suggest({ deviceId: 'fleet:livingroom-tv' });
    expect(result.empty).toBe(false);
    expect(result.rows.map((r) => [r.id, r.title, r.items.map((i) => i.id)])).toEqual([
      ['carry-on', 'Carry on', ['plex:film']],
      ['favourites', 'Favourites', ['plex:fav']],
    ]);
  });

  it('caches the build for 5 minutes but applies now-playing and removal on every request', async () => {
    const { service, memory, advance } = build({
      rows: blueyRows('fleet:livingroom-tv'),
      favourites: [{ id: 'plex:bluey', kind: 'collection', title: 'Bluey' }],
      carry: [{ contentId: 'plex:film', title: 'Film' }],
    });
    await service.suggest({ deviceId: 'fleet:livingroom-tv' });
    memory.nowPlaying.mockResolvedValueOnce({ known: true, list: [{ deviceId: 'fleet:office-tv', contentId: 'plex:e2' }] });
    const whilePlaying = await service.suggest({ deviceId: 'fleet:livingroom-tv' });
    // Bluey is on in the office (its episode's show is excluded through the ledger's parents).
    expect(whilePlaying.rows.map((r) => r.id)).toEqual(['carry-on']);
    memory.listRemoved.mockResolvedValueOnce({ items: [{ id: 'plex:film' }] });
    expect((await service.suggest({ deviceId: 'fleet:livingroom-tv' })).rows.map((r) => r.id)).toEqual(['favourites']);
    expect(memory.carryOnBuild).toHaveBeenCalledTimes(1);
    // ...while favourites are read fresh each time (a new favourite shows at once).
    expect(memory.listFavourites).toHaveBeenCalledTimes(3);
    advance(5 * 60_000 + 1);
    await service.suggest({ deviceId: 'fleet:livingroom-tv' });
    expect(memory.carryOnBuild).toHaveBeenCalledTimes(2);
  });

  it('household-wide parts (carry on\'s build too) are built once per household; carry on is ranked per screen', async () => {
    const { service, memory } = build({ rows: blueyRows('fleet:livingroom-tv') });
    await service.suggest({ deviceId: 'fleet:livingroom-tv' });
    await service.suggest({ deviceId: 'fleet:office-tv' });
    await service.suggest({ deviceId: 'browser:a' });
    expect(memory.carryOnBuild).toHaveBeenCalledTimes(1);
    expect(memory.carryOnBuild).toHaveBeenCalledWith(expect.objectContaining({ limit: 12 }));
    // Ranking is cheap (no catalog lookups) and ranks the asking screen's own spots a little higher.
    expect(memory.rankCarryOnBuild.mock.calls.map(([, q]) => q.deviceId)).toEqual(['fleet:livingroom-tv', 'fleet:office-tv', 'browser:a']);
  });

  it('refuses a device id that is not a screen id', async () => {
    const { service } = build();
    await expect(service.suggest({ deviceId: 'nope' })).rejects.toMatchObject({ code: 'INVALID_SCREEN_ID' });
  });

  it('a household with nothing yet → { rows: [], empty: true }', async () => {
    const { service } = build();
    expect(await service.suggest({ deviceId: 'fleet:livingroom-tv' })).toMatchObject({ rows: [], empty: true });
  });

  it('a failing section is logged and left empty; the others still come back', async () => {
    const { service, memory } = build({ favourites: [{ id: 'plex:fav', kind: 'item' }] });
    memory.carryOnBuild.mockRejectedValueOnce(new Error('plex down'));
    const result = await service.suggest({});
    expect(result.rows.map((r) => r.id)).toEqual(['favourites']);
  });
});

describe('cache invalidation and degraded builds (batch A review)', () => {
  it('invalidateAll drops every household cache', async () => {
    const { service, memory } = build();
    await service.suggest({ deviceId: 'browser:a' });
    await service.suggest({ householdId: 'h2', deviceId: 'browser:a' });
    expect(memory.carryOnBuild).toHaveBeenCalledTimes(2);
    service.invalidateAll();
    await service.suggest({ deviceId: 'browser:a' });
    await service.suggest({ householdId: 'h2', deviceId: 'browser:a' });
    expect(memory.carryOnBuild).toHaveBeenCalledTimes(4);
  });

  it('a degraded carry on is flagged and cached only briefly', async () => {
    const { service, memory, advance } = build();
    memory.carryOnBuild.mockResolvedValue({ candidates: [], nowOn: [], nowPlayingKnown: true, degraded: true });
    const first = await service.suggest({ deviceId: 'browser:a' });
    expect(first.degraded).toBe(true);
    advance(11_000);
    memory.carryOnBuild.mockResolvedValue({ candidates: [], nowOn: [], nowPlayingKnown: true, degraded: false });
    const second = await service.suggest({ deviceId: 'browser:a' });
    expect(memory.carryOnBuild).toHaveBeenCalledTimes(2);
    expect(second.degraded).toBe(false);
  });
});
