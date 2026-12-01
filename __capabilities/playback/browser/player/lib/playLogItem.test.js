import { describe, expect, it } from 'vitest';
import { audioPlayLogType, isPlexMedia, playLogTitle } from './playLogItem.js';

describe('audioPlayLogType', () => {
  it('is plex for a Plex play response with no top-level type', () => {
    expect(audioPlayLogType({ id: 'plex:9001', metadata: { type: 'track' } })).toBe('plex');
    expect(audioPlayLogType({ assetId: 'plex:9001' })).toBe('plex');
    expect(audioPlayLogType({ plex: '9001' })).toBe('plex');
    expect(audioPlayLogType({ type: 'track' })).toBe('plex');
  });
  it('is files for anything else', () => {
    expect(audioPlayLogType({ id: 'files:audio/a.mp3' })).toBe('files');
    expect(audioPlayLogType(null)).toBe('files');
    expect(isPlexMedia({ contentId: 'immich:abc' })).toBe(false);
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
