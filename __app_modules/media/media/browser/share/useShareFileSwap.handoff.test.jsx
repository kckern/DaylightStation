// The seamless swap as the intro drives it: prepare under the stream, show, grow, THEN re-adopt with the element
// offered to the remount. A preparation that fails is retried later and never falls back to a remount (the
// spinner); a re-adopt refused after the file was shown gives the stream back.
import { renderHook, act, cleanup } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const events = [];
vi.mock('../../../../../frontend/src/lib/logging/singleton.js', () => {
  const log = (level) => (event, data) => events.push({ level, event, data });
  const child = { debug: log('debug'), info: log('info'), warn: log('warn'), error: log('error'), sampled: log('sampled') };
  return { getChildLogger: () => child, default: () => child };
});
vi.mock('../../../../../frontend/src/lib/api.mjs', () => ({ daylightApiResponse: vi.fn(async () => ({ ok: false, status: 404, json: async () => null })) }));

// The state machine is tested on its own (shareFileHandoff.test.js); here each attempt is scripted.
const attempts = [];
vi.mock('./shareFileHandoff.js', () => ({
  createFileHandoff: vi.fn(({ stream, src }) => {
    const element = { classList: { set: new Set(), add(c) { this.set.add(c); }, remove(c) { this.set.delete(c); } } };
    const h = { stream, src, element, trace: ['src'], revert: vi.fn(), follow: vi.fn(), result: null };
    attempts.push(h);
    return h;
  }),
  runFileHandoff: vi.fn((h) => new Promise((resolve) => { h.resolve = resolve; })),
}));

const { useShareFileSwap } = await import('./useShareIntro.jsx');
const { resetFileSwapsForTests, wasSwapped } = await import('./shareFileSwap.js');
const { resetShareFramesForTests, noteFrameShown, frameRecord, SHARE_FRAME_GROW_MS } = await import('./upgradeFrameRules.js');
const { getActionBus, resetActionBus } = await import('../../../../../__capabilities/screen-host/browser/input.mjs');
const { getPlayerSessionRegistry, __resetPlayerSessionRegistryForTests } = await import('../../../../../__capabilities/playback/browser/sessions/playerSessionRegistry.js');
const { createPlayerSessionBridge } = await import('../../../../../__capabilities/playback/browser/sessions/playerSessionBridge.js');
const { takeMediaHandoff, resetMediaHandoffsForTests } = await import('../../../../../__capabilities/playback/browser/player-support/mediaHandoff.js');

const ID = 's000000000001';
const ready = { quickstart: true, fileReady: true, state: 'streaming', fileHeight: 1080 };
const stream = { play: vi.fn(), isConnected: true, currentTime: 79.2, paused: false };
const named = (e) => events.filter((x) => x.event === e);
const reveal = { paused: false, gapMs: 0, driftMs: 8, frameConfirmed: true, prepareMs: 2400 };

let bridge = null;
beforeEach(() => {
  vi.useFakeTimers();
  events.length = 0; attempts.length = 0;
  resetFileSwapsForTests(); resetShareFramesForTests(); resetActionBus(); resetMediaHandoffsForTests(); __resetPlayerSessionRegistryForTests();
  // Registered the way a screen registers its Player: through the real session bridge over a Player handle.
  // (A hand-made registry player with getMediaElement hid that the bridge's adapter had none: on the office the
  // handoff never started and every swap was a remount, 2026-11-29.)
  bridge = createPlayerSessionBridge({
    getPlayerHandle: () => ({
      getMediaElement: () => stream,
      getNowPlaying: () => ({ item: { contentId: 'youtube:abc' }, isQueue: false, queuePosition: null, queueLength: 1 }),
      getCurrentTime: () => stream.currentTime, getDuration: () => 486, getVolume: () => 1, getPlaybackRate: () => 1,
      getQueueSnapshot: () => null,
    }),
    registry: getPlayerSessionRegistry(),
    pollMs: 1000,
  });
  bridge.start();
  vi.advanceTimersByTime(1000);
  expect(getPlayerSessionRegistry().getCurrent()?.player?.getMediaElement?.()).toBe(stream);
  noteFrameShown(ID, Date.now() - 50_000, { contentId: 'youtube:abc' });   // the provisional frame is up
});
afterEach(() => { bridge?.stop(); bridge = null; cleanup(); vi.useRealTimers(); });

