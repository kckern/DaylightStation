import { describe, it, expect } from 'vitest';
import { groupSittings } from './playReading.mjs';
import {
  listCandidates, historyCandidates, sittingMatches, occasionEvidence, evidenceText, hardVerdict,
  occasionMode, usualWeekdays, usualScreen, dedupeCandidates, rankOccasions,
} from './occasions.mjs';

const LIVING = 'fleet:living-tv';
const OFFICE = 'fleet:office-tv';

function row(day, time, contentId, extra = {}) {
  return { startedAt: `${day}T${time}Z`, localTime: `${day} ${time}`, deviceId: LIVING, contentId, title: contentId, kind: 'video', ...extra };
}

// Seven Sundays (late afternoon): a hymn, a scripture story, a home clip, another hymn, a church video.
const SUNDAYS = ['2026-10-18', '2026-10-25', '2026-11-01', '2026-11-08', '2026-11-15', '2026-11-22', '2026-11-29'];
function weeklyEveningRows() {
  return SUNDAYS.flatMap((day, i) => [
    row(day, '16:30:00', `singalong:hymn/${100 + i}`, { kind: 'hymn' }),
    row(day, '16:34:00', `plex:${700 + i}`, { kind: 'episode', parentId: 'plex:690', grandparentId: 'plex:689' }),
    row(day, '16:50:00', `files:clips/clip-${i}.mp4`),
    row(day, '16:53:00', `singalong:hymn/${200 + i}`, { kind: 'hymn' }),
    ...(i % 2 ? [row(day, '16:57:00', 'plex:555', { kind: 'movie' })] : []),
  ]);
}

const WEEKLY_LIST = {
  id: 'agenda:evening', kind: 'agenda', title: 'Family Evening', weekly: true,
  entries: [
    { input: 'singalong:hymn/1023', active: true },
    { input: 'app:charades', active: true },
    { input: 'files:clips/baking.mp4', active: true },
    { input: 'plex:900', active: true },
    { input: 'singalong:hymn/109', active: true },
  ],
};

describe('listCandidates', () => {
  it('makes one candidate per list with a playable entry, a weekly list matching its collections', () => {
    const [weekly] = listCandidates([WEEKLY_LIST]);
    expect(weekly).toMatchObject({ id: 'agenda:evening', name: 'Family Evening', source: 'list', listKind: 'agenda' });
    expect(weekly.contentPrefixes.sort()).toEqual(['files:clips/', 'singalong:hymn/']);
  });

  it('skips a menu of only other menus or apps, and a screen menu that mostly opens other things', () => {
    const lists = [
      { id: 'menu:nav', kind: 'menu', entries: [{ input: 'menu:a' }, { input: 'app:webcam' }] },
      { id: 'menu:home', kind: 'menu', entries: [{ input: 'menu:a' }, { input: 'menu:b' }, { input: 'app:c' }, { input: 'plex:1' }] },
      { id: 'menu:off', kind: 'menu', entries: [{ input: 'plex:1', active: false }] },
      { id: 'menu:films', kind: 'menu', entries: [{ input: 'plex: 7' }] },
    ];
    expect(listCandidates(lists).map((c) => c.id)).toEqual(['menu:films']);
    expect(listCandidates(lists)[0].contentIds).toEqual(['plex:7']);
  });
});

