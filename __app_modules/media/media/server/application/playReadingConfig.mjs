/**
 * Reads `play_reading` from the household media app config.
 *
 * `play_reading.app_screens` names the screens that belong to an app
 * (deviceId → 'fitness' | 'piano' | 'school'). It is how ledger rows written
 * before play contexts existed (2026-12-01) are read as app plays: see
 * `kindOfPlay` / `groupSittings` in ../domain/playReading.mjs.
 *
 * Keeps only entries whose key is a ledger device id (`fleet:`, `browser:`,
 * `screen:` followed by a name) and whose value is a known app surface.
 * Missing or malformed config reads as `{ appScreens: {} }`; never throws.
 */

const APP_SURFACES = new Set(['fitness', 'piano', 'school']);
const DEVICE_ID = /^(fleet|browser|screen):\S+$/;

/**
 * @param {Object|null|undefined} mediaConfig - getHouseholdAppConfig(null, 'media')
 * @returns {{appScreens: Object<string,'fitness'|'piano'|'school'>}}
 */
export function readPlayReadingConfig(mediaConfig) {
  const appScreens = {};
  try {
    const raw = mediaConfig?.play_reading?.app_screens;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { appScreens };
    for (const [deviceId, surface] of Object.entries(raw)) {
      if (typeof deviceId !== 'string' || !DEVICE_ID.test(deviceId)) continue;
      if (typeof surface !== 'string' || !APP_SURFACES.has(surface)) continue;
      appScreens[deviceId] = surface;
    }
  } catch {
    return { appScreens: {} };
  }
  return { appScreens };
}

export default readPlayReadingConfig;
