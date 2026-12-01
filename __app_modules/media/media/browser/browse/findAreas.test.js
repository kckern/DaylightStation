import { describe, it, expect } from 'vitest';
import { findAreas } from "./findAreas.js";

const SCOPES = [
  { label: 'All', key: 'all', params: 'take=50' },
  { label: 'Video', key: 'video', icon: 'video', params: 'source=plex&mediaType=video', children: [
    { label: 'Movies', key: 'video-movies', params: 'source=plex&plex.libraryId=6,12' },
    { label: 'Home Video', key: 'video-home', params: 'source=immich&mediaType=video' },
  ] },
  { label: 'Music', key: 'music', icon: 'music', params: 'source=plex&plex.libraryId=5', children: [
    { label: 'Music', key: 'music-library', params: 'source=plex&plex.libraryId=5' },
  ] },
  { label: 'Books', key: 'books', icon: 'book', params: 'source=abs' },
];

describe('findAreas', () => {
  it('one tile per leaf scope, never the catch-all, with the parent\'s icon', () => {
    expect(findAreas(SCOPES).map((a) => [a.key, a.label, a.icon])).toEqual([
      ['video-movies', 'Movies', 'video'],
      ['video-home', 'Home Video', 'video'],
      ['music-library', 'Music', 'music'],
      ['books', 'Books', 'book'],
    ]);
  });

  it('one Plex library opens Browse there; anything else opens the search narrowed to it', () => {
    const byKey = Object.fromEntries(findAreas(SCOPES).map((a) => [a.key, a.action]));
    expect(byKey['music-library']).toEqual({ kind: 'browse', path: 'plex/library/sections/5/all', label: 'Music' });
    expect(byKey['video-movies']).toEqual({ kind: 'search', scopeKey: 'video-movies' });
    expect(byKey.books).toEqual({ kind: 'search', scopeKey: 'books' });
  });

  it('no config, no areas', () => {
    expect(findAreas(null)).toEqual([]);
  });
});
