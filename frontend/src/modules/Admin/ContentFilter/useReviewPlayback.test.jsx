import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, waitFor, act } from '@testing-library/react';

const log = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), sampled: vi.fn(), child: () => log };
vi.mock('../../../lib/logging/Logger.js', () => ({ default: () => log, flushLogs: async () => true }));
vi.mock('../../../lib/api.mjs', () => ({ DaylightAPI: vi.fn() }));
const { previewStore } = await import('../../../../../__app_modules/media/media/browser/content-filter/adminWorkspace.mjs');
const { useReviewPlayback, __resetReviewPlaybackMemory } = await import('./useReviewPlayback.js');

const video = { streamType: 1, profile: 'high', level: 40 };
const audio = { streamType: 2, codec: 'aac', profile: 'lc', selected: true };
const filmInfo = (container = 'mp4', url = '/api/v1/proxy/plex/library/parts/9/1/file.mp4', mediaType = 'video') => ({
  mediaType, mediaUrl: url,
  metadata: { Media: [{ container, videoCodec: 'h264', audioCodec: 'aac', videoProfile: 'high',
    Part: [{ id: 1, Stream: [{ ...video }, { ...audio }] }] }] },
});
const all = (event) => [...log.info.mock.calls, ...log.warn.mock.calls].filter((c) => c[0] === event);
const logged = (event) => all(event)[0]?.[1];

describe('useReviewPlayback', () => {
  beforeEach(() => {
    vi.clearAllMocks(); __resetReviewPlaybackMemory();
    vi.spyOn(previewStore, 'currentTime').mockReturnValue(1234.6);
  });
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

  it('reads the info route once and decides direct', async () => {
    const api = vi.fn().mockResolvedValue(filmInfo());
    const { result } = renderHook(() => useReviewPlayback('655107', { api, probe: () => 'probably' }));
    expect(result.current.mode).toBe('pending');
    await waitFor(() => expect(result.current.mode).toBe('direct'));
    expect(api).toHaveBeenCalledTimes(1);
    expect(api).toHaveBeenCalledWith('/api/v1/info/plex/655107', {}, 'GET', expect.objectContaining({ signal: expect.any(Object) }));
    expect(logged('content-filter.review-playback.decided')).toMatchObject({ ratingKey: '655107', mode: 'direct', reason: 'browser-can-play' });
    expect(logged('content-filter.review-playback.decided')).toHaveProperty('decideMs');
  });

  it('an uncapped remux decides stream', async () => {
    const api = vi.fn().mockResolvedValue(filmInfo('mkv', '/api/v1/proxy/plex/stream/655107', 'dash_video'));
    const { result } = renderHook(() => useReviewPlayback('655107', { api, probe: () => 'probably' }));
    await waitFor(() => expect(result.current.mode).toBe('stream'));
    expect(logged('content-filter.review-playback.decided')).toMatchObject({ mode: 'stream', reason: 'server-no-direct' });
  });

  it('an info read slower than 3 s transcodes with metadata-timeout', async () => {
    vi.useFakeTimers();
    const api = vi.fn(() => new Promise(() => {}));
    const { result } = renderHook(() => useReviewPlayback('655107', { api, probe: () => 'probably' }));
    expect(result.current.mode).toBe('pending');
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(result.current).toMatchObject({ mode: 'transcode', reason: 'metadata-timeout' });
    expect(logged('content-filter.review-playback.decided')).toMatchObject({ mode: 'transcode', reason: 'metadata-timeout' });
  });

  it('a failed info read transcodes with metadata-unavailable', async () => {
    const api = vi.fn().mockRejectedValue(new Error('boom'));
    const { result } = renderHook(() => useReviewPlayback('655107', { api, probe: () => 'probably' }));
    await waitFor(() => expect(result.current.mode).toBe('transcode'));
    expect(result.current.reason).toBe('metadata-unavailable');
  });

  it('fallBack switches to transcode at the current position, logs once, and is remembered for the page', async () => {
    const api = vi.fn().mockResolvedValue(filmInfo());
    const probe = vi.fn(() => 'probably');
    const { result, unmount } = renderHook(() => useReviewPlayback('655107', { api, probe }));
    await waitFor(() => expect(result.current.mode).toBe('direct'));
    act(() => result.current.fallBack({ cause: 'stall', code: null, at: 1234.6, waitedMs: 8000 }));
    expect(result.current).toMatchObject({ mode: 'transcode', reason: 'fell-back', startSeconds: 1234 });
    act(() => result.current.fallBack({ cause: 'decode-error', code: 3 }));
    expect(all('content-filter.review-playback.fallback')).toHaveLength(1);
    expect(logged('content-filter.review-playback.fallback')).toMatchObject({ ratingKey: '655107', cause: 'stall', code: null, at: 1234.6 });
    unmount();
    probe.mockClear();
    const second = renderHook(() => useReviewPlayback('655107', { api, probe }));
    await waitFor(() => expect(second.result.current.mode).toBe('transcode'));
    expect(second.result.current.reason).toBe('fell-back');
    expect(probe).not.toHaveBeenCalled();
  });

  it('a failed stream falls back once to transcode, and a second fallBack does nothing', async () => {
    const api = vi.fn().mockResolvedValue(filmInfo('mkv', '/api/v1/proxy/plex/stream/655107', 'dash_video'));
    const { result } = renderHook(() => useReviewPlayback('655107', { api, probe: () => 'probably' }));
    await waitFor(() => expect(result.current.mode).toBe('stream'));
    act(() => result.current.fallBack({ cause: 'decode-error', code: 3, at: 5 }));
    expect(result.current).toMatchObject({ mode: 'transcode', reason: 'fell-back' });
    act(() => result.current.fallBack({ cause: 'stall', code: null, at: 9 }));
    expect(all('content-filter.review-playback.fallback')).toHaveLength(1);
  });

  it('fallBack is a no-op while pending and on transcode', async () => {
    vi.useFakeTimers();
    const api = vi.fn(() => new Promise(() => {}));
    const { result } = renderHook(() => useReviewPlayback('655107', { api, probe: () => 'probably' }));
    act(() => result.current.fallBack({ cause: 'stall' }));
    expect(result.current.mode).toBe('pending');
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    act(() => result.current.fallBack({ cause: 'stall' }));
    expect(result.current.reason).toBe('metadata-timeout');
    expect(all('content-filter.review-playback.fallback')).toHaveLength(0);
  });

  it('unmounting while deciding sets no state and aborts the read', async () => {
    let signal; let resolve;
    const api = vi.fn((p, d, m, o) => { signal = o.signal; return new Promise((r) => { resolve = r; }); });
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { unmount } = renderHook(() => useReviewPlayback('655107', { api, probe: () => 'probably' }));
    unmount();
    expect(signal.aborted).toBe(true);
    await act(async () => { resolve(filmInfo()); });
    expect(all('content-filter.review-playback.decided')).toHaveLength(0);
    expect(err).not.toHaveBeenCalled();
  });
});
