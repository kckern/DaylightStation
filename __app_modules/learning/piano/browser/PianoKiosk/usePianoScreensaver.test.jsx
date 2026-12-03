import { render, act } from '@testing-library/react';
import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';
import { PianoScreenControlProvider } from './usePianoScreensaver.jsx';
import {
  useScreenOffCooldown,
  usePianoScreensaver,
} from './usePianoScreensaverHooks.js';

// setScreen calls DaylightAPI(`api/v1/device/:id/screen/{on,off}`); capture it.
vi.mock('../../../../../frontend/src/lib/api.mjs', () => ({ DaylightAPI: vi.fn().mockResolvedValue({ ok: true }) }));
import { DaylightAPI } from '../../../../../frontend/src/lib/api.mjs';

function Harness({ notes, keepAlive = false }) {
  const begin = useScreenOffCooldown();
  usePianoScreensaver({
    deviceId: 'dev1', activeNotes: notes, noteHistory: [],
    timeoutMinutes: 3, offCooldownMinutes: 30, keepAlive,
  });
  return <button onClick={begin}>off</button>;
}

const wakeCalls = () =>
  DaylightAPI.mock.calls.map(([p]) => p).filter((p) => p.endsWith('/screen/on'));

const offCalls = () =>
  DaylightAPI.mock.calls.map(([p]) => p).filter((p) => p.endsWith('/screen/off'));

describe('usePianoScreensaver MIDI-wake suppression', () => {
  beforeEach(() => { vi.useFakeTimers(); DaylightAPI.mockClear(); });
  afterEach(() => { vi.useRealTimers(); });

  it('mutes MIDI wake after screen-off, then re-arms once idle past the cooldown', async () => {
    const wrap = (notes) => (
      <PianoScreenControlProvider><Harness notes={notes} /></PianoScreenControlProvider>
    );
    const { getByText, rerender } = render(wrap(new Map()));

    act(() => { getByText('off').click(); }); // arm cooldown (screen now believed off)
    DaylightAPI.mockClear();

    // While suppressed, a fresh MIDI note (new activeNotes identity) must NOT wake.
    rerender(wrap(new Map([[60, {}]])));
    expect(wakeCalls()).toHaveLength(0);

    // After 30+ min of no input, the poll clears suppression; the next note wakes
    // (after the wake's device read settles).
    act(() => { vi.advanceTimersByTime(31 * 60_000); });
    rerender(wrap(new Map([[62, {}]])));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(wakeCalls().length).toBeGreaterThan(0);
  });
});

describe('usePianoScreensaver keepAlive (playback) hold', () => {
  beforeEach(() => { vi.useFakeTimers(); DaylightAPI.mockClear(); });
  afterEach(() => { vi.useRealTimers(); });

  it('holds the screen on while keepAlive is true, then sleeps once it goes false', () => {
    const notes = new Map();
    const wrap = (keepAlive) => (
      <PianoScreenControlProvider><Harness notes={notes} keepAlive={keepAlive} /></PianoScreenControlProvider>
    );
    const { rerender } = render(wrap(true));

    // A performance is playing (keepAlive=true): advancing well past the 3-min
    // timeout must NOT sleep the screen even though there is no MIDI/touch activity.
    act(() => { vi.advanceTimersByTime(10 * 60_000); });
    expect(offCalls()).toHaveLength(0);

    // Playback ends (keepAlive=false): normal idle timeout resumes and the next
    // poll past the threshold sleeps the screen.
    rerender(wrap(false));
    act(() => { vi.advanceTimersByTime(4 * 60_000); });
    expect(offCalls().length).toBeGreaterThan(0);
  });
});

