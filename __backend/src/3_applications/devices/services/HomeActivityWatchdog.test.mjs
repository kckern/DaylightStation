// __backend/src/3_applications/devices/services/HomeActivityWatchdog.test.mjs
import { describe, it, expect, vi } from 'vitest';
import { HomeActivityWatchdog, RESOLVER_ACTIVITY, expandComponent } from './HomeActivityWatchdog.mjs';

const EXPECTED = 'com.spocky.projengmenu/.ui.home.MainActivity';
const KOCOWA = 'com.kocowa.tv/.ui.MainActivity';
const MINUTE = 60_000;

function manualScheduler() {
  const tasks = new Set();
  return {
    every(_ms, task) { tasks.add(task); return () => tasks.delete(task); },
    async tick() { for (const task of [...tasks]) await task(); },
    get running() { return tasks.size; },
  };
}

/** A fake device: `home` is what HOME resolves to; `setHome` writes it unless told otherwise. */
function fakeDevice({ home = EXPECTED, reachable = true, setWorks = true, front = null } = {}) {
  const device = {
    home, reachable, setWorks, front,
    resolveHome: vi.fn(async () => (device.reachable
      ? { ok: true, component: device.home }
      : { ok: false, unreachable: true, error: "device '10.0.0.0:5555' not found" })),
    setHome: vi.fn(async (component) => {
      if (!device.reachable) return { ok: false, error: 'not found' };
      if (device.setWorks) device.home = component;
      return { ok: true };
    }),
    foreground: vi.fn(async () => device.front),
  };
  return device;
}

function setup(deviceOptions = {}, { maxRepairsPerHour } = {}) {
  let clock = 0;
  const device = fakeDevice(deviceOptions);
  const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const scheduler = manualScheduler();
  const watchdog = new HomeActivityWatchdog({
    targets: [{ deviceId: 'livingroom-tv', expected: EXPECTED, probe: device }],
    scheduler, clock: () => clock, logger,
    ...(maxRepairsPerHour ? { maxRepairsPerHour } : {}),
  });
  const events = (level) => logger[level].mock.calls.map(([event]) => event);
  const call = (level, event) => logger[level].mock.calls.find(([e]) => e === event)?.[1];
  return { watchdog, device, logger, scheduler, events, call, advance: (ms) => { clock += ms; } };
}

