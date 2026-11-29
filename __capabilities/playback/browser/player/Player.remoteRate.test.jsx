import React from 'react';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// A remote sets a screen's playback speed: transport `rate` -> media:set-rate
// -> the playback owner's `set-rate` op. Ref: media-app-technical §4.3, §9.2.
const state = vi.hoisted(() => ({ args: null, frame: null, frames: [] }));
vi.mock('./components/SinglePlayer.jsx', () => ({ SinglePlayer: props => { state.frame = props; state.frames.push(props); return <div />; } }));
vi.mock('./hooks/useMediaResilience.js', async original => ({ ...(await original()), useMediaResilience: args => {
  state.args = args;
  return { overlayProps: {}, cancelDeadline: () => {}, requestRecovery: () => {} };
} }));
vi.mock('../../../../frontend/src/lib/api.mjs', () => ({ DaylightAPI: vi.fn().mockRejectedValue(new Error('offline')) }));
import Player from './Player.jsx';
import { getPlayerQueueOpRegistry } from './lib/queueOpRegistry.js';
import { getActionBus } from '../../../../frontend/src/lib/input/ActionBus.js';
import { createPlayerSessionRegistry } from '../sessions/playerSessionRegistry.js';
import { createPlayerSessionBridge } from '../sessions/playerSessionBridge.js';

// Rates are remembered per item in memory: each test uses its own item.
const fresh = (n) => ({ contentId: `share:s00000000010${n}`, format: 'video', mediaType: 'video', duration: 1609, title: `Shared ${n}` });
const share = { contentId: 'share:s000000000001', format: 'video', mediaType: 'video', duration: 1609, title: 'A shared video' };
const film = { contentId: 'plex:662169', format: 'video', mediaType: 'video', duration: 5895, title: 'A film' };
const clip = { contentId: 'files:video/clips/intro.mp4', format: 'video', mediaType: 'video', duration: 60, title: 'Intro' };
const live = { contentId: 'plex-live:news', format: 'hls_video', mediaType: 'hls_video', isLive: true, title: 'News' };
const embed = { contentId: 'youtube:abc', format: 'webview', mediaType: 'webview', title: 'An embed' };

let events;
let unsubs;
beforeEach(() => {
  state.args = null; state.frame = null; state.frames = [];
  events = [];
  const bus = getActionBus();
  unsubs = ['media:session-control-applied', 'command-handler-error'].map(name => bus.subscribe(name, (payload) => events.push({ name, ...payload })));
});
afterEach(() => { unsubs.forEach(u => u?.()); cleanup(); });

const setRate = (value, commandId = 'r1') => act(() => { getPlayerQueueOpRegistry().dispatch({ op: 'set-rate', value, commandId }); });

describe('Player: remote playback rate', () => {
  it.each([['a shared video', share], ['a Plex video', film], ['a file', clip]])('sets the rate on %s and acks it applied', async (_name, item) => {
    const ref = React.createRef();
    render(<Player ref={ref} play={item} clear={() => {}} />);
    await waitFor(() => expect(state.frame?.contentId).toBe(item.contentId));
    setRate(1.5);
    expect(ref.current.getPlaybackRate()).toBe(1.5);
    expect(state.frame.playbackRate).toBe(1.5);
    expect(events).toEqual([{ name: 'media:session-control-applied', commandId: 'r1' }]);
  });

  it('the session snapshot publishes the real rate (config.playbackRate)', async () => {
    const ref = React.createRef();
    const item = fresh(1);
    render(<Player ref={ref} play={item} clear={() => {}} />);
    await waitFor(() => expect(state.frame?.contentId).toBe(item.contentId));
    const bridge = createPlayerSessionBridge({ getPlayerHandle: () => ref.current, registry: createPlayerSessionRegistry() });
    expect(bridge.player.getConfig().playbackRate).toBe(1);
    setRate(1.25);
    expect(bridge.player.getConfig().playbackRate).toBe(1.25);
    bridge.stop();
  });

  it.each([['a live stream', live], ['an embed', embed]])('refuses %s with a plain error and leaves the rate alone', async (_name, item) => {
    const ref = React.createRef();
    render(<Player ref={ref} play={item} clear={() => {}} />);
    await waitFor(() => expect(state.frame?.contentId).toBe(item.contentId));
    setRate(1.5);
    expect(ref.current.getPlaybackRate()).toBe(1);
    expect(events).toEqual([expect.objectContaining({ name: 'command-handler-error', commandId: 'r1', code: 'RATE_UNSUPPORTED' })]);
    expect(events[0].error).toMatch(/speed/i);
  });

  // Only a native video or audio renderer applies a rate; a readalong
  // scroller, a singalong, an image or an app would ignore it while the ack
  // said it applied.
  it.each([
    ['a readalong chapter', { contentId: 'readalong:scripture/nt/nirv/26046', format: 'readalong', mediaType: 'audio', duration: 300, title: 'John 1' }],
    ['a singalong', { contentId: 'singalong:hymn/2', format: 'singalong', mediaType: 'audio', duration: 180, title: 'Hymn' }],
    ['an image', { contentId: 'immich:p', format: 'image', mediaType: 'image', title: 'Photo' }],
  ])('refuses %s (no native renderer applies a rate)', async (_name, item) => {
    const ref = React.createRef();
    render(<Player ref={ref} play={item} clear={() => {}} />);
    await waitFor(() => expect(state.frame?.contentId).toBe(item.contentId));
    setRate(1.5);
    expect(ref.current.getPlaybackRate()).toBe(1);
    expect(events).toEqual([expect.objectContaining({ name: 'command-handler-error', code: 'RATE_UNSUPPORTED', error: "Playback speed can't change for this item" })]);
  });

  it('refuses a rate off the contract (a bad value never reaches the element)', async () => {
    const ref = React.createRef();
    const item = fresh(2);
    render(<Player ref={ref} play={item} clear={() => {}} />);
    await waitFor(() => expect(state.frame?.contentId).toBe(item.contentId));
    setRate(7);
    expect(ref.current.getPlaybackRate()).toBe(1);
    expect(events).toEqual([expect.objectContaining({ name: 'command-handler-error', code: 'INVALID_RATE' })]);
  });

  it('keeps the rate across a recovery remount of the same item, and starts the next item at its own rate', async () => {
    const ref = React.createRef();
    const item = fresh(3);
    const next = { ...film, contentId: 'plex:662170' };
    render(<Player ref={ref} play={[item, next]} clear={() => {}} />);
    await waitFor(() => expect(state.frame?.contentId).toBe(item.contentId));
    setRate(1.5);
    const before = state.frames.length;
    act(() => state.args.onReload({ reason: 'stall-recovery', target: ref.current.getRecoveryTarget() }));
    await waitFor(() => expect(state.frames.length).toBeGreaterThan(before));
    expect(state.frame.contentId).toBe(item.contentId);
    expect(state.frame.playbackRate).toBe(1.5);
    expect(ref.current.getPlaybackRate()).toBe(1.5);

    act(() => ref.current.advance());
    await waitFor(() => expect(state.frame?.contentId).toBe(next.contentId));
    expect(state.frame.playbackRate).toBe(1);
    expect(ref.current.getPlaybackRate()).toBe(1);
  });
});
