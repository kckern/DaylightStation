import { describe, it, expect } from 'vitest';
import { assembleSuggestions, SUGGESTION_DEFAULTS } from "./mediaSuggestions.mjs";

describe('assembleSuggestions', () => {
  const fav = (id, extra = {}) => ({ id, kind: 'collection', title: id, ...extra });
  const carry = (id, extra = {}) => ({ id, kind: 'item', title: id, ...extra });

  it('orders rows favourites → carry on, hides empty rows; there is no time-of-day or new row', () => {
    const { rows, empty } = assembleSuggestions({
      favourites: [fav('plex:a')], carryOn: [carry('plex:c')], timeOfDay: [carry('plex:t')], fresh: [carry('plex:n')],
    });
    expect(empty).toBe(false);
    expect(rows.map((r) => [r.id, r.title, r.items.map((i) => i.id)])).toEqual([
      ['favourites', 'Favourites', ['plex:a']],
      ['carry-on', 'Carry on', ['plex:c']],
    ]);
  });

  it('dedupes with precedence favourites > carry on, matching collections; the favourite keeps a "continue"', () => {
    const { rows } = assembleSuggestions({
      favourites: [fav('plex:bluey')],
      carryOn: [carry('plex:e7', { title: 'S2E7', parentId: 'plex:s2', grandparentId: 'plex:bluey' }), carry('plex:film')],
    });
    expect(rows.map((r) => [r.id, r.items.map((i) => i.id)])).toEqual([
      ['favourites', ['plex:bluey']],
      ['carry-on', ['plex:film']],
    ]);
    expect(rows[0].items[0].continue).toEqual({ contentId: 'plex:e7', title: 'S2E7' });
  });

  it('two carry-on episodes of one show: the second is dropped, and an item never gains a "continue"', () => {
    const { rows } = assembleSuggestions({
      carryOn: [carry('plex:bingo', { grandparentId: 'plex:bluey' }), carry('plex:calypso', { grandparentId: 'plex:bluey' })],
    });
    expect(rows[0].items).toEqual([carry('plex:bingo', { grandparentId: 'plex:bluey' })]);
  });

  it('never suggests what is playing anywhere or was removed; caps 12 per row and 24 in all', () => {
    const many = (prefix, n) => Array.from({ length: n }, (_, i) => carry(`plex:${prefix}${i}`));
    const { rows } = assembleSuggestions({
      favourites: many('f', 15), carryOn: many('c', 15),
      exclude: new Set(['plex:f0', 'plex:c1']),
    });
    expect(rows.map((r) => r.items.length)).toEqual([12, 12]);
    expect(rows[0].items.map((i) => i.id)).not.toContain('plex:f0');
    expect(rows[1].items.map((i) => i.id)).not.toContain('plex:c1');
    expect(rows.flatMap((r) => r.items).length).toBe(SUGGESTION_DEFAULTS.maxTotal);
  });

  it('an item whose show is playing is excluded through its parent ids', () => {
    const { rows } = assembleSuggestions({ carryOn: [carry('plex:e8', { grandparentId: 'plex:bluey' })], exclude: new Set(['plex:bluey']) });
    expect(rows).toEqual([]);
  });

  it('everything empty → { rows: [], empty: true }', () => {
    expect(assembleSuggestions({})).toEqual({ rows: [], empty: true });
  });
});
