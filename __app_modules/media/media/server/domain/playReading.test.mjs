import { describe, it, expect } from 'vitest';
import { kindOfPlay, groupSittings, sittingLabel, SITTING_MAX_SPAN_MS } from './playReading.mjs';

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
  it('a car or phone play from a list is ambient, not an occasion', () => {
    expect(kindOfPlay(row({ context: { surface: 'car', launchedFrom: { kind: 'list', id: 'menu:drive', name: 'Drive' } } }))).toBe('ambient');
    expect(kindOfPlay(row({ context: { surface: 'phone', launchedFrom: { kind: 'watchlist', id: 'watchlist:x', name: 'X' } } }))).toBe('ambient');
  });
  it('a song played as part of a household list stays an occasion', () => {
    expect(kindOfPlay(row({ kind: 'track', context: { surface: 'screen-menu', launchedFrom: { kind: 'list', id: 'menu:fhe', name: 'FHE' } } }))).toBe('occasion');
  });
  it('a course launched from a screen menu is a media play (resuming a course is a carry-on)', () => {
    expect(kindOfPlay(row({ kind: 'episode', context: { surface: 'screen-menu', launchedFrom: { kind: 'course', id: 'course:x', name: 'X' } } }))).toBe('media');
  });
  it('precedence: a routine origin beats an app surface; a development tag beats a routine origin', () => {
    const routine = { kind: 'routine', id: 'automation:x', name: 'X' };
    expect(kindOfPlay(row({ origin: routine, context: { surface: 'fitness', initiation: 'app' } }))).toBe('scheduled');
    expect(kindOfPlay(row({ origin: routine, context: { surface: 'media', tags: ['development'] } }))).toBe('not-household');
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
  it('a sitting ends once a play starts more than four hours after its first start', () => {
    expect(SITTING_MAX_SPAN_MS).toBe(4 * 60 * 60 * 1000);
    // an episode every 30 minutes from 08:00 UTC to 14:00 UTC, all on one local day
    const rows = Array.from({ length: 13 }, (_, i) => {
      const t = new Date(Date.UTC(2026, 11, 1, 8, 0) + i * 30 * 60 * 1000);
      return { deviceId: 'fleet:livingroom-tv', contentId: `plex:ep${i}`, kind: 'episode', origin: null, context: null,
        startedAt: t.toISOString(), localTime: `2026-12-01 ${t.toISOString().slice(11, 19)}` };
    });
    const sittings = groupSittings(rows);
    expect(sittings.map((s) => s.count)).toEqual([4, 9]); // newest first: 08:00–12:00 is nine starts, 12:30–14:00 four
  });
  it('a sitting ends when the local date changes', () => {
    const late = at(0, { startedAt: '2026-12-02T07:50:00.000Z', localTime: '2026-12-01 23:50:00' });
    const early = at(0, { contentId: 'plex:next', startedAt: '2026-12-02T08:05:00.000Z', localTime: '2026-12-02 00:05:00' });
    expect(groupSittings([late, early])).toHaveLength(2);
  });
  it('drops rows whose startedAt cannot be parsed', () => {
    const sittings = groupSittings([at(0), at(2, { startedAt: 'not a time' }), at(4, { startedAt: undefined })]);
    expect(sittings).toHaveLength(1);
    expect(sittings[0].count).toBe(1);
  });
  it('an item keeps its first play\'s local time, for rules that compare household-local stamps', () => {
    expect(groupSittings([at(0)])[0].items[0]).toMatchObject({ startedAt: at(0).startedAt, localTime: '2026-12-01 08:00:00' });
  });
  it('rows with equal start times keep ledger order', () => {
    const same = '2026-12-01T16:00:00.000Z';
    const sitting = groupSittings([at(0, { contentId: 'plex:b', startedAt: same }), at(0, { contentId: 'plex:a', startedAt: same })])[0];
    expect(sitting.items.map((i) => i.contentId)).toEqual(['plex:b', 'plex:a']);
  });
});