describe('usePianoScreensaver server on-override hold', () => {
  beforeEach(() => { vi.useFakeTimers(); DaylightAPI.mockReset(); });
  afterEach(() => { vi.useRealTimers(); });

  // The physical button press happens off-device, so it bumps no local activity.
  // Without honoring the 'on' window the idle clock slept the panel ~3 min after
  // a press that had explicitly asked for it to stay lit.
  const withOverride = (state) => DaylightAPI.mockImplementation((path) => (
    path.endsWith('/screen/override')
      ? Promise.resolve({ override: state ? { state } : null })
      : Promise.resolve({ ok: true })
  ));

  it('holds the screen awake while an on-override is live, then sleeps once it lapses', async () => {
    withOverride('on');
    render(
      <PianoScreenControlProvider><Harness notes={new Map()} /></PianoScreenControlProvider>,
    );

    // Well past the 3-min idle timeout, with no MIDI and no touch.
    await act(async () => { await vi.advanceTimersByTimeAsync(10 * 60_000); });
    expect(offCalls()).toHaveLength(0);

    // Window lapses -> the idle clock resumes from the moment it lapsed.
    withOverride(null);
    await act(async () => { await vi.advanceTimersByTimeAsync(4 * 60_000); });
    expect(offCalls().length).toBeGreaterThan(0);
  });

  // 2026-10-02: after a screen-off the server 'off' window outlived the touch
  // that woke the panel, and the authority reconcile darkened it every ~45s.
  it('a touch during an off-override releases the server hold and wakes the screen', async () => {
    withOverride('off');
    render(
      <PianoScreenControlProvider><Harness notes={new Map()} /></PianoScreenControlProvider>,
    );
    await act(async () => { await vi.advanceTimersByTimeAsync(4 * 60_000); }); // poll sees 'off', idle sleeps
    DaylightAPI.mockClear();

    await act(async () => { window.dispatchEvent(new Event('pointerdown')); });

    const deletes = DaylightAPI.mock.calls.filter(([p, , m]) => p.endsWith('/screen/override') && m === 'DELETE');
    expect(deletes).toHaveLength(1);
    expect(wakeCalls()).toHaveLength(1);
  });

  it('a touch with no hold does not touch the server override', async () => {
    withOverride(null);
    render(
      <PianoScreenControlProvider><Harness notes={new Map()} /></PianoScreenControlProvider>,
    );
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
    await act(async () => { window.dispatchEvent(new Event('pointerdown')); });
    const deletes = DaylightAPI.mock.calls.filter(([, , m]) => m === 'DELETE');
    expect(deletes).toHaveLength(0);
  });

  it('does not hold the screen awake for an off-override', async () => {
    withOverride('off');
    render(
      <PianoScreenControlProvider><Harness notes={new Map()} /></PianoScreenControlProvider>,
    );

    await act(async () => { await vi.advanceTimersByTimeAsync(4 * 60_000); });
    expect(offCalls().length).toBeGreaterThan(0);
  });
});

