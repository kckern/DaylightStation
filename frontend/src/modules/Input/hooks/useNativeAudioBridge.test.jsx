// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Edges faked: the bridge's WebSocket, the Web Audio graph (AudioContext +
// AudioWorkletNode), blob URLs, the clock, and the Speex WASM module (a stand-in
// whose canceller passes the mic through). The hook itself runs unmodified.
vi.mock('../../../lib/audio/speex_aec.js?raw', () => ({
  default: 'var SpeexModule = async function () { return globalThis.__fakeSpeex; };',
}));

const { useNativeAudioBridge } = await import('./useNativeAudioBridge.js');
const { ScreenVolumeContext } = await import('../../../lib/volume/ScreenVolumeContext.js');

class FakeWebSocket {
  static instances = [];
  constructor(url) {
    this.url = url;
    this.readyState = 0;
    this.closeCalls = 0;
    FakeWebSocket.instances.push(this);
  }
  // A browser fires `close` asynchronously after close() is called.
  close() {
    this.closeCalls += 1;
    if (this.readyState === 3) return;
    this.readyState = 3;
    setTimeout(() => this.onclose?.({ code: 1000, reason: '' }), 0);
  }
  serverOpen() { this.readyState = 1; this.onopen?.(); }
  serverSend(data) { return this.onmessage?.({ data }); }
  serverClose(code = 1006) { this.readyState = 3; this.onclose?.({ code, reason: '' }); }
}

const graph = { contexts: [], worklets: [] };
const node = () => ({ connect: vi.fn(), disconnect: vi.fn() });
class FakeAudioContext {
  static addModuleGate = null;
  constructor({ sampleRate }) {
    this.sampleRate = sampleRate;
    this.state = 'running';
    this.closed = false;
    this.audioWorklet = { addModule: vi.fn(() => FakeAudioContext.addModuleGate || Promise.resolve()) };
    graph.contexts.push(this);
  }
  resume() { this.state = 'running'; return Promise.resolve(); }
  close() { this.closed = true; return Promise.resolve(); }
  createGain() { this.gain = { ...node(), gain: { value: 1 } }; return this.gain; }
  createDynamicsCompressor() {
    const p = () => ({ value: 0 });
    return { ...node(), threshold: p(), knee: p(), ratio: p(), attack: p(), release: p() };
  }
  createMediaStreamDestination() { this.destination = { ...node(), stream: { id: `stream-${graph.contexts.length}` } }; return this.destination; }
}
class FakeAudioWorkletNode {
  constructor(ctx, name) {
    this.ctx = ctx; this.name = name;
    this.port = { posted: [], postMessage(msg) { this.posted.push(msg); }, onmessage: null };
    Object.assign(this, node());
    graph.worklets.push(this);
  }
}

function fakeSpeex() {
  let next = 64;
  const mod = {
    HEAP16: new Int16Array(1 << 16),
    _malloc: (bytes) => { const p = next; next += bytes + (bytes % 2); return p; },
    _free: () => {}, setValue: () => {},
    _speex_echo_state_init: () => 1, _speex_echo_ctl: () => 0,
    _speex_preprocess_state_init: () => 2, _speex_preprocess_ctl: () => 0,
    _speex_preprocess_run: () => 0,
    _speex_echo_cancellation: (state, mic, ref, out) => {
      for (let i = 0; i < 480; i++) mod.HEAP16[(out >> 1) + i] = mod.HEAP16[(mic >> 1) + i];
    },
    _speex_echo_state_destroy: vi.fn(), _speex_preprocess_state_destroy: vi.fn(),
  };
  return mod;
}

const URL_ = 'ws://localhost:8765';
const HEADER = JSON.stringify({ sampleRate: 48000, channels: 1, format: 'pcm_s16le' });
const sockets = () => FakeWebSocket.instances;
const lastSocket = () => FakeWebSocket.instances.at(-1);
const pcm = (n = 480, value = 1000) => new Int16Array(n).fill(value).buffer;

