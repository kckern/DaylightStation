// frontend/src/modules/Media/session/PlayerBridge.test.jsx
// Guards the PlayerBridge header contract: "The tree shape is identical
// whether hidden or portal-hosted, so navigating to/from Now Playing never
// remounts the Player (audio continues across all views)."
import React, { useRef, useState } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, act } from '@testing-library/react';
import { PlayerHostProvider } from "./PlayerHostProvider.jsx";
import { LocalSessionContext } from "./LocalSessionContext.js";
import { usePlayerHost } from "./usePlayerHost.js";
import { createLocalSessionController } from "./LocalSessionController.js";
import { TIMING } from "../constants.js";
import { applyCommandEnvelope } from "../externalControl/commandHandler.js";

// Count how many times the platform Player is actually mounted. A remount is
// what destroys the media element mid-play() and produces the browser's
// "The play() request was interrupted because the media was removed from the
// document" AbortError.
const mountSpy = vi.fn();
let latestPlayerProps = null;
let mediaElement = null;
let mountedContentId = null;
let mountedMediaGeneration = 0;
let appliedShader = null;
let mountedMediaRegistration = null;
let mountedOperationObserver = null;
let beginRendererBoundary = null;
// Models the real Player's duplicate-completion guard (Player.naturalAdvance):
// one completion per visit; only a renderer boundary (a new visit) or a stop
// releases it. A seek does NOT.
let completionKeyHeld = false;
vi.mock("../../../../../__capabilities/playback/browser/player/Player.jsx", () => ({
  default: React.forwardRef(function MockPlayer(props, ref) {
    latestPlayerProps = props;
    React.useImperativeHandle(ref, () => ({
      play: () => mediaElement?.play?.(),
      pause: () => mediaElement?.pause?.(),
      seek: (seconds) => { if (mediaElement) mediaElement.currentTime = seconds; },
      setPlaybackRate: (rate) => { if (mediaElement) mediaElement.playbackRate = rate; },
      setShader: (shader) => { appliedShader = shader; },
      getMediaElement: () => mediaElement,
      getMountedContentId: () => mountedContentId,
      getMountedMediaGeneration: () => mountedMediaGeneration,
      getMountedMediaRegistration: () => mountedMediaRegistration,
      subscribeMountedMediaOperations: (observer) => {
        mountedOperationObserver = observer;
        return { observerId: 'media-player-bridge', unsubscribe: () => { mountedOperationObserver = null; } };
      },
      beginRendererBoundary: (request) => beginRendererBoundary?.(request) ?? { ok: true, operationId: request.operationId },
    }));
    React.useEffect(() => { mountSpy(); }, []);
    return <audio data-testid="mock-player" />;
  }),
}));

// Imported after the mock so PlayerBridge picks up the mocked Player.
const { PlayerBridge } = await import("./PlayerBridge.jsx");

afterEach(() => vi.useRealTimers());

function makeRealController() {
  return createLocalSessionController({
    clientId: 'bridge-client',
    randomUuid: () => 'bridge-session',
    nowFn: () => new Date('2026-09-14T00:00:00.000Z'),
  });
}

// A view that claims the Player host, mirroring NowPlayingView (priority 2).
function HostClaimant() {
  const ref = useRef(null);
  usePlayerHost(ref, 2);
  return <div ref={ref} data-testid="np-host" />;
}

function Harness({ controller }) {
  const [showHost, setShowHost] = useState(false);
  return (
    <LocalSessionContext.Provider value={{ controller }}>
      <PlayerHostProvider>
        <button type="button" data-testid="toggle" onClick={() => setShowHost((v) => !v)}>
          toggle
        </button>
        {showHost ? <HostClaimant /> : null}
        <PlayerBridge />
      </PlayerHostProvider>
    </LocalSessionContext.Provider>
  );
}

describe('PlayerBridge host transitions', () => {
  function renderWithAudio() {
    const controller = makeRealController();
    const view = render(<Harness controller={controller} />);
    act(() => {
      controller.queue.playNow({ contentId: 'plex:592837', title: 'Faith (Music)', format: 'audio', duration: 1729 });
    });
    return view;
  }

  beforeEach(() => {
    mountSpy.mockClear();
    latestPlayerProps = null;
    mediaElement = null;
    mountedContentId = null;
    mountedMediaGeneration = 0;
    appliedShader = null;
    mountedMediaRegistration = null;
    mountedOperationObserver = null;
    beginRendererBoundary = vi.fn((request) => ({ ok: true, operationId: request.operationId }));
  });

  it('does not remount the Player when a view claims the host', () => {
    // Reproduces the 2026-08-16 mobile session: an audio track is dispatched
    // while no view holds a host claim, so the Player mounts into the
    // off-screen park (left:-10000px). A host claim then arrives.
    const { getByTestId } = renderWithAudio();
    expect(mountSpy).toHaveBeenCalledTimes(1);

    act(() => { getByTestId('toggle').click(); });

    // Contract: the Player moves into the host without being torn down.
    expect(mountSpy).toHaveBeenCalledTimes(1);
  });

  it('does not remount the Player when the host claim is released', () => {
    const { getByTestId } = renderWithAudio();
    act(() => { getByTestId('toggle').click(); });
    mountSpy.mockClear();

    act(() => { getByTestId('toggle').click(); });

    expect(mountSpy).toHaveBeenCalledTimes(0);
  });
});