// Ordering, queueing, seeding and backoff of the screensaver's own calls
// (remote-controls audit R5, R6, R13). Page-internal automation: no cue, just
// ordering.
describe('usePianoScreensaver ordering, queue, seed and backoff', () => {
  beforeEach(() => { vi.useFakeTimers(); DaylightAPI.mockReset(); });
  afterEach(() => { vi.useRealTimers(); });

  const deferred = () => {
    let resolve; let reject;
    const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
    return { promise, resolve, reject };
  };
  const wrap = (notes) => (
    <PianoScreenControlProvider><Harness notes={notes} /></PianoScreenControlProvider>
  );
  const flush = () => act(async () => { await vi.advanceTimersByTimeAsync(0); });

  it('touch release then a late poll answer keeps note-wake on', async () => {
    const poll = deferred();
    DaylightAPI.mockImplementation((path, _body, method) => {
      if (path.endsWith('/screen/override') && method === 'DELETE') return Promise.resolve({});
      if (path.endsWith('/screen/override')) return poll.promise;
      if (path.endsWith('/screen/on')) return Promise.reject(new Error('down'));
      return Promise.resolve({ ok: true });
    });
    const { getByText, rerender } = render(wrap(new Map()));
    act(() => { getByText('off').click(); });                  // believed off, MIDI-wake muted
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000); }); // a poll is issued, unanswered
    await act(async () => { window.dispatchEvent(new Event('pointerdown')); }); // release: DELETE + wake (fails)
    await act(async () => { poll.resolve({ override: { state: 'off' } }); await vi.advanceTimersByTimeAsync(1_100); });
    DaylightAPI.mockClear();
    rerender(wrap(new Map([[60, {}]])));
    await flush(); // the wake follows its device read
    expect(wakeCalls()).toHaveLength(1);
  });

  it('a wake during an in-flight off is sent after it', async () => {
    const off = deferred();
    DaylightAPI.mockImplementation((path) => {
      if (path.endsWith('/screen/off')) return off.promise;
      if (path.endsWith('/screen/override')) return Promise.resolve({ override: null });
      return Promise.resolve({ ok: true });
    });
    render(wrap(new Map()));
    await act(async () => { await vi.advanceTimersByTimeAsync(4 * 60_000); }); // idle sleep: off in flight
    expect(offCalls()).toHaveLength(1);
    await act(async () => { window.dispatchEvent(new Event('pointerdown')); }); // wake while off in flight
    expect(wakeCalls()).toHaveLength(0);
    await act(async () => { off.resolve({ ok: true }); await vi.advanceTimersByTimeAsync(0); });
    expect(wakeCalls()).toHaveLength(1);
  });

  it('skips a queued wake when the in-flight off failed and the screen is still on', async () => {
    const off = deferred();
    DaylightAPI.mockImplementation((path) => {
      if (path.endsWith('/screen/off')) return off.promise;
      if (path.endsWith('/screen/override')) return Promise.resolve({ override: null });
      return Promise.resolve({ ok: true });
    });
    render(wrap(new Map()));
    await act(async () => { await vi.advanceTimersByTimeAsync(4 * 60_000); });
    await act(async () => { window.dispatchEvent(new Event('pointerdown')); }); // queue on
    await act(async () => { off.reject(new Error('down')); await vi.advanceTimersByTimeAsync(0); });
    expect(wakeCalls()).toHaveLength(0); // already on: nothing to send
  });

  it('seeds the believed state from a device read on mount', async () => {
    DaylightAPI.mockImplementation((path) => (
      path === 'api/v1/device/dev1'
        ? Promise.resolve({ ok: true, content: { screenOn: false } })
        : Promise.resolve({ ok: true })
    ));
    const { rerender } = render(wrap(new Map()));
    await flush();
    DaylightAPI.mockClear();
    rerender(wrap(new Map([[60, {}]])));
    await flush(); // the wake follows its device read
    expect(wakeCalls()).toHaveLength(1);
  });

  it('five failed wakes in 1.4 s send two requests, not five', async () => {
    DaylightAPI.mockImplementation((path) => (
      path.endsWith('/screen/on') ? Promise.reject(new Error('down')) : Promise.resolve({ ok: true, override: null })
    ));
    const { getByText } = render(wrap(new Map()));
    act(() => { getByText('off').click(); }); // believed off
    DaylightAPI.mockClear();
    for (let i = 0; i < 5; i += 1) {
      await act(async () => { window.dispatchEvent(new Event('pointerdown')); await vi.advanceTimersByTimeAsync(0); });
      if (i < 4) await act(async () => { await vi.advanceTimersByTimeAsync(350); });
    }
    expect(wakeCalls()).toHaveLength(2);
  });

  it('a stale mount read cannot undo Turn off screen: the next touch still wakes', async () => {
    const read = deferred();
    let reads = 0;
    DaylightAPI.mockImplementation((path) => {
      if (path !== 'api/v1/device/dev1') return Promise.resolve({ ok: true, override: null });
      reads += 1;
      // The mount read is the stale one; the wake's own read sees the panel off.
      return reads === 1 ? read.promise : Promise.resolve({ ok: true, content: { screenOn: false } });
    });
    const { getByText } = render(wrap(new Map()));
    act(() => { getByText('off').click(); }); // believed off, after the read started
    await act(async () => { read.resolve({ ok: true, content: { screenOn: true } }); await vi.advanceTimersByTimeAsync(0); });
    DaylightAPI.mockClear();
    await act(async () => { window.dispatchEvent(new Event('pointerdown')); await vi.advanceTimersByTimeAsync(0); });
    expect(wakeCalls()).toHaveLength(1);
  });

  it('a wake in flight when Turn off screen is pressed does not overwrite the believed off', async () => {
    const on = deferred();
    DaylightAPI.mockImplementation((path) => {
      if (path.endsWith('/screen/on')) return on.promise;
      if (path === 'api/v1/device/dev1') return Promise.resolve({ ok: true, content: { screenOn: false } });
      return Promise.resolve({ ok: true, override: null });
    });
    const { getByText } = render(wrap(new Map()));
    await flush(); // seeded off
    await act(async () => { window.dispatchEvent(new Event('pointerdown')); await vi.advanceTimersByTimeAsync(0); }); // on in flight
    act(() => { getByText('off').click(); });
    await act(async () => { on.resolve({ ok: true }); await vi.advanceTimersByTimeAsync(0); });
    DaylightAPI.mockClear();
    await act(async () => { window.dispatchEvent(new Event('pointerdown')); await vi.advanceTimersByTimeAsync(0); });
    expect(wakeCalls()).toHaveLength(1);
  });
});

