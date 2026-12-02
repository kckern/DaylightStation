// __backend/src/1_adapters/devices/AndroidHomeActivityProbe.mjs

/**
 * Reads and sets an Android device's default HOME app over ADB.
 *
 * `resolveHome` asks the package manager what HOME resolves to. With a default
 * set, the last line of `--brief` output is that component; with none, it is
 * the system's chooser (`android/com.android.internal.app.ResolverActivity`).
 * `setHome` makes a component the default without touching what is on screen:
 * it changes a preference, sends no key event and starts no activity.
 *
 * Used by HomeActivityWatchdog. See __docs/reference/android/kiosk.md
 * ("Default home watchdog").
 */

const RESOLVE_HOME = 'cmd package resolve-activity --brief -a android.intent.action.MAIN -c android.intent.category.HOME';

/** `pkg/.Cls` or `pkg/full.Cls`. No shell metacharacters, so it is safe in an `adb shell` string. */
const COMPONENT = /^[A-Za-z0-9_.]+\/[A-Za-z0-9_.]+$/;

/**
 * The resumed activity. Android 11 and older print
 * `mResumedActivity: ActivityRecord{66e989c u0 pkg/.Act t10957}`; Android 12+
 * prints `topResumedActivity=ActivityRecord{...}` instead.
 */
const RESUMED = /(?:mResumedActivity:|topResumedActivity=)\s*ActivityRecord\{\S+\s+u\d+\s+([^\s/]+)\/([^\s}]+)/;

export function parseForeground(output) {
  const match = RESUMED.exec(output || '');
  return match ? { package: match[1], activity: match[2] } : null;
}

export function isComponentName(value) {
  return typeof value === 'string' && COMPONENT.test(value);
}

/** The last non-empty line of `resolve-activity --brief`, when it names a component. */
export function parseResolvedHome(output) {
  const lines = String(output || '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const last = lines[lines.length - 1] || '';
  return isComponentName(last) ? last : null;
}

export class AndroidHomeActivityProbe {
  #adb;

  constructor({ adbAdapter }) {
    if (!adbAdapter?.shell) throw new Error('AndroidHomeActivityProbe requires an adbAdapter');
    this.#adb = adbAdapter;
  }

  /** @returns {Promise<{ok: true, component: string}|{ok: false, error: string, unreachable?: boolean}>} */
  async resolveHome() {
    const result = await this.#adb.shell(RESOLVE_HOME);
    if (!result?.ok) return { ok: false, unreachable: true, error: result?.error || 'adb shell failed' };
    const component = parseResolvedHome(result.output);
    if (!component) return { ok: false, error: `unreadable resolve-activity output: ${String(result.output || '').slice(-200)}` };
    return { ok: true, component };
  }

  /** @returns {Promise<{ok: boolean, error?: string}>} */
  async setHome(component) {
    if (!isComponentName(component)) return { ok: false, error: `not a component name: ${component}` };
    const result = await this.#adb.shell(`cmd package set-home-activity ${component}`);
    if (!result?.ok) return { ok: false, error: result?.error || 'adb shell failed' };
    // The command exits 0 and prints "Error: ..." when it refuses (unknown component, bad user).
    if (/error|exception|failure/i.test(result.output || '')) return { ok: false, error: result.output };
    return { ok: true };
  }

  /** @returns {Promise<{package: string, activity: string}|null>} */
  async foreground() {
    const result = await this.#adb.shell("dumpsys activity activities | grep -E 'mResumedActivity|topResumedActivity'");
    return result?.ok ? parseForeground(result.output) : null;
  }
}

export default AndroidHomeActivityProbe;
