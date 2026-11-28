/**
 * Player — a new item's start never inherits the previous item's resume.
 *
 * Incident 2026-11-28 (office-tv): a film resumed at 4:17 (its /play answer
 * carried `seconds: 257`), then a playNow replaced it in the same Player with
 * another film that starts from the top. The new item's seek intent came up as
 * 257 — read from the OUTGOING item's resolved meta in the first render after
 * the switch — so the intro gate took the start for a resume and the
 * provenance scene never showed. The new item must start from its own meta.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, waitFor, cleanup, act } from '@testing-library/react';

const frames = [];

vi.mock('./components/SinglePlayer.jsx', () => ({
  SinglePlayer: (props) => {
    frames.push({
      contentId: props.contentId ?? props.play?.contentId ?? null,
      seekToIntentSeconds: props.seekToIntentSeconds,
      onResolvedMeta: props.onResolvedMeta,
    });
    return <div data-testid="single-player-stub" />;
  },
}));

vi.mock('../../../../frontend/src/lib/api.mjs', () => ({
  DaylightAPI: vi.fn(() => Promise.reject(new Error('offline in test'))),
}));

import Player from './Player.jsx';

afterEach(() => { cleanup(); frames.length = 0; });

describe('Player — item-scoped start', () => {
  it('does not carry the previous item\'s resume seconds into the next item', async () => {
    const { rerender } = render(<Player play={{ contentId: 'plex:778763' }} />);
    await waitFor(() => expect(frames.length).toBeGreaterThan(0));

    // The first item's /play answer: a resume at 257 s.
    await act(async () => {
      frames.at(-1).onResolvedMeta({ contentId: 'plex:778763', assetId: 'plex:778763', mediaType: 'video', seconds: 257 });
    });
    await waitFor(() => expect(frames.at(-1).seekToIntentSeconds).toBe(257));

    const before = frames.length;
    rerender(<Player play={{ contentId: 'plex:673813' }} />);
    await waitFor(() => expect(frames.length).toBeGreaterThan(before));

    const next = frames.slice(before);
    // Every frame of the new item — including the first one — has no resume
    // intent of the old item's.
    expect(next.map((f) => f.seekToIntentSeconds)).not.toContain(257);
  });
});
