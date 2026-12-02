// __backend/src/3_applications/devices/services/HomeActivityWatchdog.mjs

/**
 * Keeps an Android kiosk's default HOME app set.
 *
 * Android clears the preferred HOME when the set of HOME candidates changes
 * (Android 11 does it on any app install or update that adds or changes one).
 * On 2026-12-01 a streaming app's update did exactly that on the living-room
 * Shield, and the next Home press put the "Select a Home app" chooser over the
 * kiosk. A kiosk app cannot set its own default without device owner, which the
 * Shield cannot have; the backend can, over ADB.
 *
 * Every few minutes this reads what HOME resolves to on each watched device.
 * When it is the system chooser or another app, it sets the expected component
 * back and reads again to confirm. A repair changes a preference only: nothing
 * in front of the viewer is closed, launched or pressed. If the chooser happens
 * to be on screen, that is logged and left for whoever is holding the remote.
 *
 * Repairs are capped per device per hour. A repair that fails, does not take,
 * or keeps being undone stops the repairs for that device with one error; the
 * watchdog keeps reading quietly and resumes once HOME is right again.
 */

const DEFAULT_INTERVAL_MS = 5 * 60_000;
const DEFAULT_MAX_REPAIRS_PER_HOUR = 3;
const HOUR_MS = 60 * 60_000;
/** While a device stays away (or keeps answering nonsense), how often that is reported again. */
const REPEAT_REPORT_MS = HOUR_MS;

export const RESOLVER_ACTIVITY = 'android/com.android.internal.app.ResolverActivity';

/** `pkg/.Cls` and `pkg/pkg.Cls` are the same component. */
export function expandComponent(component) {
  const [pkg, cls] = String(component || '').split('/');
  if (!pkg || !cls) return String(component || '');
  return `${pkg}/${cls.startsWith('.') ? pkg + cls : cls}`;
}

function sameComponent(a, b) {
  return expandComponent(a) === expandComponent(b);
}

function isChooser(front) {
  return front?.package === 'android' && /Resolver|Chooser/.test(front.activity || '');
}

export class HomeActivityWatchdog {
  #targets; #scheduler; #clock; #logger; #intervalMs; #maxRepairsPerHour;
  #states = new Map();
  #cancel = null;

