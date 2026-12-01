import { readPlayReadingConfig } from './playReadingConfig.mjs';

/**
 * Resolve the media surface config across the legacy key migration.
 *
 * `appScreens` (deviceId → app) comes from the media DOMAIN config's
 * `play_reading.app_screens`: the screens that belong to another app's
 * activity (a piano or Fitness kiosk). The browser lists them under More in
 * its destination lists and never lands a default, a habit or a restored
 * destination on them.
 */
export class MediaSurfaceConfigService {
  constructor({ loadAppConfig } = {}) { this.loadAppConfig = loadAppConfig; }

  get(householdId = undefined) {
    const surfaceApp = this.loadAppConfig(householdId, 'media-app') || {};
    const legacyApp = this.loadAppConfig(householdId, 'media') || {};
    const appConfig = (surfaceApp.browse || surfaceApp.searchScopes) ? surfaceApp : legacyApp;
    return {
      browse: appConfig.browse || [],
      searchScopes: appConfig.searchScopes || [],
      appScreens: readPlayReadingConfig(legacyApp).appScreens,
    };
  }
}

export default MediaSurfaceConfigService;
