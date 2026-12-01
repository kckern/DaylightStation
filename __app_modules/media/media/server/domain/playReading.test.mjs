import { describe, it, expect } from 'vitest';
import { kindOfPlay } from './playReading.mjs';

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