describe('PlayerBridge real Player contract', () => {
  beforeEach(() => {
    mountSpy.mockClear();
    latestPlayerProps = null;
    mediaElement = null;
    mountedContentId = null;
    mountedMediaGeneration = 0;
    appliedShader = null;
    mountedMediaRegistration = null;
    mountedOperationObserver = null;
    beginRendererBoundary = vi.fn((request) => ({ ok: true, operationId: request.operationId }));
  });

  it('holds receiver Add without a Player, then explicit Play loads and mounts exactly once', () => {
    const controller = makeRealController();
    const loadActions = [];
    controller.store.onTransition((_prev, _next, action) => {
      if (action?.type === 'LOAD_ITEM') loadActions.push(action.item.contentId);
    });
    render(<Harness controller={controller} />);

    act(() => {
      expect(applyCommandEnvelope(controller, {
        commandId: 'receiver-add-1',
        command: 'queue',
        params: { op: 'add', contentId: 'plex:held' },
        ts: '2026-09-14T00:00:00.000Z',
      })).toEqual({ ok: true });
    });

    expect(controller.getSnapshot()).toMatchObject({
      state: 'ready', currentItem: null,
      queue: { currentIndex: -1 },
    });
    expect(controller.getSnapshot().queue.items.map((item) => item.contentId)).toEqual(['plex:held']);
    expect(loadActions).toEqual([]);
    expect(latestPlayerProps).toBeNull();
    expect(mountSpy).not.toHaveBeenCalled();

    act(() => {
      expect(applyCommandEnvelope(controller, {
        commandId: 'receiver-play-1',
        command: 'transport',
        params: { action: 'play' },
        ts: '2026-09-14T00:00:01.000Z',
      })).toEqual({ ok: true });
    });

    expect(controller.getSnapshot().currentItem?.contentId).toBe('plex:held');
    expect(controller.getSnapshot().state).toBe('loading');
    expect(loadActions).toEqual(['plex:held']);
    expect(latestPlayerProps.play.contentId).toBe('plex:held');
    expect(mountSpy).toHaveBeenCalledTimes(1);
  });

  it('carries idle adoption into the first renderer mount and attaches its observer without a second request', () => {
    const destination = makeRealController();
    const source = makeRealController();
    source.queue.playNow({ contentId: 'plex:idle-adopt', title: 'Idle adopt', duration: 120, format: 'audio' });
    const adopted = source.portability.snapshotForHandoff();
    render(<Harness controller={destination} />);
    expect(latestPlayerProps).toBeNull();

    act(() => destination.lifecycle.adoptSnapshot(adopted, { autoplay: false }));

    expect(mountSpy).toHaveBeenCalledTimes(1);
    expect(latestPlayerProps.initialRendererOperation).toMatchObject({
      expectedContentId: 'plex:idle-adopt', targetSeconds: 0, autoplay: false,
      source: 'local-adopt_snapshot',
    });
    expect(beginRendererBoundary).toHaveBeenCalledTimes(1);
    expect(beginRendererBoundary).toHaveBeenCalledWith(expect.objectContaining({
      operationId: latestPlayerProps.initialRendererOperation.operationId,
      requiredObserverIds: ['media-player-bridge'],
    }));
  });

  it('enriches missing duration/format from the real progress payload without replacing Player playback identity', () => {
    const controller = makeRealController();
    controller.queue.playNow({ contentId: 'plex:665667', title: 'Disclosure Day', duration: null, format: null });
    render(<Harness controller={controller} />);
    const originalPlay = latestPlayerProps.play;

    act(() => latestPlayerProps.onProgress({
      currentTime: 4.25,
      duration: 5400.5,
      paused: false,
      isSeeking: false,
      stalled: false,
      media: {
        contentId: 'plex:665667',
        title: 'Disclosure Day',
        format: 'video',
        mediaType: 'dash_video',
      },
    }));

    expect(controller.getSnapshot().currentItem).toEqual(expect.objectContaining({
      contentId: 'plex:665667', duration: 5400.5, format: 'video', mediaType: 'dash_video',
    }));
    expect(controller.getSnapshot().queue.items[0]).toEqual(expect.objectContaining({
      contentId: 'plex:665667', duration: 5400.5, format: 'video', mediaType: 'dash_video',
    }));
    expect(latestPlayerProps.play).toBe(originalPlay);
    expect(mountSpy).toHaveBeenCalledTimes(1);
  });

  it('requests one fresh paused boundary on every same-content adoption, including an identical offset', () => {
    const controller = makeRealController();
    controller.queue.playNow({
      contentId: 'plex:665667', title: 'Disclosure Day', duration: 5400, format: 'video',
    });
    mediaElement = document.createElement('video');
    Object.defineProperty(mediaElement, 'currentTime', {
      configurable: true, writable: true, value: 42,
    });
    Object.defineProperty(mediaElement, 'paused', {
      configurable: true, value: true,
    });
    mediaElement.play = vi.fn();
    mountedContentId = 'plex:665667';
    render(<Harness controller={controller} />);
    const adopted = {
      ...controller.getSnapshot(),
      position: 87,
      currentItem: { ...controller.getSnapshot().currentItem },
    };

    act(() => controller.lifecycle.adoptSnapshot(adopted, { autoplay: false }));
    expect(mediaElement.currentTime).toBe(42);
    expect(mediaElement.play).not.toHaveBeenCalled();
    expect(mediaElement.paused).toBe(true);
    expect(beginRendererBoundary).toHaveBeenLastCalledWith(expect.objectContaining({
      expectedContentId: 'plex:665667', targetSeconds: 87, autoplay: false,
      requiredObserverIds: ['media-player-bridge'], source: 'local-adopt_snapshot',
    }));

    mediaElement.currentTime = 120;
    act(() => controller.lifecycle.adoptSnapshot(adopted, { autoplay: false }));
    expect(mediaElement.currentTime).toBe(120);
    expect(beginRendererBoundary).toHaveBeenCalledTimes(2);
    expect(mountSpy).toHaveBeenCalledTimes(1);
  });

  it('requests a fresh autoplay boundary instead of replaying the old node for same-content LOAD', () => {
    const controller = makeRealController();
    const item = {
      contentId: 'plex:665667', title: 'Disclosure Day', duration: 5400, format: 'video',
    };
    controller.queue.playNow(item);
    mediaElement = document.createElement('video');
    Object.defineProperty(mediaElement, 'currentTime', {
      configurable: true, writable: true, value: 42,
    });
    let paused = true;
    Object.defineProperty(mediaElement, 'paused', {
      configurable: true, get: () => paused,
    });
    mediaElement.play = vi.fn(() => {
      paused = false;
      return Promise.resolve();
    });
    mountedContentId = 'plex:665667';
    render(<Harness controller={controller} />);

    act(() => controller.queue.playNow(item));

    expect(mediaElement.currentTime).toBe(42);
    expect(mediaElement.play).not.toHaveBeenCalled();
    expect(mediaElement.paused).toBe(true);
    expect(beginRendererBoundary).toHaveBeenCalledWith(expect.objectContaining({
      expectedContentId: 'plex:665667', targetSeconds: 0, autoplay: true,
      requiredObserverIds: ['media-player-bridge'], source: 'local-load_item',
    }));
    expect(mountSpy).toHaveBeenCalledTimes(1);
  });

  it('does not seek or play the mounted old media during a cross-content queue load', () => {
    const controller = makeRealController();
    controller.queue.playNow({
      contentId: 'plex:old', title: 'Old', duration: 300, format: 'video',
    });
    mediaElement = document.createElement('video');
    Object.defineProperty(mediaElement, 'currentTime', {
      configurable: true, writable: true, value: 42,
    });
    Object.defineProperty(mediaElement, 'paused', {
      configurable: true, value: true,
    });
    mediaElement.play = vi.fn();
    mountedContentId = 'plex:old';
    render(<Harness controller={controller} />);

    act(() => controller.queue.playNow({
      contentId: 'plex:new', title: 'New', duration: 600, format: 'video',
    }));

    expect(mediaElement.currentTime).toBe(42);
    expect(mediaElement.play).not.toHaveBeenCalled();
    expect(beginRendererBoundary).not.toHaveBeenCalled();
    expect(latestPlayerProps.play.contentId).toBe('plex:new');

    // Repeating B while its replacement is still pending must still leave the
    // accessor's actually mounted A alone.
    act(() => controller.queue.playNow({
      contentId: 'plex:new', title: 'New', duration: 600, format: 'video',
    }));
    expect(mediaElement.currentTime).toBe(42);
    expect(mediaElement.play).not.toHaveBeenCalled();

    // Once Player exposes B's native element, an explicit B generation owns
    // that element and must retain the same-content restart behavior.
    const newMediaElement = document.createElement('video');
    Object.defineProperty(newMediaElement, 'currentTime', {
      configurable: true, writable: true, value: 55,
    });
    newMediaElement.play = vi.fn();
    mediaElement = newMediaElement;
    mountedContentId = 'plex:new';
    act(() => controller.queue.playNow({
      contentId: 'plex:new', title: 'New', duration: 600, format: 'video',
    }));
    expect(newMediaElement.currentTime).toBe(55);
    expect(newMediaElement.play).not.toHaveBeenCalled();
    expect(beginRendererBoundary).toHaveBeenCalledWith(expect.objectContaining({
      expectedContentId: 'plex:new', targetSeconds: 0, autoplay: true,
      requiredObserverIds: ['media-player-bridge'], source: 'local-load_item',
    }));
  });

  it('rejects callbacks from the previous generation of the same content ID', () => {
    const controller = makeRealController();
    controller.queue.playNow({
      contentId: 'plex:665667', title: 'Disclosure Day', duration: null, format: 'video',
    });
    render(<Harness controller={controller} />);
    const previousProgress = latestPlayerProps.onProgress;
    const adopted = {
      ...controller.getSnapshot(),
      position: 87,
      currentItem: { ...controller.getSnapshot().currentItem },
    };
    act(() => controller.lifecycle.adoptSnapshot(adopted, { autoplay: false }));

    act(() => previousProgress({
      currentTime: 200,
      duration: 999,
      paused: false,
      stalled: false,
      media: { contentId: 'plex:665667', format: 'video' },
    }));

    expect(controller.position.get().seconds).toBe(87);
    expect(controller.getSnapshot().currentItem.duration).toBeNull();
  });

  it('ignores a late progress callback retained by the previous content item', () => {
    const controller = makeRealController();
    controller.queue.playNow({ contentId: 'plex:old', title: 'Old', duration: null, format: null });
    render(<Harness controller={controller} />);
    const oldProgress = latestPlayerProps.onProgress;

    act(() => controller.queue.playNow({ contentId: 'plex:new', title: 'New', duration: null, format: null }));
    act(() => oldProgress({
      currentTime: 91,
      duration: 999,
      paused: false,
      media: { contentId: 'plex:old', format: 'video' },
    }));

    expect(controller.getSnapshot().currentItem).toEqual(expect.objectContaining({
      contentId: 'plex:new', duration: null, format: null,
    }));
    expect(controller.position.get().seconds).toBe(0);
  });

  it('exposes and observes the Player media accessor used for a DASH shadow-root video', async () => {
    const controller = makeRealController();
    controller.queue.playNow({ contentId: 'plex:665667', title: 'Disclosure Day', duration: null, format: null });
    mediaElement = document.createElement('video');
    Object.defineProperties(mediaElement, {
      duration: { configurable: true, value: 5400 },
      currentTime: { configurable: true, writable: true, value: 12 },
      paused: { configurable: true, value: true },
    });
    mountedContentId = 'plex:665667';

    render(<Harness controller={controller} />);
    expect(controller.getMediaElement()).toBe(mediaElement);

    act(() => mediaElement.dispatchEvent(new Event('loadedmetadata')));
    expect(controller.getSnapshot().currentItem.duration).toBe(5400);
    act(() => mediaElement.dispatchEvent(new Event('pause')));
    expect(controller.getSnapshot().state).toBe('paused');

    Object.defineProperty(mediaElement, 'paused', { configurable: true, value: false });
    act(() => mediaElement.dispatchEvent(new Event('playing')));
    expect(controller.getSnapshot().state).toBe('playing');
  });

  it('restores the paused native visit after Clear Undo instead of adopting Clear\'s zero-position observation', async () => {
    const controller = makeRealController();
    controller.queue.playNow({ contentId: 'plex:disclosure', title: 'Disclosure Day', duration: 120, format: 'video' });
    controller.queue.add({ contentId: 'plex:arrival', title: 'Arrival', duration: 120, format: 'video' });
    const originalVisit = controller.getSnapshot().queue.items[0].queueItemId;
    mediaElement = document.createElement('video');
    Object.defineProperties(mediaElement, {
      currentTime: { configurable: true, writable: true, value: 37 },
      duration: { configurable: true, value: 120 },
      paused: { configurable: true, value: true },
    });
    mountedContentId = 'plex:disclosure';
    render(<Harness controller={controller} />);
    act(() => latestPlayerProps.onProgress({ currentTime: 37, paused: true, isSeeking: false }));
    expect(controller.getSnapshot()).toMatchObject({ state: 'paused', position: 37 });

    await act(async () => {
      expect((await controller.execute({ kind: 'clear', operationId: 'clear-current', tappedAt: Date.now() })).ok).toBe(true);
    });
    // Once Clear unlinks the queue visit, its replacement/native callback may
    // legitimately report zero. Undo must recover the tap-time paused visit,
    // not recapture this post-Clear observation as the prior state.
    mediaElement.currentTime = 0;
    act(() => latestPlayerProps.onProgress({ currentTime: 0, paused: true, isSeeking: false }));
    expect(controller.position.get().seconds).toBe(0);

    await act(async () => { expect((await controller.undo('clear-current')).ok).toBe(true); });
    expect(controller.getSnapshot()).toMatchObject({
      state: 'paused', position: 37,
      currentItem: { contentId: 'plex:disclosure' },
      queue: { items: [expect.objectContaining({ queueItemId: originalVisit }), expect.any(Object)], currentIndex: 0 },
    });
  });

  it('acks an exact operation binding synchronously and publishes only post-playing advance', () => {
    const controller = makeRealController();
    controller.queue.playNow({ contentId: 'plex:operation', title: 'Operation', duration: 90, format: 'audio' });
    const oldNode = document.createElement('audio');
    mediaElement = oldNode;
    mountedContentId = 'plex:operation';
    mountedMediaGeneration = 1;
    render(<Harness controller={controller} />);
    expect(mountedOperationObserver).toBeTypeOf('function');

    const freshNode = document.createElement('audio');
    Object.defineProperties(freshNode, {
      currentTime: { configurable: true, writable: true, value: 12 },
      duration: { configurable: true, value: 90 },
      readyState: { configurable: true, value: 3 },
      paused: { configurable: true, value: false },
      seeking: { configurable: true, value: false },
      ended: { configurable: true, value: false },
      error: { configurable: true, value: null },
    });
    const rendererToken = Object.freeze({ tokenId: 'media-operation-token', node: freshNode });
    mediaElement = freshNode;
    mountedMediaGeneration = 2;
    mountedMediaRegistration = {
      node: freshNode,
      resolvedContentId: 'plex:operation',
      resolvedGeneration: 2,
      rendererToken,
    };
    const binding = {
      operationId: 'media-operation-1', targetSeconds: 12,
      node: freshNode, resolvedGeneration: 2, rendererToken,
    };

    expect(mountedOperationObserver(binding)).toEqual({ ready: true, ...binding });
    freshNode.currentTime = 13;
    act(() => freshNode.dispatchEvent(new Event('timeupdate')));
    expect(controller.portability.getNativeObservation()).toMatchObject({
      operationId: 'media-operation-1', rendererToken, playingObserved: false, advancedObserved: false,
      targetSeekedObserved: false,
    });
    freshNode.currentTime = 10;
    act(() => freshNode.dispatchEvent(new Event('seeking')));
    act(() => freshNode.dispatchEvent(new Event('playing')));
    freshNode.currentTime = 12;
    act(() => freshNode.dispatchEvent(new Event('seeked')));
    expect(controller.portability.getNativeObservation()).toMatchObject({
      targetSeekedObserved: true, playingObserved: false, advancedObserved: false,
    });
    act(() => freshNode.dispatchEvent(new Event('playing')));
    freshNode.currentTime = 14;
    act(() => freshNode.dispatchEvent(new Event('timeupdate')));
    expect(controller.portability.getNativeObservation()).toMatchObject({
      operationId: 'media-operation-1', rendererToken, playingObserved: true, advancedObserved: true,
    });
    oldNode.dispatchEvent(new Event('playing'));
    expect(controller.portability.getNativeObservation().node).toBe(freshNode);
  });

  it('observes the actual Media store generation and ignores pending/retired native nodes', () => {
    vi.useFakeTimers();
    const adoptionSource = createLocalSessionController({
      clientId: 'adoption-source', ownerInstanceId: 'adoption-source-owner',
    });
    adoptionSource.queue.playNow({ contentId: 'plex:a', title: 'A', duration: 180, format: 'video' });
    const controller = makeRealController();
    expect(controller.portability.adopt(adoptionSource.portability.capture().snapshot, { autoplay: false }))
      .toEqual({ ok: true });
    const nodeA = document.createElement('video');
    const nodeB = document.createElement('video');
    for (const [node, time] of [[nodeA, 10], [nodeB, 20]]) {
      Object.defineProperties(node, {
        currentTime: { configurable: true, writable: true, value: time },
        duration: { configurable: true, value: 180 },
        readyState: { configurable: true, value: 3 },
        paused: { configurable: true, value: false },
        seeking: { configurable: true, value: false },
        ended: { configurable: true, value: false },
        error: { configurable: true, value: null },
      });
    }
    mediaElement = nodeA;
    mountedContentId = 'plex:a';
    const view = render(<Harness controller={controller} />);
    const observations = [];
    const unsubscribe = controller.portability.subscribeNative((observation) => observations.push(observation));
    expect(controller.portability.getNativeObservation()).toMatchObject({
      node: nodeA, resolvedContentId: 'plex:a', resolvedGeneration: 0,
      identity: { contentId: 'plex:a', queueItemId: controller.getSnapshot().queue.items[0].queueItemId },
    });
    const stableIdentity = controller.portability.capture().identity;
    const stableNodeGeneration = controller.portability.getNativeObservation().nodeGeneration;
    act(() => {
      controller.onPlayerPositionTick(11, 'plex:a');
      controller.onPlayerObservation('plex:a', { duration: 181 });
      view.getByTestId('toggle').click();
    });
    expect(controller.portability.capture().identity).toEqual(stableIdentity);
    expect(controller.portability.getNativeObservation().nodeGeneration).toBe(stableNodeGeneration);
    expect(mountSpy).toHaveBeenCalledTimes(1);

    const sameContent = controller.portability.capture().snapshot;
    sameContent.position = 40;
    act(() => controller.portability.adopt(sameContent, { autoplay: false }));
    expect(controller.portability.getNativeObservation().identity).toBeNull();
    act(() => vi.advanceTimersByTime(200));
    expect(controller.portability.getNativeObservation().identity).toBeNull();
    mountedMediaGeneration += 1;
    act(() => vi.advanceTimersByTime(200));
    expect(controller.portability.getNativeObservation().identity).toMatchObject({ contentId: 'plex:a' });

    act(() => controller.queue.playNow({ contentId: 'plex:b', title: 'B', duration: 180, format: 'video' }));
    expect(controller.portability.getNativeObservation()).toMatchObject({
      node: nodeA, resolvedContentId: 'plex:a', identity: null,
    });
    expect(controller.portability.capture().snapshot.position).toBe(0);

    mediaElement = nodeB;
    mountedContentId = 'plex:b';
    act(() => vi.advanceTimersByTime(200));
    const resolved = controller.portability.getNativeObservation();
    expect(resolved).toMatchObject({
      node: nodeB, resolvedContentId: 'plex:b', currentTime: 20, duration: 180,
      readyState: 3, paused: false, seeking: false, ended: false,
      playingObserved: false, advancedObserved: false,
      identity: { contentId: 'plex:b', queueItemId: controller.getSnapshot().queue.items[0].queueItemId },
    });
    act(() => nodeB.dispatchEvent(new Event('playing')));
    nodeB.currentTime = 21;
    act(() => nodeB.dispatchEvent(new Event('timeupdate')));
    expect(controller.portability.getNativeObservation()).toMatchObject({
      currentTime: 21, playingObserved: true, advancedObserved: true,
    });

    const count = observations.length;
    act(() => {
      nodeA.dispatchEvent(new Event('playing'));
      nodeA.dispatchEvent(new Event('timeupdate'));
    });
    expect(observations).toHaveLength(count);
    view.unmount();
    act(() => nodeB.dispatchEvent(new Event('pause')));
    expect(observations).toHaveLength(count);
    unsubscribe();
  });

  it('applies adopted playback rate and shader to the stable mounted Media Player', () => {
    const controller = makeRealController();
    controller.queue.playNow({ contentId: 'plex:a', title: 'A', duration: 180, format: 'video' });
    mediaElement = document.createElement('video');
    Object.defineProperties(mediaElement, {
      currentTime: { configurable: true, writable: true, value: 9 },
      playbackRate: { configurable: true, writable: true, value: 1 },
    });
    mountedContentId = 'plex:a';
    const view = render(<Harness controller={controller} />);
    const adopted = controller.portability.capture().snapshot;
    adopted.config = { ...adopted.config, playbackRate: 1.25, shader: 'night' };

    act(() => controller.portability.adopt(adopted, { autoplay: false }));
    expect(mediaElement.playbackRate).toBe(1.25);
    expect(appliedShader).toBe('night');
    expect(mountSpy).toHaveBeenCalledTimes(1);

    act(() => {
      controller.onPlayerObservation('plex:a', { duration: 181 });
      view.getByTestId('toggle').click();
    });
    expect(mediaElement.playbackRate).toBe(1.25);
    expect(appliedShader).toBe('night');
    expect(mountSpy).toHaveBeenCalledTimes(1);
  });

  it('applies local config.setPlaybackRate through the stable Player/native surface', () => {
    const controller = makeRealController();
    controller.queue.playNow({ contentId: 'plex:rate-local', title: 'Rate', duration: 120, format: 'audio' });
    mediaElement = document.createElement('audio');
    Object.defineProperty(mediaElement, 'playbackRate', { configurable: true, writable: true, value: 1 });
    mountedContentId = 'plex:rate-local';
    render(<Harness controller={controller} />);
    expect(mountSpy).toHaveBeenCalledTimes(1);

    act(() => controller.config.setPlaybackRate(1.5));

    expect(controller.getSnapshot().config.playbackRate).toBe(1.5);
    expect(mediaElement.playbackRate).toBe(1.5);
    expect(mountSpy).toHaveBeenCalledTimes(1);
  });

  it('reconciles an actual paused seek completion without waiting for another progress tick', () => {
    const controller = makeRealController();
    controller.queue.playNow({ contentId: 'plex:movie-a', duration: 5400, format: 'video' });
    mediaElement = document.createElement('video');
    Object.defineProperties(mediaElement, {
      duration: { configurable: true, value: 5400 },
      currentTime: { configurable: true, writable: true, value: 257 },
      paused: { configurable: true, value: true },
    });
    mountedContentId = 'plex:movie-a';
    render(<Harness controller={controller} />);
    act(() => latestPlayerProps.onProgress({ currentTime: 257, paused: true, isSeeking: false }));

    act(() => controller.transport.seekAbs(342));
    expect(controller.position.get().seconds).toBe(257);

    // Decoder settles slightly before the requested target. Publish the
    // actual native position, never the requested value.
    mediaElement.currentTime = 341.75;
    act(() => mediaElement.dispatchEvent(new Event('seeked')));
    expect(controller.position.get().seconds).toBe(341.75);
    expect(controller.getSnapshot().state).toBe('paused');
    expect(mountSpy).toHaveBeenCalledTimes(1);
  });

  it('shows native pending seek position without claiming completion or persisting it', () => {
    const controller = makeRealController();
    controller.queue.playNow({ contentId: 'plex:movie-a', duration: 5400, format: 'video' });
    mediaElement = document.createElement('video');
    Object.defineProperties(mediaElement, {
      currentTime: { configurable: true, writable: true, value: 257 },
      paused: { configurable: true, value: true },
      seeking: { configurable: true, value: true },
    });
    mountedContentId = 'plex:movie-a';
    render(<Harness controller={controller} />);
    act(() => latestPlayerProps.onProgress({ currentTime: 257, paused: true, isSeeking: false }));

    act(() => controller.transport.seekAbs(342));
    expect(controller.position.get().seconds).toBe(257);
    // The native decoder accepts its own position before it can decode a
    // frame. Display that evidence, not an optimistic requested target.
    mediaElement.currentTime = 341.75;
    act(() => mediaElement.dispatchEvent(new Event('seeking')));
    expect(controller.position.get().seconds).toBe(341.75);
    expect(controller.getSnapshot().position).toBe(257);
    expect(controller.getSnapshot().state).toBe('paused');
  });

  it('rejects seek completion from the previous source while its replacement is pending', () => {
    const controller = makeRealController();
    controller.queue.playNow({ contentId: 'plex:movie-a', duration: 5400, format: 'video' });
    const oldVideo = document.createElement('video');
    oldVideo.currentTime = 800;
    Object.defineProperty(oldVideo, 'duration', { configurable: true, value: 5400 });
    mediaElement = oldVideo;
    mountedContentId = 'plex:movie-a';
    render(<Harness controller={controller} />);

    act(() => controller.queue.playNow({ contentId: 'plex:movie-b', duration: 3600, format: 'video' }));
    // The new generation's effect can see A until B resolves. Requested
    // content identity alone must not attribute A's seek completion to B.
    act(() => {
      oldVideo.dispatchEvent(new Event('seeking'));
      oldVideo.dispatchEvent(new Event('seeked'));
      oldVideo.dispatchEvent(new Event('durationchange'));
      oldVideo.dispatchEvent(new Event('playing'));
    });
    expect(controller.position.get().seconds).toBe(0);
    expect(controller.getSnapshot().currentItem.duration).toBe(3600);
    expect(controller.getSnapshot().state).toBe('loading');

    // B now owns the accessor, but the native-listener poll has not rebound
    // yet. A late event on A must not read as evidence for B either.
    mediaElement = document.createElement('video');
    mountedContentId = 'plex:movie-b';
    act(() => {
      oldVideo.dispatchEvent(new Event('seeking'));
      oldVideo.dispatchEvent(new Event('seeked'));
      oldVideo.dispatchEvent(new Event('pause'));
    });
    expect(controller.position.get().seconds).toBe(0);
    expect(controller.getSnapshot().state).toBe('loading');
  });

  it('does not claim playing when an unpaused buffering video completes a seek', () => {
    const controller = makeRealController();
    controller.queue.playNow({ contentId: 'plex:movie-a', duration: 5400, format: 'video' });
    mediaElement = document.createElement('video');
    Object.defineProperties(mediaElement, {
      currentTime: { configurable: true, writable: true, value: 257 },
      paused: { configurable: true, value: false },
    });
    mountedContentId = 'plex:movie-a';
    render(<Harness controller={controller} />);
    act(() => mediaElement.dispatchEvent(new Event('waiting')));
    expect(controller.getSnapshot().state).toBe('buffering');

    mediaElement.currentTime = 341.75;
    act(() => mediaElement.dispatchEvent(new Event('seeked')));
    expect(controller.position.get().seconds).toBe(341.75);
    expect(controller.getSnapshot().state).toBe('buffering');
    act(() => mediaElement.dispatchEvent(new Event('playing')));
    expect(controller.getSnapshot().state).toBe('playing');
  });

  // The quality dialog (and the held card's Quality, which opens it) goes
  // through LocalSessionController.quality.setOverrides -> ADOPT_SNAPSHOT.
  // The Player-level flaw of 2026-12-01 (an adoption waiting for an observer
  // nobody named) must not exist here: the bridge names its own observer.
  it('a quality change at 900 s restarts the stream at 900 s through its own observer', () => {
    const controller = makeRealController();
    controller.queue.playNow({ contentId: 'plex:696320', title: 'Chest 1', duration: 2375, format: 'video' });
    controller.onPlayerPositionTick(850);
    mediaElement = document.createElement('video');
    // The element is ahead of the last tick: the element's clock is read.
    Object.defineProperty(mediaElement, 'currentTime', { configurable: true, writable: true, value: 900 });
    Object.defineProperty(mediaElement, 'paused', { configurable: true, value: false });
    mediaElement.play = vi.fn();
    mountedContentId = 'plex:696320';
    render(<Harness controller={controller} />);
    beginRendererBoundary.mockClear();

    let result;
    act(() => { result = controller.quality.setOverrides({ contentId: 'plex:696320', quality: { maxResolution: '480' } }); });
    expect(result).toMatchObject({ ok: true });

    expect(controller.getSnapshot()).toMatchObject({ position: 900, currentItem: { maxResolution: '480' } });
    expect(beginRendererBoundary).toHaveBeenCalledTimes(1);
    expect(beginRendererBoundary).toHaveBeenCalledWith(expect.objectContaining({
      expectedContentId: 'plex:696320', targetSeconds: 900, autoplay: true,
      requiredObserverIds: ['media-player-bridge'], source: 'local-adopt_snapshot',
    }));
    // The Player is handed the new quality, and the same start for a fresh mount.
    expect(latestPlayerProps.play).toMatchObject({ contentId: 'plex:696320', maxResolution: '480', seconds: 900 });
    expect(mountSpy).toHaveBeenCalledTimes(1);
  });
});

