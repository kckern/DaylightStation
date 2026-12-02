import { describe, it, expect, vi, afterEach } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { previewStore } from '../../../../../__app_modules/media/media/browser/content-filter/adminWorkspace.mjs';
import { useReviewClips } from './useReviewClips.js';

afterEach(() => { previewStore.setClips(null, []); vi.useRealTimers(); });

describe('useReviewClips', () => {
  it('asks for the film\'s clips, hands the ones that exist to the player, looks again while more are coming, clears on leave', async () => {
    let calls = 0;
    const api = vi.fn(async (path, _data, method) => {
      if (method === 'POST') return { queued: true, windows: [{ start: 85, end: 116 }] };
      calls += 1;
      return calls === 1
        ? { clips: [], pending: true }
        : { clips: [{ name: 'a', start: 85, end: 116, url: '/api/v1/content-filter/42/clips/a.mp4' }], pending: false };
    });
    const { unmount } = renderHook(() => useReviewClips('42', { api, pendingMs: 10, idleMs: 100000 }));
    await waitFor(() => expect(previewStore.clipsFor('plex:42')).toEqual([{ start: 85, end: 116, url: '/api/v1/content-filter/42/clips/a.mp4' }]));
    expect(api.mock.calls[0]).toEqual(['/api/v1/content-filter/42/clips/want', {}, 'POST']);
    expect(api.mock.calls[1][0]).toBe('/api/v1/content-filter/42/clips');
    unmount();
    expect(previewStore.clipsFor('42')).toEqual([]);
  });

  it('a failed request leaves the film streaming as before', async () => {
    const api = vi.fn(async () => { throw new Error('down'); });
    renderHook(() => useReviewClips('42', { api, pendingMs: 10, idleMs: 100000 }));
    await waitFor(() => expect(api).toHaveBeenCalledTimes(2));
    expect(previewStore.clipsFor('42')).toEqual([]);
  });
});

describe('useReviewClips and the peaks', () => {
  it('hands the clips to the peaks store on every load, and clears it on leave', async () => {
    const { reviewPeaks } = await import('./reviewPeaks.js');
    const clip = { name: 'a', start: 85, end: 116, url: '/c/a.mp4', peaksUrl: '/p/a' };
    const api = vi.fn(async (path, _d, method) => (method === 'POST' ? { queued: false } : { clips: [clip], pending: false }));
    const { unmount } = renderHook(() => useReviewClips('42', { api, pendingMs: 10, idleMs: 100000 }));
    await waitFor(() => expect(reviewPeaks.clips()).toEqual([clip]));
    unmount();
    expect(reviewPeaks.clips()).toEqual([]);
  });
});

describe('useReviewClips poll rate', () => {
  const clip = { name: 'a', start: 85, end: 116, url: '/c/a.mp4' };
  const run = async (flags) => {
    const api = vi.fn(async (path, _d, method) => (method === 'POST' ? { queued: false } : { clips: [clip], pending: false, peaksPending: false, ...flags }));
    const { unmount } = renderHook(() => useReviewClips('42', { api, pendingMs: 10, idleMs: 100000 }));
    await new Promise((r) => setTimeout(r, 150));
    unmount();
    return api.mock.calls.filter((c) => c[2] !== 'POST').length;
  };
  it('looks again quickly while peaks are still being cut', async () => { expect(await run({ peaksPending: true })).toBeGreaterThan(3); });
  it('stays on the idle poll when nothing is pending', async () => { expect(await run({})).toBe(1); });
});
