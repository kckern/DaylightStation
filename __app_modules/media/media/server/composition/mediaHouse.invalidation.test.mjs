import { describe, it, expect, vi } from 'vitest';
import { createMediaHouseModule, plexLibraryIdsFromScopes } from "./mediaHouse.mjs";

// A household-list change (removal, restore, watched mark) must clear the
// 5-minute suggestions cache so it shows at once on every screen.
describe('mediaHouse composition: suggestions follow household-list changes', () => {
  function compose() {
    const listeners = [];
    const householdMediaMemory = {
      onListChanged: vi.fn((fn) => { listeners.push(fn); return () => {}; }),
      listFavourites: async () => ({ items: [] }),
    };
    const quiet = { info() {}, warn() {}, error() {}, debug() {}, child() { return quiet; } };
    const configService = {
      getAppConfig: () => ({}),
      getHouseholdPath: () => '/nonexistent',
      getDataDir: () => '/nonexistent',
    };
    const module = createMediaHouseModule({ configService, householdMediaMemory, nowLocal: () => '2026-10-03 07:30:00', logger: quiet });
    return { module, fire: (change) => listeners.forEach((fn) => fn(change)), householdMediaMemory };
  }

  it('invalidates the named household, or every household for a mark', () => {
    const { module, fire, householdMediaMemory } = compose();
    expect(householdMediaMemory.onListChanged).toHaveBeenCalledTimes(2);
    const one = vi.spyOn(module.suggestions, 'invalidate');
    const all = vi.spyOn(module.suggestions, 'invalidateAll');
    fire({ householdId: 'h2', reason: 'removed', id: 'plex:1' });
    expect(one).toHaveBeenCalledWith('h2');
    fire({ householdId: null, reason: 'watched', id: 'plex:1' });
    expect(all).toHaveBeenCalledTimes(1);
  });
});

describe('mediaHouse composition: picks', () => {
  it('a watched mark rebuilds the day\'s picks; a removal is applied on read', () => {
    const listeners = [];
    const quiet = { info() {}, warn() {}, error() {}, debug() {}, child() { return quiet; } };
    const module = createMediaHouseModule({
      configService: { getAppConfig: () => ({}), getHouseholdPath: () => '/nonexistent', getDataDir: () => '/nonexistent' },
      householdMediaMemory: { onListChanged: (fn) => { listeners.push(fn); return () => {}; } },
      nowLocal: () => '2026-12-01 07:30:00',
      logger: quiet,
    });
    const all = vi.spyOn(module.picks, 'invalidateAll');
    listeners.forEach((fn) => fn({ householdId: 'h', reason: 'removed', id: 'plex:1' }));
    expect(all).not.toHaveBeenCalled();
    listeners.forEach((fn) => fn({ householdId: null, reason: 'watched', id: 'plex:1' }));
    expect(all).toHaveBeenCalledTimes(1);
  });

  it('reads the Plex libraries the search scopes name', () => {
    expect(plexLibraryIdsFromScopes([
      { key: 'all', params: 'take=50' },
      { key: 'video', params: 'source=plex&mediaType=video', children: [
        { key: 'movies', params: 'source=plex&plex.libraryId=6,12' },
        { key: 'home', params: 'source=immich&mediaType=video' },
      ] },
      { key: 'music', params: 'source=plex&plex.libraryId=5', children: [{ key: 'm', params: 'source=plex&plex.libraryId=5' }] },
    ])).toEqual(['6', '12', '5']);
    expect(plexLibraryIdsFromScopes(null)).toEqual([]);
  });
});
