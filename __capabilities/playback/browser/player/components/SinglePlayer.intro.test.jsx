import React, { useEffect } from 'react';
import { render, screen, act, cleanup } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SinglePlayer } from './SinglePlayer.jsx';
import { fetchMediaInfo } from '../lib/api.js';
import { isIntroCovering, setIntroCovering } from '../../player-support/introCover.js';

/**
 * The intro starts from the play request: while SinglePlayer is still
 * fetching play info (before VideoPlayer exists), a title known to start from
 * the top already shows the scene instead of the spinner. The scene stays one
 * mounted element through the handoff to VideoPlayer's gate.
 */
vi.mock('../lib/api.js', () => ({ fetchMediaInfo: vi.fn() }));

const sceneMounts = { count: 0 };
function Scene({ stage }) {
  useEffect(() => { sceneMounts.count += 1; }, []);
  return <div data-testid="scene" data-stage={stage} />;
}
const introState = { status: 'ready', startSec: 0, calls: [] };
vi.mock('../../presentation.mjs', async (importOriginal) => ({
  ...(await importOriginal()),
  useVideoIntro: (args) => {
    introState.calls.push(args);
    if (!args?.media) return null;
    return { status: introState.status, hold: introState.hold, minHoldMs: 6000, startSec: introState.startSec, resumeOk: introState.resumeOk, holdRequest: introState.holdRequest, abandon: introState.abandon, frame: introState.frame, render: (stage) => <Scene stage={stage} /> };
  },
}));

const video = { host: null };
vi.mock('../renderers/VideoPlayer.jsx', () => ({
  VideoPlayer: ({ introHost, frameInset }) => { video.host = introHost; video.frameInset = frameInset; return <output data-testid="video" />; },
}));
vi.mock('../renderers/AudioPlayer.jsx', () => ({
  AudioPlayer: () => <output data-testid="audio" />,
}));

const PLAY_INFO = { id: 'plex:662169', assetId: 'plex:662169', mediaType: 'dash_video', format: 'dash_video', mediaUrl: '/api/v1/proxy/plex/stream/662169' };

function deferred() {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
}

function play(props = {}) {
  return render(<SinglePlayer contentId="plex:662169" clear={vi.fn()} advance={vi.fn()} {...props} />);
}

