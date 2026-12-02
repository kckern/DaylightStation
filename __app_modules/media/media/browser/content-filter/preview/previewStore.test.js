// @vitest-environment daylight-dom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { previewStore, useFilterPreview } from './previewStore.js';

beforeEach(() => previewStore.reset());

describe('previewStore', () => {
  it('starts with an empty, closed snapshot and working no-op actions (no subscribers, no surround)', async () => {
    const s = previewStore.getSnapshot();
    expect(s).toMatchObject({ ratingKey: null, title: null, cues: [], scenes: [], lastFired: null, filterActive: false, open: false });
    expect(() => previewStore.seekTo(10)).not.toThrow();
    expect(() => previewStore.jumpToCue({ in: 10 })).not.toThrow();
    expect(() => previewStore.replayLast()).not.toThrow();
    expect(() => previewStore.peek('x')).not.toThrow();
    expect(() => previewStore.close()).not.toThrow();
    await expect(previewStore.refresh()).resolves.toBe(false);
  });

  it('a stale binder cannot reset a newer binder’s store', () => {
    const unbindA = previewStore.bind({ seek: vi.fn() });
    previewStore.publish({ title: 'A', ratingKey: '1' });
    const seekB = vi.fn();
    const unbindB = previewStore.bind({ seek: seekB });
    previewStore.publish({ title: 'B', ratingKey: '2' });
    unbindA();
    unbindA.reset();
    expect(previewStore.getSnapshot().title).toBe('B');
    previewStore.seekTo(5);
    expect(seekB).toHaveBeenCalledWith(5);
    unbindB();
    unbindB.reset();
    expect(previewStore.getSnapshot().title).toBeNull();
  });

  it('publish notifies subscribers once per call', () => {
    const fn = vi.fn();
    const unsub = previewStore.subscribe(fn);
    previewStore.publish({ title: 'A' });
    expect(fn).toHaveBeenCalledTimes(1);
    previewStore.publish({ filterActive: true, ratingKey: '1' });
    expect(fn).toHaveBeenCalledTimes(2);
    unsub();
    previewStore.publish({ title: 'B' });
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it('getSnapshot is referentially stable between publishes and new after one', () => {
    const a = previewStore.getSnapshot();
    expect(previewStore.getSnapshot()).toBe(a);
    previewStore.publish({ title: 'A' });
    const b = previewStore.getSnapshot();
    expect(b).not.toBe(a);
    expect(b.title).toBe('A');
    expect(previewStore.getSnapshot()).toBe(b);
  });

  it('jumpToCue({ in: 100 }) seeks to 96 and plays, through the bound transport', () => {
    const seek = vi.fn();
    const play = vi.fn();
    previewStore.bind({ seek, play });
    previewStore.jumpToCue({ in: 100 });
    expect(seek).toHaveBeenCalledWith(96);
    expect(play).toHaveBeenCalledTimes(1);
    previewStore.jumpToCue({ in: 2 });
    expect(seek).toHaveBeenLastCalledWith(0); // never before the start
  });

  it('jumpToCue(cue, { play: false }) seeks and holds the film paused, bound now or later', () => {
    const seek = vi.fn(); const play = vi.fn(); const hold = vi.fn();
    previewStore.jumpToCue({ in: 50 }, { play: false }); // parked: no player yet
    previewStore.bind({ seek, play, hold });
    expect(seek).toHaveBeenCalledWith(46);
    expect(hold).toHaveBeenCalledWith(46);
    expect(play).not.toHaveBeenCalled();
    previewStore.jumpToCue({ in: 100 }, { play: false });
    expect(seek).toHaveBeenLastCalledWith(96);
    expect(hold).toHaveBeenCalledTimes(2);
    expect(play).not.toHaveBeenCalled();
  });

  it('replayLast jumps to 4 s before the last fired cue', () => {
    const seek = vi.fn();
    previewStore.bind({ seek, play: vi.fn() });
    previewStore.publish({ lastFired: { id: 'm', in: 50, out: 51 } });
    previewStore.replayLast();
    expect(seek).toHaveBeenCalledWith(46);
  });

  it('delegates peek, refresh and close to the bound handlers; unbind restores no-ops', async () => {
    const peek = vi.fn();
    const refresh = vi.fn(async () => true);
    const close = vi.fn();
    const unbind = previewStore.bind({ peek, refresh, close });
    previewStore.peek('va1', { seek: false });
    await expect(previewStore.refresh()).resolves.toBe(true);
    previewStore.close();
    expect(peek).toHaveBeenCalledWith('va1', { seek: false });
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(1);
    unbind();
    previewStore.peek('va1');
    expect(peek).toHaveBeenCalledTimes(1);
  });

  it('rejects a refresh result from a replaced player binding', async () => {
    const held = Promise.withResolvers();
    previewStore.bind({ refresh: () => held.promise });
    const refreshing = previewStore.refresh();
    previewStore.bind({ refresh: async () => true });
    held.resolve(true);
    await expect(refreshing).resolves.toBe(false);
    await expect(previewStore.refresh()).resolves.toBe(true);
  });

  it('useFilterPreview re-renders with the published snapshot', () => {
    const { result } = renderHook(() => useFilterPreview());
    expect(result.current.title).toBeNull();
    act(() => previewStore.publish({ title: 'Film' }));
    expect(result.current.title).toBe('Film');
  });
});

describe('previewStore review-player additions', () => {
  it('currentTime() reads the bound position, null when unbound', () => {
    previewStore.reset();
    expect(previewStore.currentTime()).toBeNull();
    const unbind = previewStore.bind({ position: () => 12.5 });
    expect(previewStore.currentTime()).toBe(12.5);
    unbind();
  });
  it('a forced title survives a player reset until the host clears it', () => {
    previewStore.forceFilter('77');
    previewStore.reset();
    expect(previewStore.isForced('plex:77')).toBe(true);
    expect(previewStore.isForced('78')).toBe(false);
    previewStore.forceFilter(null);
    expect(previewStore.isForced('77')).toBe(false);
  });
  it('clearPending drops a parked jump so the next player does not seek', () => {
    previewStore.jumpToCue({ in: 50 });
    previewStore.clearPending();
    const seek = vi.fn();
    previewStore.bind({ seek, play: vi.fn() });
    expect(seek).not.toHaveBeenCalled();
  });
});

describe('playSpan: play a stretch once, then pause (the editing loop, 2026-11-30)', () => {
  it('seeks, plays, and pauses once the playhead passes the end; a newer span replaces it', () => {
    vi.useFakeTimers();
    let t = 0; const seek = vi.fn((s) => { t = s; }); const play = vi.fn(); const pause = vi.fn();
    const unbind = previewStore.bind({ position: () => t, seek, play, pause });
    previewStore.playSpan(99, 105);
    expect(seek).toHaveBeenLastCalledWith(99); expect(play).toHaveBeenCalledTimes(1);
    t = 104.9; vi.advanceTimersByTime(60); expect(pause).not.toHaveBeenCalled();
    t = 105.05; vi.advanceTimersByTime(60); expect(pause).toHaveBeenCalledTimes(1);
    // a seek away stands the watch down without pausing
    previewStore.playSpan(200, 210); t = 50; vi.advanceTimersByTime(60); t = 211; vi.advanceTimersByTime(60);
    expect(pause).toHaveBeenCalledTimes(1);
    unbind(); vi.useRealTimers();
  });
});


describe('streamElement (read-only stream element, direct and stream modes)', () => {
  it('is null unbound and the bound stream element otherwise', () => {
    previewStore.reset();
    expect(previewStore.streamElement()).toBeNull();
    const el = { tagName: 'VIDEO' };
    const unbind = previewStore.bind({ streamEl: () => el });
    expect(previewStore.streamElement()).toBe(el);
    unbind();
    expect(previewStore.streamElement()).toBeNull();
  });
  it('returns the MSE-fed element of stream mode as it does a progressive one, and null for undefined', () => {
    const progressive = { tagName: 'VIDEO', src: 'http://x/film.mkv' };
    const mse = { tagName: 'VIDEO', src: 'blob:http://x/abc' };
    let cur = progressive;
    const unbind = previewStore.bind({ streamEl: () => cur });
    expect(previewStore.streamElement()).toBe(progressive);
    cur = mse; expect(previewStore.streamElement()).toBe(mse);
    cur = undefined; expect(previewStore.streamElement()).toBeNull();
    unbind();
  });
});
