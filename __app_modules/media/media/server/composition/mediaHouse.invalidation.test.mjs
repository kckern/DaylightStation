import { describe, it, expect, vi } from 'vitest';
import os from 'os';
import path from 'path';

// Never a real data tree: a path under the OS temp dir that is never created.
const NO_DATA = path.join(os.tmpdir(), 'media-house-invalidation-test-no-data');
import { createMediaHouseModule, plexLibraryIdsFromScopes, householdPersonName } from "./mediaHouse.mjs";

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
      getHouseholdPath: () => NO_DATA,
      getDataDir: () => NO_DATA,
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
  it('a watched mark filters the day\'s picks (never chooses them again); a removal is applied on read', () => {
    const listeners = [];
    const quiet = { info() {}, warn() {}, error() {}, debug() {}, child() { return quiet; } };
    const module = createMediaHouseModule({
      configService: { getAppConfig: () => ({}), getHouseholdPath: () => NO_DATA, getDataDir: () => NO_DATA },
      householdMediaMemory: { onListChanged: (fn) => { listeners.push(fn); return () => {}; } },
      nowLocal: () => '2026-12-01 07:30:00',
      logger: quiet,
    });
    const note = vi.spyOn(module.picks, 'noteWatched').mockResolvedValue();
    listeners.forEach((fn) => fn({ householdId: 'h', reason: 'removed', id: 'plex:1' }));
    expect(note).not.toHaveBeenCalled();
    listeners.forEach((fn) => fn({ householdId: null, reason: 'watched', id: 'plex:1', watched: true }));
    listeners.forEach((fn) => fn({ householdId: null, reason: 'watched', id: 'plex:2', watched: false }));
    expect(note.mock.calls).toEqual([['plex:1', true], ['plex:2', false]]);
  });

  it('names an audience member only from this household: display_name, else name, nothing else', () => {
    const profiles = {
      kid: { household_id: 'home', display_name: 'Kid', group_label: 'Child', name: 'kid-full' },
      plain: { household_id: 'home', name: 'Plain Name' },
      labelOnly: { household_id: 'home', group_label: 'Dad' },
      away: { household_id: 'other', display_name: 'Visitor' },
      unset: { display_name: 'No Household' },
    };
    const nameOf = householdPersonName({ getUserProfile: (id) => profiles[id] ?? null, getDefaultHouseholdId: () => 'home' });
    expect(nameOf('kid')).toBe('Kid');
    expect(nameOf('plain')).toBe('Plain Name');
    expect(nameOf('labelOnly')).toBeNull();
    expect(nameOf('away')).toBeNull();
    expect(nameOf('away', 'other')).toBe('Visitor');
    expect(nameOf('unset')).toBeNull();
    expect(nameOf('nobody')).toBeNull();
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
