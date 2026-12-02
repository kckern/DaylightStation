// __backend/src/5_composition/modules/homeActivityWatchdog.test.mjs
import { describe, it, expect, vi } from 'vitest';
import { createHomeActivityWatchdog, resolveHomeWatchTargets, startHomeActivityWatchdog } from './homeActivityWatchdog.mjs';

const ADB = { provider: 'adb', host: '192.0.2.10', port: 5555 };
const HOME = 'com.spocky.projengmenu/.ui.home.MainActivity';

const devices = {
  'livingroom-tv': { device_control: { home: { component: HOME, watch: true } }, content_control: { provider: 'fully-kiosk', fallback: ADB } },
  'off-tv': { device_control: { home: { component: HOME, watch: false } }, content_control: { fallback: ADB } },
  'no-block': { content_control: { fallback: ADB } },
  'no-adb': { device_control: { home: { component: HOME, watch: true } }, content_control: { provider: 'fully-kiosk' } },
  'bad': { device_control: { home: { component: 'x; reboot', watch: true } }, content_control: { fallback: ADB } },
};

describe('resolveHomeWatchTargets', () => {
  it('watches only devices that declare watch: true with an ADB fallback', () => {
    const { targets, skipped } = resolveHomeWatchTargets(devices);
    expect(targets).toEqual([{ deviceId: 'livingroom-tv', expected: HOME, adb: { host: '192.0.2.10', port: 5555 } }]);
    expect(skipped).toEqual([
      { deviceId: 'no-adb', reason: 'no-adb' },
      { deviceId: 'bad', reason: 'bad-component', component: 'x; reboot' },
    ]);
  });
});

describe('createHomeActivityWatchdog', () => {
  it('watch: false (or no block) builds no ADB adapter and runs nothing', async () => {
    const createAdbAdapter = vi.fn();
    const every = vi.fn(() => () => {});
    const watchdog = createHomeActivityWatchdog({
      devicesConfig: { 'off-tv': devices['off-tv'], 'no-block': devices['no-block'] },
      createAdbAdapter, scheduler: { every }, logger: { info: vi.fn(), warn: vi.fn() },
    });
    watchdog.start();
    expect(createAdbAdapter).not.toHaveBeenCalled();
    expect(every).not.toHaveBeenCalled();
    expect(watchdog.deviceIds).toEqual([]);
  });

  it('builds one probe per watched device over a fake ADB adapter', async () => {
    const shell = vi.fn(async () => ({ ok: true, output: HOME }));
    const createAdbAdapter = vi.fn(() => ({ shell }));
    const watchdog = createHomeActivityWatchdog({
      devicesConfig: devices, createAdbAdapter,
      scheduler: { every: vi.fn(() => () => {}) },
      logger: { info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() },
    });
    expect(createAdbAdapter).toHaveBeenCalledTimes(1);
    expect(createAdbAdapter.mock.calls[0][0]).toEqual({ host: '192.0.2.10', port: 5555 });
    expect((await watchdog.check('livingroom-tv')).outcome).toBe('ok');
  });
});

describe('startHomeActivityWatchdog (prod-only gate)', () => {
  const watched = { 'livingroom-tv': devices['livingroom-tv'] };
  const deps = () => ({
    createAdbAdapter: vi.fn(() => ({ shell: vi.fn(async () => ({ ok: true, output: HOME })) })),
    scheduler: { every: vi.fn(() => () => {}) },
    logger: { info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() },
  });

  it.each([
    [false, true],
    [true, false],
    [false, false],
  ])('does not run outside the prod container (isDocker=%s, enableScheduler=%s)', (isDocker, enableScheduler) => {
    const d = deps();
    const watchdog = startHomeActivityWatchdog({ isDocker, enableScheduler, devicesConfig: watched, ...d });
    expect(watchdog).toBeNull();
    expect(d.createAdbAdapter).not.toHaveBeenCalled();
    expect(d.scheduler.every).not.toHaveBeenCalled();
    expect(d.logger.info).toHaveBeenCalledWith('device.home.watchdog.skipped',
      { reason: 'not the prod container', isDocker, enableScheduler });
  });

  it('runs in the prod container with the scheduler on', () => {
    const d = deps();
    const watchdog = startHomeActivityWatchdog({ isDocker: true, enableScheduler: true, devicesConfig: watched, ...d });
    expect(watchdog?.deviceIds).toEqual(['livingroom-tv']);
    expect(d.scheduler.every).toHaveBeenCalledTimes(1);
    watchdog.stop();
  });
});
