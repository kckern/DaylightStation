import React from 'react';
import { render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

// A Dance Party or ambience plays its songs over a looping backdrop video. The
// songs are what was played; the backdrop is decoration, so its Player is
// auxiliary and posts no play/log. Before, both Players reported under the
// screen's one device id, and the play ledger (one session per screen) opened a
// new row on every heartbeat, alternating song and backdrop.
const playerProps = vi.hoisted(() => []);
vi.mock('../../../../../media/media/browser/playback.mjs', () => ({
  Player: (props) => { if (props) playerProps.push(props); return null; },
}));
vi.mock('@/lib/api.mjs', () => ({ ContentDisplayUrl: (id) => `/display/${id}`, DaylightAPI: vi.fn().mockResolvedValue({}), DaylightMediaPath: (p) => p }));
vi.mock('../../context/FitnessContext.jsx', () => ({ useFitnessContext: () => ({}) }));
vi.mock('./useDanceLighting.js', () => ({ useDanceLighting: () => ({ lightsOn: false, toggleLights: vi.fn(), accent: vi.fn() }) }));
vi.mock('./useAmbienceLighting.js', () => ({ useAmbienceLighting: () => ({ lightsOn: false, toggleLights: vi.fn() }) }));
vi.mock('./useDanceStrobe.js', () => ({ useDanceStrobe: () => ({ strobeStyle: null }) }));
vi.mock('./useDanceBpm.js', () => ({ useDanceBpm: () => ({ detectedBpm: null }) }));
vi.mock('./useBpmPublisher.js', () => ({ useBpmPublisher: () => {} }));
vi.mock('../../nav/usePersistentVolume.js', () => ({ usePersistentVolume: () => ({ volume: 0.5, setVolume: vi.fn(), applyToPlayer: vi.fn() }) }));
vi.mock('lottie-web', () => ({ default: { loadAnimation: () => ({ destroy() {} }) } }));
import DancePartyWidget from './DancePartyWidget.jsx';

const byType = (type) => playerProps.filter((p) => p.playerType === type).at(-1);

describe('Dance Party Players', () => {
  it('a party: the backdrop video is auxiliary, the music is not', () => {
    playerProps.length = 0;
    const view = render(<DancePartyWidget config={{ dance_party: { audio_playlist_id: 11, video_playlist_id: 12 } }} />);
    expect(byType('video')).toMatchObject({ auxiliary: true });
    expect(byType('audio')?.auxiliary).not.toBe(true);
    view.unmount();
  });

  it('an ambience: the looping video is auxiliary, the playlist is not', () => {
    playerProps.length = 0;
    const view = render(<DancePartyWidget config={{ ambience: { id: 'test-scene', video: 'plex:21', playlist: 'plex:22', video_audio: true } }} />);
    expect(byType('video')).toMatchObject({ auxiliary: true });
    expect(byType('audio')?.auxiliary).not.toBe(true);
    view.unmount();
  });
});
