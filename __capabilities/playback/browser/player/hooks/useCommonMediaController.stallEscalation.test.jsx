import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React, { useEffect } from 'react';
import { render, act } from '@testing-library/react';
import { useCommonMediaController } from './useCommonMediaController.js';
import { createRecoveryIdentity, recoverySessionKey } from '../lib/recovery/recoveryIdentity.js';
import * as Logger from '../../../../../frontend/src/lib/logging/Logger.js';
import { createRecoveryLedger, _setSharedLedgerForTests } from '../lib/recoveryLedger.js';
import { registerPlaybackLinkProbe } from '../lib/linkProbe.js';

// The controller logs playback progress to the backend; stub the API client so
// timeupdate-driven logProgress calls can't hit the network (the old version of
// this file leaked one as an unhandled rejection).
vi.mock('../../../../../frontend/src/lib/api.mjs', () => ({
  DaylightAPI: vi.fn(() => Promise.resolve({}))
}));

// Stall-detection timing (mirrors the constants in useCommonMediaController.js).
const SOFT_STALL_MS = 1200;
const HARD_STALL_MS = 8000;
// Soft-check cadence (mirrors STALL_CHECK_INTERVAL_MS). The 2026-07-09 two-phase
// suspicion means a stall is DECLARED one check interval after the first stalled
// verdict (arm → confirming re-sample), so stall-inducing advances below add one
// extra interval.
const STALL_CHECK_INTERVAL_MS = Math.min(500, SOFT_STALL_MS / 3);

// Large cooldown so a prior recorded attempt reliably denies the nudge inside
// a test-driven second episode (real cooldown is 4s with backoff).
const TEST_COOLDOWN_MS = 60000;

const SESSION_KEY = 'session:test-A';

// A stubbed media element getMediaEl() will accept: no shadowRoot, so the hook
// treats the container itself as the media element.
function makeFakeVideo({ currentTime = 100, duration = 1000 } = {}) {
  const listeners = {};
  const el = {
    _ct: currentTime,
    duration,
    paused: false,
    seeking: false,
    ended: false,
    readyState: 4,
    networkState: 2,
    shadowRoot: null,
    buffered: { length: 1, start: () => 0, end: () => duration },
    play: vi.fn(() => Promise.resolve()),
    pause: vi.fn(() => { el.paused = true; }),
    load: vi.fn(),
    getAttribute: () => null,
    setAttribute: () => {},
    removeAttribute: () => {},
    addEventListener: (t, cb) => { (listeners[t] ||= []).push(cb); },
    removeEventListener: (t, cb) => { listeners[t] = (listeners[t] || []).filter(f => f !== cb); },
    getVideoPlaybackQuality: () => ({ totalVideoFrames: 0, droppedVideoFrames: 0 }),
    fire: (t) => { (listeners[t] || []).forEach(cb => cb({ type: t })); }
  };
  Object.defineProperty(el, 'currentTime', { get: () => el._ct, set: (v) => { el._ct = v; } });
  return el;
}

function Harness({ ctrlRef, apiRef, video, recoverySessionKey, recoveryIdentity, onProgress = null, onStallEvidence = null }) {
  const api = useCommonMediaController({
    meta: { assetId: 'plex:1', title: 'T' },
    isVideo: true,
    recoverySessionKey,
    recoveryIdentity,
    onProgress,
    onStallEvidence,
    onController: (c) => { ctrlRef.current = c; }
  });
  apiRef.current = api;
  useEffect(() => { api.containerRef.current = video; }, [api, video]);
  return null;
}