describe('SinglePlayer intro from the play request', () => {
  let info;
  beforeEach(() => {
    vi.clearAllMocks();
    Object.assign(introState, { status: 'ready', startSec: 0, resumeOk: false, holdRequest: false, abandon: false, hold: undefined, frame: undefined, calls: [] });
    sceneMounts.count = 0;
    video.host = null;
    info = deferred();
    fetchMediaInfo.mockReturnValue(info.promise);
  });
  afterEach(() => { setIntroCovering(false, 'gate'); setIntroCovering(false, 'host'); setIntroCovering(false, 'frame'); });

  // The frame slot (content-playback.md): a picture inset inside a margin the app draws.
  describe('an intro with a frame', () => {
    const frame = (extra = {}) => ({ inset: true, coversLoading: false, provisional: null, backdrop: <i data-testid="backdrop" />, chrome: <b data-testid="chrome" />, ...extra });

    it('draws the backdrop below the renderer and the chrome above it, and hands the inset to the video', async () => {
      introState.frame = frame();
      const { container } = play();
      await act(async () => { info.resolve(PLAY_INFO); });
      const order = [...container.querySelectorAll('[data-testid]')].map((n) => n.dataset.testid).filter((id) => id !== 'scene');
      expect(order).toEqual(['backdrop', 'video', 'chrome']);
      expect(screen.getByTestId('backdrop').parentElement.className).toBe('player-frame-backdrop');
      expect(screen.getByTestId('chrome').parentElement.className).toBe('player-frame-chrome');
      expect(video.frameInset).toBe(true);
    });

    it('a frame up full-bleed (growing back) is false; no frame is null', async () => {
      introState.frame = frame({ inset: false });
      const a = play();
      await act(async () => { info.resolve(PLAY_INFO); });
      expect(video.frameInset).toBe(false);
      a.unmount();
      introState.frame = undefined;
      info = deferred();
      fetchMediaInfo.mockReturnValue(info.promise);
      play();
      await act(async () => { info.resolve(PLAY_INFO); });
      expect(video.frameInset).toBeNull();
      expect(document.querySelector('.player-frame-backdrop')).toBeNull();
    });

    it('a frame that covers loading (the swap\'s cut) holds the spinner down while it says so', () => {
      introState.status = 'none';
      introState.frame = frame({ coversLoading: true });
      const a = play();
      expect(isIntroCovering()).toBe(true);
      a.unmount();
      expect(isIntroCovering()).toBe(false);
    });

    it('tells the Player the source is provisional (with the progress), and when it no longer is', () => {
      const onProvisional = vi.fn();
      introState.frame = frame({ provisional: { progress: 0.4 } });
      const a = play({ onProvisional });
      expect(onProvisional).toHaveBeenLastCalledWith({ contentId: 'plex:662169', progress: 0.4 });
      introState.frame = frame({ provisional: null });
      a.rerender(<SinglePlayer contentId="plex:662169" clear={vi.fn()} advance={vi.fn()} onProvisional={onProvisional} />);
      expect(onProvisional).toHaveBeenLastCalledWith(null);
    });
  });

  it('shows the scene while play info is still loading, for a title that starts at the top', () => {
    play();
    expect(screen.getByTestId('scene')).toHaveAttribute('data-stage', 'covering');
    expect(isIntroCovering()).toBe(true);
    expect(screen.queryByTestId('video')).toBeNull();
  });

  it('never covers early over a resume or an unknown start', () => {
    introState.startSec = 1200;
    const a = play();
    expect(screen.queryByTestId('scene')).toBeNull();
    a.unmount();
    introState.startSec = null;
    play();
    expect(screen.queryByTestId('scene')).toBeNull();
  });

  it('covers early over a resume after a long absence', () => {
    Object.assign(introState, { startSec: 5520, resumeOk: true });
    play();
    expect(screen.getByTestId('scene')).toHaveAttribute('data-stage', 'covering');
  });

  it('a replayed restart brings the scene back after the gate had said off', async () => {
    play();
    await act(async () => { info.resolve(PLAY_INFO); });
    act(() => video.host.onStage('off'));
    expect(screen.queryByTestId('scene')).toBeNull();
    act(() => video.host.onReplay(1));
    act(() => video.host.onStage('covering'));
    expect(screen.getByTestId('scene')).toHaveAttribute('data-stage', 'covering');
  });

  it('takes an explicit start on the request over the intro read', () => {
    introState.startSec = null;
    const a = play({ seconds: 0 });
    expect(screen.getByTestId('scene')).toBeInTheDocument();
    a.unmount();
    introState.startSec = 0;
    play({ seconds: 3600 });
    expect(screen.queryByTestId('scene')).toBeNull();
  });

  it('does not cover early on a recovery remount', () => {
    play({ remountDiagnostics: { remountClass: 'recovery' } });
    expect(screen.queryByTestId('scene')).toBeNull();
  });

  it('hands the same scene to the gate: one mount from request to rolling', async () => {
    play();
    await act(async () => { info.resolve(PLAY_INFO); });
    expect(screen.getByTestId('video')).toBeInTheDocument();
    expect(video.host.intro.status).toBe('ready');
    expect(video.host.coverStartedAt).toEqual(expect.any(Number));
    act(() => video.host.onStage('waiting'));
    expect(screen.getByTestId('scene')).toHaveAttribute('data-stage', 'covering');
    act(() => video.host.onStage('covering'));
    act(() => video.host.onStage('holding'));
    expect(screen.getByTestId('scene')).toHaveAttribute('data-stage', 'holding');
    act(() => video.host.onStage('playing'));
    expect(screen.getByTestId('scene')).toHaveAttribute('data-stage', 'playing');
    expect(sceneMounts.count).toBe(1);
  });

  it('drops the scene when the gate says off, and a later remount cannot bring it back', async () => {
    play();
    await act(async () => { info.resolve(PLAY_INFO); });
    act(() => video.host.onStage('off'));
    expect(screen.queryByTestId('scene')).toBeNull();
    expect(isIntroCovering()).toBe(false);
    act(() => video.host.onStage('waiting'));
    expect(screen.queryByTestId('scene')).toBeNull();
  });

  it('asks for no intro once play info says the title is audio', async () => {
    play();
    await act(async () => { info.resolve({ ...PLAY_INFO, mediaType: 'audio', format: 'audio' }); });
    expect(screen.getByTestId('audio')).toBeInTheDocument();
    expect(screen.queryByTestId('scene')).toBeNull();
    expect(introState.calls.at(-1)).toEqual({ media: null, isPlex: false });
  });

  it('holds the spinner back while the intro is still deciding', () => {
    vi.useFakeTimers();
    try {
      introState.status = 'pending';
      play();
      expect(screen.queryByTestId('scene')).toBeNull();
      expect(isIntroCovering()).toBe(true);
      act(() => { vi.advanceTimersByTime(1500); });
      expect(isIntroCovering()).toBe(false);
    } finally { vi.useRealTimers(); }
  });

  it('asks the installed intro about any video id, telling it whether it is a Plex key', () => {
    play({ contentId: 'share:s000000000001' });
    expect(introState.calls.at(-1)).toEqual({ media: { assetId: 'share:s000000000001' }, isPlex: false });
  });

  it('passes the item\'s share (its own, or a direct play\'s shareJob) to the intro, and none when it has none', () => {
    play({ contentId: 'youtube:qr0f6t2UbOo', share: { jobId: 's000000000001', playlist: null } });
    expect(introState.calls.at(-1)).toEqual({ media: { assetId: 'youtube:qr0f6t2UbOo', share: { jobId: 's000000000001', playlist: null } }, isPlex: false });
    cleanup();
    play({ contentId: 'youtube:qr0f6t2UbOo', shareJob: 's000000000002' });
    expect(introState.calls.at(-1).media.share).toEqual({ jobId: 's000000000002', playlist: null });
    cleanup();
    play({ contentId: 'youtube:qr0f6t2UbOo' });
    expect(introState.calls.at(-1).media).toEqual({ assetId: 'youtube:qr0f6t2UbOo' });
  });

  it('hands the intro the queue\'s next item when both are of a share (the intro warms it), and nothing otherwise', () => {
    const share = { jobId: null, playlist: { id: 'pl-0a1b2c3d', index: 0 } };
    const nextShare = { jobId: null, playlist: { id: 'pl-0a1b2c3d', index: 1 } };
    play({ contentId: 'youtube:aaaaaaaaaa0', share, nextMedia: { contentId: 'youtube:aaaaaaaaaa1', share: nextShare } });
    expect(introState.calls.at(-1).media.next).toEqual({ contentId: 'youtube:aaaaaaaaaa1', share: nextShare });
    cleanup();
    play({ contentId: 'youtube:aaaaaaaaaa0', share, nextMedia: { contentId: 'plex:1' } });
    expect(introState.calls.at(-1).media).not.toHaveProperty('next');
  });

  it('fetches no play info while the intro holds the request, and fetches once it lets go', () => {
    introState.holdRequest = true;
    const view = play({ contentId: 'share:s000000000001' });
    expect(screen.getByTestId('scene')).toHaveAttribute('data-stage', 'covering');
    expect(fetchMediaInfo).not.toHaveBeenCalled();
    introState.holdRequest = false;
    view.rerender(<SinglePlayer contentId="share:s000000000001" clear={vi.fn()} advance={vi.fn()} />);
    expect(fetchMediaInfo).toHaveBeenCalledTimes(1);
    expect(fetchMediaInfo.mock.calls[0][0].contentId).toBe('share:s000000000001');
  });

  it('tells the Player what the intro holds the request for, and that it let go', () => {
    introState.holdRequest = true;
    introState.hold = { kind: 'share', jobId: 's000000000001', state: 'downloading', progress: 0.25 };
    const onRequestHold = vi.fn();
    const view = render(<SinglePlayer contentId="share:s000000000001" clear={vi.fn()} advance={vi.fn()} onRequestHold={onRequestHold} />);
    expect(onRequestHold).toHaveBeenLastCalledWith({ contentId: 'share:s000000000001', kind: 'share', jobId: 's000000000001', state: 'downloading', progress: 0.25 });
    introState.holdRequest = false;
    introState.hold = { kind: 'share', jobId: 's000000000001', state: 'ready', progress: 1 };
    view.rerender(<SinglePlayer contentId="share:s000000000001" clear={vi.fn()} advance={vi.fn()} onRequestHold={onRequestHold} />);
    expect(onRequestHold).toHaveBeenLastCalledWith(null);
  });

  it('a held request ends with the item: unmounting says it let go', () => {
    introState.holdRequest = true;
    introState.hold = { kind: 'share', jobId: 's000000000001', state: 'downloading', progress: 0 };
    const onRequestHold = vi.fn();
    const view = render(<SinglePlayer contentId="share:s000000000001" clear={vi.fn()} advance={vi.fn()} onRequestHold={onRequestHold} />);
    view.unmount();
    expect(onRequestHold).toHaveBeenLastCalledWith(null);
  });

  it('a title with no held request never reports a hold', () => {
    const onRequestHold = vi.fn();
    play({ onRequestHold });
    expect(onRequestHold.mock.calls.every(([hold]) => hold === null)).toBe(true);
  });

  it('advances past a title its intro abandons, once', () => {
    introState.holdRequest = true;
    introState.abandon = true;
    const advance = vi.fn();
    const view = render(<SinglePlayer contentId="share:s000000000001" clear={vi.fn()} advance={advance} />);
    view.rerender(<SinglePlayer contentId="share:s000000000001" clear={vi.fn()} advance={advance} />);
    expect(advance).toHaveBeenCalledTimes(1);
    expect(fetchMediaInfo).not.toHaveBeenCalled();
  });

  it('a queue the intro says is gone is cleared ONCE, never advanced item by item (no remount storm)', () => {
    introState.holdRequest = true;
    introState.abandon = 'queue';
    const advance = vi.fn();
    const clear = vi.fn();
    const view = render(<SinglePlayer contentId="share:pl-0a1b2c3d:1" clear={clear} advance={advance} />);
    view.rerender(<SinglePlayer contentId="share:pl-0a1b2c3d:1" clear={clear} advance={advance} />);
    expect(clear).toHaveBeenCalledTimes(1);
    expect(advance).not.toHaveBeenCalled();
  });

  it('without a clear, a gone queue still advances (nothing else can end it)', () => {
    introState.holdRequest = true;
    introState.abandon = 'queue';
    const advance = vi.fn();
    render(<SinglePlayer contentId="share:pl-0a1b2c3d:1" advance={advance} />);
    expect(advance).toHaveBeenCalledTimes(1);
  });
});