describe('evidence', () => {
  it('reads a weekly evening list as seven Sundays in the late afternoon', () => {
    const sittings = groupSittings(weeklyEveningRows());
    const [candidate] = listCandidates([WEEKLY_LIST]);
    const evidence = occasionEvidence(candidate, sittings);
    expect(evidence.days).toBe(7);
    expect(evidence.weekdays).toEqual({ Sun: 7 });
    expect(evidence.hours.median).toBe(16.5);
    expect(evidence.screens).toEqual({ [LIVING]: 7 });
    expect(evidence.medianItems).toBeGreaterThanOrEqual(4);
    expect(evidence.burstDays).toBe(0);
    expect(usualWeekdays(evidence)).toEqual(['Sun']);
    expect(usualScreen(evidence)).toBe(LIVING);
    expect(hardVerdict(evidence, candidate)).toBeNull();
    const text = evidenceText(candidate, evidence, { windowDays: 60, screenName: () => 'Living Room TV' });
    expect(text).toContain('Played on 7 different days');
    expect(text).toContain('Sun 7');
    expect(text).toContain('Living Room TV on 7 days');
    expect(text).toContain('4:30 pm');
  });

  it('says "Not played" for a programme with no plays, which is dormant without asking', () => {
    const [morning] = listCandidates([{ id: 'program:morning', kind: 'program', title: 'Morning', entries: [{ input: 'plex:375839' }, { input: 'app:wrapup' }] }]);
    const evidence = occasionEvidence(morning, groupSittings(weeklyEveningRows()));
    expect(evidence.days).toBe(0);
    expect(evidenceText(morning, evidence)).toContain('Not played in the window');
    expect(hardVerdict(evidence, morning)).toBe('dormant');
    expect(occasionMode(morning)).toBe('start');
  });

  it('counts a menu tried twenty times in minutes on one Saturday as one burst day', () => {
    const films = Array.from({ length: 20 }, (_, i) => `plex:${3000 + i}`);
    const rows = films.map((id, i) => row('2026-11-07', `21:${String(10 + Math.floor(i * 40 / 60)).padStart(2, '0')}:${String((i * 40) % 60).padStart(2, '0')}`, id, { kind: 'movie', deviceId: OFFICE }));
    const [menu] = listCandidates([{ id: 'menu:films', kind: 'menu', entries: films.map((input) => ({ input })) }]);
    const evidence = occasionEvidence(menu, groupSittings(rows));
    expect(evidence.days).toBe(1);
    expect(evidence.burstDays).toBe(1);
    expect(hardVerdict(evidence, menu)).toBe('one_off');
    expect(occasionMode(menu)).toBe('pick');
  });

  it('every sitting started by a schedule or an app is automatic', () => {
    const rows = ['2026-11-02', '2026-11-03', '2026-11-04'].map((day) => row(day, '07:00:00', 'plex:42', { context: { surface: 'routine', initiation: 'scheduled' } }));
    const [programme] = listCandidates([{ id: 'program:office', kind: 'program', entries: [{ input: 'plex:42' }] }]);
    expect(hardVerdict(occasionEvidence(programme, groupSittings(rows)), programme)).toBe('automatic');
  });
});

describe('sittingMatches', () => {
  const [list] = listCandidates([{ id: 'menu:shows', kind: 'menu', entries: [{ input: 'plex:689' }] }]);
  it('matches by launchedFrom', () => {
    expect(sittingMatches(list, { launchedFrom: { id: 'menu:shows' }, items: [] })).toBe(true);
  });
  it('matches an old row by its series (grandparent) id', () => {
    expect(sittingMatches(list, { items: [{ contentId: 'plex:701', parentId: 'plex:690', grandparentId: 'plex:689' }] })).toBe(true);
    expect(sittingMatches(list, { items: [{ contentId: 'plex:9' }] })).toBe(false);
  });
});

describe('historyCandidates', () => {
  it('clusters unlisted sittings by screen and series seen on five days, leaving out listed and unknown-kind ones', () => {
    const days = ['2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05', '2026-11-06'];
    const rows = days.flatMap((day) => [
      row(day, '17:00:00', `plex:8${day.slice(-1)}`, { kind: 'episode', grandparentId: 'plex:800' }),
      row(day, '09:00:00', `plex:1${day.slice(-1)}`, { kind: null, deviceId: OFFICE }),
      row(day, '12:00:00', 'plex:689', { kind: 'movie', deviceId: 'fleet:den' }),
    ]);
    const sittings = groupSittings(rows);
    const lists = listCandidates([{ id: 'menu:shows', kind: 'menu', entries: [{ input: 'plex:689' }] }]);
    const found = historyCandidates(sittings, { lists });
    expect(found).toEqual([{ id: `history:${LIVING}:plex:800`, name: null, source: 'history', deviceId: LIVING, group: 'plex:800', target: 'plex:800' }]);
    expect(sittingMatches(found[0], sittings.find((s) => s.deviceId === LIVING))).toBe(true);
    expect(hardVerdict({ days: 5, burstDays: 0, kinds: { media: 5 } }, { source: 'history', target: null })).toBe('unclassified');
  });
});

