// Screens that belong to another app's activity (a piano lesson tablet, the
// garage Fitness kiosk). Configured once, in the media config's
// `play_reading.app_screens` (deviceId → app), and served to the browser by
// `GET api/v1/media/config` as `appScreens`. Keys are ledger ids:
// `fleet:<devices.yml id>`, `screen:<id>` or `browser:<client id>`.
//
// The Media app lists such a screen under More in every destination list and
// never lands a default, a learned habit or a restored destination on it; it
// is only ever chosen by a person picking it.

const EMPTY = new Map();

/** The fleet device id a ledger id names (`fleet:office-tv` → `office-tv`). */
function fleetIdOf(ledgerId) {
  const id = String(ledgerId ?? '');
  if (id.startsWith('fleet:')) return id.slice('fleet:'.length);
  if (id.startsWith('screen:')) return id.slice('screen:'.length);
  return id;
}

/**
 * deviceId → app, from the served media config. Pure; malformed input reads
 * as none.
 * @param {{appScreens?: Object<string,string>}|null} config
 * @returns {Map<string,string>}
 */
export function appScreensFrom(config) {
  const raw = config?.appScreens;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return EMPTY;
  const out = new Map();
  for (const [ledgerId, app] of Object.entries(raw)) {
    if (typeof app !== 'string' || !app) continue;
    const id = fleetIdOf(ledgerId);
    if (id) out.set(id, app);
  }
  return out;
}

/** Is this device another app's screen (marked by FleetProvider)? */
export function isAppScreen(device) {
  return typeof device?.appScreen === 'string' && device.appScreen.length > 0;
}

/** `devices` with `appScreen` set on the ones the config names (new objects only where it changes). */
export function markAppScreens(devices, appScreens) {
  if (!appScreens || appScreens.size === 0) return devices;
  return devices.map((device) => {
    const app = appScreens.get(device?.id);
    return app && device.appScreen !== app ? { ...device, appScreen: app } : device;
  });
}