describe('the seamless swap', () => {
  it('prepares, shows, grows, and only then re-adopts with the shown element handed to the remount', async () => {
    const asks = [];
    getActionBus().subscribe('media:share-file-ready', (req) => {
      asks.push({ at: Date.now(), offered: takeMediaHandoff(`/api/v1/share/jobs/${ID}/media`) });
      req.result = { swapped: true, fromSrcKind: 'stream', toSrcKind: 'file', position: 80.1, paused: false };
    });
    const { result } = renderHook(() => useShareFileSwap(ID, ready));
    expect(attempts).toHaveLength(1);
    expect(attempts[0].src).toBe(`/api/v1/share/jobs/${ID}/media`);
    expect(attempts[0].element.classList.set.has('player-handoff-element--inset')).toBe(true);   // carries the inset
    expect(asks).toHaveLength(0);                                    // nothing re-adopted while it prepares
    expect(result.current.pending).toBe(true);
    await act(async () => { attempts[0].resolve({ ok: true, reveal }); });
    // Shown: it grows (the inset class goes), the frame lands with the measured gap, the hook says so.
    expect(attempts[0].element.classList.set.has('player-handoff-element--inset')).toBe(false);
    expect(named('share-frame.landed')[0].data).toMatchObject({ jobId: ID, method: 'handoff', gapMs: 0, driftMs: 8, paused: false, timedOut: false });
    expect(frameRecord(ID).landedAt).toBeTruthy();
    expect(result.current.landedAt).toBe(frameRecord(ID).landedAt);
    expect(asks).toHaveLength(0);
    await act(async () => { await vi.advanceTimersByTimeAsync(SHARE_FRAME_GROW_MS); });
    expect(asks).toHaveLength(1);
    expect(asks[0].offered).toBe(attempts[0].element);             // offered BEFORE the re-adopt
    expect(wasSwapped(ID)).toBe(true);
    expect(named('share-intro.file-swap')[0].data).toMatchObject({ method: 'handoff' });
    expect(attempts[0].revert).not.toHaveBeenCalled();
  });

  it('a preparation that fails keeps the stream and is tried again later, never as a remount', async () => {
    let asked = 0;
    getActionBus().subscribe('media:share-file-ready', (req) => { asked += 1; req.result = { swapped: true, position: 1, paused: false }; });
    const { result } = renderHook(() => useShareFileSwap(ID, ready, { handoffRetryMs: 5000, handoffMaxAttempts: 2 }));
    await act(async () => { attempts[0].resolve({ ok: false, reason: 'budget' }); });
    expect(named('share-frame.handoff-failed')[0].data).toMatchObject({ jobId: ID, reason: 'budget', attempt: 1, retryInMs: 5000 });
    expect(asked).toBe(0);
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(attempts).toHaveLength(2);
    await act(async () => { attempts[1].resolve({ ok: false, reason: 'media-error' }); });
    expect(named('share-frame.handoff-failed')[1].data).toMatchObject({ attempt: 2, retryInMs: null });
    expect(result.current.pending).toBe(false);                      // no upgrade coming: the frame goes
    expect(asked).toBe(0);
    expect(wasSwapped(ID)).toBe(false);
  });

  it('a re-adopt refused for good after the file was shown gives the stream back', async () => {
    getActionBus().subscribe('media:share-file-ready', (req) => { req.result = { swapped: false, retry: false, reason: 'not-on-share' }; });
    const { result } = renderHook(() => useShareFileSwap(ID, ready));
    await act(async () => { attempts[0].resolve({ ok: true, reveal }); });
    await act(async () => { await vi.advanceTimersByTimeAsync(SHARE_FRAME_GROW_MS); });
    expect(attempts[0].revert).toHaveBeenCalledWith('not-on-share');
    expect(takeMediaHandoff(`/api/v1/share/jobs/${ID}/media`)).toBeNull();   // the offer was withdrawn
    expect(result.current.pending).toBe(false);
  });

  it('the item going away mid-preparation leaves nothing behind', async () => {
    const { unmount } = renderHook(() => useShareFileSwap(ID, ready));
    await act(async () => { attempts[0].resolve({ ok: true, reveal }); });
    unmount();
    expect(attempts[0].revert).toHaveBeenCalledWith('unmounted');
  });

  it('with no stream element to prepare under, the plain re-adopt', () => {
    __resetPlayerSessionRegistryForTests();
    let asked = 0;
    getActionBus().subscribe('media:share-file-ready', (req) => { asked += 1; req.result = { swapped: true, position: 5, paused: false }; });
    renderHook(() => useShareFileSwap(ID, ready));
    expect(attempts).toHaveLength(0);
    expect(asked).toBe(1);
    expect(named('share-intro.file-swap')[0].data).toMatchObject({ method: 'remount' });
  });
});