  /**
   * @param {Object} deps
   * @param {Array<{deviceId: string, expected: string, probe: {resolveHome: Function, setHome: Function, foreground?: Function}}>} deps.targets
   * @param {{every: Function}} deps.scheduler
   */
  constructor({ targets = [], scheduler, clock = () => Date.now(), intervalMs = DEFAULT_INTERVAL_MS,
    maxRepairsPerHour = DEFAULT_MAX_REPAIRS_PER_HOUR, logger = console }) {
    if (typeof scheduler?.every !== 'function') throw new TypeError('HomeActivityWatchdog requires a scheduler');
    this.#targets = targets;
    this.#scheduler = scheduler;
    this.#clock = clock;
    this.#intervalMs = intervalMs;
    this.#maxRepairsPerHour = maxRepairsPerHour;
    this.#logger = logger;
    for (const target of targets) {
      this.#states.set(target.deviceId, {
        ...target, busy: false, repairs: [], halted: null, away: null, unreadable: null,
      });
    }
  }

  get deviceIds() { return [...this.#states.keys()]; }

  start() {
    if (this.#cancel || this.#states.size === 0) return;
    this.#logger.info?.('device.home.watch_started', {
      devices: this.#targets.map(({ deviceId, expected }) => ({ deviceId, expected })),
      intervalMs: this.#intervalMs,
    });
    this.#cancel = this.#scheduler.every(this.#intervalMs, () => this.checkAll());
    // A first read at boot, not five minutes in.
    this.checkAll();
  }

  stop() {
    this.#cancel?.();
    this.#cancel = null;
  }

  async checkAll() {
    await Promise.all([...this.#states.keys()].map((deviceId) => this.check(deviceId)));
  }

  /** @returns {Promise<{outcome: string}>} */
  async check(deviceId) {
    const state = this.#states.get(deviceId);
    if (!state) return { outcome: 'not-watched' };
    if (state.busy) return { outcome: 'busy' };
    state.busy = true;
    try {
      return await this.#check(state);
    } catch (error) {
      this.#logger.warn?.('device.home.check_failed', { deviceId, error: error?.message });
      return { outcome: 'check-failed' };
    } finally {
      state.busy = false;
    }
  }

  async #check(state) {
    const { deviceId, expected, probe } = state;
    const read = await probe.resolveHome();
    if (!read?.ok) {
      if (read?.unreachable) {
        this.#noteAway(state, read.error);
        return { outcome: 'unreachable' };
      }
      this.#markBack(state);
      this.#noteUnreadable(state, read?.error);
      return { outcome: 'unreadable' };
    }
    this.#markBack(state);
    state.unreadable = null;

    const was = read.component;
    this.#sampled('device.home.checked', { deviceId, home: was, expected, ok: sameComponent(was, expected) });
    if (sameComponent(was, expected)) {
      if (state.halted) {
        this.#logger.info?.('device.home.resumed', { deviceId, home: was, haltedFor: state.halted.cause });
        state.halted = null;
      }
      return { outcome: 'ok' };
    }

    if (state.halted) {
      this.#logger.debug?.('device.home.held', { deviceId, home: was, expected, cause: state.halted.cause });
      return { outcome: 'halted' };
    }

    const now = this.#clock();
    state.repairs = state.repairs.filter((at) => now - at < HOUR_MS);
    if (state.repairs.length >= this.#maxRepairsPerHour) {
      return this.#halt(state, 'repair-cap', {
        was, cause: `HOME was cleared or changed ${state.repairs.length + 1} times within an hour; repairs keep being undone`,
        repairsInHour: state.repairs.length,
      });
    }

    // Seen before the repair, so the line says what the viewer was looking at.
    const front = await probe.foreground?.().catch(() => null);
    if (isChooser(front)) {
      this.#logger.info?.('device.home.chooser_visible', { deviceId, foreground: `${front.package}/${front.activity}` });
    }

    state.repairs.push(now);
    const set = await probe.setHome(expected);
    if (!set?.ok) {
      return this.#halt(state, 'set-failed', { was, cause: set?.error || 'set-home-activity failed' });
    }
    const verify = await probe.resolveHome();
    if (!verify?.ok || !sameComponent(verify.component, expected)) {
      return this.#halt(state, 'verify-failed', {
        was,
        now: verify?.ok ? verify.component : null,
        cause: verify?.ok
          ? `HOME resolves to ${verify.component} after set-home-activity ${expected}`
          : `re-read failed: ${verify?.error}`,
      });
    }
    this.#logger.info?.('device.home.repaired', {
      deviceId, was, now: verify.component, wasChooser: sameComponent(was, RESOLVER_ACTIVITY),
      repairsInHour: state.repairs.length,
    });
    return { outcome: 'repaired', was, now: verify.component };
  }

  #halt(state, reason, fields) {
    state.halted = { cause: reason, at: this.#clock() };
    this.#logger.error?.('device.home.repair_failed', {
      deviceId: state.deviceId, expected: state.expected, reason, ...fields,
      action: 'repairs stopped for this device until HOME is right again',
    });
    return { outcome: 'repair-failed', reason };
  }

  /**
   * One warning when a device stops answering, one more each hour it stays away.
   * Any failed `adb shell` counts, including a command error from a device that
   * did answer; the ADB adapter logs that one itself as `adb.exec.error`.
   */
  #noteAway(state, error) {
    state.away = this.#throttled(state.away, 'device.home.unreachable', state.deviceId, error);
  }

  /** Output that names no component: same once-then-hourly rule, cleared by a good read. */
  #noteUnreadable(state, error) {
    state.unreadable = this.#throttled(state.unreadable, 'device.home.unreadable', state.deviceId, error);
  }

  #throttled(streak, event, deviceId, error) {
    const now = this.#clock();
    if (!streak) {
      this.#logger.warn?.(event, { deviceId, error });
      return { since: now, failures: 1, reportedAt: now };
    }
    streak.failures += 1;
    if (now - streak.reportedAt >= REPEAT_REPORT_MS) {
      streak.reportedAt = now;
      this.#logger.warn?.(event, { deviceId, still: true, awayMs: now - streak.since, failures: streak.failures, error });
    } else {
      this.#logger.debug?.(`${event}_repeat`, { deviceId, failures: streak.failures });
    }
    return streak;
  }

  #markBack(state) {
    const away = state.away;
    if (!away) return;
    state.away = null;
    this.#logger.info?.('device.home.reachable', {
      deviceId: state.deviceId, awayMs: this.#clock() - away.since, failures: away.failures,
    });
  }

  #sampled(event, data) {
    if (typeof this.#logger.sampled === 'function') {
      this.#logger.sampled(event, data, { level: 'debug', maxPerMinute: 6 });
    } else {
      this.#logger.debug?.(event, data);
    }
  }
}

export default HomeActivityWatchdog;
