import React from 'react';
import { render } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

// Music behind a workout is not the household's "what was played": the workout
// is. Its Player is auxiliary, so it posts no play/log. Before, both Players
// reported under the screen's one device id, and the play ledger (one session
// per screen) opened a new row on every heartbeat, alternating song and workout.
const state = vi.hoisted(() => ({
  plexConfig: { music_playlists: [{ id: 'playlist-1', name: 'Workout' }] },
  musicEnabled: true,
  setMusicOverride: vi.fn(),
  setSelectedPlaylistId: vi.fn(),
}));
const playerProps = vi.hoisted(() => []);
vi.mock('../../context/FitnessContext.jsx', () => ({ useFitnessContext: () => state }));
vi.mock('../../../../../../__capabilities/playback/browser/player/Player.jsx', () => ({
  default: (props) => { if (props) playerProps.push(props); return null; },
}));
vi.mock('../../nav/usePersistentVolume.js', () => ({ usePersistentVolume: () => ({ volume: 0.1, setVolume: vi.fn(), applyToPlayer: vi.fn() }) }));
import FitnessMusicPlayer from './FitnessMusicPlayer.jsx';

it('plays the workout music in an auxiliary Player', () => {
  const view = render(<FitnessMusicPlayer selectedPlaylistId="playlist-1" />);
  expect(playerProps.length).toBeGreaterThan(0);
  expect(playerProps.at(-1)).toMatchObject({ playerType: 'audio', auxiliary: true });
  view.unmount();
});
