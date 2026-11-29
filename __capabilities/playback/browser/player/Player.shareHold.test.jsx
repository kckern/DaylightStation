import React from 'react';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// A shared video's intro holds the play request (SinglePlayer onRequestHold):
// the Player publishes the hold (getRequestHold) and arms no startup deadline
// while it holds (useMediaResilience requestHeld). Ref: media-app-technical §9.2.
const state = vi.hoisted(() => ({ args: null, frame: null, overlay: {}, requestRecovery: null }));
vi.mock('./components/SinglePlayer.jsx', () => ({ SinglePlayer: props => { state.frame = props; return <div />; } }));
vi.mock('./hooks/useMediaResilience.js', async original => ({ ...(await original()), useMediaResilience: args => {
  state.args = args;
  return { overlayProps: state.overlay, cancelDeadline: () => {}, requestRecovery: state.requestRecovery };
} }));
vi.mock('../../../../frontend/src/lib/api.mjs', () => ({ DaylightAPI: vi.fn().mockRejectedValue(new Error('offline')) }));
import Player from './Player.jsx';

const share = { contentId: 'share:s000000000001', format: 'video', mediaType: 'video', duration: 1609, title: 'A shared video' };
const film = { contentId: 'plex:662169', format: 'video', mediaType: 'video', duration: 5895, title: 'A film' };
const hold = { contentId: 'share:s000000000001', kind: 'share', jobId: 's000000000001', state: 'downloading', progress: 0.3 };

beforeEach(() => { state.args = null; state.frame = null; state.overlay = {}; state.requestRecovery = vi.fn(); });
afterEach(cleanup);

describe('Player: a held play request', () => {
  it('publishes the hold and holds the startup deadline only for the item it was made for', async () => {
    const ref = React.createRef();
    render(<Player ref={ref} play={[share, film]} clear={() => {}} />);
    await waitFor(() => expect(state.frame?.contentId).toBe('share:s000000000001'));
    expect(ref.current.getRequestHold()).toBeNull();
    expect(state.args.requestHeld).toBe(false);

    act(() => state.frame.onRequestHold(hold));
    expect(ref.current.getRequestHold()).toEqual(hold);
    expect(state.args.requestHeld).toBe(true);

    // The share is replaced by a non-share item: a keyed remount. Even if the
    // outgoing SinglePlayer never says it let go, the hold belongs to the
    // share alone, so the new item publishes none and its deadline arms again.
    act(() => ref.current.advance());
    await waitFor(() => expect(state.frame?.contentId).toBe('plex:662169'));
    expect(ref.current.getRequestHold()).toBeNull();
    expect(state.args.requestHeld).toBe(false);
  });

  it('a fetched file shorter than the job\'s duration ends early-eof: bounded recovery, then the held card, never a loop', async () => {
    const ref = React.createRef();
    const clear = vi.fn();
    const view = render(<Player ref={ref} play={share} clear={clear} />);
    await waitFor(() => expect(state.frame?.contentId).toBe('share:s000000000001'));
    // The share describes zero origins (ShareContentSource.describePlayback).
    const timeline = { expectedEndSeconds: 1609, provenance: 'catalog', clipStartSeconds: null, clipEndSeconds: null, rendererStartSeconds: 0, contentStartSeconds: 0 };
    act(() => state.frame.onResolvedMeta?.({ ...share, assetId: share.contentId, contentTimeline: timeline }));
    const target = ref.current.getRecoveryTarget();

    // The file ends at 1600 s of a 1609 s job: more than 3 s early.
    let verdict;
    act(() => { verdict = state.frame.onTerminalCandidate({ reason: 'native-ended', nativeSeconds: 1600, target }); });
    expect(verdict).toEqual({ accepted: false });
    expect(state.requestRecovery).toHaveBeenCalledTimes(1);
    expect(state.requestRecovery).toHaveBeenCalledWith('early-eof', expect.objectContaining({ target }));
    expect(clear).not.toHaveBeenCalled();

    // The recovery ledger caps the attempts and reports exhaustion: the movie
    // is held with Try again, nothing advances or clears.
    act(() => state.args.onExhausted({ reason: 'early-eof', attempts: 3 }));
    await waitFor(() => expect(view.getByRole('button', { name: /^Try again/ })).toBeTruthy());
    expect(clear).not.toHaveBeenCalled();

    // A further end while held is refused: no new recovery, no completion.
    act(() => { verdict = state.frame.onTerminalCandidate({ reason: 'native-ended', nativeSeconds: 1600, target: ref.current.getRecoveryTarget() }); });
    expect(verdict).toEqual({ accepted: false });
    expect(state.requestRecovery).toHaveBeenCalledTimes(1);
    expect(clear).not.toHaveBeenCalled();
  });
});
