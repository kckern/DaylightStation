// __backend/src/1_adapters/devices/AndroidHomeActivityProbe.test.mjs
import { describe, it, expect, vi } from 'vitest';
import { AndroidHomeActivityProbe, parseResolvedHome, isComponentName } from './AndroidHomeActivityProbe.mjs';

const BRIEF_SET = 'priority=0 preferredOrder=0 match=0x108000 specificIndex=-1 isDefault=true\ncom.spocky.projengmenu/.ui.home.MainActivity\n';
const BRIEF_CHOOSER = 'priority=0 preferredOrder=0 match=0x0 specificIndex=-1 isDefault=false\nandroid/com.android.internal.app.ResolverActivity';

const fakeAdb = (answers) => ({ shell: vi.fn(async (cmd) => answers(cmd)) });

describe('parseResolvedHome', () => {
  it('takes the last line', () => {
    expect(parseResolvedHome(BRIEF_SET)).toBe('com.spocky.projengmenu/.ui.home.MainActivity');
    expect(parseResolvedHome(BRIEF_CHOOSER)).toBe('android/com.android.internal.app.ResolverActivity');
  });
  it('returns null for output that names no component', () => {
    expect(parseResolvedHome('No activity found')).toBeNull();
    expect(parseResolvedHome('')).toBeNull();
  });
});

describe('isComponentName', () => {
  it('accepts components and refuses shell text', () => {
    expect(isComponentName('net.kckern.daylight.shield/net.kckern.daylight.cap.lockdown.shell.KioskHome')).toBe(true);
    expect(isComponentName('a/.B; reboot')).toBe(false);
    expect(isComponentName('noslash')).toBe(false);
  });
});

describe('AndroidHomeActivityProbe', () => {
  it('reads HOME with resolve-activity --brief', async () => {
    const adb = fakeAdb(() => ({ ok: true, output: BRIEF_SET }));
    const probe = new AndroidHomeActivityProbe({ adbAdapter: adb });
    expect(await probe.resolveHome()).toEqual({ ok: true, component: 'com.spocky.projengmenu/.ui.home.MainActivity' });
    expect(adb.shell.mock.calls[0][0]).toBe('cmd package resolve-activity --brief -a android.intent.action.MAIN -c android.intent.category.HOME');
  });

  it('reports a failed shell as unreachable', async () => {
    const probe = new AndroidHomeActivityProbe({ adbAdapter: fakeAdb(() => ({ ok: false, error: 'reconnect failed' })) });
    expect(await probe.resolveHome()).toMatchObject({ ok: false, unreachable: true });
  });

  it('sets HOME with set-home-activity and treats an "Error:" answer as a failure', async () => {
    const adb = fakeAdb(() => ({ ok: true, output: 'Success' }));
    const probe = new AndroidHomeActivityProbe({ adbAdapter: adb });
    expect(await probe.setHome('com.a/.Home')).toEqual({ ok: true });
    expect(adb.shell).toHaveBeenCalledWith('cmd package set-home-activity com.a/.Home');

    const refusing = new AndroidHomeActivityProbe({ adbAdapter: fakeAdb(() => ({ ok: true, output: 'Error: Unknown component' })) });
    expect(await refusing.setHome('com.a/.Home')).toEqual({ ok: false, error: 'Error: Unknown component' });
  });

  it('refuses a component that is not a component name without calling ADB', async () => {
    const adb = fakeAdb(() => ({ ok: true }));
    const probe = new AndroidHomeActivityProbe({ adbAdapter: adb });
    expect((await probe.setHome('x/.Y && reboot')).ok).toBe(false);
    expect(adb.shell).not.toHaveBeenCalled();
  });

  it('reads the foreground from mResumedActivity or topResumedActivity (Android 12+)', async () => {
    const old = new AndroidHomeActivityProbe({ adbAdapter: fakeAdb(() => ({
      ok: true, output: '    mResumedActivity: ActivityRecord{66e989c u0 android/com.android.internal.app.ResolverActivity t10957}',
    })) });
    expect(await old.foreground()).toEqual({ package: 'android', activity: 'com.android.internal.app.ResolverActivity' });

    const adb = fakeAdb(() => ({
      ok: true, output: '  topResumedActivity=ActivityRecord{a1b2c3 u0 com.spocky.projengmenu/.ui.home.MainActivity t42}',
    }));
    const modern = new AndroidHomeActivityProbe({ adbAdapter: adb });
    expect(await modern.foreground()).toEqual({ package: 'com.spocky.projengmenu', activity: '.ui.home.MainActivity' });
    expect(adb.shell.mock.calls[0][0]).toMatch(/topResumedActivity/);
  });
});
