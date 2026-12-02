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

// The Player's structured log, spied so the tests can read what it said.
const { playbackLogSpy } = vi.hoisted(() => ({ playbackLogSpy: vi.fn() }));
vi.mock('./lib/playbackLogger.js', async (importOriginal) => ({
  ...(await importOriginal()),
  playbackLog: playbackLogSpy,
}));
const logged = (event) => playbackLogSpy.mock.calls.filter(([name]) => name === event).map(([, data]) => data);

// The automatic quality ladder: the test steps it down by calling the
// applyStep the Player hands it.
let ladder = null;
vi.mock('./hooks/useQualityLadder.js', () => ({
  useQualityLadder: (args) => {
    ladder = args;
    return { onStallEvidence: () => {}, recordSeek: () => {}, recordDelivery: () => {}, notice: null };
  },
}));

// What the /play answer resolves to for a Plex video: catalog end and zero
// origins (PlexAdapter.describePlayback), unless the fixture says otherwise.
// Plain data only, as a real /play answer is: a session snapshot built from
// it must survive structuredClone.
const QUALITY_FIELDS = ['maxResolution', 'maxVideoBitrate', 'transcode', 'adaptive', 'qualityOverrides'];
const resolvedMetaFor = (props) => ({
  ...Object.fromEntries(QUALITY_FIELDS.filter((key) => props[key] !== undefined).map((key) => [key, props[key]])),
  id: props.contentId, contentId: props.contentId, assetId: props.contentId, plex: props.plex, title: props.title,
  format: 'video', mediaType: 'video', duration: 2375,
  contentTimeline: fixture.timeline
    ?? { expectedEndSeconds: 2375, rendererStartSeconds: 0, contentStartSeconds: 0 },
});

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
      props.onResolvedMeta?.(resolvedMetaFor(props));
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
import { createPlayerSessionBridge } from '../sessions/playerSessionBridge.js';
import { createPlayerSessionRegistry } from '../sessions/playerSessionRegistry.js';

// FitnessPlayer's play object: one item whose `seconds` is 0.
const fitnessPlay = {
  guid: 'plex:696320', contentId: 'plex:696320', plex: '696320',
  mediaType: 'video', type: 'video', title: 'Chest 1', seconds: 0,
};

