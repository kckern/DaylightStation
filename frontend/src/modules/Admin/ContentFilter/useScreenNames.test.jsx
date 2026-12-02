import { describe, it, expect, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { useScreenNames } from './useScreenNames.js';

describe('useScreenNames', () => {
  it('maps device id to name, skipping entries without a name', async () => {
    const api = vi.fn(async () => ({ devices: [{ id: 'tv-1', name: 'Office TV' }, { id: 'tv-2' }] }));
    const { result } = renderHook(() => useScreenNames({ api }));
    await waitFor(() => expect(result.current.get('tv-1')).toBe('Office TV'));
    expect(result.current.has('tv-2')).toBe(false);
    expect(api).toHaveBeenCalledTimes(1);
    expect(api.mock.calls[0][0]).toBe('/api/v1/device');
  });
  it('accepts a bare array', async () => {
    const api = vi.fn(async () => [{ id: 'a', name: 'A' }]);
    const { result } = renderHook(() => useScreenNames({ api }));
    await waitFor(() => expect(result.current.get('a')).toBe('A'));
  });
  it('is an empty Map, and does not throw, when the request fails', async () => {
    const api = vi.fn(async () => { throw new Error('down'); });
    const { result } = renderHook(() => useScreenNames({ api }));
    await waitFor(() => expect(api).toHaveBeenCalled());
    expect(result.current).toBeInstanceOf(Map);
    expect(result.current.size).toBe(0);
  });
});