describe('review fixes', () => {
  it('Start never targets a browser: an occasion played mostly on a laptop browser has no usual screen unless a fleet screen played it', () => {
    expect(usualScreen({ screens: { 'browser:laptop': 6 } })).toBeNull();
    expect(usualScreen({ screens: { 'browser:laptop': 6, [LIVING]: 1 } })).toBe(LIVING);
    expect(usualScreen({ screens: { 'screen:den': 2 } })).toBe('screen:den');
    // A browser merged into a fleet screen counts for that screen.
    expect(usualScreen({ screens: { 'browser:kiosk': 3 } }, { resolve: (id) => (id === 'browser:kiosk' ? OFFICE : id) })).toBe(OFFICE);
    expect(usualScreen({ screens: { [OFFICE]: 4 } }, { appScreens: { [OFFICE]: 'piano' } })).toBeNull();
  });

  it('never a device whose type is not a screen (a phone, a speaker), decided by type, not id', () => {
    const typeOf = (id) => ({ 'fleet:handset': 'phone', 'fleet:bulb': 'speaker', [LIVING]: 'shield-tv' })[id] ?? null;
    expect(usualScreen({ screens: { 'fleet:handset': 9 } }, { typeOf })).toBeNull();
    expect(usualScreen({ screens: { 'fleet:bulb': 9, [LIVING]: 1 } }, { typeOf })).toBe(LIVING);
    expect(usualScreen({ screens: { 'fleet:handset': 9 } })).toBe('fleet:handset');
  });

  it('fewer than 3 days is dormant only when the last play is more than 14 days old', () => {
    const recent = { days: 2, burstDays: 0, kinds: { media: 2 }, lastDay: '2026-11-28' };
    expect(hardVerdict(recent, null, { today: '2026-12-01' })).toBeNull();
    expect(hardVerdict({ ...recent, lastDay: '2026-11-10' }, null, { today: '2026-12-01' })).toBe('dormant');
  });
});

describe('dedupeCandidates', () => {
  it('keeps one of two lists that match exactly the same sittings', () => {
    const e = (id, listKind) => ({ candidate: { id, source: 'list', listKind }, evidence: { days: 2 }, matched: ['a', 'b'] });
    expect(dedupeCandidates([e('watchlist:b', 'watchlist'), e('watchlist:a', 'watchlist'), e('menu:z', 'menu')]).map((x) => x.candidate.id)).toEqual(['watchlist:a']);
  });
});

describe('rankOccasions', () => {
  const sunday = { id: 'agenda:evening', verdict: 'living', usualWeekdays: ['Sun'], usualHour: 16.5, usualScreen: LIVING, evidence: { days: 7 } };
  const mornings = { id: 'menu:stories', verdict: 'living', usualWeekdays: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'], usualHour: 8.5, usualScreen: LIVING, evidence: { days: 30 } };
  const dormant = { id: 'program:x', verdict: 'dormant', evidence: { days: 0 } };
  const oldSeason = { id: 'program:xmas', verdict: 'seasonal', evidence: { days: 3, lastDay: '2026-01-02' } };
  it('returns at most six', () => {
    const seven = Array.from({ length: 7 }, (_, i) => ({ id: `menu:${i}`, verdict: 'living', evidence: { days: i + 1 } }));
    expect(rankOccasions(seven, { now: '2026-12-01 08:00' })).toHaveLength(6);
  });

  it('keeps living and in-season occasions, ordered by fit to now', () => {
    expect(rankOccasions([mornings, sunday, dormant, oldSeason], { now: '2026-11-29 16:00' }).map((o) => o.id)).toEqual(['agenda:evening', 'menu:stories']);
    expect(rankOccasions([mornings, sunday], { now: '2026-12-01 08:15' }).map((o) => o.id)).toEqual(['menu:stories', 'agenda:evening']);
  });
});
