import { describe, it, expect } from 'vitest';
import { choosePicks, seededShuffle, reasonText, PICKS_DEFAULTS } from "./mediaPicks.mjs";

const item = (id, extra = {}) => ({ id, kind: 'item', type: 'movie', title: id, ...extra });
const many = (prefix, n, extra) => Array.from({ length: n }, (_, i) => item(`plex:${prefix}${i}`, extra));

describe('seededShuffle', () => {
  it('the same seed gives the same order; another day gives another', () => {
    const list = many('x', 20);
    expect(seededShuffle(list, '2026-12-01')).toEqual(seededShuffle(list, '2026-12-01'));
    expect(seededShuffle(list, '2026-12-01').map((e) => e.id)).not.toEqual(seededShuffle(list, '2026-12-02').map((e) => e.id));
    expect(seededShuffle(list, 's')).toHaveLength(20);
  });
});

describe('choosePicks', () => {
  const sources = {
    next: [item('plex:ep5', { type: 'episode', grandparentId: 'plex:show', seriesTitle: 'Bluey' })],
    favourite: many('f', 4, { quietDays: 70 }),
    added: many('a', 4),
    unwatched: many('u', 10),
  };

  it('at most five, each with one stated reason, the reasons taken in turn', () => {
    const picks = choosePicks({ sources, seed: '2026-12-01|' });
    expect(picks).toHaveLength(PICKS_DEFAULTS.max);
    expect(picks.map((p) => p.reason.code)).toEqual(['next', 'favourite', 'added', 'unwatched', 'favourite']);
    for (const p of picks) expect(typeof p.reason.text).toBe('string');
    expect(picks[0].reason.text).toBe('Next in Bluey');
  });

  it('is the same all day: one seed, one answer', () => {
    expect(choosePicks({ sources, seed: '2026-12-01|' })).toEqual(choosePicks({ sources, seed: '2026-12-01|' }));
  });

  it('never offers the same thing twice, matching through its show', () => {
    const picks = choosePicks({ sources: {
      next: [item('plex:ep5', { grandparentId: 'plex:show' })],
      favourite: [item('plex:show', { kind: 'collection', type: 'show' })],
    }, seed: 's' });
    expect(picks.map((p) => p.id)).toEqual(['plex:ep5']);
  });

  it('leaves out what is excluded, and is empty when the household holds nothing', () => {
    expect(choosePicks({ sources: { unwatched: [item('plex:u')] }, exclude: new Set(['plex:u']), seed: 's' })).toEqual([]);
    expect(choosePicks({ seed: 's' })).toEqual([]);
  });
});

describe('reasonText', () => {
  it('says why in one line', () => {
    expect(reasonText('favourite', { quietDays: 64 })).toBe('A favourite, last played 64 days ago');
    expect(reasonText('favourite', {})).toBe('A favourite, not played for a while');
    expect(reasonText('added')).toBe('Added this week');
    expect(reasonText('unwatched', { type: 'movie' })).toBe('Not watched yet');
    expect(reasonText('unwatched', { type: 'show' })).toBe('Not started yet');
    expect(reasonText('next', {})).toBe('Next in a series you were watching');
  });
});