describe('useCommonMediaController stall detection + ledger-gated nudge', () => {
  let events;
  let debugEvents;
  let ledger;
  let requestSpy;

  beforeEach(() => {
    vi.useFakeTimers();
    events = [];
    debugEvents = [];
    const child = {
      info: (e, d) => events.push([e, d]),
      warn: (e, d) => events.push([e, d]),
      error: (e, d) => events.push([e, d]),
      debug: (e, d) => debugEvents.push([e, d]),
      sampled: () => {}
    };
    vi.spyOn(Logger, 'getLogger').mockReturnValue({ ...child, child: () => child, sampled: () => {} });

    // Fresh shared ledger per test with an oversized cooldown (see above).
    // vi.useFakeTimers mocks Date.now, so ledger cooldown math follows the
    // advanced timers.
    ledger = createRecoveryLedger({ cooldownMs: TEST_COOLDOWN_MS });
    requestSpy = vi.spyOn(ledger, 'request');
    _setSharedLedgerForTests(ledger);
  });

  it('keyboard pause and click seek invalidate recovery before mutating native playback', () => {
    const identity = createRecoveryIdentity({ ownerId: 'keyboard-owner' });
    const ctrlRef = { current: null }, apiRef = { current: null };
    const video = makeFakeVideo({ currentTime: 10 });
    const before = identity.getTarget();
    render(<Harness ctrlRef={ctrlRef} apiRef={apiRef} video={video} recoveryIdentity={identity} />);
    act(() => video.fire('durationchange'));
    act(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true })));
    expect(video.paused).toBe(true);
    expect(identity.getTarget().intentRevision).toBe(before.intentRevision + 1);
    const beforeSeek = identity.getTarget();
    act(() => apiRef.current.handleProgressClick({ currentTarget: { getBoundingClientRect: () => ({ left: 0, width: 100 }) }, clientX: 50 }));
    expect(video.currentTime).toBe(500);
    expect(identity.getTarget().intentRevision).toBe(beforeSeek.intentRevision + 1);
  });
  it('reports healthy advancing playback as playing after a buffering episode', () => {
    const ctrlRef = { current: null };
    const apiRef = { current: null };
    const onProgress = vi.fn();
    const video = makeFakeVideo({ currentTime: 10 });
    render(<Harness ctrlRef={ctrlRef} apiRef={apiRef} video={video} onProgress={onProgress} />);

    act(() => { video._ct = 10.5; video.fire('timeupdate'); });

    expect(onProgress).toHaveBeenLastCalledWith(expect.objectContaining({
      currentTime: 10.5, paused: false, isSeeking: false, stalled: false, playing: true,
    }));
  });

  it('publishes the native paused, non-seeking state on seeked without waiting for timeupdate', () => {
    const ctrlRef = { current: null };
    const apiRef = { current: null };
    const onProgress = vi.fn();
    const video = makeFakeVideo({ currentTime: 838 });
    video.paused = true;
    video.seeking = true;
    render(<Harness ctrlRef={ctrlRef} apiRef={apiRef} video={video} onProgress={onProgress} />);

    act(() => {
      video.seeking = false;
      video.fire('seeked');
    });

    expect(onProgress).toHaveBeenLastCalledWith(expect.objectContaining({
      currentTime: 838,
      paused: true,
      isSeeking: false,
      playing: false,
    }));
  });

  afterEach(() => {
    _setSharedLedgerForTests(null);
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  // Arms detection with a progress baseline, then freezes the playhead past softMs.
  function renderStalled({ recoverySessionKey = SESSION_KEY, recoveryIdentity, onStallEvidence = null } = {}) {
    const ctrlRef = { current: null };
    const apiRef = { current: null };
    const video = makeFakeVideo({ currentTime: 100 });
    render(
      <Harness ctrlRef={ctrlRef} apiRef={apiRef} video={video} recoverySessionKey={recoverySessionKey}
        recoveryIdentity={recoveryIdentity} onStallEvidence={onStallEvidence} />
    );
    expect(ctrlRef.current.getMediaEl()).toBe(video);
    act(() => { video._ct = 100.5; video.fire('timeupdate'); video.fire('playing'); });
    act(() => { vi.advanceTimersByTime(SOFT_STALL_MS + STALL_CHECK_INTERVAL_MS + 300); });
    return { ctrlRef, apiRef, video };
  }

  // Drives the stalled player back to genuine forward progress (resolving the
  // episode), then into a fresh soft stall.
  function resumeThenRestall(video, { advanceTo }) {
    act(() => { video.paused = false; video._ct = advanceTo; video.fire('timeupdate'); });
    act(() => { vi.advanceTimersByTime(SOFT_STALL_MS + STALL_CHECK_INTERVAL_MS + 300); });
  }

  const strategiesFired = () =>
    events.filter(([e]) => e === 'playback.recovery-strategy').map(([, d]) => d.strategy);

  const nudgeRequests = () =>
    requestSpy.mock.calls.map(([arg]) => arg).filter((arg) => arg.actor === 'controller-nudge');

  it('flags a soft stall after softMs without playhead progress', () => {
    const { ctrlRef, apiRef } = renderStalled();

    expect(ctrlRef.current.readStallState().status).toBe('stalled');
    expect(apiRef.current.isStalled).toBe(true);
    expect(events.filter(([e]) => e === 'playback.stalled').length).toBe(1);
    // Soft threshold alone must not trigger any recovery strategy or ledger ask yet.
    expect(strategiesFired()).toEqual([]);
    expect(nudgeRequests()).toEqual([]);
  });

  it('auto-fires exactly one ledger-recorded nudge at the hard threshold; a continuous stall never escalates', () => {
    const { video } = renderStalled();

    // Cross the hard threshold: the single auto actuator (nudge) fires.
    act(() => { vi.advanceTimersByTime(HARD_STALL_MS); });
    expect(strategiesFired()).toEqual(['nudge']);
    // The nudge rewound the playhead by 1ms and tried to resume playback.
    expect(video._ct).toBeCloseTo(100.499, 3);
    expect(video.pause).toHaveBeenCalled();
    expect(video.play).toHaveBeenCalled();

    // The nudge went through the shared recovery ledger, scoped to the real
    // playback session key (not the assetId).
    expect(nudgeRequests()).toEqual([
      expect.objectContaining({
        sessionKey: SESSION_KEY,
        actor: 'controller-nudge',
        reason: 'hard-stall-nudge'
      })
    ]);
    expect(ledger.snapshot(SESSION_KEY)?.count).toBe(1);

    // Stall persists: detection early-returns while isStalled, so the hard
    // timer never re-arms — one nudge per episode, no further escalation
    // (the resilience jolt ladder owns everything beyond the nudge).
    act(() => { vi.advanceTimersByTime(60000); });
    expect(strategiesFired()).toEqual(['nudge']);
    expect(nudgeRequests().length).toBe(1);
  });

  it('a starved progressive download is not nudged: a seek cannot conjure bytes, and it spends the recovery budget', () => {
    const { video } = renderStalled();
    // Nothing buffered past the playhead, fetch still open (2026-11-25: Plex
    // fed a workout in bursts; two nudges spent the session cap).
    act(() => { video.buffered = { length: 1, start: () => 0, end: () => 100.55 }; video.readyState = 2; video.networkState = 2; });
    act(() => { vi.advanceTimersByTime(HARD_STALL_MS); });
    expect(strategiesFired()).toEqual([]);
    expect(nudgeRequests()).toEqual([]);
    expect(events.some(([e]) => e === 'playback.nudge-skipped-starved')).toBe(true);
  });

  it('reports each declared stall to the quality ladder and skips the nudge while the ladder owns it (2026-11-27)', () => {
    const onStallEvidence = vi.fn(() => ({ action: 'step', reason: 'lower', suppressNudge: true }));
    renderStalled({ onStallEvidence });
    expect(onStallEvidence).toHaveBeenCalledTimes(1);
    expect(onStallEvidence.mock.calls[0][0]).toEqual(expect.objectContaining({
      atMs: expect.any(Number), currentTime: 100.5, stallDurationMs: expect.any(Number),
    }));
    expect(onStallEvidence.mock.calls[0][0]).toHaveProperty('bufferAheadSec');
    expect(onStallEvidence.mock.calls[0][0]).toHaveProperty('growthRate');
    act(() => { vi.advanceTimersByTime(HARD_STALL_MS); });
    expect(strategiesFired()).toEqual([]);
    expect(nudgeRequests()).toEqual([]);
    expect(events.some(([e, d]) => e === 'playback.nudge-skipped-ladder' && d.ladder === 'step')).toBe(true);
  });

  it('still nudges when the ladder does not own the stall', () => {
    renderStalled({ onStallEvidence: () => ({ action: 'none', reason: 'no-video-encode', suppressNudge: false }) });
    act(() => { vi.advanceTimersByTime(HARD_STALL_MS); });
    expect(strategiesFired()).toEqual(['nudge']);
  });

  it('falls back to the assetId as ledger scope when no session key is threaded', () => {
    renderStalled({ recoverySessionKey: null });
    act(() => { vi.advanceTimersByTime(HARD_STALL_MS); });
    expect(nudgeRequests()).toEqual([
      expect.objectContaining({ sessionKey: 'plex:1', actor: 'controller-nudge' })
    ]);
  });

  it('suppresses the nudge (debug log, no actuation) when the ledger denies by cooldown', () => {
    const { video } = renderStalled();

    // Episode 1: nudge fires and is recorded.
    act(() => { vi.advanceTimersByTime(HARD_STALL_MS); });
    expect(strategiesFired()).toEqual(['nudge']);

    // Progress completes the nudge while retaining incident debit and cooldown.
    // then another actor (e.g. a resilience jolt rung) records an attempt,
    // which cannot bypass the retained cooldown.
    resumeThenRestall(video, { advanceTo: 102 });
    ledger.request({ sessionKey: SESSION_KEY, mountId: 'test-jolt', actor: 'jolt', reason: 'test-prior-recovery' });
    const playCallsBefore = video.play.mock.calls.length;

    // Episode 2 crosses the hard threshold inside the cooldown window:
    // the ledger denies, the nudge must NOT fire.
    act(() => { vi.advanceTimersByTime(SOFT_STALL_MS + STALL_CHECK_INTERVAL_MS + 300); });
    act(() => { vi.advanceTimersByTime(HARD_STALL_MS); });

    expect(strategiesFired()).toEqual(['nudge']); // still just episode 1's
    expect(video.play.mock.calls.length).toBe(playCallsBefore);
    const denied = debugEvents.filter(([e]) => e === 'playback.recovery-denied');
    expect(denied.length).toBe(1);
    expect(denied[0][1]).toMatchObject({ strategy: 'nudge', deniedBy: 'cooldown' });
  });

  it('duration-lost cannot overlap another actor reservation even with bypassCooldown', () => {
    const { video } = renderStalled();

    // A prior recovery (another actor) has an active cooldown window.
    ledger.request({ sessionKey: SESSION_KEY, mountId: 'test-jolt', actor: 'jolt', reason: 'test-prior-recovery' });

    act(() => { video.duration = NaN; });
    act(() => { vi.advanceTimersByTime(HARD_STALL_MS); });

    expect(events.filter(([e]) => e === 'playback.duration-lost').length).toBe(0);
    expect(strategiesFired()).toEqual([]);
    const reinitRequests = requestSpy.mock.calls
      .map(([arg]) => arg)
      .filter((arg) => arg.actor === 'controller-softreinit');
    expect(reinitRequests).toEqual([
      expect.objectContaining({
        sessionKey: SESSION_KEY,
        actor: 'controller-softreinit',
        reason: 'duration-lost',
        bypassCooldown: true
      })
    ]);
    // The softReinit attempt still counts toward the session cap (visibility).
    expect(ledger.snapshot(SESSION_KEY)).toMatchObject({ count: 1, rollingCount: 1 });
  });

  // 2026-10-28: on a 0.3x link a reload's moov fetch outlasted HARD_STALL_MS;
  // treating its NaN duration as "lost" restarted the fetch from zero.
  it('a NaN duration while the header is still loading (readyState 0, LOADING) is not duration-lost — no softReinit', () => {
    const { video } = renderStalled();
    act(() => { video.duration = NaN; video.readyState = 0; video.networkState = 2; });
    act(() => { vi.advanceTimersByTime(HARD_STALL_MS); });
    expect(events.filter(([e]) => e === 'playback.duration-lost').length).toBe(0);
    expect(events.filter(([e]) => e === 'playback.duration-pending-load').length).toBe(1);
    expect(strategiesFired()).toEqual([]);
  });

  it('playback.stalled carries the buffer and link fields', () => {
    renderStalled();
    const stalled = events.find(([e]) => e === 'playback.stalled')?.[1];
    expect(stalled).toEqual(expect.objectContaining({
      bufferAheadSec: expect.any(Number),
      bufferedEndSec: expect.any(Number),
      readyState: 4,
      networkState: 2,
      bufferGrowthSec: expect.any(Number),
    }));
    expect(stalled).toHaveProperty('bufferGrowthRate');
    expect(stalled).toHaveProperty('connection');
  });

  it('a registered link probe answers as a playback.stalled.link row; without one, no row', async () => {
    const off = registerPlaybackLinkProbe(async () => ({ rssi: -78, linkSpeedMbps: 6 }));
    try {
      renderStalled();
      await act(async () => { await Promise.resolve(); await Promise.resolve(); });
      const row = events.find(([e]) => e === 'playback.stalled.link')?.[1];
      expect(row).toEqual(expect.objectContaining({ mediaKey: 'plex:1', link: { rssi: -78, linkSpeedMbps: 6 } }));
    } finally { off(); }
  });

  it('releases a pending nudge when the owner accepts a seek before native progress', () => {
    const identity = createRecoveryIdentity({ ownerId: 'controller' });
    const sessionKey = recoverySessionKey(identity.getTarget());
    renderStalled({ recoverySessionKey: sessionKey, recoveryIdentity: identity });
    act(() => { vi.advanceTimersByTime(HARD_STALL_MS); });
    expect(strategiesFired()).toEqual(['nudge']);
    expect(ledger.snapshot(sessionKey)).toMatchObject({ count: 1, rollingCount: 1, inFlightActionId: expect.any(String) });

    act(() => identity.acceptUserIntent('seek'));
    expect(recoverySessionKey(identity.getTarget())).toBe(sessionKey);
    expect(ledger.snapshot(sessionKey)).toMatchObject({ count: 1, rollingCount: 1, inFlightActionId: null });
  });

  it('genuine forward advance completes its own action while retaining incident history', () => {
    const { ctrlRef, apiRef, video } = renderStalled();

    // Non-advancing timeupdate (nudge / buffer poke) must NOT resolve.
    act(() => { video._ct = 100.5; video.fire('timeupdate'); });
    expect(events.filter(([e]) => e === 'playback.recovery-resolved').length).toBe(0);
    expect(ctrlRef.current.readStallState().status).toBe('stalled');
    expect(ledger.snapshot(SESSION_KEY)?.inFlightActionId ?? null).toBeNull();

    // Escalate past the hard threshold so recovery state is genuinely
    // non-default before the resume: one nudge fires.
    act(() => { vi.advanceTimersByTime(HARD_STALL_MS); });
    expect(strategiesFired()).toEqual(['nudge']);
    expect(ctrlRef.current.readStallState().strategy).toBe('nudge');

    // Genuine forward advance resolves exactly once and completes its own action
    // while retaining shared incident/rolling history. (The nudge's pause()
    // left the fake paused and its play() mock never flips it back, so mark
    // the element playing again — real resumed playback is not paused.)
    act(() => { video.paused = false; video._ct = 102.0; video.fire('timeupdate'); });
    expect(events.filter(([e]) => e === 'playback.recovery-resolved').length).toBe(1);
    expect(ledger.snapshot(SESSION_KEY)).toMatchObject({ count: 1, rollingCount: 1, inFlightActionId: null });
    const snap = ctrlRef.current.readStallState();
    expect(snap.status).toBe('monitoring');
    expect(apiRef.current.isStalled).toBe(false);

    // A fresh stall is detected, but the retained shared cooldown prevents another action.
    act(() => { vi.advanceTimersByTime(SOFT_STALL_MS + STALL_CHECK_INTERVAL_MS + 300); });
    expect(ctrlRef.current.readStallState().status).toBe('stalled');
    act(() => { vi.advanceTimersByTime(HARD_STALL_MS); });
    expect(strategiesFired()).toEqual(['nudge']);
    expect(nudgeRequests().length).toBe(2);
  });

  it('declares a stall only after a confirming re-sample (first stalled verdict arms a suspicion)', () => {
    const ctrlRef = { current: null };
    const apiRef = { current: null };
    const video = makeFakeVideo({ currentTime: 100 });
    render(<Harness ctrlRef={ctrlRef} apiRef={apiRef} video={video} recoverySessionKey={SESSION_KEY} />);
    act(() => { video._ct = 100.5; video.fire('timeupdate'); video.fire('playing'); });

    // 2026-07-09 fix: the first stalled verdict only arms a confirmation
    // re-sample (one check interval later); a starved main-thread clock snaps
    // forward by then, a real stall stays frozen. Nothing declared or logged yet.
    act(() => { vi.advanceTimersByTime(SOFT_STALL_MS + 300); });
    expect(ctrlRef.current.readStallState().status).not.toBe('stalled');
    expect(events.filter(([e]) => e === 'playback.stalled').length).toBe(0);
    expect(nudgeRequests()).toEqual([]);

    // The re-sample still sees a frozen clock → the stall is declared.
    act(() => { vi.advanceTimersByTime(STALL_CHECK_INTERVAL_MS); });
    expect(ctrlRef.current.readStallState().status).toBe('stalled');
    expect(events.filter(([e]) => e === 'playback.stalled').length).toBe(1);

    // Downstream is untouched: the hard threshold still fires one ledger-gated nudge.
    act(() => { vi.advanceTimersByTime(HARD_STALL_MS); });
    expect(strategiesFired()).toEqual(['nudge']);
    expect(nudgeRequests().length).toBe(1);
  });

  it('averts the stall (debug telemetry, no warn) when the playhead jumps before confirmation', () => {
    // Session fs 20260709060200: all 41 false stalls self-healed in <30ms —
    // the clock was starved, not the media. The confirmation window must
    // swallow these and leave a countable debug event behind.
    const ctrlRef = { current: null };
    const apiRef = { current: null };
    const video = makeFakeVideo({ currentTime: 100 });
    render(<Harness ctrlRef={ctrlRef} apiRef={apiRef} video={video} recoverySessionKey={SESSION_KEY} />);
    act(() => { video._ct = 100.5; video.fire('timeupdate'); video.fire('playing'); });

    // Freeze past softMs — suspicion armed, not yet declared.
    act(() => { vi.advanceTimersByTime(SOFT_STALL_MS + 100); });
    expect(ctrlRef.current.readStallState().status).not.toBe('stalled');

    // Main thread unblocks: the clock snaps forward before the re-sample.
    act(() => { video._ct = 104.2; video.fire('timeupdate'); });
    act(() => { vi.advanceTimersByTime(STALL_CHECK_INTERVAL_MS * 3); });

    expect(events.filter(([e]) => e === 'playback.stalled').length).toBe(0);
    const averted = debugEvents.filter(([e]) => e === 'playback.stall_false_positive_averted');
    expect(averted.length).toBe(1);
    expect(averted[0][1].suspectedGapMs).toBeGreaterThanOrEqual(SOFT_STALL_MS);
    expect(averted[0][1].playheadJumpMs).toBe(3700);
    expect(ctrlRef.current.readStallState().status).not.toBe('stalled');
    expect(nudgeRequests()).toEqual([]);
  });

  it('never suspects a stall while the decoder frame counter advances under a frozen clock', () => {
    const ctrlRef = { current: null };
    const apiRef = { current: null };
    const video = makeFakeVideo({ currentTime: 100 });
    // Decoder keeps producing frames even though the main-thread clock is starved.
    let frames = 0;
    video.getVideoPlaybackQuality = () => ({ totalVideoFrames: (frames += 24), droppedVideoFrames: 0 });
    render(<Harness ctrlRef={ctrlRef} apiRef={apiRef} video={video} recoverySessionKey={SESSION_KEY} />);
    act(() => { video._ct = 100.5; video.fire('timeupdate'); video.fire('playing'); });

    // Clock frozen well past softMs (and the hard threshold) while frames advance.
    act(() => { vi.advanceTimersByTime(HARD_STALL_MS + 4000); });

    expect(ctrlRef.current.readStallState().status).not.toBe('stalled');
    expect(events.filter(([e]) => e === 'playback.stalled').length).toBe(0);
    // Frame evidence prevents even a suspicion, so no averted event either.
    expect(debugEvents.filter(([e]) => e === 'playback.stall_false_positive_averted').length).toBe(0);
    expect(nudgeRequests()).toEqual([]);
  });
});
