import { describe, it, expect } from 'vitest';
import { carryOnVerdict, carryOnScore, rankCarryOn } from './carryOnRules.mjs';

const NOW = '2026-12-01 20:00:00';
const film = (extra) => ({
  contentId: 'plex:1', reason: 'unfinished', type: 'movie', duration: 6000, playhead: 3000, percent: 50,
  finished: false, lastPlayed: '2026-11-30 21:00:00', playedOn: { deviceId: 'fleet:livingroom-tv' }, ...extra,
});

describe('carryOnVerdict', () => {
  it('keeps a half-watched film from last night', () => {
    expect(carryOnVerdict(film(), { kind: 'media', now: NOW })).toEqual({ keep: true, reason: null });
  });
  it.each([
    ['app', 'kind:app'], ['scheduled', 'kind:scheduled'], ['ambient', 'kind:ambient'],
    ['occasion', 'kind:occasion'], ['not-household', 'kind:not-household'],
  ])('drops a %s play', (kind, reason) => {
    expect(carryOnVerdict(film(), { kind, now: NOW })).toEqual({ keep: false, reason });
  });
  it('drops single songs, finished items, clips, barely started, credits and stale', () => {
    const v = (extra) => carryOnVerdict(film(extra), { kind: 'media', now: NOW }).reason;
    expect(v({ type: 'track' })).toBe('song');
    expect(v({ finished: true })).toBe('finished');
    expect(v({ duration: 123, playhead: 44, percent: 36 })).toBe('too-short');
    expect(v({ playhead: 41, percent: 1 })).toBe('barely-started');
    expect(v({ playhead: 5800, percent: 97 })).toBe('credits');
    expect(v({ lastPlayed: '2026-10-01 21:00:00' })).toBe('stale');
  });
  it('an episode goes stale sooner than a film', () => {
    const lastPlayed = '2026-11-08 20:00:00'; // 23 days
    expect(carryOnVerdict(film({ lastPlayed }), { kind: 'media', now: NOW }).keep).toBe(true);
    expect(carryOnVerdict(film({ lastPlayed, type: 'episode' }), { kind: 'media', now: NOW }).reason).toBe('stale');
  });
  it('a next episode is judged by the episode it follows', () => {
    const next = { contentId: 'plex:2', reason: 'next-episode', type: 'episode', duration: 0, playhead: 0, percent: 0, afterPlayedAt: '2026-11-30 20:00:00' };
    expect(carryOnVerdict(next, { kind: 'media', now: NOW }).keep).toBe(true);
    expect(carryOnVerdict(next, { kind: 'app', now: NOW }).reason).toBe('kind:app');
    expect(carryOnVerdict({ ...next, afterPlayedAt: '2026-10-01 20:00:00' }, { kind: 'media', now: NOW }).reason).toBe('stale');
  });
  it('a Continue listening row keeps its own judgement: ambient, scheduled and occasion plays stay, app and test plays go', () => {
    const book = { contentId: 'plex:book', reason: 'unfinished', type: 'track', continueListening: true, duration: 3000, playhead: 30, percent: 1, lastPlayed: '2026-10-20 08:00:00' };
    for (const kind of ['ambient', 'scheduled', 'occasion']) expect(carryOnVerdict(book, { kind, now: NOW })).toEqual({ keep: true, reason: null });
    expect(carryOnVerdict(book, { kind: 'app', now: NOW }).reason).toBe('kind:app');
    expect(carryOnVerdict(book, { kind: 'not-household', now: NOW }).reason).toBe('kind:not-household');
  });
  it('unknown kind is treated as a media play, so nothing vanishes for lack of history', () => {
    expect(carryOnVerdict(film(), { kind: null, now: NOW }).keep).toBe(true);
  });
});

describe('carryOnScore and rankCarryOn', () => {
  it('recent beats old, and this screen breaks a tie', () => {
    const recent = carryOnScore(film(), { now: NOW });
    const old = carryOnScore(film({ lastPlayed: '2026-11-15 21:00:00' }), { now: NOW });
    const here = carryOnScore(film(), { now: NOW, thisScreenIds: ['fleet:livingroom-tv'] });
    expect(recent).toBeGreaterThan(old);
    expect(here).toBeGreaterThan(recent);
  });
  it('ranks, keeps one entry per series and reports what was dropped', () => {
    const entries = [
      film({ contentId: 'plex:a', lastPlayed: '2026-11-20 21:00:00' }),
      film({ contentId: 'plex:b' }),
      film({ contentId: 'plex:e1', type: 'episode', grandparentId: '9', lastPlayed: '2026-11-30 19:00:00' }),
      film({ contentId: 'plex:e2', type: 'episode', grandparentId: '9', lastPlayed: '2026-11-29 19:00:00' }),
      film({ contentId: 'plex:ride' }),
    ];
    const kinds = new Map([['plex:ride', 'app']]);
    const { items, dropped } = rankCarryOn(entries, { now: NOW, kindOf: (id) => kinds.get(id) ?? 'media' });
    expect(items.map((i) => i.contentId)).toEqual(['plex:b', 'plex:e1', 'plex:a']);
    expect(dropped).toEqual(expect.arrayContaining([{ contentId: 'plex:ride', reason: 'kind:app' }, { contentId: 'plex:e2', reason: 'same-series' }]));
  });
});
