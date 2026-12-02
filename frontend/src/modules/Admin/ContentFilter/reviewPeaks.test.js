// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { renderHook, waitFor, act } from '@testing-library/react';
import { decodePeaks, waveColumns, usePeaks, reviewPeaks } from './reviewPeaks.js';

const b64 = (bytes) => btoa(String.fromCharCode(...bytes));
const seg = (start, bins, rate = 200) => ({ start, end: start + bins.length / rate, rate, peaks: Uint8Array.from(bins) });
const flat = (n, at, v) => Array.from({ length: n }, (_, i) => (i === at ? v : 0));

afterEach(() => reviewPeaks.setClips(null, []));

describe('decodePeaks', () => {
  it('reads version 1', () => {
    expect(decodePeaks({ v: 1, start: 10, end: 11, rate: 200, peaks: b64([0, 255, 7]) })).toEqual({ start: 10, end: 11, rate: 200, peaks: Uint8Array.from([0, 255, 7]) });
  });
  it('is null for another version or a peaks field that is not a string', () => {
    expect(decodePeaks({ v: 2, start: 10, end: 11, rate: 200, peaks: 'AAAA' })).toBeNull();
    expect(decodePeaks({ v: 1, start: 10, end: 11, rate: 200, peaks: [1, 2] })).toBeNull();
    expect(decodePeaks(null)).toBeNull();
  });
});

describe('waveColumns', () => {
  it('gives each column the largest peak of its slice, ÷ 255', () => {
    const cols = waveColumns([seg(10, flat(200, 100, 255))], 10, 11, 200);
    expect(cols).toHaveLength(200);
    expect(cols[100]).toBe(1);
    expect([...cols].filter((v, i) => i !== 100).every((v) => v === 0)).toBe(true);
  });
  it('is -1 where no segment reaches', () => {
    const cols = waveColumns([seg(10, flat(200, 100, 255))], 9, 11, 200);
    expect([...cols.slice(0, 100)].every((v) => v === -1)).toBe(true);
    expect(cols[150]).toBe(1);
  });
  it('is -1 in the gap between two segments', () => {
    const cols = waveColumns([seg(10, flat(100, 0, 51)), seg(11, flat(100, 0, 102))], 10, 12, 200);
    expect(cols[0]).toBeCloseTo(0.2);
    expect(cols[25]).toBe(0);
    expect(cols[50]).toBe(-1);
    expect(cols[99]).toBe(-1);
    expect(cols[100]).toBeCloseTo(0.4);
  });
});

describe('usePeaks', () => {
  const clip = (name, start, end, peaksUrl = `/p/${name}`) => ({ name, start, end, url: `/c/${name}.mp4`, ...(peaksUrl ? { peaksUrl } : {}) });
  const body = (start, end) => ({ v: 1, start, end, rate: 200, peaks: b64(flat((end - start) * 200, 0, 200)) });

  it('fetches only the clips that overlap the window', async () => {
    const api = vi.fn(async (url) => (url === '/p/a' ? body(0, 10) : body(100, 110)));
    reviewPeaks.setClips('42', [clip('a', 0, 10), clip('b', 100, 110)]);
    const { result } = renderHook(() => usePeaks(2, 8, { api }));
    await waitFor(() => expect(result.current).toHaveLength(1));
    expect(api.mock.calls.map((c) => c[0])).toEqual(['/p/a']);
    expect(result.current[0].start).toBe(0);
  });

  it('fetches nothing for clips without a peaksUrl', async () => {
    const api = vi.fn(async () => body(0, 10));
    reviewPeaks.setClips('42', [clip('a', 0, 10, null)]);
    const { result } = renderHook(() => usePeaks(0, 10, { api }));
    await act(async () => { await Promise.resolve(); });
    expect(api).not.toHaveBeenCalled();
    expect(result.current).toEqual([]);
  });

  it('keeps a loaded clip for the visit and never asks again after a failure', async () => {
    const api = vi.fn(async (url) => { if (url === '/p/b') throw new Error('404'); return body(0, 10); });
    reviewPeaks.setClips('42', [clip('a', 0, 10), clip('b', 100, 110)]);
    const { result, rerender } = renderHook(({ w }) => usePeaks(w[0], w[1], { api }), { initialProps: { w: [100, 105] } });
    await waitFor(() => expect(api).toHaveBeenCalledTimes(1));
    await act(async () => { await Promise.resolve(); });
    rerender({ w: [0, 5] });
    await waitFor(() => expect(result.current).toHaveLength(1));
    rerender({ w: [101, 106] });
    rerender({ w: [102, 107] });
    rerender({ w: [0, 5] });
    expect(api.mock.calls.map((c) => c[0])).toEqual(['/p/b', '/p/a']);
  });

  it('a clip list that arrives again does not refetch what it has', async () => {
    const api = vi.fn(async () => body(0, 10));
    reviewPeaks.setClips('42', [clip('a', 0, 10)]);
    const { result } = renderHook(() => usePeaks(0, 10, { api }));
    await waitFor(() => expect(result.current).toHaveLength(1));
    act(() => reviewPeaks.setClips('42', [clip('a', 0, 10)]));
    expect(api).toHaveBeenCalledTimes(1);
    expect(result.current).toHaveLength(1);
  });
});
