// __backend/src/5_composition/modules/homeActivityWatchdog.mjs

/**
 * Wires HomeActivityWatchdog for every device that declares it in devices.yml:
 *
 *   device_control:
 *     home:
 *       component: com.example.launcher/.HomeActivity
 *       watch: true
 *
 * Declared, never inferred: a device without the block, or with `watch` other
 * than `true`, is not read at all. The ADB target is the device's existing
 * `content_control.fallback` (`provider: adb`), the same one the content
 * adapters and the arcade meter use.
 */

import { AdbAdapter } from '#adapters/devices/AdbAdapter.mjs';
import { AndroidHomeActivityProbe, isComponentName } from '#adapters/devices/AndroidHomeActivityProbe.mjs';
import { NodeApplicationScheduler } from '#adapters/scheduling/NodeApplicationScheduler.mjs';
import { HomeActivityWatchdog } from '#apps/devices/services/HomeActivityWatchdog.mjs';

/** The devices to watch, and why any declared one was left out. */
export function resolveHomeWatchTargets(devicesConfig = {}) {
  const targets = [];
  const skipped = [];
  for (const [deviceId, device] of Object.entries(devicesConfig || {})) {
    const home = device?.device_control?.home;
    if (!home || home.watch !== true) continue;
    if (!isComponentName(home.component)) {
      skipped.push({ deviceId, reason: 'bad-component', component: home.component ?? null });
      continue;
    }
    const fallback = device?.content_control?.fallback;
    if (fallback?.provider !== 'adb' || !fallback.host) {
      skipped.push({ deviceId, reason: 'no-adb' });
      continue;
    }
    targets.push({ deviceId, expected: home.component, adb: { host: fallback.host, port: fallback.port } });
  }
  return { targets, skipped };
}

export function createHomeActivityWatchdog({
  devicesConfig,
  logger = console,
  scheduler = new NodeApplicationScheduler(),
  // Seam: tests pass a fake so no real `adb` process is spawned.
  createAdbAdapter = (target, deps) => new AdbAdapter(target, deps),
  intervalMs,
  maxRepairsPerHour,
}) {
  const { targets, skipped } = resolveHomeWatchTargets(devicesConfig);
  for (const entry of skipped) logger.warn?.('device.home.not_watched', entry);
  return new HomeActivityWatchdog({
    targets: targets.map(({ deviceId, expected, adb }) => ({
      deviceId,
      expected,
      probe: new AndroidHomeActivityProbe({ adbAdapter: createAdbAdapter(adb, { logger }) }),
    })),
    scheduler,
    logger,
    ...(intervalMs ? { intervalMs } : {}),
    ...(maxRepairsPerHour ? { maxRepairsPerHour } : {}),
  });
}

/**
 * Builds and starts the watchdog in the prod container only, the same gate as
 * the piano-bridge supervisor. A dev backend reads the same devices.yml and can
 * reach the same devices over ADB; two backends repairing HOME would be two
 * authorities over one device, and one of them would be running a branch.
 * @returns {HomeActivityWatchdog|null}
 */
export function startHomeActivityWatchdog({ isDocker, enableScheduler, logger = console, ...options }) {
  if (!(isDocker && enableScheduler)) {
    logger.info?.('device.home.watchdog.skipped', { reason: 'not the prod container', isDocker, enableScheduler });
    return null;
  }
  const watchdog = createHomeActivityWatchdog({ ...options, logger });
  watchdog.start();
  return watchdog;
}

export default createHomeActivityWatchdog;