describe('PlayerBridge — sleep-timer fade (RQ-STEER-12)', () => {
  it('applies the fade on top of the session volume and never changes the volume setting', async () => {
    vi.useFakeTimers();
    const controller = makeRealController();
    controller.queue.playNow({ contentId: 'plex:fade', title: 'Fade', duration: 600, format: 'audio' });
    controller.config.setVolume(80);
    mediaElement = document.createElement('audio');
    mediaElement.play = () => Promise.resolve();
    mediaElement.pause = () => {};
    render(<Harness controller={controller} />);
    await act(async () => { vi.advanceTimersByTime(50); });
    expect(mediaElement.volume).toBeCloseTo(0.8);
    await act(async () => {
      await controller.sessionControls.setSleepTimer({ minutes: 1 });
      vi.advanceTimersByTime(55_000);
    });
    expect(mediaElement.volume).toBeLessThan(0.8);
    expect(controller.getSnapshot().config.volume).toBe(80);
    await act(async () => { await controller.sessionControls.cancelSleepTimer(); });
    expect(mediaElement.volume).toBeCloseTo(0.8);
    mediaElement = null;
  });
});


describe('PlayerBridge — held natural end replays (duplicate-completion guard)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mediaElement = document.createElement('video');
    mediaElement.play = vi.fn(() => Promise.resolve());
    mediaElement.pause = vi.fn();
    mountedContentId = 'e1';
    completionKeyHeld = false;
    beginRendererBoundary = vi.fn((request) => { completionKeyHeld = false; return { ok: true, operationId: request.operationId }; });
  });

  // What Player.naturalAdvance does for one native end signal.
  const endNaturally = () => {
    if (completionKeyHeld) return 'duplicate';
    completionKeyHeld = true;
    latestPlayerProps.clear();
    return 'dispatched';
  };

  it('ended -> countdown held -> scrub back -> Play -> ended again reaches onPlayerEnded twice', () => {
    const controller = createLocalSessionController({
      clientId: 'bridge-client', randomUuid: () => 'bridge-session',
      sessionControls: { resolveContinuation: async () => [], storage: { getItem: () => null, setItem: () => {} } },
    });
    const ended = vi.spyOn(controller, 'onPlayerEnded');
    const item = (id) => ({ contentId: id, title: id, format: 'video', type: 'episode', duration: 600 });
    controller.queue.playNow(item('e1'));
    controller.queue.add(item('e2'));
    render(<Harness controller={controller} />);
    act(() => controller.store.dispatch({ type: 'PLAYER_STATE', playerState: 'playing' }));

    act(() => { endNaturally(); });
    expect(ended).toHaveBeenCalledTimes(1);
    // The handle / lock screen must not keep saying "playing" at a held end.
    expect(controller.getSnapshot().state).toBe('ended');
    expect(controller.sessionControls.getState().countdown).toBeTruthy();

    act(() => { controller.transport.seekAbs(5); });
    act(() => { controller.transport.play(); });
    expect(controller.sessionControls.getState().countdown).toBeNull();
    act(() => controller.store.dispatch({ type: 'PLAYER_STATE', playerState: 'playing' }));

    let outcome;
    act(() => { outcome = endNaturally(); });
    expect(outcome).toBe('dispatched');
    expect(ended).toHaveBeenCalledTimes(2);
    expect(controller.sessionControls.getState().countdown).toBeTruthy();
  });
});

