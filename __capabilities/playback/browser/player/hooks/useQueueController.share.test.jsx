// A share's load carries the share as metadata (shareJob / sharePlaylist, shareRef.mjs): every item the load
// produced gets `item.share`, which the intro follows and the session publishes as currentItem.share.
import { renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { DaylightAPI } from '../../../../../frontend/src/lib/api.mjs';
import { useQueueController } from './useQueueController.js';

vi.mock('../../../../../frontend/src/lib/api.mjs', () => ({ DaylightAPI: vi.fn() }));

const videos = ['a', 'b', 'c'].map((n) => ({ id: `youtube:${n}`, contentId: `youtube:${n}`, mediaType: 'video' }));
beforeEach(() => DaylightAPI.mockReset());

describe('useQueueController and a share', () => {
  it('a shared playlist: each item of the queue knows its place in the share', async () => {
    DaylightAPI.mockResolvedValueOnce({ items: videos });
    const { result } = renderHook(() => useQueueController({ queue: { contentId: 'youtube:list/PLx', sharePlaylist: 'pl-0a1b2c3d', origin: { kind: 'share', device: 'phone' } } }));
    await waitFor(() => expect(result.current.playQueue).toHaveLength(3));
    expect(result.current.playQueue.map((i) => i.share)).toEqual([0, 1, 2].map((index) => ({ jobId: null, playlist: { id: 'pl-0a1b2c3d', index }, origin: { kind: 'share', device: 'phone' } })));
    expect(result.current.queueSnapshot.items[1].share.playlist).toEqual({ id: 'pl-0a1b2c3d', index: 1 });
  });

  it('a single shared video: one item with the job, and not resolved now (its intro holds the play request)', async () => {
    const { result } = renderHook(() => useQueueController({ play: { contentId: 'youtube:qr0f6t2UbOo', shareJob: 's000000000001' } }));
    await waitFor(() => expect(result.current.playQueue).toHaveLength(1));
    expect(result.current.playQueue[0]).toMatchObject({ contentId: 'youtube:qr0f6t2UbOo', resume: false, share: { jobId: 's000000000001', playlist: null } });
    expect(DaylightAPI).not.toHaveBeenCalled();
  });

  it('a play-now mounted as a queue (no Player was there) is the same single share', async () => {
    const { result } = renderHook(() => useQueueController({ queue: { contentId: 'youtube:qr0f6t2UbOo', shareJob: 's000000000001', op: 'play-now' } }));
    await waitFor(() => expect(result.current.playQueue).toHaveLength(1));
    expect(result.current.playQueue[0].share).toEqual({ jobId: 's000000000001', playlist: null });
    expect(DaylightAPI).not.toHaveBeenCalled();
  });

  it('a load with no share is unchanged: no share on its items', async () => {
    DaylightAPI.mockResolvedValueOnce({ items: videos });
    const { result } = renderHook(() => useQueueController({ play: { contentId: 'youtube:qr0f6t2UbOo' } }));
    await waitFor(() => expect(result.current.playQueue).toHaveLength(3));
    expect(result.current.playQueue.every((i) => i.share === undefined)).toBe(true);
  });
});
