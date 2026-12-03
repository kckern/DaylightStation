/**
 * `forceUpscaleEffects` — how SurroundHost keeps a filter off the framed picture.
 *
 * The Player resolves `upscaleEffects` from the item, the play and the queue
 * ('auto' when none says). A surround frame overrides all of them with 'none',
 * exactly as it overrides the shader with `forceShader`: a blur filter or a CRT
 * canvas on the picture takes every frame through GPU compositing on the
 * living-room Shield. TO GO RED: drop the prop, or let an item's own
 * `upscaleEffects` win over it.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, waitFor, cleanup } from '@testing-library/react';

let latestSinglePlayerProps = null;

vi.mock('./components/SinglePlayer.jsx', () => ({
  SinglePlayer: (props) => {
    latestSinglePlayerProps = props;
    return <div data-testid="single-player-stub" />;
  },
}));

vi.mock('../../../../frontend/src/lib/api.mjs', () => ({
  DaylightAPI: vi.fn(() => Promise.reject(new Error('offline in test'))),
}));

import Player from './Player.jsx';

afterEach(() => {
  cleanup();
  latestSinglePlayerProps = null;
});

describe('Player — forceUpscaleEffects', () => {
  it('resolves the item\'s own upscaleEffects when nothing forces them', async () => {
    render(<Player play={{ contentId: 'plex:694719', upscaleEffects: 'aggressive' }} />);
    await waitFor(() => expect(latestSinglePlayerProps).not.toBeNull());
    expect(latestSinglePlayerProps.upscaleEffects).toBe('aggressive');
  });

  it('wins over the item\'s own upscaleEffects', async () => {
    render(<Player play={{ contentId: 'plex:694719', upscaleEffects: 'aggressive' }} forceUpscaleEffects="none" />);
    await waitFor(() => expect(latestSinglePlayerProps).not.toBeNull());
    expect(latestSinglePlayerProps.upscaleEffects).toBe('none');
  });
});
