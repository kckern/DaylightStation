// A device load (`/device/:id/load?play=<container>`) reaching a Player that is
// already running arrives as a play-now with NO clearRest: the sender left the
// choice to the screen. A cold screen queues the whole container (ScreenActionHandler
// mounts the Player with `queue:`), so a warm one must too. Before 2026-12-02 the
// warm Player asked /play for one pick instead: for a surround-segments query that
// pick is a bare clip (no `segment` window, no `surround`), so the living-room TV
// played a whole 98-minute concert with no frame under the container's id.
import React, { createRef } from 'react';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { __resetPlayerQueueOpRegistryForTests, getPlayerQueueOpRegistry } from './lib/queueOpRegistry.js';

vi.mock('./components/SinglePlayer.jsx', () => ({
  SinglePlayer: ({ contentId }) => <div data-testid="single-player" data-content-id={contentId} />,
}));

const HALL = { id: 'christmas-hall', timeline: { parts: [{ contentId: 'plex:619001', index: 0 }] } };
const clip = (n, start, end) => ({
  id: `plex:619001#${n}`, contentId: 'plex:619001', title: `Song ${n}`, mediaType: 'video',
  segment: { start, end }, surround: HALL, surroundPart: 0,
});

vi.mock('../../../../frontend/src/lib/api.mjs', () => ({
  DaylightAPI: vi.fn(async (path) => {
    const [bare, qs = ''] = String(path).split('?');
    if (bare === 'api/v1/queue/query:tabernacle-songs') {
      return { items: [clip(7, 1452.7, 1685), clip(3, 300, 500)], shuffled: qs.includes('shuffle=true') };
    }
    // /play of the container: one pick, stripped of its window and frame.
    if (bare === 'api/v1/play/query:tabernacle-songs') {
      return { id: 'plex:619001#7', title: 'Song 7', mediaUrl: '/stream/619001', duration: 5889 };
    }
    if (bare.startsWith('api/v1/queue/')) return { items: [] };
    const contentId = bare.replace(/^api\/v1\/play\//, '');
    return { contentId, id: contentId, title: contentId, mediaUrl: `/stream/${contentId}` };
  }),
}));

import Player from './Player.jsx';
import { DaylightAPI } from '../../../../frontend/src/lib/api.mjs';

const defaultApi = DaylightAPI.getMockImplementation();
const shown = () => screen.getByTestId('single-player');

describe('a device load of a container on a running Player', () => {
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

  it('queues the container as a cold screen does: every clip keeps its window and its surround', async () => {
    const playerRef = await running();
    await act(async () => {
      expect(getPlayerQueueOpRegistry().dispatch({ op: 'play-now', contentId: 'query:tabernacle-songs', shuffle: '1' })).toBe(true);
      await Promise.resolve();
    });
    await waitFor(() => expect(playerRef.current.getQueueSnapshot().items.map((i) => i.id)).toEqual(['plex:619001#7', 'plex:619001#3']));
    const items = playerRef.current.getQueueSnapshot().items;
    for (const item of items) {
      expect(item.surround?.id).toBe('christmas-hall');
      expect(item.segment.end).toBeGreaterThan(item.segment.start);
    }
    await waitFor(() => expect(shown().dataset.contentId).toBe('plex:619001'));
    // The cold path's /queue asks for the shuffle the load asked for.
    expect(DaylightAPI.mock.calls.map(([p]) => p)).toContain('api/v1/queue/query:tabernacle-songs?shuffle=true');
  });

  it('a leaf play-now with no clearRest still replaces only the current item', async () => {
    const playerRef = await running();
    await act(async () => {
      getPlayerQueueOpRegistry().dispatch({ op: 'play-now', contentId: 'plex:leaf' });
      await Promise.resolve();
    });
    await waitFor(() => expect(shown().dataset.contentId).toBe('plex:leaf'));
    expect(DaylightAPI.mock.calls.map(([p]) => p)).toContain('api/v1/play/plex:leaf');
    expect(playerRef.current.getQueueSnapshot().items.map((i) => i.contentId)).toContain('plex:leaf');
  });

  it('an explicit clearRest: false (a Remote\'s Play now) keeps the one-pick behaviour', async () => {
    await running();
    await act(async () => {
      getPlayerQueueOpRegistry().dispatch({ op: 'play-now', contentId: 'query:tabernacle-songs', clearRest: false });
      await Promise.resolve();
    });
    await waitFor(() => expect(shown().dataset.contentId).toBe('query:tabernacle-songs'));
    expect(DaylightAPI.mock.calls.map(([p]) => p).some((p) => p.startsWith('api/v1/queue/'))).toBe(false);
  });
});