// Screen-state reconcile (2026-12-02): the believed state drifts from the
// device's real one, so each wake attempt re-reads the device first, and a
// page coming back to visible reads it once. No polling.
describe('usePianoScreensaver screen-state reconcile', () => {
  beforeEach(() => { vi.useFakeTimers(); DaylightAPI.mockReset(); });
  afterEach(() => { vi.useRealTimers(); setVisibility('visible'); });

  let visibility = 'visible';
  function setVisibility(v) {
    visibility = v;
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
  }
  const fireVisibility = (v) => act(async () => {
    setVisibility(v);
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(0);
  });
  const wrap = (notes) => (
    <PianoScreenControlProvider><Harness notes={notes} /></PianoScreenControlProvider>
  );
  const deferred = () => {
    let resolve;
    const promise = new Promise((res) => { resolve = res; });
    return { promise, resolve };
  };
  const flush = () => act(async () => { await vi.advanceTimersByTimeAsync(0); });
  const reads = () => DaylightAPI.mock.calls.map(([p]) => p).filter((p) => p === 'api/v1/device/dev1');
  // First device read answers `mount`, every later one answers `later` (a
  // value, or a function returning the promise).
  const device = (mount, later) => {
    let n = 0;
    DaylightAPI.mockImplementation((path) => {
      if (path === 'api/v1/device/dev1') {
        n += 1;
        const v = n === 1 ? mount : later;
        return typeof v === 'function' ? v() : Promise.resolve({ ok: true, content: { screenOn: v } });
      }
      if (path.endsWith('/screen/override')) return Promise.resolve({ override: null });
      return Promise.resolve({ ok: true });
    });
  };

  it('a wake attempt reads the device first; already on skips the wake and corrects state to on', async () => {
    device(false, true);
    const { rerender } = render(wrap(new Map()));
    await flush(); // seeded off
    DaylightAPI.mockClear();
    rerender(wrap(new Map([[60, {}]])));
    await flush();
    expect(reads()).toHaveLength(1);
    expect(wakeCalls()).toHaveLength(0);
    // Corrected to on: the idle clock now sleeps it.
    await act(async () => { await vi.advanceTimersByTimeAsync(4 * 60_000); });
    expect(offCalls().length).toBeGreaterThan(0);
  });

  it('a wake attempt that reads off sends the wake after the read', async () => {
    device(false, false);
    const { rerender } = render(wrap(new Map()));
    await flush();
    DaylightAPI.mockClear();
    rerender(wrap(new Map([[60, {}]])));
    await flush();
    const paths = DaylightAPI.mock.calls.map(([p]) => p);
    expect(wakeCalls()).toHaveLength(1);
    expect(paths.indexOf('api/v1/device/dev1')).toBeLessThan(paths.findIndex((p) => p.endsWith('/screen/on')));
  });

  it('a failed read never blocks the wake', async () => {
    device(false, () => Promise.reject(new Error('fkb down')));
    const { rerender } = render(wrap(new Map()));
    await flush();
    DaylightAPI.mockClear();
    rerender(wrap(new Map([[60, {}]])));
    await flush();
    expect(wakeCalls()).toHaveLength(1);
  });

  it('a hung read counts as failed after 1500 ms and the wake goes out', async () => {
    device(false, () => new Promise(() => {}));
    const { rerender } = render(wrap(new Map()));
    await flush();
    DaylightAPI.mockClear();
    rerender(wrap(new Map([[60, {}]])));
    await act(async () => { await vi.advanceTimersByTimeAsync(1_499); });
    expect(wakeCalls()).toHaveLength(0);
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(wakeCalls()).toHaveLength(1);
  });

  it('a timed-out read aborts its GET; a read answered in time is not aborted', async () => {
    device(true, () => new Promise(() => {}));
    const { rerender } = render(wrap(new Map()));
    await flush(); // the mount read answers in time
    const mountSignal = DaylightAPI.mock.calls.find(([p]) => p === 'api/v1/device/dev1')?.[3]?.signal;
    expect(mountSignal).toBeInstanceOf(AbortSignal);
    expect(mountSignal.aborted).toBe(false);
    await act(async () => { await vi.advanceTimersByTimeAsync(4 * 60_000); }); // idle sleep: believed off
    DaylightAPI.mockClear();
    rerender(wrap(new Map([[60, {}]]))); // wake: this read hangs
    await flush();
    const hungSignal = DaylightAPI.mock.calls.find(([p]) => p === 'api/v1/device/dev1')?.[3]?.signal;
    expect(hungSignal).toBeInstanceOf(AbortSignal);
    expect(hungSignal.aborted).toBe(false);
    await act(async () => { await vi.advanceTimersByTimeAsync(1_500); });
    expect(hungSignal.aborted).toBe(true);
    expect(wakeCalls()).toHaveLength(1);
  });

  it('visibilitychange to visible reads once and corrects state without sending on/off', async () => {
    device(false, true);
    render(wrap(new Map()));
    await flush(); // seeded off
    DaylightAPI.mockClear();
    await fireVisibility('hidden');
    expect(reads()).toHaveLength(0);
    await fireVisibility('visible');
    expect(reads()).toHaveLength(1);
    expect(wakeCalls()).toHaveLength(0);
    expect(offCalls()).toHaveLength(0);
    // Corrected to on: the idle clock now sleeps it.
    await act(async () => { await vi.advanceTimersByTimeAsync(4 * 60_000); });
    expect(offCalls().length).toBeGreaterThan(0);
  });

  it('a visible read never overrides a manual off hold', async () => {
    device(true, true);
    const { getByText } = render(wrap(new Map()));
    await flush();
    act(() => { getByText('off').click(); }); // manual off: believed off, MIDI-wake muted
    DaylightAPI.mockClear();
    await fireVisibility('visible');
    expect(reads()).toHaveLength(1);
    // Believed state stays off (the hold's), so the idle clock sends nothing.
    await act(async () => { await vi.advanceTimersByTimeAsync(4 * 60_000); });
    expect(offCalls()).toHaveLength(0);
    expect(wakeCalls()).toHaveLength(0);
  });

  it('an unmount during the wake read sends no wake', async () => {
    const wakeRead = deferred();
    device(false, () => wakeRead.promise);
    const { rerender, unmount } = render(wrap(new Map()));
    await flush();
    rerender(wrap(new Map([[60, {}]]))); // wake: read in flight
    await flush();
    unmount();
    DaylightAPI.mockClear();
    await act(async () => { wakeRead.resolve({ ok: true, content: { screenOn: false } }); await vi.advanceTimersByTimeAsync(2_000); });
    expect(wakeCalls()).toHaveLength(0);
  });

  it('a server off hold that appears during the wake read cancels the wake', async () => {
    const wakeRead = deferred();
    let n = 0;
    let override = null;
    DaylightAPI.mockImplementation((path) => {
      if (path === 'api/v1/device/dev1') {
        n += 1;
        return n === 1 ? Promise.resolve({ ok: true, content: { screenOn: false } }) : wakeRead.promise;
      }
      if (path.endsWith('/screen/override')) return Promise.resolve({ override });
      return Promise.resolve({ ok: true });
    });
    const { rerender } = render(wrap(new Map()));
    await flush(); // seeded off
    await act(async () => { await vi.advanceTimersByTimeAsync(14_000); }); // just before the first poll
    rerender(wrap(new Map([[60, {}]]))); // wake: read in flight
    await flush();
    override = { state: 'off' };
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); }); // poll sees the off hold
    DaylightAPI.mockClear();
    await act(async () => { wakeRead.resolve({ ok: true, content: { screenOn: false } }); await vi.advanceTimersByTimeAsync(0); });
    expect(wakeCalls()).toHaveLength(0);
  });

  it('removes the visibilitychange listener on unmount', async () => {
    device(true, true);
    const { unmount } = render(wrap(new Map()));
    await flush();
    unmount();
    DaylightAPI.mockClear();
    await fireVisibility('visible');
    expect(reads()).toHaveLength(0);
  });
});