describe('sittingLabel', () => {
  const sitting = (extra) => ({ deviceId: 'fleet:livingroom-tv', kind: 'media', surface: null, launchedFrom: null, origin: null,
    audience: [], items: [], ...extra });
  it('an occasion reads as its list', () => {
    expect(sittingLabel(sitting({ kind: 'occasion', launchedFrom: { kind: 'list', id: 'menu:fhe', name: 'Family Home Evening' } })))
      .toBe('Family Home Evening');
  });
  it('a scheduled sitting reads as its routine', () => {
    expect(sittingLabel(sitting({ kind: 'scheduled', origin: { kind: 'routine', id: 'automation:m', name: 'Morning program' } })))
      .toBe('Morning program');
    expect(sittingLabel(sitting({ kind: 'scheduled', origin: 'office-tv' }))).toBe('Routine');
  });
  it('an app sitting reads by its surface', () => {
    expect(sittingLabel(sitting({ kind: 'app', surface: 'piano' }))).toBe('Piano lesson');
    expect(sittingLabel(sitting({ kind: 'app', surface: 'fitness' }))).toBe('Workout');
    expect(sittingLabel(sitting({ kind: 'app', surface: 'school' }))).toBe('School');
  });
  it('an app sitting from before contexts reads by its configured app screen', () => {
    expect(sittingLabel(sitting({ kind: 'app', deviceId: 'browser:test-garage' }), { appScreens: { 'browser:test-garage': 'fitness' } }))
      .toBe('Workout');
    expect(sittingLabel(sitting({ kind: 'app' }))).toBe('In an app');
  });
  it('ambient listening is "In the car" in the car, else "Music"', () => {
    expect(sittingLabel(sitting({ kind: 'ambient', surface: 'car' }))).toBe('In the car');
    expect(sittingLabel(sitting({ kind: 'ambient', surface: 'phone' }))).toBe('Music');
    expect(sittingLabel(sitting({ kind: 'ambient' }))).toBe('Music');
  });
  it('a media sitting reads as its first item\'s series, else its title', () => {
    expect(sittingLabel(sitting({ items: [{ title: 'S1E2', type: 'episode', grandparentTitle: 'Show A' }] }))).toBe('Show A');
    expect(sittingLabel(sitting({ items: [{ title: 'Film A', type: 'movie' }] }))).toBe('Film A');
  });
  it('a row from before contexts with no kind, title or items still reads as words', () => {
    expect(sittingLabel(sitting({ kind: null, items: [] }))).toBe('Something played');
    expect(sittingLabel(sitting({ items: [{ title: null, kind: null }] }))).toBe('Something played');
    expect(sittingLabel(null)).toBe('Something played');
    expect(sittingLabel(sitting({ kind: 'occasion', launchedFrom: { kind: 'list', id: 'menu:x', name: null } }))).toBe('A household list');
  });
  it('names the people who were there', () => {
    const nameOf = (id) => ({ 'user-a': 'Person A', 'user-b': 'Person B', 'user-c': 'Person C' }[id] ?? null);
    expect(sittingLabel(sitting({ kind: 'app', surface: 'piano', audience: ['user-a'] }), { nameOf })).toBe('Piano lesson · Person A');
    expect(sittingLabel(sitting({ kind: 'app', surface: 'fitness', audience: ['user-a', 'user-b'] }), { nameOf })).toBe('Workout · Person A & Person B');
    expect(sittingLabel(sitting({ kind: 'app', surface: 'fitness', audience: ['user-a', 'user-b', 'user-c'] }), { nameOf }))
      .toBe('Workout · Person A, Person B & Person C');
    expect(sittingLabel(sitting({ kind: 'app', surface: 'piano', audience: ['user-x'] }), { nameOf })).toBe('Piano lesson');
    expect(sittingLabel(sitting({ kind: 'app', surface: 'piano', audience: ['user-a'] }))).toBe('Piano lesson');
  });
});
