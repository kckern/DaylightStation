// @vitest-environment daylight-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { SessionLifecycle } from './SessionLifecycle.js';

// Edges faked: the clock (fake timers + system time) and fetch. The module and
// the real DaylightAPI client run unmodified.
const T0 = new Date(2026, 2, 7, 6, 5, 9); // local time: ids are built from local fields

describe('SessionLifecycle', () => {
  let fetchMock;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true }), {
      status: 200, headers: { 'Content-Type': 'application/json' },
    }));
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  describe('start', () => {
    it('opens a session whose id is the local start time, prefixed fs_', () => {
      const lc = new SessionLifecycle();
      const result = lc.start();
      expect(result).toEqual({ sessionId: 'fs_20260307060509', startTime: T0.getTime(), isNew: true });
      expect(lc.sessionTimestamp).toBe('20260307060509');
      expect(lc.isActive()).toBe(true);
      expect(lc.getState()).toMatchObject({
        sessionId: 'fs_20260307060509', startTime: T0.getTime(), endTime: null,
        lastActivityTime: T0.getTime(), isActive: true,
      });
    });

    it('is idempotent: a second start keeps the running session and its start time', () => {
      const lc = new SessionLifecycle();
      lc.start();
      vi.advanceTimersByTime(42_000);
      const again = lc.start();
      expect(again).toEqual({ sessionId: 'fs_20260307060509', startTime: T0.getTime(), isNew: false });
      expect(lc.getDurationMs()).toBe(42_000);
    });

    it('is inactive before it starts', () => {
      const lc = new SessionLifecycle();
      expect(lc.isActive()).toBe(false);
      expect(lc.getState().isActive).toBe(false);
      expect(lc.getDurationMs()).toBe(0);
      expect(lc.end()).toBeNull();
    });
  });

  describe('end', () => {
    it('stamps the end time, freezes the duration and notifies every end listener', () => {
      const lc = new SessionLifecycle();
      const a = vi.fn();
      const b = vi.fn();
      lc.onSessionEnd(a);
      lc.onSessionEnd(b);
      lc.start();
      vi.advanceTimersByTime(90_500);

      const result = lc.end({ reason: 'empty_roster' });
      const endTime = T0.getTime() + 90_500;
      expect(result).toEqual({ sessionId: 'fs_20260307060509', endTime });
      expect(a).toHaveBeenCalledWith({ sessionId: 'fs_20260307060509', endTime });
      expect(b).toHaveBeenCalledWith({ sessionId: 'fs_20260307060509', endTime });
      expect(lc.isActive()).toBe(false);

      vi.advanceTimersByTime(60_000);
      expect(lc.getDurationMs()).toBe(90_500);
      expect(lc.getDurationFormatted()).toBe('1:30');
    });

    it('records why the session ended, defaulting to manual', () => {
      const ended = new SessionLifecycle();
      ended.start();
      ended.end({ reason: 'inactivity' });
      expect(ended.eventLog.at(-1)).toMatchObject({ type: 'end', reason: 'inactivity' });

      const manual = new SessionLifecycle();
      manual.start();
      manual.end();
      expect(manual.eventLog.at(-1)).toMatchObject({ type: 'end', reason: 'manual' });
    });

    it('one throwing listener does not stop the others or the end itself', () => {
      const lc = new SessionLifecycle();
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const after = vi.fn();
      lc.onSessionEnd(() => { throw new Error('listener broke'); });
      lc.onSessionEnd(after);
      lc.start();
      expect(lc.end()).not.toBeNull();
      expect(after).toHaveBeenCalledTimes(1);
      expect(lc.isActive()).toBe(false);
      errorSpy.mockRestore();
    });

    it('an unsubscribed listener is not called', () => {
      const lc = new SessionLifecycle();
      const cb = vi.fn();
      const off = lc.onSessionEnd(cb);
      off();
      lc.start();
      lc.end();
      expect(cb).not.toHaveBeenCalled();
    });
  });

  describe('timers', () => {
    it('ticks on the tick interval while active and stops at end', () => {
      const lc = new SessionLifecycle({ tickIntervalMs: 5000, autosaveIntervalMs: 15000 });
      const onTick = vi.fn();
      lc.setCallbacks({ onTick });
      lc.start();

      vi.advanceTimersByTime(15_000);
      expect(onTick).toHaveBeenCalledTimes(3);
      expect(onTick).toHaveBeenLastCalledWith(T0.getTime() + 15_000);

      lc.end();
      vi.advanceTimersByTime(60_000);
      expect(onTick).toHaveBeenCalledTimes(3);
    });

    it('autosaves once per autosave interval and never after the end', () => {
      const lc = new SessionLifecycle({ tickIntervalMs: 5000, autosaveIntervalMs: 15000 });
      const onAutosave = vi.fn();
      lc.setCallbacks({ onAutosave });
      lc.start();

      vi.advanceTimersByTime(14_999);
      expect(onAutosave).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(onAutosave).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(30_000);
      expect(onAutosave).toHaveBeenCalledTimes(3);

      lc.end();
      vi.advanceTimersByTime(60_000);
      expect(onAutosave).toHaveBeenCalledTimes(3);
    });

    it('reset stops the timers and clears the session so a new one can start', () => {
      const lc = new SessionLifecycle({ tickIntervalMs: 5000 });
      const onTick = vi.fn();
      lc.setCallbacks({ onTick });
      lc.start();
      lc.reset();
      vi.advanceTimersByTime(20_000);
      expect(onTick).not.toHaveBeenCalled();
      expect(lc.getState()).toMatchObject({ sessionId: null, startTime: null, endTime: null, isActive: false });
      expect(lc.eventLog).toEqual([]);

      vi.setSystemTime(new Date(2026, 2, 7, 7, 0, 0));
      expect(lc.start()).toMatchObject({ sessionId: 'fs_20260307070000', isNew: true });
    });
  });

  describe('empty roster (ghost session) timeout', () => {
    it('asks to end only after the roster has been empty for the whole timeout', () => {
      const lc = new SessionLifecycle({ emptySessionTimeoutMs: 60_000 });
      lc.start();
      expect(lc.checkEmptyRosterTimeout(true)).toBe(false); // clock starts
      vi.advanceTimersByTime(59_999);
      expect(lc.checkEmptyRosterTimeout(true)).toBe(false);
      vi.advanceTimersByTime(1);
      expect(lc.checkEmptyRosterTimeout(true)).toBe(true);
    });

    it('a rider coming back resets the clock', () => {
      const lc = new SessionLifecycle({ emptySessionTimeoutMs: 60_000 });
      lc.start();
      lc.checkEmptyRosterTimeout(true);
      vi.advanceTimersByTime(50_000);
      expect(lc.checkEmptyRosterTimeout(false)).toBe(false);
      vi.advanceTimersByTime(1000);
      lc.checkEmptyRosterTimeout(true); // empty again: a fresh clock
      vi.advanceTimersByTime(59_000);
      expect(lc.checkEmptyRosterTimeout(true)).toBe(false);
      vi.advanceTimersByTime(1000);
      expect(lc.checkEmptyRosterTimeout(true)).toBe(true);
    });

    it('a new session does not inherit the previous session\'s empty-roster clock', () => {
      const lc = new SessionLifecycle({ emptySessionTimeoutMs: 60_000 });
      lc.start();
      lc.checkEmptyRosterTimeout(true);
      vi.advanceTimersByTime(59_000);
      lc.end();
      lc.reset();
      lc.start();
      vi.advanceTimersByTime(2000);
      expect(lc.checkEmptyRosterTimeout(true)).toBe(false);
    });
  });

  describe('activity', () => {
    it('recordActivity moves lastActivityTime to now', () => {
      const lc = new SessionLifecycle();
      lc.start();
      vi.advanceTimersByTime(7000);
      lc.recordActivity();
      expect(lc.getState().lastActivityTime).toBe(T0.getTime() + 7000);
    });
  });

  describe('persist', () => {
    it('refuses to persist without a session and sends nothing', async () => {
      const lc = new SessionLifecycle();
      await expect(lc.persist({ any: 1 })).rejects.toThrow(/no active session/);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('POSTs the session to the fitness save endpoint the backend serves', async () => {
      const lc = new SessionLifecycle();
      lc.start();
      const payload = { sessionId: lc.sessionId, startTime: lc.startTime };
      await expect(lc.persist(payload)).resolves.toEqual({ ok: true });

      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, options] = fetchMock.mock.calls[0];
      expect(new URL(url).pathname).toBe('/api/v1/fitness/save_session');
      expect(options.method).toBe('POST');
      expect(JSON.parse(options.body)).toEqual({ sessionData: payload });
      expect(lc.eventLog.at(-1)).toMatchObject({ type: 'persist', success: true });
    });

    it('a failed save rejects and is recorded as failed', async () => {
      fetchMock.mockImplementation(async () => new Response('boom', { status: 500, statusText: 'Server Error' }));
      const lc = new SessionLifecycle();
      lc.start();
      await expect(lc.persist({ sessionId: lc.sessionId })).rejects.toThrow();
      expect(lc.eventLog.at(-1)).toMatchObject({ type: 'persist', success: false });
    });
  });
});