describe('HomeActivityWatchdog', () => {
  it('repairs HOME when it resolves to the system chooser', async () => {
    const { watchdog, device, call } = setup({ home: RESOLVER_ACTIVITY });
    const result = await watchdog.check('livingroom-tv');
    expect(result.outcome).toBe('repaired');
    expect(device.setHome).toHaveBeenCalledWith(EXPECTED);
    expect(device.resolveHome).toHaveBeenCalledTimes(2); // read, then verify
    expect(call('info', 'device.home.repaired')).toMatchObject({
      deviceId: 'livingroom-tv', was: RESOLVER_ACTIVITY, now: EXPECTED, wasChooser: true,
    });
  });

  it('repairs HOME when another app has become the default', async () => {
    const { watchdog, device, call } = setup({ home: KOCOWA });
    expect((await watchdog.check('livingroom-tv')).outcome).toBe('repaired');
    expect(device.setHome).toHaveBeenCalledWith(EXPECTED);
    expect(call('info', 'device.home.repaired')).toMatchObject({ was: KOCOWA, now: EXPECTED, wasChooser: false });
  });

  it('does nothing when HOME is already the expected component, in either spelling', async () => {
    const { watchdog, device, logger } = setup({ home: expandComponent(EXPECTED) });
    expect((await watchdog.check('livingroom-tv')).outcome).toBe('ok');
    expect(device.setHome).not.toHaveBeenCalled();
    expect(device.foreground).not.toHaveBeenCalled();
    expect(logger.info).not.toHaveBeenCalled();
    expect(logger.warn).not.toHaveBeenCalled();
    expect(logger.error).not.toHaveBeenCalled();
    expect(logger.debug.mock.calls.map(([e]) => e)).toContain('device.home.checked');
  });

  it('never presses a key or launches anything; the chooser on screen is only logged', async () => {
    const { watchdog, device, call } = setup({
      home: RESOLVER_ACTIVITY, front: { package: 'android', activity: 'com.android.internal.app.ResolverActivity' },
    });
    await watchdog.check('livingroom-tv');
    expect(call('info', 'device.home.chooser_visible')).toMatchObject({ deviceId: 'livingroom-tv' });
    expect(Object.keys(device).filter((k) => typeof device[k] === 'function').sort())
      .toEqual(['foreground', 'resolveHome', 'setHome']);
  });

  it('logs one warning when ADB is down, then stays quiet until an hour has passed, and says when it is back', async () => {
    const { watchdog, device, events, advance } = setup({ reachable: false });
    for (let i = 0; i < 11; i++) {
      expect((await watchdog.check('livingroom-tv')).outcome).toBe('unreachable');
      advance(5 * MINUTE);
    }
    expect(events('warn').filter((e) => e === 'device.home.unreachable')).toHaveLength(1);
    expect(events('error')).toEqual([]);
    expect(device.setHome).not.toHaveBeenCalled();

    advance(10 * MINUTE); // past the hour
    await watchdog.check('livingroom-tv');
    expect(events('warn').filter((e) => e === 'device.home.unreachable')).toHaveLength(2);

    device.reachable = true;
    expect((await watchdog.check('livingroom-tv')).outcome).toBe('ok');
    expect(events('info')).toContain('device.home.reachable');
  });

  it('logs unreadable output once, then once an hour, and starts over after a good read', async () => {
    const { watchdog, device, events, advance } = setup();
    device.resolveHome.mockResolvedValue({ ok: false, error: 'unreadable resolve-activity output: No activity found' });
    for (let i = 0; i < 11; i++) {
      expect((await watchdog.check('livingroom-tv')).outcome).toBe('unreadable');
      advance(5 * MINUTE);
    }
    expect(events('warn').filter((e) => e === 'device.home.unreadable')).toHaveLength(1);
    advance(10 * MINUTE);
    await watchdog.check('livingroom-tv');
    expect(events('warn').filter((e) => e === 'device.home.unreadable')).toHaveLength(2);
    expect(device.setHome).not.toHaveBeenCalled();

    device.resolveHome.mockImplementation(async () => ({ ok: true, component: device.home }));
    expect((await watchdog.check('livingroom-tv')).outcome).toBe('ok');
    device.resolveHome.mockResolvedValue({ ok: false, error: 'unreadable again' });
    await watchdog.check('livingroom-tv');
    expect(events('warn').filter((e) => e === 'device.home.unreadable')).toHaveLength(3);
  });

  it('repairs a device the moment it comes back with HOME cleared', async () => {
    const { watchdog, device, events } = setup({ reachable: false, home: RESOLVER_ACTIVITY });
    await watchdog.check('livingroom-tv');
    device.reachable = true;
    expect((await watchdog.check('livingroom-tv')).outcome).toBe('repaired');
    expect(events('info')).toEqual(expect.arrayContaining(['device.home.reachable', 'device.home.repaired']));
  });

  it('caps repairs per hour, then stops with one error until HOME is right again', async () => {
    const { watchdog, device, events, call, advance } = setup({}, { maxRepairsPerHour: 3 });
    for (let i = 0; i < 3; i++) {
      device.home = KOCOWA; // something keeps undoing it
      expect((await watchdog.check('livingroom-tv')).outcome).toBe('repaired');
      advance(5 * MINUTE);
    }
    device.home = KOCOWA;
    expect((await watchdog.check('livingroom-tv')).outcome).toBe('repair-failed');
    expect(call('error', 'device.home.repair_failed')).toMatchObject({ reason: 'repair-cap', was: KOCOWA, repairsInHour: 3 });
    expect(device.setHome).toHaveBeenCalledTimes(3);

    // Still wrong: no further repair and no further error.
    advance(5 * MINUTE);
    expect((await watchdog.check('livingroom-tv')).outcome).toBe('halted');
    expect(device.setHome).toHaveBeenCalledTimes(3);
    expect(events('error')).toHaveLength(1);

    // Someone set it by hand: the watchdog resumes.
    device.home = EXPECTED;
    expect((await watchdog.check('livingroom-tv')).outcome).toBe('ok');
    expect(events('info')).toContain('device.home.resumed');
    advance(2 * 60 * MINUTE);
    device.home = RESOLVER_ACTIVITY;
    expect((await watchdog.check('livingroom-tv')).outcome).toBe('repaired');
  });

  it('repairs outside the hour window do not count against the cap', async () => {
    const { watchdog, device, advance } = setup({}, { maxRepairsPerHour: 2 });
    for (let i = 0; i < 5; i++) {
      device.home = RESOLVER_ACTIVITY;
      expect((await watchdog.check('livingroom-tv')).outcome).toBe('repaired');
      advance(31 * MINUTE);
    }
  });

  it('logs an error and stops when the re-read after a repair does not show the expected HOME', async () => {
    const { watchdog, device, call, events } = setup({ home: RESOLVER_ACTIVITY, setWorks: false });
    expect((await watchdog.check('livingroom-tv')).outcome).toBe('repair-failed');
    expect(call('error', 'device.home.repair_failed')).toMatchObject({
      deviceId: 'livingroom-tv', reason: 'verify-failed', was: RESOLVER_ACTIVITY, now: RESOLVER_ACTIVITY,
    });
    expect(call('error', 'device.home.repair_failed').cause).toMatch(/after set-home-activity/);
    expect(events('info')).not.toContain('device.home.repaired');
    expect((await watchdog.check('livingroom-tv')).outcome).toBe('halted');
    expect(device.setHome).toHaveBeenCalledTimes(1);
  });

  it('logs an error with the cause when set-home-activity itself is refused', async () => {
    const { watchdog, device, call } = setup({ home: KOCOWA });
    device.setHome.mockResolvedValueOnce({ ok: false, error: 'Error: Unknown component' });
    expect((await watchdog.check('livingroom-tv')).outcome).toBe('repair-failed');
    expect(call('error', 'device.home.repair_failed')).toMatchObject({ reason: 'set-failed', cause: 'Error: Unknown component' });
  });

  it('runs on its interval once started, and stops', async () => {
    const { watchdog, device, scheduler } = setup({ home: RESOLVER_ACTIVITY });
    watchdog.start();
    expect(scheduler.running).toBe(1);
    await scheduler.tick();
    expect(device.setHome).toHaveBeenCalled();
    watchdog.stop();
    expect(scheduler.running).toBe(0);
  });

  it('with no targets, start schedules nothing', () => {
    const scheduler = manualScheduler();
    const watchdog = new HomeActivityWatchdog({ targets: [], scheduler, logger: { info: vi.fn() } });
    watchdog.start();
    expect(scheduler.running).toBe(0);
  });
});
