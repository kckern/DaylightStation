import { describe, it, expect } from 'vitest';
import { kindOfPlay, groupSittings } from './playReading.mjs';

const row = (extra) => ({ deviceId: 'fleet:livingroom-tv', contentId: 'plex:1', kind: 'movie', origin: null, context: null, ...extra });

describe('kindOfPlay', () => {
  it('a declared development or test tag wins over everything', () => {
    expect(kindOfPlay(row({ context: { surface: 'media', tags: ['development'] } }))).toBe('not-household');
  });
  it('a routine is scheduled, from context or from the legacy origin', () => {
    expect(kindOfPlay(row({ context: { surface: 'routine', initiation: 'scheduled' } }))).toBe('scheduled');
    expect(kindOfPlay(row({ origin: { kind: 'routine', id: 'automation:x', name: 'X' } }))).toBe('scheduled');
  });
  it('another app playing as part of its activity is an app play', () => {
    expect(kindOfPlay(row({ context: { surface: 'fitness', initiation: 'app' } }))).toBe('app');
    expect(kindOfPlay(row({ context: { surface: 'piano', initiation: 'app' } }))).toBe('app');
  });
  it('a row with no context on a screen configured as an app screen is an app play (rows from before context)', () => {
    expect(kindOfPlay(row({ deviceId: 'browser:garage' }), { appScreens: { 'browser:garage': 'fitness' } })).toBe('app');
  });
  it('a recorded Media context beats the app-screen fallback', () => {
    expect(kindOfPlay(row({ deviceId: 'browser:garage', context: { surface: 'media', initiation: 'sent' } }), { appScreens: { 'browser:garage': 'fitness' } })).toBe('media');
  });
  it('something launched from a household list is an occasion', () => {
    expect(kindOfPlay(row({ context: { surface: 'screen-menu', launchedFrom: { kind: 'list', id: 'menu:fhe', name: 'FHE' } } }))).toBe('occasion');
  });
  it('phone, car and single songs are ambient', () => {
    expect(kindOfPlay(row({ context: { surface: 'car' } }))).toBe('ambient');
    expect(kindOfPlay(row({ context: { surface: 'phone' }, kind: 'track' }))).toBe('ambient');
    expect(kindOfPlay(row({ kind: 'track' }))).toBe('ambient');
  });
  it('everything else is a media play', () => {
    expect(kindOfPlay(row({ context: { surface: 'media', initiation: 'picked' } }))).toBe('media');
    expect(kindOfPlay(row({}))).toBe('media');
  });
  it('a resumed or queued play in Media is still a media play', () => {
    expect(kindOfPlay(row({ context: { surface: 'media', initiation: 'resumed' } }))).toBe('media');
    expect(kindOfPlay(row({ context: { surface: 'media', initiation: 'queue' } }))).toBe('media');
  });
  it('real ledger rows: a legacy string origin, a null kind or a missing context do not throw', () => {
    expect(kindOfPlay(row({ origin: 'office-tv', kind: null }))).toBe('media');
    expect(kindOfPlay({ deviceId: 'fleet:office-tv', contentId: 'plex:2', kind: null, origin: 'routine' })).toBe('media');
    expect(kindOfPlay(row({ context: { tags: 'development' } }))).toBe('media');
    expect(kindOfPlay(null)).toBe('media');
  });
});

const at = (minute, extra = {}) => ({
  deviceId: 'fleet:phone', contentId: `plex:${minute}`, title: `Song ${minute}`, kind: 'track', origin: null,
  context: { surface: 'car' }, startedAt: new Date(Date.UTC(2026, 11, 1, 16, minute)).toISOString(),
  localTime: `2026-12-01 08:${String(minute).padStart(2, '0')}:00`, ...extra,
});

describe('groupSittings', () => {
  it('twenty songs in the car are one sitting', () => {
    const sittings = groupSittings(Array.from({ length: 20 }, (_, i) => at(i * 2)));
    expect(sittings).toHaveLength(1);
    expect(sittings[0]).toMatchObject({ deviceId: 'fleet:phone', kind: 'ambient', surface: 'car', count: 20 });
    expect(sittings[0].startedAt < sittings[0].lastStartedAt).toBe(true);
  });
  it('a gap longer than the limit starts a new sitting', () => {
    const rows = [at(0), at(5), { ...at(0), contentId: 'plex:late', startedAt: '2026-12-01T18:30:00.000Z', localTime: '2026-12-01 10:30:00' }];
    expect(groupSittings(rows).map((s) => s.count)).toEqual([1, 2]); // newest first
  });
  it('a different screen, kind or container is a different sitting', () => {
    const film = at(3, { deviceId: 'fleet:office-tv', kind: 'movie', context: { surface: 'media' } });
    const fhe = at(4, { deviceId: 'fleet:livingroom-tv', kind: 'episode', context: { surface: 'screen-menu', launchedFrom: { kind: 'list', id: 'menu:fhe', name: 'Family Home Evening' } } });
    const sittings = groupSittings([at(0), at(2), film, fhe]);
    expect(sittings).toHaveLength(3);
    expect(sittings.find((s) => s.kind === 'occasion').launchedFrom.name).toBe('Family Home Evening');
  });
  it('repeat starts of the same item inside a sitting count once and items keep play order', () => {
    const sitting = groupSittings([at(0), at(1, { contentId: 'plex:0', title: 'Song 0' }), at(2)])[0];
    expect(sitting.count).toBe(2);
    expect(sitting.items.map((i) => i.contentId)).toEqual(['plex:0', 'plex:2']);
  });
  it('leaves out plays that are not household use', () => {
    expect(groupSittings([at(0, { context: { surface: 'media', tags: ['development'] } })])).toEqual([]);
  });
  it('the audience is everyone any of its plays named, in order of first appearance', () => {
    const sittings = groupSittings([
      at(0, { context: { surface: 'car', audience: ['user-b', 'user-a'] } }),
      at(2),
      at(4, { context: { surface: 'car', audience: ['user-a', 'user-c'] } }),
    ]);
    expect(sittings).toHaveLength(1);
    expect(sittings[0].audience).toEqual(['user-b', 'user-a', 'user-c']);
    expect(groupSittings([at(0)])[0].audience).toEqual([]);
  });
  it('real ledger rows with a string origin, a null kind and no context still group', () => {
    const rows = [0, 10, 20].map((m) => at(m, { kind: null, origin: 'office-tv', context: null, deviceId: 'fleet:office-tv' }));
    const sittings = groupSittings(rows);
    expect(sittings).toHaveLength(1);
    expect(sittings[0]).toMatchObject({ kind: 'media', surface: null, origin: 'office-tv', count: 3 });
  });
});
