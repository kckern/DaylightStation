import React from 'react';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The screen's Player levels loudness when the screen asks (surface `leveling`);
// an auxiliary Player (music behind a slideshow, a brief) always plays directly.
const state = vi.hoisted(() => ({ frame: null, leveler: null }));
vi.mock('./components/SinglePlayer.jsx', () => ({ SinglePlayer: props => { state.frame = props; return <div />; } }));
vi.mock('../../../../frontend/src/lib/api.mjs', () => ({ DaylightAPI: vi.fn().mockRejectedValue(new Error('offline')) }));
vi.mock('./lib/audioLeveling.js', async (original) => ({ ...(await original()), getAudioLeveler: () => state.leveler }));
import Player from './Player.jsx';
import { PlaybackSurfaceProvider } from './PlaybackSurfaceContext.js';

const film = { contentId: 'plex:662169', format: 'video', mediaType: 'video', duration: 5895, title: 'A film' };
beforeEach(() => { state.frame = null; state.leveler = { attach: vi.fn(async () => ({ ok: true })), release: vi.fn() }; });
afterEach(cleanup);

const mountVideo = () => {
  const node = document.createElement('video');
  Object.defineProperty(node, 'currentSrc', { configurable: true, get: () => '/api/v1/proxy/plex/stream/662169' });
  Object.defineProperty(node, 'currentTime', { configurable: true, value: 1200 });
  act(() => state.frame.onRegisterMediaAccess({ getMediaEl: () => node }));
  return node;
};
const on = (el, leveling = true) => <PlaybackSurfaceProvider input="remote" leveling={leveling}>{el}</PlaybackSurfaceProvider>;

describe('Player: loudness leveling', () => {
  it('a screen Player routes its element with the item', async () => {
    render(on(<Player play={film} clear={() => {}} />));
    await waitFor(() => expect(state.frame?.contentId).toBe('plex:662169'));
    const node = mountVideo();
    await waitFor(() => expect(state.leveler.attach).toHaveBeenCalledWith(node, expect.objectContaining({ contentId: 'plex:662169' })));
  });

  it('an auxiliary Player is never routed, even on a leveling screen', async () => {
    render(on(<Player auxiliary play={film} clear={() => {}} />));
    await waitFor(() => expect(state.frame?.contentId).toBe('plex:662169'));
    mountVideo();
    await act(async () => { await Promise.resolve(); });
    expect(state.leveler.attach).not.toHaveBeenCalled();
  });

  it('a screen that does not level never routes', async () => {
    render(on(<Player play={film} clear={() => {}} />, false));
    await waitFor(() => expect(state.frame?.contentId).toBe('plex:662169'));
    mountVideo();
    await act(async () => { await Promise.resolve(); });
    expect(state.leveler.attach).not.toHaveBeenCalled();
  });

  it('a closed audio context reloads the same item at its position (a new element)', async () => {
    render(on(<Player play={film} clear={() => {}} />));
    await waitFor(() => expect(state.frame?.contentId).toBe('plex:662169'));
    mountVideo();
    await waitFor(() => expect(state.leveler.attach).toHaveBeenCalled());
    const before = state.frame.remountDiagnostics;
    act(() => state.leveler.attach.mock.calls[0][1].onLost('context-closed'));
    await waitFor(() => expect(state.frame.remountDiagnostics).not.toBe(before));
    expect(state.frame.contentId).toBe('plex:662169');
    expect(state.frame.remountDiagnostics).toMatchObject({ reason: 'audio-context-closed' });
  });
});
