import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook } from '@testing-library/react';
import { useDirectPlayWatch } from './useDirectPlayWatch.js';

const warns = [];
vi.mock('../../../lib/logging/Logger.js', () => { const l = { warn: (...a) => warns.push(a), info() {}, debug() {}, error() {}, child: () => l }; return { default: () => l }; });

const mkEl = (over = {}) => Object.assign(new EventTarget(), {
  readyState: 0, paused: true, seeking: false, currentTime: 0, error: null,
}, over);

describe('useDirectPlayWatch', () => {
  let el; let onFail; let clip; let current;
  const mount = (props = {}) => renderHook((p) => useDirectPlayWatch({
    active: true, ratingKey: '101', onFail,
    getStreamEl: () => current, isClipActive: () => clip, ...p,
  }), { initialProps: props });

  beforeEach(() => {
    vi.useFakeTimers();
    el = mkEl(); current = el; onFail = vi.fn(); clip = false;
  });
  afterEach(() => { vi.useRealTimers(); });

  it('an error event with MediaError 3 fails at once as decode-error; 4 as unsupported', () => {
    mount();
    vi.advanceTimersByTime(1000);
    el.error = { code: 3 }; el.dispatchEvent(new Event('error'));
    expect(onFail).toHaveBeenCalledWith(expect.objectContaining({ cause: 'decode-error', code: 3 }));
    const el2 = mkEl(); current = el2; onFail = vi.fn();
    mount();
    vi.advanceTimersByTime(1000);
    el2.error = { code: 4 }; el2.dispatchEvent(new Event('error'));
    expect(onFail).toHaveBeenCalledWith(expect.objectContaining({ cause: 'unsupported', code: 4 }));
  });

  it('an element already loaded when attached does not fall back while paused', () => {
    el.readyState = 2;
    mount();
    vi.advanceTimersByTime(20000);
    expect(onFail).not.toHaveBeenCalled();
  });

  it('an element already in error when attached fails at once', () => {
    el.error = { code: 4 };
    mount();
    expect(onFail).toHaveBeenCalledWith(expect.objectContaining({ cause: 'unsupported', code: 4 }));
  });

  it('logs the digits-only ratingKey', () => {
    warns.length = 0;
    el.error = { code: 3 };
    mount({ ratingKey: 'plex:101' });
    expect(warns.at(-1)[1]).toMatchObject({ ratingKey: '101' });
  });

  it('a network error (code 2) does not fail by itself', () => {
    mount();
    vi.advanceTimersByTime(1000);
    el.error = { code: 2 }; el.dispatchEvent(new Event('error'));
    expect(onFail).not.toHaveBeenCalled();
  });

  it('8 s of playing with readyState < 3 is a stall; 7 s is not', () => {
    mount();
    el.paused = false; el.readyState = 2;
    el.dispatchEvent(new Event('loadeddata'));
    vi.advanceTimersByTime(7000);
    expect(onFail).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1000);
    expect(onFail).toHaveBeenCalledWith(expect.objectContaining({ cause: 'stall', waitedMs: 8000 }));
  });

  it('progress resets the count', () => {
    mount();
    el.paused = false; el.readyState = 2;
    el.dispatchEvent(new Event('loadeddata'));
    vi.advanceTimersByTime(5000);
    el.readyState = 4; vi.advanceTimersByTime(1000);
    el.readyState = 2; vi.advanceTimersByTime(5000);
    expect(onFail).not.toHaveBeenCalled();
  });

  it('a loaded, paused, not-seeking stream never counts (viewer pause)', () => {
    mount();
    el.dispatchEvent(new Event('loadeddata'));
    el.paused = true; el.readyState = 1;
    vi.advanceTimersByTime(20000);
    expect(onFail).not.toHaveBeenCalled();
  });

  it('does not count while a review clip is active', () => {
    mount();
    clip = true; el.paused = false; el.readyState = 2;
    vi.advanceTimersByTime(20000);
    expect(onFail).not.toHaveBeenCalled();
  });

  it('a stream that never loads counts from mount (startup stall)', () => {
    mount();
    el.paused = true; el.readyState = 0;
    vi.advanceTimersByTime(8000);
    expect(onFail).toHaveBeenCalledWith(expect.objectContaining({ cause: 'stall' }));
  });

  it('a slow start with no loadeddata yet, under the threshold, is not a stall once the first frame loads', () => {
    mount();
    el.paused = true; el.readyState = 0; // a remux still starting
    vi.advanceTimersByTime(6000);
    expect(onFail).not.toHaveBeenCalled();
    el.readyState = 4; el.paused = false;
    el.dispatchEvent(new Event('loadeddata'));
    vi.advanceTimersByTime(20000);
    expect(onFail).not.toHaveBeenCalled();
  });

  it('fails once only, and not at all while inactive', () => {
    mount();
    vi.advanceTimersByTime(1000);
    el.error = { code: 3 };
    el.dispatchEvent(new Event('error')); el.dispatchEvent(new Event('error'));
    vi.advanceTimersByTime(20000);
    expect(onFail).toHaveBeenCalledTimes(1);

    const el2 = mkEl(); current = el2; const off = vi.fn();
    mount({ active: false, onFail: off });
    vi.advanceTimersByTime(1000);
    el2.error = { code: 3 }; el2.dispatchEvent(new Event('error'));
    vi.advanceTimersByTime(20000);
    expect(off).not.toHaveBeenCalled();
  });

  it('picks up a new element after a Player remount', () => {
    mount();
    vi.advanceTimersByTime(1000);
    const el2 = mkEl(); current = el2;
    vi.advanceTimersByTime(1000);
    el2.error = { code: 3 }; el2.dispatchEvent(new Event('error'));
    expect(onFail).toHaveBeenCalledWith(expect.objectContaining({ cause: 'decode-error' }));
  });
});
