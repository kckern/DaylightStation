import React from 'react';
import { renderHook } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { useAudioLeveling } from './useAudioLeveling.js';
import { PlaybackSurfaceProvider, usePlaybackSurface, levelingFromScreenConfig } from '../PlaybackSurfaceContext.js';

const element = (src = '/api/v1/proxy/plex/stream/1') => {
  const el = document.createElement('video');
  Object.defineProperty(el, 'currentSrc', { configurable: true, get: () => src });
  return el;
};

describe('useAudioLeveling', () => {
  it('routes the mounted element with its item when leveling is on', () => {
    const leveler = { attach: vi.fn(async () => ({ ok: true })), release: vi.fn() };
    const el = element();
    renderHook(() => useAudioLeveling({
      enabled: true, getMediaEl: () => el, signal: 1, item: { contentId: 'plex:1', metadata: { loudness: -24 } }, leveler,
    }));
    expect(leveler.attach).toHaveBeenCalledWith(el, expect.objectContaining({ contentId: 'plex:1', loudness: -24 }));
  });

  it('never touches the element when leveling is off (every screen but office and living room)', () => {
    const leveler = { attach: vi.fn(), release: vi.fn() };
    renderHook(() => useAudioLeveling({ enabled: false, getMediaEl: () => element(), signal: 1, item: { contentId: 'plex:1' }, leveler }));
    expect(leveler.attach).not.toHaveBeenCalled();
  });

  it('an element without its source yet is routed once it loads one', () => {
    const leveler = { attach: vi.fn(async () => ({ ok: true })), release: vi.fn() };
    let src = '';
    const el = document.createElement('video');
    Object.defineProperty(el, 'currentSrc', { configurable: true, get: () => src });
    renderHook(() => useAudioLeveling({ enabled: true, getMediaEl: () => el, signal: 1, item: { contentId: 'share:s1' }, leveler }));
    expect(leveler.attach).not.toHaveBeenCalled();
    src = '/api/v1/share/jobs/s1/media';
    el.dispatchEvent(new Event('loadedmetadata'));
    expect(leveler.attach).toHaveBeenCalledWith(el, expect.objectContaining({ contentId: 'share:s1', loudness: null }));
  });

  it('a remount (a new element) or a new item routes again; the same element and item do not', () => {
    const leveler = { attach: vi.fn(async () => ({ ok: true })), release: vi.fn() };
    let el = element();
    let item = { contentId: 'plex:1' };
    let signal = 1;
    const { rerender } = renderHook(() => useAudioLeveling({ enabled: true, getMediaEl: () => el, signal, item, leveler }));
    rerender();
    expect(leveler.attach).toHaveBeenCalledTimes(1);
    const first = el;
    el = element(); signal = 2;
    rerender();
    expect(leveler.attach).toHaveBeenCalledTimes(2);
    expect(leveler.release).toHaveBeenCalledWith(first);       // the old element leaves the chain
    item = { contentId: 'plex:2' };
    rerender();
    expect(leveler.attach).toHaveBeenCalledTimes(3);
  });

  it('releases its element when the Player goes (a brief Player ends: the programme is untouched)', () => {
    const leveler = { attach: vi.fn(async () => ({ ok: true })), release: vi.fn() };
    const el = element();
    const { unmount } = renderHook(() => useAudioLeveling({ enabled: true, getMediaEl: () => el, signal: 1, item: { contentId: 'plex:2' }, leveler }));
    unmount();
    expect(leveler.release).toHaveBeenCalledTimes(1);
    expect(leveler.release).toHaveBeenCalledWith(el);
  });

  it('hands the leveler the Player\'s reload for a context that closed', () => {
    const leveler = { attach: vi.fn(async () => ({ ok: true })), release: vi.fn() };
    const onLost = vi.fn();
    const el = element();
    renderHook(() => useAudioLeveling({ enabled: true, getMediaEl: () => el, signal: 1, item: { contentId: 'plex:1' }, leveler, onLost }));
    leveler.attach.mock.calls[0][1].onLost('context-closed');
    expect(onLost).toHaveBeenCalledWith('context-closed');
  });
});

describe('the screen says whether it levels (screen config `audio.leveling`)', () => {
  it('a screen surface carries leveling; the default is off', () => {
    const on = renderHook(() => usePlaybackSurface(), {
      wrapper: ({ children }) => <PlaybackSurfaceProvider input="remote" leveling>{children}</PlaybackSurfaceProvider>,
    });
    expect(on.result.current.leveling).toBe(true);
    const off = renderHook(() => usePlaybackSurface(), {
      wrapper: ({ children }) => <PlaybackSurfaceProvider input="remote">{children}</PlaybackSurfaceProvider>,
    });
    expect(off.result.current.leveling).toBe(false);
    expect(renderHook(() => usePlaybackSurface()).result.current.leveling).toBe(false);
  });
});

describe('levelingFromScreenConfig', () => {
  it('is on only for `audio.leveling: true` (office, living room); every other screen is off', () => {
    expect(levelingFromScreenConfig({ audio: { leveling: true } })).toBe(true);
    expect(levelingFromScreenConfig({ audio: { leveling: 'yes' } })).toBe(false);
    expect(levelingFromScreenConfig({ audio: {} })).toBe(false);
    expect(levelingFromScreenConfig({})).toBe(false);
    expect(levelingFromScreenConfig(null)).toBe(false);
  });
});
