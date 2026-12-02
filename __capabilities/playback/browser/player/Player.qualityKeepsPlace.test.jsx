import React, { createRef } from 'react';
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
//
// These tests stop at the Player telling the new renderer to begin its
// operation. That the renderer then seeks to the target (and only then
// plays, or stays paused) is covered by
// hooks/useCommonMediaController.rendererBoundary.test.jsx.
async function lowerQualityFrom(heldAt, { paused = false, ref = null } = {}) {
  fixture = { heldAt, paused };
  render(<Player ref={ref} playerType="fitness-video" play={fitnessPlay} />);
  await waitFor(() => expect(mounts).toHaveLength(1));
  await waitFor(() => expect(overlay?.onLowerQuality).toBeTypeOf('function'));
  act(() => { mounts[0].props.onPlaybackMetrics({ seconds: heldAt, isPaused: paused }); });
  await waitFor(() => expect(overlay.userIntent).toBe(paused ? 'paused' : 'playing'));
}

describe('Lower quality (the held card\'s action) keeps the place', () => {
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

describe('which observers a quality change waits for', () => {
  it('waits for an observer subscribed on this Player, and starts once it acks', async () => {
    const ref = createRef();
    let ready = false;
    const observer = vi.fn((binding) => (ready ? { ready: true, ...binding } : { ready: false }));
    fixture = { heldAt: 1743.6, paused: false };
    await lowerQualityFrom(1743.6, { ref });
    const subscription = ref.current.subscribeMountedMediaOperations(observer);

    act(() => { expect(overlay.onLowerQuality('480')).toEqual({ ok: true }); });
    await waitFor(() => expect(mounts).toHaveLength(2));
    const fresh = mounts[1];
    await waitFor(() => expect(observer).toHaveBeenCalled());
    // Not acked: the operation does not start behind the observer's back.
    expect(fresh.begin).not.toHaveBeenCalled();

    // The observer is ready; the next registration of the same node admits it.
    ready = true;
    act(() => {
      fresh.props.onRegisterMediaAccess?.({
        getMediaEl: () => fresh.node,
        beginMountedPlaybackOperation: fresh.begin,
        cancelMountedPlaybackOperation: vi.fn(),
      });
    });
    await waitFor(() => expect(fresh.begin).toHaveBeenCalledTimes(1));
    subscription.unsubscribe();
  });

  it('a handoff that insists on an observer fails closed when none is named', async () => {
    const ref = createRef();
    await lowerQualityFrom(1743.6, { ref });
    const snapshot = {
      sessionId: 'handoff', state: 'playing', position: 30,
      currentItem: { contentId: 'plex:696320', format: 'video' },
      queue: { items: [{ queueItemId: 'h1', contentId: 'plex:696320', format: 'video', priority: 'queue' }],
        currentIndex: 0, upNextCount: 0, executionOrder: ['h1'] },
      config: { shuffle: false, repeat: 'off', shader: null, volume: 50, playbackRate: 1 },
      meta: { ownerId: 'source', updatedAt: '2026-12-01T00:00:00.000Z' },
    };
    // The bridge's instance-swap window: no subscription, so no observer ids.
    act(() => {
      expect(ref.current.adoptSessionSnapshot(snapshot,
        { operationId: 'move-1', requiredObserverIds: [], requireObserver: true })).toEqual({ ok: true });
    });
    await waitFor(() => expect(mounts).toHaveLength(2));
    await new Promise((resolve) => { setTimeout(resolve, 50); });
    expect(mounts[1].props.remountDiagnostics?.rendererOperation?.operationId).toBe('move-1');
    expect(mounts[1].begin).not.toHaveBeenCalled();
  });

  it('a plain adopt with no observer named starts its own operation', async () => {
    const ref = createRef();
    await lowerQualityFrom(1743.6, { ref });
    const snapshot = {
      sessionId: 'sent', state: 'playing', position: 30,
      currentItem: { contentId: 'plex:696320', format: 'video' },
      queue: { items: [{ queueItemId: 's1', contentId: 'plex:696320', format: 'video', priority: 'queue' }],
        currentIndex: 0, upNextCount: 0, executionOrder: ['s1'] },
      config: { shuffle: false, repeat: 'off', shader: null, volume: 50, playbackRate: 1 },
      meta: { ownerId: 'source', updatedAt: '2026-12-01T00:00:00.000Z' },
    };
    act(() => {
      expect(ref.current.adoptSessionSnapshot(snapshot, { operationId: 'send-1', requiredObserverIds: [] }))
        .toEqual({ ok: true });
    });
    await waitFor(() => expect(mounts).toHaveLength(2));
    await waitFor(() => expect(mounts[1].begin).toHaveBeenCalledTimes(1));
  });
});
