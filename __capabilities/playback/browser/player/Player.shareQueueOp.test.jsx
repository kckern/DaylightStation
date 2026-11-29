// A share's load reaching a Player that is already running (a play-now through the queue-op registry):
// the items it produces carry the share as metadata (shareRef.mjs), and a single shared video is NOT
// resolved up front (its intro holds the play request; SinglePlayer asks /play when it lets go).
import React, { createRef } from 'react';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { __resetPlayerQueueOpRegistryForTests, getPlayerQueueOpRegistry } from './lib/queueOpRegistry.js';

vi.mock('./components/SinglePlayer.jsx', () => ({
  SinglePlayer: ({ contentId, share, resume }) => <div data-testid="single-player" data-content-id={contentId} data-share={share ? JSON.stringify(share) : ''} data-resume={String(resume)} />,
}));

vi.mock('../../../../frontend/src/lib/api.mjs', () => ({
  DaylightAPI: vi.fn(async (path) => {
    if (path === 'api/v1/queue/youtube:list/PLshared') {
      return { items: ['a', 'b', 'c'].map((n) => ({ id: `youtube:${n}`, contentId: `youtube:${n}`, mediaType: 'video' })) };
    }
    const contentId = String(path).replace(/^api\/v1\/(play|queue)\//, '').split('?')[0];
    return { contentId, id: contentId, title: contentId, mediaUrl: `/stream/${contentId}` };
  }),
}));

import Player from './Player.jsx';
import { DaylightAPI } from '../../../../frontend/src/lib/api.mjs';

const defaultApi = DaylightAPI.getMockImplementation();
const shown = () => screen.getByTestId('single-player');

describe('a share\'s queue op on a running Player', () => {
  beforeEach(() => {
    __resetPlayerQueueOpRegistryForTests();
    DaylightAPI.mockClear().mockImplementation(defaultApi);
  });
  afterEach(() => cleanup());

  async function running() {
    const playerRef = createRef();
    render(<Player ref={playerRef} play={[{ contentId: 'plex:before' }]} />);
    await waitFor(() => expect(shown().dataset.contentId).toBe('plex:before'));
    DaylightAPI.mockClear();
    return playerRef;
  }

  it('a single shared video plays its own id with share { jobId }, and nothing is resolved before its intro lets go', async () => {
    const playerRef = await running();
    await act(async () => {
      expect(getPlayerQueueOpRegistry().dispatch({ op: 'play-now', contentId: 'youtube:qr0f6t2UbOo', shareJob: 's000000000001', origin: { kind: 'share', device: 'phone' } })).toBe(true);
      await Promise.resolve();
    });
    await waitFor(() => expect(shown().dataset.contentId).toBe('youtube:qr0f6t2UbOo'));
    expect(JSON.parse(shown().dataset.share)).toEqual({ jobId: 's000000000001', playlist: null, origin: { kind: 'share', device: 'phone' } });
    expect(shown().dataset.resume).toBe('false');   // a share plays from its start, never from a playhead
    expect(DaylightAPI.mock.calls.map(([p]) => p).filter((p) => /qr0f6t2UbOo/.test(p))).toEqual([]);   // no /play, no /queue
    const current = playerRef.current.getQueueSnapshot();
    expect(current.items[current.currentIndex].share).toMatchObject({ jobId: 's000000000001' });
  });

  it('a shared playlist (clearRest) replaces the queue with the list\'s items, each knowing its place in the share', async () => {
    const playerRef = await running();
    await act(async () => {
      expect(getPlayerQueueOpRegistry().dispatch({ op: 'play-now', contentId: 'youtube:list/PLshared', clearRest: true, sharePlaylist: 'pl-0a1b2c3d' })).toBe(true);
      await Promise.resolve();
    });
    await waitFor(() => expect(playerRef.current.getQueueSnapshot().items.map((i) => i.contentId)).toEqual(['youtube:a', 'youtube:b', 'youtube:c']));
    expect(playerRef.current.getQueueSnapshot().items.map((i) => i.share)).toEqual([0, 1, 2].map((index) => ({ jobId: null, playlist: { id: 'pl-0a1b2c3d', index } })));
  });

  it('a play-now with no share is resolved and carries none, as before', async () => {
    await running();
    await act(async () => {
      getPlayerQueueOpRegistry().dispatch({ op: 'play-now', contentId: 'youtube:qr0f6t2UbOo' });
      await Promise.resolve();
    });
    await waitFor(() => expect(shown().dataset.contentId).toBe('youtube:qr0f6t2UbOo'));
    expect(shown().dataset.share).toBe('');
    expect(shown().dataset.resume).not.toBe('false');
    expect(DaylightAPI.mock.calls.map(([p]) => p)).toContain('api/v1/play/youtube:qr0f6t2UbOo');
  });
});
