import { describe, it, expect } from 'vitest';
import { crossScopeGroups, crossScopeHeading } from './crossScope.js';

// The shape of the household's scope config (searchScopes), with made-up ids.
const SCOPES = [
  { key: 'all', label: 'All', params: 'take=50' },
  {
    key: 'video', label: 'Video', params: null,
    children: [
      { key: 'video-movies', label: 'Movies', params: 'source=plex&plex.libraryId=6,12' },
      { key: 'video-tv', label: 'TV', params: 'source=plex&plex.libraryId=2' },
      { key: 'video-youtube', label: 'YouTube', params: 'source=youtube,freshvideo' },
    ],
  },
  { key: 'music', label: 'Music', params: 'source=plex&plex.libraryId=5' },
  { key: 'books', label: 'Books', params: 'source=abs,readalong' },
];

const film = (id, section) => ({ id: `plex:${id}`, source: 'plex', title: `Film ${id}`, metadata: { librarySectionID: section } });

describe('crossScopeGroups', () => {
  it('names the scope each match belongs to, most specific first-seen order, with counts', () => {
    const items = [
      film(1, 6), film(2, 12), { id: 'plex:3', source: 'plex', librarySectionID: '2', title: 'Episode' },
      { id: 'abs:9', title: 'Book A' }, film(4, 6),
    ];
    expect(crossScopeGroups(items, SCOPES, { exclude: ['music'] })).toEqual([
      { key: 'video-movies', label: 'Movies', count: 3 },
      { key: 'video-tv', label: 'TV', count: 1 },
      { key: 'books', label: 'Books', count: 1 },
    ]);
  });

  it('falls back to the library title, then the source, when no scope holds the item', () => {
    const items = [
      { id: 'plex:5', source: 'plex', metadata: { librarySectionID: 40, librarySectionTitle: 'Home Videos' } },
      { id: 'singalong:hymn/2', title: 'Hymn' },
    ];
    expect(crossScopeGroups(items, SCOPES)).toEqual([
      { key: 'library:Home Videos', label: 'Home Videos', count: 1 },
      { key: 'source:singalong', label: 'Sing-along', count: 1 },
    ]);
  });

  it('never names the catalog-wide scope or the scope that came up empty', () => {
    const song = { id: 'plex:7', source: 'plex', metadata: { librarySectionID: 5 } };
    expect(crossScopeGroups([song], SCOPES, { exclude: ['music'] })).toEqual([
      { key: 'source:plex', label: 'Movies & TV', count: 1 },
    ]);
  });
});

describe('crossScopeHeading', () => {
  const movies = [{ key: 'video-movies', label: 'Movies', count: 2 }];
  it('names where the matches came from', () => {
    expect(crossScopeHeading({ from: 'Music', groups: movies, scopedCount: 0 })).toBe('Not in Music — found in Movies');
    expect(crossScopeHeading({ from: 'Music', groups: [...movies, { key: 'books', label: 'Books', count: 1 }], scopedCount: 0 }))
      .toBe('Not in Music — found in Movies and Books');
    expect(crossScopeHeading({
      from: 'Music',
      groups: [...movies, { key: 'books', label: 'Books', count: 1 }, { key: 'video-tv', label: 'TV', count: 1 }],
      scopedCount: 0,
    })).toBe('Not in Music — found in Movies, Books and TV');
  });

  it('with a few results in the scope, says the rest are elsewhere', () => {
    expect(crossScopeHeading({ from: 'Music', groups: movies, scopedCount: 1 })).toBe('Also found outside Music — in Movies');
  });
});
