import { describe, it, expect } from 'vitest';
import { readPlayReadingConfig } from './playReadingConfig.mjs';

describe('readPlayReadingConfig', () => {
  it('reads app screens from media.play_reading.app_screens', () => {
    const config = { play_reading: { app_screens: {
      'browser:test-garage': 'fitness',
      'fleet:test-piano': 'piano',
      'screen:test-desk': 'school',
    } } };
    expect(readPlayReadingConfig(config)).toEqual({ appScreens: {
      'browser:test-garage': 'fitness',
      'fleet:test-piano': 'piano',
      'screen:test-desk': 'school',
    } });
  });

  it('returns {} on missing or malformed config', () => {
    for (const config of [undefined, null, 'x', 3, [], {}, { play_reading: null }, { play_reading: 'x' },
      { play_reading: { app_screens: null } }, { play_reading: { app_screens: ['browser:a'] } },
      { play_reading: { app_screens: 'browser:a' } }]) {
      expect(readPlayReadingConfig(config)).toEqual({ appScreens: {} });
    }
  });

  it('drops unknown surfaces and ids that are not ledger device ids', () => {
    const config = { play_reading: { app_screens: {
      'browser:test-a': 'fitness',
      'browser:test-b': 'media',
      'browser:test-c': null,
      'browser:test-d': 'Fitness',
      'test-bare': 'piano',
      'browser:': 'piano',
      'plex:123': 'school',
      '': 'school',
    } } };
    expect(readPlayReadingConfig(config)).toEqual({ appScreens: { 'browser:test-a': 'fitness' } });
  });

  it('never throws, even on a getter that throws', () => {
    const config = { get play_reading() { throw new Error('boom'); } };
    expect(readPlayReadingConfig(config)).toEqual({ appScreens: {} });
  });
});
