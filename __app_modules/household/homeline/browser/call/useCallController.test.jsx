// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  api: vi.fn(), onSignalEvent: null,
  signaling: { send: vi.fn(() => true), restartIce: vi.fn(), rebuild: vi.fn() },
  health: { audio: false, video: false, verified: false },
}));
vi.mock("../../../../../frontend/src/lib/api.mjs", () => ({ DaylightAPI: mocks.api }));
vi.mock("../../../../../frontend/src/lib/logging/Logger.js", () => ({ default: () => ({
  child: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}) }));
vi.mock("./useCallSignaling.js", () => ({
  useCallSignaling: options => { mocks.onSignalEvent = options.onEvent; return mocks.signaling; },
}));
vi.mock("../../../../../frontend/src/modules/Input/hooks/useMediaHealth.js", () => ({ useMediaHealth: () => mocks.health }));

import { useCallController } from "./useCallController.js";

const deferred = () => { let resolve; let reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
const peer = () => ({
  pcRef: { current: null }, reset: vi.fn(), connectionState: 'new',
  remoteStream: null, onIceCandidate: vi.fn(),
});
const flush = async () => act(async () => { await Promise.resolve(); await Promise.resolve(); });

describe('useCallController cancellation and budgets', () => {
  beforeEach(() => {
    vi.useFakeTimers(); mocks.api.mockReset(); mocks.signaling.send.mockClear();
    mocks.signaling.rebuild.mockReset(); mocks.signaling.restartIce.mockReset();
    mocks.health = { audio: false, video: false, verified: false };
    sessionStorage.clear();
    vi.stubGlobal('crypto', { randomUUID: vi.fn(() => `id-${Math.random()}`) });
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  const reserveBody = { callId: 'call-1', attemptId: 'attempt', dispatchId: 'dispatch-1',
    topic: 'homeline-call:call-1', phoneCredential: 'credential' };

  async function startToProbe(result, target = { id: 'tv' }) {
    await flush();
    await act(async () => { result.current.start(target); });
    await flush();
    expect(result.current.state.value).toBe('probing');
  }

  it('ends a late reservation without opening signaling after the caller cancels', async () => {
    const reserve = deferred();
    mocks.api.mockImplementation(path => path.endsWith('/end') ? Promise.resolve({ ok: true }) : reserve.promise);
    const localPeer = peer();
    const { result } = renderHook(() => useCallController({ peer: localPeer, mediaStatus: 'ready',
      remoteVideoRef: { current: null } }));
    await act(async () => result.current.start({ id: 'tv' }));
    const resets = localPeer.reset.mock.calls.length;
    act(() => result.current.end('user_cancelled'));
    expect(localPeer.reset.mock.calls.length).toBeGreaterThan(resets);
    await act(async () => reserve.resolve(reserveBody));
    expect(mocks.api).toHaveBeenCalledWith('api/v1/homeline/calls/call-1/end',
      { reason: 'user_cancelled' }, 'POST', expect.objectContaining({ keepalive: true }));
    expect(result.current.state.value).toBe('ended');
    expect(sessionStorage.getItem('homeline.activeCall')).toBeNull();
  });

  it('releases a failed negotiation once and lets the same TV take the next call', async () => {
    const release = deferred();
    let lease = null;
    let reservations = 0;
    mocks.api.mockImplementation(async path => {
      if (path.endsWith('/end')) {
        await release.promise;
        lease = null;
        return { ok: true };
      }
      if (lease) throw Object.assign(new Error('busy'), { status: 409 });
      lease = `call-${++reservations}`;
      return { ...reserveBody, callId: lease };
    });
    const localPeer = peer();
    const { result } = renderHook(() => useCallController({ peer: localPeer, mediaStatus: 'ready',
      remoteVideoRef: { current: null } }));
    await startToProbe(result);
    act(() => mocks.onSignalEvent({ type: 'tv-ready' }));
    localPeer.reset.mockClear();
    act(() => mocks.onSignalEvent({ type: 'error', error: new Error('offer failed') }));
    expect(result.current.state).toMatchObject({ value: 'failed', error: 'offer failed' });
    expect(localPeer.reset).toHaveBeenCalledOnce();
    expect(sessionStorage.getItem('homeline.activeCall')).toBeNull();
    act(() => result.current.end('left_call'));
    act(() => result.current.dismiss());
    await act(async () => result.current.start({ id: 'tv' }));
    expect(result.current.state.value).toBe('reserving');
    expect(mocks.api.mock.calls.filter(([path]) => path.endsWith('/end'))).toHaveLength(1);
    await act(async () => release.resolve());
    expect(result.current.state).toMatchObject({ value: 'probing', callId: 'call-2' });
  });

  it('cancels during probe without starting a wake', async () => {
    mocks.api.mockImplementation(async path => path.endsWith('/end') ? { ok: true } : reserveBody);
    const localPeer = peer();
    const { result } = renderHook(() => useCallController({ peer: localPeer, mediaStatus: 'ready', retryLocalMedia: vi.fn(), remoteVideoRef: { current: null } }));
    await startToProbe(result);
    await act(async () => { result.current.end('user_cancelled'); }); await flush();
    await act(async () => { vi.advanceTimersByTime(2_100); });
    expect(result.current.state.value).toBe('ended');
    expect(mocks.api.mock.calls.some(([path]) => path.endsWith('/wake'))).toBe(false);
  });

  it('aborts wake work and rejects its late completion after cancellation', async () => {
    const wake = deferred();
    mocks.api.mockImplementation((path, _body, _method, options) => {
      if (path.endsWith('/wake')) { wake.signal = options.signal; return wake.promise; }
      if (path.endsWith('/end')) return Promise.resolve({ ok: true });
      return Promise.resolve(reserveBody);
    });
    const localPeer = peer();
    const { result } = renderHook(() => useCallController({ peer: localPeer, mediaStatus: 'ready', retryLocalMedia: vi.fn(), remoteVideoRef: { current: null } }));
    await startToProbe(result);
    await act(async () => { vi.advanceTimersByTime(2_000); }); await flush();
    expect(result.current.state.value).toBe('waking');
    await act(async () => { result.current.end('user_cancelled'); }); await flush();
    expect(wake.signal.aborted).toBe(true);
    await act(async () => { wake.resolve({ ok: true, coldWake: true }); }); await flush();
    expect(result.current.state.value).toBe('ended');
    expect(localPeer.reset).toHaveBeenCalled();
  });

  it('runs the single automatic soft recovery after the initial wake dispatch fails', async () => {
    mocks.api.mockImplementation((path, body) => {
      if (path.endsWith('/wake')) return Promise.reject(new Error('wake failed'));
      if (path.endsWith('/recover') && body.level === 'soft') return Promise.resolve({ ok: true, coldWake: false });
      if (path.endsWith('/end')) return Promise.resolve({ ok: true });
      return Promise.resolve(reserveBody);
    });
    const { result } = renderHook(() => useCallController({ peer: peer(), mediaStatus: 'ready',
      retryLocalMedia: vi.fn(), remoteVideoRef: { current: null } }));
    await startToProbe(result);
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); }); await flush(); await flush();
    expect(result.current.state).toMatchObject({ value: 'waiting_tv', recoveryCount: 1 });
    expect(mocks.api.mock.calls.filter(([path]) => path.endsWith('/wake'))).toHaveLength(1);
    expect(mocks.api.mock.calls.filter(([path]) => path.endsWith('/recover'))).toHaveLength(1);
  });

  it('cancels an in-flight automatic soft recovery and ignores its late result', async () => {
    const recovery = deferred();
    mocks.api.mockImplementation((path, body, _method, options) => {
      if (path.endsWith('/recover') && body.level === 'soft') { recovery.signal = options.signal; return recovery.promise; }
      if (path.endsWith('/wake')) return Promise.resolve({ ok: true, coldWake: false });
      if (path.endsWith('/end')) return Promise.resolve({ ok: true });
      return Promise.resolve(reserveBody);
    });
    const { result } = renderHook(() => useCallController({ peer: peer(), mediaStatus: 'ready',
      retryLocalMedia: vi.fn(), remoteVideoRef: { current: null } }));
    await startToProbe(result);
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); }); await flush();
    expect(result.current.state.value).toBe('waiting_tv');
    await act(async () => { await vi.advanceTimersByTimeAsync(45_000); }); await flush();
    expect(result.current.state).toMatchObject({ value: 'waking', reason: 'soft_recovery' });
    act(() => result.current.end('cancel_soft')); await flush();
    expect(recovery.signal.aborted).toBe(true);
    recovery.resolve({ ok: true, coldWake: false }); await flush();
    expect(result.current.state.value).toBe('ended');
  });

  it('cancels a confirmed hard recovery and ignores its late result', async () => {
    const hardRecovery = deferred();
    mocks.api.mockImplementation((path, body, _method, options) => {
      if (path.endsWith('/recover') && body.level === 'hard') { hardRecovery.signal = options.signal; return hardRecovery.promise; }
      if (path.endsWith('/recover')) return Promise.resolve({ ok: true, coldWake: false });
      if (path.endsWith('/wake')) return Promise.resolve({ ok: true, coldWake: false });
      if (path.endsWith('/end')) return Promise.resolve({ ok: true });
      return Promise.resolve(reserveBody);
    });
    const { result } = renderHook(() => useCallController({ peer: peer(), mediaStatus: 'ready',
      retryLocalMedia: vi.fn(), remoteVideoRef: { current: null } }));
    await startToProbe(result);
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); }); await flush();
    await act(async () => { await vi.advanceTimersByTimeAsync(45_000); }); await flush();
    expect(result.current.state).toMatchObject({ value: 'waiting_tv', recoveryCount: 1 });
    await act(async () => { await vi.advanceTimersByTimeAsync(45_000); });
    expect(result.current.state.value).toBe('recovery_prompt');
    act(() => result.current.dispatch({ type: 'HARD_RECOVERY', attemptId: result.current.state.attemptId })); await flush();
    expect(result.current.state).toMatchObject({ value: 'waking', reason: 'hard_recovery' });
    act(() => result.current.end('cancel_hard')); await flush();
    expect(hardRecovery.signal.aborted).toBe(true);
    hardRecovery.resolve({ ok: true, coldWake: true }); await flush();
    expect(result.current.state.value).toBe('ended');
  });

  it('keeps the lease in a user-controlled prompt when automatic soft recovery fails', async () => {
    mocks.api.mockImplementation((path, body) => {
      if (path.endsWith('/recover') && body.level === 'soft') return Promise.reject(new Error('reload failed'));
      if (path.endsWith('/wake')) return Promise.resolve({ ok: true, coldWake: false });
      if (path.endsWith('/end')) return Promise.resolve({ ok: true });
      return Promise.resolve(reserveBody);
    });
    const { result } = renderHook(() => useCallController({ peer: peer(), mediaStatus: 'ready',
      retryLocalMedia: vi.fn(), remoteVideoRef: { current: null } }));
    await startToProbe(result);
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); }); await flush();
    await act(async () => { await vi.advanceTimersByTimeAsync(45_000); }); await flush();
    expect(result.current.state).toMatchObject({ value: 'recovery_prompt', reason: 'recovery_exhausted' });
    expect(mocks.api.mock.calls.some(([path]) => path.endsWith('/end'))).toBe(false);
  });

  it('turns a busy lease into an occupied state with no automatic retry', async () => {
    mocks.api.mockRejectedValue(Object.assign(new Error('busy'), { status: 409 }));
    const { result } = renderHook(() => useCallController({ peer: peer(), mediaStatus: 'ready', retryLocalMedia: vi.fn(), remoteVideoRef: { current: null } }));
    await flush();
    await act(async () => { result.current.start({ id: 'tv' }); }); await flush();
    expect(result.current.state.value).toBe('occupied');
    await act(async () => { vi.advanceTimersByTime(180_000); });
    expect(mocks.api).toHaveBeenCalledTimes(1);
  });

  it('leaves a reservation failure terminal until the user explicitly retries', async () => {
    mocks.api.mockRejectedValue(Object.assign(new Error('backend unavailable'), { status: 503 }));
    const { result } = renderHook(() => useCallController({ peer: peer(), mediaStatus: 'ready',
      retryLocalMedia: vi.fn(), remoteVideoRef: { current: null } }));
    await flush();
    await act(async () => { result.current.start({ id: 'tv' }); }); await flush();
    expect(result.current.state).toMatchObject({ value: 'failed', reason: 'reservation_failed' });
    await act(async () => { await vi.advanceTimersByTimeAsync(180_000); });
    expect(mocks.api).toHaveBeenCalledTimes(1);
  });

  it.each([
    [401, 'off_network', 'home network'],
    [403, 'call_forbidden', 'not allowed'],
  ])('maps caller access failure %s to actionable copy', async (status, reason, copy) => {
    mocks.api.mockRejectedValue(Object.assign(new Error('raw response'), { status }));
    const { result } = renderHook(() => useCallController({ peer: peer(), mediaStatus: 'ready',
      retryLocalMedia: vi.fn(), remoteVideoRef: { current: null } }));
    await flush();
    await act(async () => { result.current.start({ id: 'tv' }); }); await flush();
    expect(result.current.state).toMatchObject({ value: 'failed', reason });
    expect(result.current.state.error).toMatch(new RegExp(copy));
  });

  it('resumes the same call and stores only refresh identifiers', async () => {
    mocks.api.mockResolvedValue({ ...reserveBody, phonePeerId: 'phone-1', phoneCredential: 'rotated' });
    const { result } = renderHook(() => useCallController({ peer: peer(), mediaStatus: 'ready', retryLocalMedia: vi.fn(), remoteVideoRef: { current: null } }));
    await flush();
    await act(async () => { result.current.resume({ id: 'tv' }, 'call-1'); }); await flush();
    expect(mocks.api.mock.calls[0][0]).toContain('/calls/call-1/resume');
    expect(JSON.parse(sessionStorage.getItem('homeline.activeCall'))).toEqual({ callId: 'call-1', deviceId: 'tv' });
    expect(sessionStorage.getItem('homeline.activeCall')).not.toContain('rotated');
  });

  it('cancels signaling immediately and ignores late signaling events', async () => {
    mocks.api.mockImplementation(async path => path.endsWith('/end') ? { ok: true } : reserveBody);
    const { result } = renderHook(() => useCallController({ peer: peer(), mediaStatus: 'ready', retryLocalMedia: vi.fn(), remoteVideoRef: { current: null } }));
    await startToProbe(result);
    act(() => mocks.onSignalEvent({ type: 'tv-ready' }));
    expect(result.current.state.value).toBe('negotiating');
    act(() => result.current.end('user_cancelled')); await flush();
    expect(mocks.signaling.send).toHaveBeenCalledWith('hangup', { reason: 'user_cancelled' });
    act(() => mocks.onSignalEvent({ type: 'answered' }));
    expect(result.current.state.value).toBe('ended');
  });

  it('reloads the TV once when negotiation stalls, then prompts with tv_no_answer', async () => {
    mocks.api.mockImplementation(async path => path.endsWith('/end') ? { ok: true }
      : path.endsWith('/recover') ? { coldWake: false } : reserveBody);
    const { result } = renderHook(() => useCallController({ peer: peer(), mediaStatus: 'ready', retryLocalMedia: vi.fn(), remoteVideoRef: { current: null } }));
    await startToProbe(result);
    act(() => mocks.onSignalEvent({ type: 'tv-ready' }));
    expect(result.current.state.value).toBe('negotiating');
    await act(async () => { await vi.advanceTimersByTimeAsync(19_999); });
    expect(result.current.state.value).toBe('negotiating');
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(mocks.api).toHaveBeenCalledWith('api/v1/homeline/calls/call-1/recover', { level: 'soft' }, 'POST', expect.anything());
    await flush();
    expect(result.current.state).toMatchObject({ value: 'waiting_tv', recoveryCount: 1 });
    act(() => mocks.onSignalEvent({ type: 'tv-ready' }));
    expect(result.current.state.value).toBe('negotiating');
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
    expect(result.current.state).toMatchObject({ value: 'recovery_prompt', reason: 'tv_no_answer' });
    expect(mocks.api.mock.calls.filter(([path]) => path.endsWith('/recover'))).toHaveLength(1);
  });

  it('keeps its timers and peer when the peer object changes identity mid-negotiation', async () => {
    // Building the offer calls setRemoteStream, which hands useWebRTCPeer a new
    // `peer` object. That must not trip the unmount cleanup: it aborted work,
    // cleared every timer and closed the half-built peer connection, which is
    // why no phone offer ever reached the server (2026-09-08).
    mocks.api.mockImplementation(async path => path.endsWith('/end') ? { ok: true }
      : path.endsWith('/recover') ? { coldWake: false } : reserveBody);
    const first = peer();
    const { result, rerender } = renderHook(({ peer: p }) => useCallController({ peer: p, mediaStatus: 'ready', retryLocalMedia: vi.fn(), remoteVideoRef: { current: null } }),
      { initialProps: { peer: first } });
    await startToProbe(result);
    act(() => mocks.onSignalEvent({ type: 'tv-ready' }));
    expect(result.current.state.value).toBe('negotiating');
    first.reset.mockClear();
    const second = { ...first, remoteStream: {} };
    rerender({ peer: second });
    expect(first.reset).not.toHaveBeenCalled();
    expect(second.reset).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
    expect(mocks.api).toHaveBeenCalledWith('api/v1/homeline/calls/call-1/recover', { level: 'soft' }, 'POST', expect.anything());
  });

  it('reports verified media to the server once, not on every 2s poll', async () => {
    mocks.api.mockImplementation(async path => path.endsWith('/end') ? { ok: true } : reserveBody);
    const { result, rerender } = renderHook(() => useCallController({ peer: peer(), mediaStatus: 'ready', retryLocalMedia: vi.fn(), remoteVideoRef: { current: null } }));
    await startToProbe(result);
    act(() => mocks.onSignalEvent({ type: 'tv-ready' }));
    act(() => mocks.onSignalEvent({ type: 'answered' }));
    mocks.health = { audio: true, video: true, verified: true }; rerender();
    mocks.health = { audio: true, video: true, verified: true }; rerender();
    mocks.health = { audio: true, video: true, verified: true }; rerender();
    expect(result.current.state.value).toBe('connected');
    expect(mocks.signaling.send.mock.calls.filter(([type]) => type === 'media-verified')).toHaveLength(1);
    mocks.health = { audio: true, video: false, verified: true }; rerender();
    expect(mocks.signaling.send.mock.calls.filter(([type]) => type === 'media-verified')).toHaveLength(2);
  });

  it('cancels the negotiate clock once the TV answers', async () => {
    mocks.api.mockImplementation(async path => path.endsWith('/end') ? { ok: true } : reserveBody);
    const { result } = renderHook(() => useCallController({ peer: peer(), mediaStatus: 'ready', retryLocalMedia: vi.fn(), remoteVideoRef: { current: null } }));
    await startToProbe(result);
    act(() => mocks.onSignalEvent({ type: 'tv-ready' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    act(() => mocks.onSignalEvent({ type: 'answered' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(result.current.state.value).toBe('verifying_media');
    expect(mocks.api.mock.calls.some(([path]) => path.endsWith('/recover'))).toBe(false);
  });

  it('files a hangup during negotiation as the caller\'s own reason, never a timeout', async () => {
    mocks.api.mockImplementation(async path => path.endsWith('/end') ? { ok: true } : reserveBody);
    const { result } = renderHook(() => useCallController({ peer: peer(), mediaStatus: 'ready', retryLocalMedia: vi.fn(), remoteVideoRef: { current: null } }));
    await startToProbe(result);
    act(() => mocks.onSignalEvent({ type: 'tv-ready' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    act(() => result.current.end('user_cancelled')); await flush();
    expect(mocks.api).toHaveBeenCalledWith('api/v1/homeline/calls/call-1/end', { reason: 'user_cancelled' }, 'POST', expect.objectContaining({ keepalive: true }));
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(result.current.state.value).toBe('ended');
    expect(mocks.api.mock.calls.some(([path]) => path.endsWith('/recover'))).toBe(false);
  });

  it('runs the bounded 5s grace, one ICE restart, one rebuild, then prompts', async () => {
    mocks.api.mockImplementation(async path => path.endsWith('/end') ? { ok: true } : reserveBody);
    const localPeer = peer(); localPeer.pcRef.current = { connectionState: 'disconnected' };
    const props = { connectionState: 'new' };
    const { result, rerender } = renderHook(({ connectionState }) => useCallController({
      peer: { ...localPeer, connectionState }, mediaStatus: 'ready', retryLocalMedia: vi.fn(), remoteVideoRef: { current: null },
    }), { initialProps: props });
    await startToProbe(result);
    act(() => result.current.dispatch({ type: 'TV_READY', attemptId: result.current.state.attemptId }));
    act(() => result.current.dispatch({ type: 'ANSWERED', attemptId: result.current.state.attemptId }));
    act(() => result.current.dispatch({ type: 'MEDIA_HEALTH', attemptId: result.current.state.attemptId, audio: true, video: true }));
    rerender({ connectionState: 'disconnected' });
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(mocks.signaling.restartIce).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(mocks.signaling.rebuild).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
    expect(result.current.state.value).toBe('recovery_prompt');
    expect(mocks.signaling.restartIce).toHaveBeenCalledTimes(1);
    expect(mocks.signaling.rebuild).toHaveBeenCalledTimes(1);
  });

  it('serializes manual media recovery and applies its rebuild deadline', async () => {
    mocks.api.mockImplementation(async path => path.endsWith('/end') ? { ok: true } : reserveBody);
    const localPeer = peer(); localPeer.pcRef.current = { connectionState: 'disconnected' };
    const retryLocalMedia = vi.fn(async () => {});
    mocks.signaling.rebuild.mockResolvedValueOnce(1);
    const { result } = renderHook(() => useCallController({ peer: localPeer, mediaStatus: 'ready',
      retryLocalMedia, remoteVideoRef: { current: null } }));
    await startToProbe(result);
    act(() => result.current.dispatch({ type: 'TV_READY', attemptId: result.current.state.attemptId }));
    act(() => result.current.dispatch({ type: 'ANSWERED', attemptId: result.current.state.attemptId }));
    act(() => result.current.dispatch({ type: 'MEDIA_HEALTH', attemptId: result.current.state.attemptId,
      audio: true, video: false }));
    await act(async () => {
      const first = result.current.retryMedia();
      const second = result.current.retryMedia();
      await Promise.all([first, second]);
    });
    expect(retryLocalMedia).toHaveBeenCalledTimes(1);
    expect(mocks.signaling.rebuild).toHaveBeenCalledTimes(1);
    expect(result.current.state.peerRevision).toBe(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
    expect(result.current.state.value).toBe('recovery_prompt');
  });

  it('does not carry the last call\'s mute into a new call', async () => {
    mocks.api.mockImplementation(async path => (path.endsWith('/end') ? { ok: true } : reserveBody));
    const { result } = renderHook(() => useCallController({ peer: peer(), mediaStatus: 'ready', remoteVideoRef: { current: null } }));
    await startToProbe(result);
    act(() => { result.current.sendMuteState({ audioMuted: true, videoMuted: false }); });
    act(() => result.current.end('left_call'));
    act(() => result.current.dismiss());
    await flush();
    mocks.api.mockImplementation(async path => (path.endsWith('/end') ? { ok: true } : { ...reserveBody, callId: 'call-2', attemptId: 'attempt-2' }));
    await act(async () => { result.current.start({ id: 'tv' }); });
    await flush();
    mocks.signaling.send.mockClear();
    act(() => mocks.onSignalEvent({ type: 'tv-waiting' }));
    const stale = mocks.signaling.send.mock.calls.filter(([type, body]) => type === 'mute-state' && body.audioMuted);
    expect(stale).toEqual([]);
  });

  it('re-sends the mute state with a rising seq when the TV signals a remount or the link returns', async () => {
    mocks.api.mockImplementation(async path => (path.endsWith('/end') ? { ok: true } : reserveBody));
    const { result } = renderHook(() => useCallController({ peer: peer(), mediaStatus: 'ready', remoteVideoRef: { current: null } }));
    await startToProbe(result);
    act(() => { result.current.sendMuteState({ audioMuted: true, videoMuted: false }); });
    const muteCalls = () => mocks.signaling.send.mock.calls.filter(([type]) => type === 'mute-state').map(([, body]) => body);
    expect(muteCalls()).toHaveLength(1);
    act(() => mocks.onSignalEvent({ type: 'tv-waiting' }));
    act(() => mocks.onSignalEvent({ type: 'control-status', connected: true }));
    const sent = muteCalls();
    expect(sent).toHaveLength(3);
    expect(sent[1]).toMatchObject({ audioMuted: true, videoMuted: false });
    expect(sent[2]).toMatchObject({ audioMuted: true, videoMuted: false });
    expect(sent[1].seq).toBeGreaterThan(sent[0].seq);
    expect(sent[2].seq).toBeGreaterThan(sent[1].seq);
  });
});
