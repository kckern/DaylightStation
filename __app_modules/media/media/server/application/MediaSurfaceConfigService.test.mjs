import { describe, it, expect } from 'vitest';
import { MediaSurfaceConfigService } from './MediaSurfaceConfigService.mjs';

describe('MediaSurfaceConfigService', () => {
  it('serves the app screens from the media config with the surface config', () => {
    const configs = {
      'media-app': { searchScopes: [{ key: 'all' }] },
      media: { play_reading: { app_screens: { 'fleet:test-tablet': 'piano', 'browser:test-a': 'fitness', 'fleet:test-b': 'media' } } },
    };
    const service = new MediaSurfaceConfigService({ loadAppConfig: (_hid, app) => configs[app] });
    expect(service.get()).toEqual({
      browse: [],
      searchScopes: [{ key: 'all' }],
      appScreens: { 'fleet:test-tablet': 'piano', 'browser:test-a': 'fitness' },
    });
  });

  it('serves no app screens when none are configured', () => {
    const service = new MediaSurfaceConfigService({ loadAppConfig: () => null });
    expect(service.get().appScreens).toEqual({});
  });
});