beforeEach(() => { mounts.length = 0; overlay = null; fixture = null; ladder = null; playbackLogSpy.mockClear(); });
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
async function lowerQualityFrom(heldAt, { paused = false, ref = null, metricSeconds = heldAt, timeline = null } = {}) {
  fixture = { heldAt, paused, timeline };
  render(<Player ref={ref} playerType="fitness-video" play={fitnessPlay} />);
  await waitFor(() => expect(mounts).toHaveLength(1));
  await waitFor(() => expect(overlay?.onLowerQuality).toBeTypeOf('function'));
  // Player's own mount effect runs after the renderer's and resets what the
  // renderer reported, so report it again, as a live renderer does.
  act(() => {
    mounts[0].props.onResolvedMeta(resolvedMetaFor(mounts[0].props));
    mounts[0].props.onPlaybackMetrics({ seconds: metricSeconds, isPaused: paused });
  });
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

const adoptSnapshot = (queueItemId, position) => ({
  sessionId: `adopt-${queueItemId}`, state: 'playing', position,
  currentItem: { contentId: 'plex:696320', format: 'video' },
  queue: { items: [{ queueItemId, contentId: 'plex:696320', format: 'video', priority: 'queue' }],
    currentIndex: 0, upNextCount: 0, executionOrder: [queueItemId] },
  config: { shuffle: false, repeat: 'off', shader: null, volume: 50, playbackRate: 1 },
  meta: { ownerId: 'source', updatedAt: '2026-12-01T00:00:00.000Z' },
});

describe('the automatic quality ladder keeps the place', () => {
  it('a step down starts the new renderer at the element\'s position, not the last metric', async () => {
    // Element at 1200 s, last reported metric 900 s: the target says which was read.
    await lowerQualityFrom(1200, { metricSeconds: 900 });
    await waitFor(() => expect(ladder?.applyStep).toBeTypeOf('function'));

    let result;
    act(() => { result = ladder.applyStep({ maxResolution: '720', maxVideoBitrate: 4000 }); });
    expect(result).toEqual({ ok: true });

    await waitFor(() => expect(mounts).toHaveLength(2));
    const fresh = mounts[1];
    const operation = fresh.props.remountDiagnostics?.rendererOperation;
    expect(operation.targetSeconds).toBeCloseTo(1200, 1);
    expect(operation.autoplay).toBe(true);
    expect(fresh.props.maxResolution).toBe('720');
    await waitFor(() => expect(fresh.begin).toHaveBeenCalledTimes(1));
    expect(fresh.rendererToken.operationId).toBe(operation.operationId);
  });
});

describe('the session bridge with no mounted-operation subscription', () => {
  // The instance-swap window: the bridge reads a handle it has not yet
  // subscribed to (modelled by a handle without subscribeMountedMediaOperations).
  function bridgeWithoutSubscription(ref) {
    const bridge = createPlayerSessionBridge({
      getPlayerHandle: () => {
        if (!ref.current) return null;
        const { subscribeMountedMediaOperations: _omit, ...handle } = ref.current;
        return handle;
      },
      registry: createPlayerSessionRegistry(),
      pollMs: 60_000,
    });
    bridge.start();
    return bridge;
  }

  it('a plain adopt starts at its target', async () => {
    const ref = createRef();
    await lowerQualityFrom(1743.6, { ref });
    const bridge = bridgeWithoutSubscription(ref);
    let result;
    act(() => { result = bridge.queueController.adopt(adoptSnapshot('b1', 640), { operationId: 'sent-1' }); });
    expect(result).toEqual({ ok: true });
    await waitFor(() => expect(mounts).toHaveLength(2));
    expect(mounts[1].props.remountDiagnostics?.rendererOperation)
      .toMatchObject({ operationId: 'sent-1', targetSeconds: 640 });
    await waitFor(() => expect(mounts[1].begin).toHaveBeenCalledTimes(1));
    bridge.stop();
  });

  it('a handoff start waits for an observer it cannot have yet', async () => {
    const ref = createRef();
    await lowerQualityFrom(1743.6, { ref });
    const bridge = bridgeWithoutSubscription(ref);
    let result;
    act(() => {
      result = bridge.queueController.adoptAndBeginHandoffStart({
        operationId: 'move-2', snapshot: adoptSnapshot('m1', 640), targetSeconds: 640,
      });
    });
    expect(result).toEqual({ ok: true, operationId: 'move-2' });
    await waitFor(() => expect(mounts).toHaveLength(2));
    await new Promise((resolve) => { setTimeout(resolve, 50); });
    expect(mounts[1].begin).not.toHaveBeenCalled();
    bridge.stop();
  });
});

describe('the same operation sent twice', () => {
  it('before it starts, a repeat that names an observer joins it and waits for that observer', async () => {
    const ref = createRef();
    await lowerQualityFrom(1743.6, { ref });
    let ready = false;
    const subscription = ref.current.subscribeMountedMediaOperations(
      (binding) => (ready ? { ready: true, ...binding } : { ready: false }));
    act(() => {
      // First delivery names no observer (a bridge in its swap window)...
      expect(ref.current.adoptSessionSnapshot(adoptSnapshot('d1', 300),
        { operationId: 'twice-1', requiredObserverIds: [] })).toEqual({ ok: true });
      // ...the repeat, before any renderer mounted, names one.
      expect(ref.current.adoptSessionSnapshot(adoptSnapshot('d1', 300),
        { operationId: 'twice-1', requiredObserverIds: [subscription.observerId] })).toEqual({ ok: true });
    });
    // One renderer replacement: the repeat joins the pending operation, it
    // does not start a second one.
    await waitFor(() => expect(mounts).toHaveLength(2));
    await new Promise((resolve) => { setTimeout(resolve, 50); });
    expect(mounts).toHaveLength(2);
    const fresh = mounts[1];
    await new Promise((resolve) => { setTimeout(resolve, 50); });
    expect(fresh.begin).not.toHaveBeenCalled();
    ready = true;
    act(() => {
      fresh.props.onRegisterMediaAccess?.({
        getMediaEl: () => fresh.node, beginMountedPlaybackOperation: fresh.begin, cancelMountedPlaybackOperation: vi.fn(),
      });
    });
    await waitFor(() => expect(fresh.begin).toHaveBeenCalledTimes(1));
    subscription.unsubscribe();
  });

  it('after it started unobserved, a repeat that names an observer is refused: the start cannot be proven', async () => {
    const ref = createRef();
    await lowerQualityFrom(1743.6, { ref });
    act(() => {
      expect(ref.current.adoptSessionSnapshot(adoptSnapshot('d2', 300),
        { operationId: 'twice-2', requiredObserverIds: [] })).toEqual({ ok: true });
    });
    await waitFor(() => expect(mounts).toHaveLength(2));
    await waitFor(() => expect(mounts[1].begin).toHaveBeenCalledTimes(1));
    const subscription = ref.current.subscribeMountedMediaOperations((binding) => ({ ready: true, ...binding }));
    let repeat;
    act(() => {
      repeat = ref.current.adoptSessionSnapshot(adoptSnapshot('d2', 300),
        { operationId: 'twice-2', requiredObserverIds: [subscription.observerId] });
    });
    expect(repeat).toEqual({ ok: false, code: 'RENDERER_OPERATION_CONFLICT' });
    expect(mounts[1].begin).toHaveBeenCalledTimes(1);
    subscription.unsubscribe();
  });
});

describe('the logs say where a quality change takes its place', () => {
  it('reads the element when its clock maps to the content', async () => {
    // Element 1743.6, last metric 1500: the source decides which one is logged.
    await lowerQualityFrom(1743.6, { metricSeconds: 1500 });
    act(() => { overlay.onLowerQuality('480'); });
    const entries = logged('quality-change-position');
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ reason: 'manual-quality', source: 'native', paused: false });
    expect(entries[0].position).toBeCloseTo(1743.6, 1);
  });

  it('falls back to the last metric when the element clock cannot be mapped', async () => {
    // A catalog end with no origins: native seconds are not content seconds.
    await lowerQualityFrom(1743.6, { metricSeconds: 1500, timeline: { expectedEndSeconds: 2375 } });
    act(() => { overlay.onLowerQuality('480'); });
    const entries = logged('quality-change-position');
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ reason: 'manual-quality', source: 'metrics', position: 1500 });
  });

  it('logs an operation that cannot start for want of an observer, once', async () => {
    const ref = createRef();
    await lowerQualityFrom(1743.6, { ref });
    act(() => {
      ref.current.adoptSessionSnapshot(adoptSnapshot('w1', 300),
        { operationId: 'wait-1', requiredObserverIds: [], requireObserver: true });
    });
    await waitFor(() => expect(mounts).toHaveLength(2));
    // Every registration retries the start; the log says it once.
    act(() => {
      mounts[1].props.onRegisterMediaAccess?.({
        getMediaEl: () => mounts[1].node, beginMountedPlaybackOperation: mounts[1].begin, cancelMountedPlaybackOperation: vi.fn(),
      });
    });
    const entries = logged('renderer-operation-waiting');
    expect(entries).toEqual([{ reason: 'no-observer', operationId: 'wait-1', source: 'legacy-adoption' }]);
    expect(mounts[1].begin).not.toHaveBeenCalled();
  });

  it('logs a live observer that has not acked once, and the start once it does', async () => {
    const ref = createRef();
    await lowerQualityFrom(1743.6, { ref });
    let ready = false;
    const subscription = ref.current.subscribeMountedMediaOperations(
      (binding) => (ready ? { ready: true, ...binding } : { ready: false }));
    act(() => { overlay.onLowerQuality('480'); });
    await waitFor(() => expect(mounts).toHaveLength(2));
    const reRegister = () => act(() => {
      mounts[1].props.onRegisterMediaAccess?.({
        getMediaEl: () => mounts[1].node, beginMountedPlaybackOperation: mounts[1].begin, cancelMountedPlaybackOperation: vi.fn(),
      });
    });
    reRegister();
    const entries = logged('renderer-operation-waiting');
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ reason: 'observer-not-ready', source: 'legacy-adoption' });
    const { operationId } = entries[0];
    expect(operationId).toEqual(expect.any(String));
    expect(logged('renderer-operation-started')).toEqual([]);

    ready = true;
    reRegister();
    await waitFor(() => expect(mounts[1].begin).toHaveBeenCalledTimes(1));
    expect(logged('renderer-operation-started')).toEqual([{ operationId, waited: true }]);
    subscription.unsubscribe();
  });

  it('logs an observer that is no longer subscribed as gone', async () => {
    const ref = createRef();
    await lowerQualityFrom(1743.6, { ref });
    const subscription = ref.current.subscribeMountedMediaOperations((binding) => ({ ready: true, ...binding }));
    subscription.unsubscribe();
    act(() => {
      ref.current.adoptSessionSnapshot(adoptSnapshot('g1', 300),
        { operationId: 'gone-1', requiredObserverIds: [subscription.observerId] });
    });
    await waitFor(() => expect(mounts).toHaveLength(2));
    expect(logged('renderer-operation-waiting'))
      .toEqual([{ reason: 'observer-gone', operationId: 'gone-1', source: 'legacy-adoption' }]);
    expect(mounts[1].begin).not.toHaveBeenCalled();
  });

  it('an operation that never waited logs no started line', async () => {
    await lowerQualityFrom(1743.6);
    act(() => { overlay.onLowerQuality('480'); });
    await waitFor(() => expect(mounts).toHaveLength(2));
    await waitFor(() => expect(mounts[1].begin).toHaveBeenCalledTimes(1));
    expect(logged('renderer-operation-waiting')).toEqual([]);
    expect(logged('renderer-operation-started')).toEqual([]);
  });
});