async function connectWithHeader(ws = lastSocket()) {
  await act(async () => { ws.serverOpen(); await ws.serverSend(HEADER); });
}

describe('useNativeAudioBridge', () => {
  let savedURL;

  beforeEach(() => {
    vi.useFakeTimers();
    FakeWebSocket.instances = [];
    graph.contexts = []; graph.worklets = [];
    FakeAudioContext.addModuleGate = null;
    globalThis.__fakeSpeex = fakeSpeex();
    vi.stubGlobal('WebSocket', FakeWebSocket);
    vi.stubGlobal('AudioContext', FakeAudioContext);
    vi.stubGlobal('AudioWorkletNode', FakeAudioWorkletNode);
    savedURL = { create: URL.createObjectURL, revoke: URL.revokeObjectURL };
    URL.createObjectURL = () => 'blob:fake';
    URL.revokeObjectURL = () => {};
  });

  afterEach(() => {
    // Unmount while the clock is still fake, so nothing a hook left behind
    // can fire on real timers into the next test.
    cleanup();
    vi.runOnlyPendingTimers();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    URL.createObjectURL = savedURL.create;
    URL.revokeObjectURL = savedURL.revoke;
    delete globalThis.__fakeSpeex;
  });

  const NO_AEC = { aec: { enabled: false } };

  it('stays idle and opens nothing when disabled or without a URL', () => {
    const { result, rerender } = renderHook((cfg) => useNativeAudioBridge(cfg), { initialProps: { enabled: false, url: URL_ } });
    expect(result.current.status).toBe('idle');
    rerender({ enabled: true, url: undefined });
    expect(result.current.status).toBe('idle');
    expect(sockets()).toHaveLength(0);
    expect(result.current.stream).toBeNull();
  });

  it('connects, reads the format header and exposes a live stream at the reported rate', async () => {
    const { result } = renderHook(() => useNativeAudioBridge({ enabled: true, url: URL_, ...NO_AEC }));
    expect(result.current.status).toBe('connecting');
    expect(lastSocket().url).toBe(URL_);
    expect(lastSocket().binaryType).toBe('arraybuffer');

    await connectWithHeader();
    expect(result.current.status).toBe('connected');
    expect(result.current.stream).toBe(graph.contexts[0].destination.stream);
    expect(graph.contexts[0].sampleRate).toBe(48000);
    expect(graph.contexts[0].gain.gain.value).toBe(2); // default calibration gain × master 1
  });

  it('a server error header leaves the bridge unavailable with no audio graph', async () => {
    const { result } = renderHook(() => useNativeAudioBridge({ enabled: true, url: URL_, ...NO_AEC }));
    await act(async () => { lastSocket().serverOpen(); await lastSocket().serverSend(JSON.stringify({ error: 'mic busy' })); });
    expect(result.current.status).toBe('unavailable');
    expect(result.current.stream).toBeNull();
    expect(graph.contexts).toHaveLength(0);
  });

  it('forwards mic PCM to the worklet untouched when echo cancellation is off', async () => {
    renderHook(() => useNativeAudioBridge({ enabled: true, url: URL_, ...NO_AEC }));
    await connectWithHeader();
    const chunk = pcm(160, 1234);
    await act(async () => { await lastSocket().serverSend(chunk); });
    const posted = graph.worklets[0].port.posted;
    expect(posted).toHaveLength(1);
    expect(new Int16Array(posted[0].pcm)).toEqual(new Int16Array(160).fill(1234));
  });

  it('reports the worklet\'s RMS as the volume meter', async () => {
    const { result } = renderHook(() => useNativeAudioBridge({ enabled: true, url: URL_, ...NO_AEC }));
    await connectWithHeader();
    act(() => { graph.worklets[0].port.onmessage({ data: { rms: 0.25 } }); });
    expect(result.current.volume).toBe(0.25);
  });

  it('scales the bridge gain by the screen master volume and follows gain changes live', async () => {
    let master = 0.5;
    const wrapper = ({ children }) => (
      <ScreenVolumeContext.Provider value={{ effectiveMaster: master }}>{children}</ScreenVolumeContext.Provider>
    );
    const { rerender } = renderHook((cfg) => useNativeAudioBridge(cfg), {
      wrapper, initialProps: { enabled: true, url: URL_, gain: 3, ...NO_AEC },
    });
    await connectWithHeader();
    const gainNode = graph.contexts[0].gain;
    expect(gainNode.gain.value).toBe(1.5);
    rerender({ enabled: true, url: URL_, gain: 4, ...NO_AEC });
    expect(gainNode.gain.value).toBe(2);
    master = 0.25;
    rerender({ enabled: true, url: URL_, gain: 4, ...NO_AEC });
    expect(gainNode.gain.value).toBe(1);
  });

  it('a dropped connection tears the stream down and retries with backoff 1s, 2s, 4s, then every 10s', async () => {
    const { result } = renderHook(() => useNativeAudioBridge({ enabled: true, url: URL_, ...NO_AEC }));
    await connectWithHeader();
    await act(async () => { lastSocket().serverClose(1006); });
    expect(result.current.status).toBe('disconnected');
    expect(result.current.stream).toBeNull();
    expect(graph.contexts[0].closed).toBe(true);

    const opened = [];
    for (const wait of [1000, 2000, 4000, 10000, 10000]) {
      await act(async () => { await vi.advanceTimersByTimeAsync(wait - 1); });
      opened.push(sockets().length);
      await act(async () => { await vi.advanceTimersByTimeAsync(1); });
      opened.push(sockets().length);
      await act(async () => { lastSocket().serverClose(1006); }); // never comes up
    }
    expect(opened).toEqual([1, 2, 2, 3, 3, 4, 4, 5, 5, 6]);
  });

  it('a successful reconnect resets the backoff', async () => {
    renderHook(() => useNativeAudioBridge({ enabled: true, url: URL_, ...NO_AEC }));
    await act(async () => { lastSocket().serverClose(1006); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    await act(async () => { lastSocket().serverClose(1006); });
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(sockets()).toHaveLength(3);
    await connectWithHeader();
    await act(async () => { lastSocket().serverClose(1006); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(sockets()).toHaveLength(4);
  });

  it.each([1008, 1011])('a rejection close (%i) leaves it unavailable and does not retry', async (code) => {
    const { result } = renderHook(() => useNativeAudioBridge({ enabled: true, url: URL_, ...NO_AEC }));
    await act(async () => { lastSocket().serverClose(code); });
    expect(result.current.status).toBe('unavailable');
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(sockets()).toHaveLength(1);
  });

  it('disabling closes the socket and never reconnects', async () => {
    const { result, rerender } = renderHook((cfg) => useNativeAudioBridge(cfg), { initialProps: { enabled: true, url: URL_, ...NO_AEC } });
    await connectWithHeader();
    rerender({ enabled: false, url: URL_, ...NO_AEC });
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(result.current.status).toBe('idle');
    expect(result.current.stream).toBeNull();
    expect(sockets()[0].closeCalls).toBeGreaterThan(0);
    expect(sockets()).toHaveLength(1);
  });

  it('unmounting closes the socket and never reconnects afterwards', async () => {
    const { unmount } = renderHook(() => useNativeAudioBridge({ enabled: true, url: URL_, ...NO_AEC }));
    await connectWithHeader();
    unmount();
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(sockets()[0].closeCalls).toBeGreaterThan(0);
    expect(sockets()).toHaveLength(1);
    expect(graph.contexts[0].closed).toBe(true);
  });

  it('switching URL keeps the new connection when the old socket\'s close arrives late', async () => {
    const { result, rerender } = renderHook((cfg) => useNativeAudioBridge(cfg), { initialProps: { enabled: true, url: URL_, ...NO_AEC } });
    await connectWithHeader();
    rerender({ enabled: true, url: 'ws://localhost:9999', ...NO_AEC });
    const fresh = lastSocket();
    expect(fresh.url).toBe('ws://localhost:9999');
    await connectWithHeader(fresh);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); }); // the old socket's close event
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });

    expect(result.current.status).toBe('connected');
    expect(fresh.closeCalls).toBe(0);
    expect(sockets()).toHaveLength(2);
  });

  it('a connection dropped while the audio graph is still being built does not come back as connected', async () => {
    let finishLoad;
    FakeAudioContext.addModuleGate = new Promise((r) => { finishLoad = r; });
    const { result, rerender } = renderHook((cfg) => useNativeAudioBridge(cfg), { initialProps: { enabled: true, url: URL_, ...NO_AEC } });
    let headerDone;
    act(() => { lastSocket().serverOpen(); headerDone = lastSocket().serverSend(HEADER); });
    rerender({ enabled: false, url: URL_, ...NO_AEC });
    await act(async () => { finishLoad(); await headerDone; });

    expect(result.current.status).toBe('idle');
    expect(result.current.stream).toBeNull();
    expect(graph.contexts[0].closed).toBe(true);
  });

  describe('echo cancellation', () => {
    it('passes mic through until the far-end reference arrives, then only cleaned audio', async () => {
      const { result } = renderHook(() => useNativeAudioBridge({ enabled: true, url: URL_ }));
      await connectWithHeader();
      expect(result.current.status).toBe('connected');
      const port = graph.worklets[0].port;

      await act(async () => { await lastSocket().serverSend(pcm(480, 500)); });
      expect(port.posted.map((m) => Object.keys(m)[0])).toEqual(['pcm']);

      act(() => { result.current.feedReference(new Float32Array(960)); });
      port.posted.length = 0;
      await act(async () => { await lastSocket().serverSend(pcm(240, 500)); }); // half a frame: nothing yet
      expect(port.posted).toEqual([]);
      await act(async () => { await lastSocket().serverSend(pcm(240, 500)); }); // completes one 480-sample frame
      expect(port.posted).toHaveLength(1);
      expect(Object.keys(port.posted[0])).toEqual(['cleanPcm']);
      const clean = new Float32Array(port.posted[0].cleanPcm);
      expect(clean).toHaveLength(480);
      expect(clean.every((v) => v > 0)).toBe(true); // the mic content survives a silent reference

      // Never falls back to raw passthrough once AEC is running (that would double the audio).
      await act(async () => { await lastSocket().serverSend(pcm(100, 500)); });
      expect(port.posted.some((m) => 'pcm' in m)).toBe(false);
    });

    it('frees the native echo state when the connection ends', async () => {
      const { unmount } = renderHook(() => useNativeAudioBridge({ enabled: true, url: URL_ }));
      await connectWithHeader();
      unmount();
      expect(globalThis.__fakeSpeex._speex_echo_state_destroy).toHaveBeenCalledTimes(1);
      expect(globalThis.__fakeSpeex._speex_preprocess_state_destroy).toHaveBeenCalledTimes(1);
    });

    it('a Speex load failure falls back to passthrough instead of going silent', async () => {
      globalThis.__fakeSpeex = undefined; // SpeexModule() resolves to nothing usable
      const { result } = renderHook(() => useNativeAudioBridge({ enabled: true, url: URL_ }));
      await connectWithHeader();
      expect(result.current.status).toBe('connected');
      act(() => { result.current.feedReference(new Float32Array(480)); });
      await act(async () => { await lastSocket().serverSend(pcm(480, 700)); });
      expect(graph.worklets[0].port.posted.map((m) => Object.keys(m)[0])).toEqual(['pcm']);
    });
  });
});