describe('PlayerBridge — session volume survives the Player resetting the element', () => {
  it('moves the mute setting and metadata listeners to a replacement decoder for the same item', () => {
    vi.useFakeTimers();
    const controller = makeRealController();
    mountedContentId = 'plex:replaced-audio';
    controller.queue.playNow({ contentId: mountedContentId, format: 'audio' });
    controller.config.setVolume(0);
    const retired = document.createElement('audio');
    mediaElement = retired;
    const { unmount } = render(<Harness controller={controller} />);
    expect(retired.volume).toBe(0);

    const replacement = document.createElement('audio');
    mediaElement = replacement;
    act(() => vi.advanceTimersByTime(TIMING.NATIVE_MEDIA_BIND_INTERVAL_MS));
    expect(replacement.volume).toBe(0);

    retired.volume = 1;
    replacement.volume = 1;
    act(() => {
      retired.dispatchEvent(new Event('loadedmetadata'));
      replacement.dispatchEvent(new Event('loadedmetadata'));
    });
    expect(retired.volume).toBe(1);
    expect(replacement.volume).toBe(0);

    unmount();
    replacement.volume = 1;
    replacement.dispatchEvent(new Event('canplay'));
    expect(replacement.volume).toBe(1);
  });

  it('re-applies the session volume when the element loads its metadata (the Player writes volume 1 then)', async () => {
    vi.useFakeTimers();
    const controller = makeRealController();
    controller.queue.playNow({ contentId: 'plex:vol', title: 'Vol', duration: 600, format: 'audio' });
    controller.config.setVolume(50);
    mediaElement = document.createElement('audio');
    mediaElement.play = () => Promise.resolve();
    mediaElement.pause = () => {};
    render(<Harness controller={controller} />);
    await act(async () => { vi.advanceTimersByTime(50); });
    expect(mediaElement.volume).toBeCloseTo(0.5);
    // What the real Player does on loadedmetadata.
    mediaElement.volume = 1;
    await act(async () => { mediaElement.dispatchEvent(new Event('loadedmetadata')); });
    expect(mediaElement.volume).toBeCloseTo(0.5);
    mediaElement.volume = 1;
    await act(async () => { mediaElement.dispatchEvent(new Event('canplay')); });
    expect(mediaElement.volume).toBeCloseTo(0.5);
    // A changed session volume is the new target.
    await act(async () => { controller.config.setVolume(30); vi.advanceTimersByTime(50); });
    mediaElement.volume = 1;
    await act(async () => { mediaElement.dispatchEvent(new Event('loadedmetadata')); });
    expect(mediaElement.volume).toBeCloseTo(0.3);
    mediaElement = null;
  });
});
