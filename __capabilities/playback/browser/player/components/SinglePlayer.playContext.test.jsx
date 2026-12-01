/**
 * An item's play context survives SinglePlayer's resolution.
 *
 * A host app (Fitness, Piano) puts how the play started on the item as
 * `playContext`; the renderers' progress reports forward it from the resolved
 * media info (playContextFields.js). The resolved path rebuilds that info from
 * the `/play` answer, so it must carry `playContext` across explicitly.
 */
import React from 'react';
import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SinglePlayer } from './SinglePlayer.jsx';
import { fetchMediaInfo } from '../lib/api.js';

const seenMedia = [];
vi.mock('../lib/api.js', () => ({ fetchMediaInfo: vi.fn() }));
vi.mock('../renderers/VideoPlayer.jsx', () => ({
  VideoPlayer: ({ media }) => { seenMedia.push(media); return <output data-testid="video-transport">{media.mediaType}</output>; },
}));

const playContext = { surface: 'piano', initiation: 'app', audience: ['test-learner'] };

describe('SinglePlayer play context', () => {
  beforeEach(() => { vi.clearAllMocks(); seenMedia.length = 0; });

  it('keeps the item playContext on the media info resolved from /play', async () => {
    fetchMediaInfo.mockResolvedValue({
      id: 'plex:700001', contentId: 'plex:700001', title: 'Lesson',
      mediaUrl: '/api/v1/proxy/plex/stream/700001', mediaType: 'dash_video', format: 'dash_video',
    });
    render(<SinglePlayer contentId="plex:700001" playContext={playContext} clear={vi.fn()} advance={vi.fn()} />);

    await screen.findByTestId('video-transport');
    expect(fetchMediaInfo).toHaveBeenCalled();
    expect(seenMedia.at(-1).playContext).toEqual(playContext);
  });

  it('resolves no playContext for an item without one', async () => {
    fetchMediaInfo.mockResolvedValue({
      id: 'plex:700002', contentId: 'plex:700002', title: 'Film',
      mediaUrl: '/api/v1/proxy/plex/stream/700002', mediaType: 'dash_video', format: 'dash_video',
    });
    render(<SinglePlayer contentId="plex:700002" clear={vi.fn()} advance={vi.fn()} />);

    await screen.findByTestId('video-transport');
    expect(seenMedia.at(-1)).not.toHaveProperty('playContext');
  });
});
