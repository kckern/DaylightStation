import { describe, expect, it } from 'vitest';
import { audioPlayLogType, playLogTitle } from './playLogItem.js';

describe('audioPlayLogType: the item id\'s own source', () => {
  it('plex for a Plex item (a play response has no top-level type)', () => {
    expect(audioPlayLogType({ id: 'plex:9001', assetId: 'plex:9001', metadata: { type: 'track' } })).toBe('plex');
    expect(audioPlayLogType({ plex: '9001' })).toBe('plex');
  });
  it('libby for a Libby part, though its metadata says track', () => {
    expect(audioPlayLogType({ id: 'libby:loan/c1/t1/part/p1', metadata: { type: 'track' } })).toBe('libby');
  });
  it('files for an Audiobookshelf book (the browser plays only its first audio file)', () => {
    expect(audioPlayLogType({ id: 'abs:book-1', assetId: 'abs:book-1' })).toBe('files');
  });
  it('the prefix of a local file, and files for an id with none', () => {
    expect(audioPlayLogType({ id: 'files:audio/a.mp3' })).toBe('files');
    expect(audioPlayLogType({ mediaUrl: '/a.mp3', id: 'a.mp3' })).toBe('files');
    expect(audioPlayLogType({ type: 'track' })).toBe('files');
    expect(audioPlayLogType(null)).toBe('files');
  });
});

describe('playLogTitle', () => {
  it('names an episode by show and season', () => {
    expect(playLogTitle({ title: 'Ep', grandparentTitle: 'Show', parentTitle: 'Season 1' })).toBe('Ep (Show - Season 1)');
  });
  it('names a track by artist and album from metadata', () => {
    expect(playLogTitle({ title: 'Song', grandparentTitle: 'Artist', metadata: { album: 'Album' } })).toBe('Song (Artist - Album)');
  });
  it('leaves a missing part out rather than writing "undefined"', () => {
    expect(playLogTitle({ title: 'Song', grandparentTitle: 'Artist' })).toBe('Song (Artist)');
    expect(playLogTitle({ title: 'Film' })).toBe('Film');
  });
});
