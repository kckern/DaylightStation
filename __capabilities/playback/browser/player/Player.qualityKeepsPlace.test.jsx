import React from 'react';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../../frontend/src/lib/api.mjs', () => ({
  DaylightAPI: vi.fn(() => Promise.resolve({ items: [], audio: null })),
}));

// The held card's props: the test presses its "Lower quality" action.
let overlay = null;
vi.mock('./components/PlayerOverlayLoading.jsx', () => ({
  PlayerOverlayLoading: (props) => { overlay = props; return null; },
}));

// One physical renderer per mount. The first one is held at `heldAt` (an
// exhausted stall); each later one is the re-minted stream.
const mounts = [];
let fixture = null;
vi.mock('./components/SinglePlayer.jsx', () => ({
  SinglePlayer: (props) => {
    const nodeRef = React.useRef(null);
    if (!nodeRef.current) {
      const first = mounts.length === 0;
      const node = document.createElement('video');
      Object.defineProperties(node, {
        currentTime: { configurable: true, writable: true, value: first ? fixture.heldAt : 0 },
        duration: { configurable: true, value: 2374 },
        readyState: { configurable: true, value: 4 },
        paused: { configurable: true, writable: true, value: fixture.paused },
      });
      nodeRef.current = node;
    }
    React.useEffect(() => {
      const node = nodeRef.current;
      const operation = props.remountDiagnostics?.rendererOperation ?? null;
      const rendererToken = Object.freeze({
        tokenId: `renderer-${mounts.length + 1}`,
        operationId: operation?.operationId ?? null,
        node,
        resolvedContentId: props.contentId,
      });
      const begin = vi.fn(() => ({ ok: true }));
      mounts.push({ node, rendererToken, begin, props });
      // What the /play answer resolves to for a Plex video: catalog end and
      // zero origins (PlexAdapter.describePlayback).
      props.onResolvedMeta?.({
        ...props, id: props.contentId, assetId: props.contentId, format: 'video', mediaType: 'video', duration: 2375,
        contentTimeline: { expectedEndSeconds: 2375, rendererStartSeconds: 0, contentStartSeconds: 0 },
      });
      props.onMediaRef?.(node, { contentId: props.contentId, rendererToken });
      props.onRegisterMediaAccess?.({
        getMediaEl: () => node,
        beginMountedPlaybackOperation: begin,
        cancelMountedPlaybackOperation: vi.fn(),
      });
      // this fixture models a physical renderer mount, not prop updates
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    return <div data-testid="renderer" />;
  },
}));

import Player from './Player.jsx';

// FitnessPlayer's play object: one item whose `seconds` is 0.
const fitnessPlay = {
  guid: 'plex:696320', contentId: 'plex:696320', plex: '696320',
  mediaType: 'video', type: 'video', title: 'Chest 1', seconds: 0,
};

beforeEach(() => { mounts.length = 0; overlay = null; fixture = null; });
afterEach(() => cleanup());

// garage-tv 2026-12-01: the held card's "Lower quality (480p)" on Chest 1,
// held at 1743.6 s, restarted the 480p stream at 0:00. The adoption carried
// the right target, but the renderer operation waited for an observer no
// local caller supplies, so nothing ever seeked.
describe('the held card\'s Lower quality keeps the place', () => {
  it.each([
    { label: 'playing', paused: false, autoplay: true },
    { label: 'paused', paused: true, autoplay: false },
  ])('starts the 480p renderer at the held position ($label)', async ({ paused, autoplay }) => {
    fixture = { heldAt: 1743.6, paused };
    render(<Player playerType="fitness-video" play={fitnessPlay} />);
    await waitFor(() => expect(mounts).toHaveLength(1));
    await waitFor(() => expect(overlay?.onLowerQuality).toBeTypeOf('function'));
    // The held renderer reports where it stopped, and whether a person paused it.
    act(() => { mounts[0].props.onPlaybackMetrics({ seconds: 1743.6, isPaused: paused }); });
    // The Player has seen the element's state (a person's pause, or playing).
    await waitFor(() => expect(overlay.userIntent).toBe(paused ? 'paused' : 'playing'));

    act(() => { expect(overlay.onLowerQuality('480')).toEqual({ ok: true }); });

    await waitFor(() => expect(mounts).toHaveLength(2));
    const fresh = mounts[1];
    const operation = fresh.props.remountDiagnostics?.rendererOperation;
    expect(operation).toMatchObject({ expectedContentId: 'plex:696320', autoplay });
    expect(operation.targetSeconds).toBeCloseTo(1743.6, 1);
    expect(fresh.props.maxResolution).toBe('480');
    // The new renderer is told to start that operation (its seek to the target).
    await waitFor(() => expect(fresh.begin).toHaveBeenCalledTimes(1));
    expect(fresh.begin).toHaveBeenCalledWith(fresh.rendererToken);
    expect(fresh.rendererToken.operationId).toBe(operation.operationId);
  });
});
