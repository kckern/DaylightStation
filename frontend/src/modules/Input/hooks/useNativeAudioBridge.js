import { useState, useEffect, useRef, useCallback } from 'react';
import getLogger from '../../../lib/logging/Logger.js';
import { useScreenVolume } from '../../../lib/volume/ScreenVolumeContext.js';
import speexWasmSource from '../../../lib/audio/speex_aec.js?raw';

let _logger;
function logger() {
  if (!_logger) _logger = getLogger().child({ component: 'useNativeAudioBridge' });
  return _logger;
}

const RETRY_DELAYS = [1000, 2000, 4000, 10000]; // exponential backoff, max 10s

/**
 * Connects to a native audio bridge app via local WebSocket,
 * receives raw PCM audio, and produces a MediaStream + volume meter.
 *
 * AEC (echo cancellation) runs on the main thread using Speex WASM.
 * Chrome WebView 120's AudioWorklet scope cannot compile WASM, so
 * the worklet is a simple PCM output device and all DSP happens here.
 *
 * Config-driven: only activates when a bridge config is provided and
 * the enabled flag is true.
 *
 * @param {Object} config
 * @param {boolean} config.enabled - Whether to activate the bridge
 * @param {string}  config.url     - WebSocket URL (e.g. 'ws://localhost:8765')
 * @returns {{ stream: MediaStream|null, volume: number, status: string, feedReference: function }}
 */
export const useNativeAudioBridge = (config = {}) => {
  const { enabled = false, url, gain = 2 } = config;

  const [stream, setStream] = useState(null);
  const [volume, setVolume] = useState(0);
  const [status, setStatus] = useState('idle');

  // Screen-framework effective master (post-ceiling, post-curve). When this hook
  // is rendered outside a ScreenVolumeProvider, effectiveMaster = 1 and behavior
  // is unchanged. The bridge's calibration gain (default 2× — compensates for the
  // natively-quiet Shield TV mic) is multiplied by effectiveMaster so screen-framework
  // volume keys scale bridge audio the same way they scale Player audio.
  const { effectiveMaster: masterVolume } = useScreenVolume();
  const masterVolumeRef = useRef(masterVolume);
  masterVolumeRef.current = masterVolume;

  const wsRef = useRef(null);
  const ctxRef = useRef(null);
  const cleanupRef = useRef(null);
  const retryRef = useRef(0);
  const retryTimerRef = useRef(null);
  const gainNodeRef = useRef(null);
  const configRef = useRef(config);
  configRef.current = config;

  // Main-thread AEC state
  const aecRef = useRef(null);

  // `connect` and `scheduleRetry` call each other (a closed WS schedules a
  // retry, a retry reconnects), so neither can list the other as a
  // useCallback dependency without a circular declaration. This ref breaks
  // the cycle: `connect` calls the LATEST scheduleRetry via the ref instead
  // of closing over it directly.
  const scheduleRetryRef = useRef(null);

  const cleanup = useCallback(() => {
    if (retryTimerRef.current) {
      clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
    if (wsRef.current) {
      wsRef.current.close();
      wsRef.current = null;
    }
    if (cleanupRef.current) {
      cleanupRef.current();
      cleanupRef.current = null;
    }
    if (aecRef.current) {
      aecRef.current.destroy();
      aecRef.current = null;
    }
    if (ctxRef.current) {
      ctxRef.current.close().catch(() => {});
      ctxRef.current = null;
    }
    setStream(null);
    setVolume(0);
  }, []);

  /**
   * Sets up AudioContext → AudioWorklet → MediaStreamDestination pipeline.
   * The worklet receives PCM chunks via MessagePort and writes them
   * into the audio graph, producing a real MediaStreamTrack.
   *
   * AEC is initialized on the main thread (WASM doesn't compile in
   * Chrome WebView 120's AudioWorklet scope).
   */
  const setupAudioPipeline = useCallback(async (format) => {
    const sampleRate = format.sampleRate || 48000;
    const ctx = new AudioContext({ sampleRate });
    ctxRef.current = ctx;
    // Building the graph awaits several times. If cleanup() ran meanwhile
    // (disable, unmount, a dropped socket) it closed this context and nulled
    // the ref; finishing would publish a dead stream as 'connected'.
    const stale = () => ctxRef.current !== ctx;

    // Ensure context is running (Android WebView may suspend it)
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }

    // ── Simplified worklet: PCM output + RMS metering only ──
    // No WASM, no AEC — just receives audio and plays it.
    //
    // Latency is capped. The bridge delivers 10ms chunks, but the main thread
    // stalls (React render, video decode) and the WebSocket then hands over a
    // burst. This ring used to keep every burst forever — playback drains at
    // exactly the rate audio arrives, so a backlog never shrinks — and on
    // 2026-11-19 it sat at 36-40k samples: 0.8s of room audio queued before it
    // even reached WebRTC, which the caller heard as lag. Past MAX it now
    // drops the OLDEST audio back to TARGET; a lost burst is a short skip, a
    // kept one is a permanent delay.
    const maxBufferMs = Number(configRef.current.max_buffer_ms) || 150;
    const targetBufferMs = Math.min(Number(configRef.current.target_buffer_ms) || 50, maxBufferMs);
    const processorSource = `
const MAX_BUFFERED = ${Math.round(sampleRate * maxBufferMs / 1000)};
const TARGET_BUFFERED = ${Math.round(sampleRate * targetBufferMs / 1000)};
class BridgeProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    // Pre-allocated ring buffer (1s at 48kHz)
    this._ring = new Float32Array(48000);
    this._writePos = 0;
    this._readPos = 0;
    this._count = 0;
    this._frameCount = 0;
    this._trims = 0;
    this._trimmedSamples = 0;

    this.port.onmessage = (e) => {
      if (e.data.pcm) {
        // Raw Int16 from mic (passthrough — no AEC)
        const int16 = new Int16Array(e.data.pcm);
        for (let i = 0; i < int16.length; i++) this._write(int16[i] / 32768);
        this._cap();
      }
      if (e.data.cleanPcm) {
        // Float32 from main-thread AEC
        const float32 = new Float32Array(e.data.cleanPcm);
        for (let i = 0; i < float32.length; i++) this._write(float32[i]);
        this._cap();
      }
    };
  }

  _write(sample) {
    const cap = this._ring.length;
    this._ring[this._writePos] = sample;
    this._writePos = (this._writePos + 1) % cap;
    // A full ring overwrites its oldest sample, so the read head must move
    // with it; clamping the count alone replayed stale audio out of order.
    if (this._count === cap) this._readPos = (this._readPos + 1) % cap;
    else this._count++;
  }

  _cap() {
    if (this._count <= MAX_BUFFERED) return;
    const drop = this._count - TARGET_BUFFERED;
    this._readPos = (this._readPos + drop) % this._ring.length;
    this._count = TARGET_BUFFERED;
    this._trims += 1;
    this._trimmedSamples += drop;
    this.port.postMessage({ trim: { dropped: drop, trims: this._trims, trimmedSamples: this._trimmedSamples } });
  }

  process(inputs, outputs) {
    const output = outputs[0];
    if (output.length === 0) return true;
    const channel = output[0];
    const needed = channel.length;

    const ring = this._ring;
    const cap = ring.length;
    if (this._count >= needed) {
      for (let i = 0; i < needed; i++) {
        channel[i] = ring[this._readPos];
        this._readPos = (this._readPos + 1) % cap;
      }
      this._count -= needed;
    } else if (this._count > 0) {
      const avail = this._count;
      for (let i = 0; i < avail; i++) {
        channel[i] = ring[this._readPos];
        this._readPos = (this._readPos + 1) % cap;
      }
      this._count = 0;
    }

    // RMS volume metering
    let sum = 0;
    for (let i = 0; i < channel.length; i++) {
      sum += channel[i] * channel[i];
    }
    const rms = Math.sqrt(sum / channel.length);

    this._frameCount++;
    if (this._frameCount % 500 === 0) {
      this.port.postMessage({ rms, debug: { buffered: this._count } });
    } else {
      this.port.postMessage({ rms });
    }

    return true;
  }
}
registerProcessor('bridge-processor', BridgeProcessor);`;

    const blob = new Blob([processorSource], { type: 'application/javascript' });
    const blobUrl = URL.createObjectURL(blob);

    try {
      await ctx.audioWorklet.addModule(blobUrl);
    } finally {
      URL.revokeObjectURL(blobUrl);
    }
    if (stale()) return;

    const workletNode = new AudioWorkletNode(ctx, 'bridge-processor');

    // ── Initialize Speex AEC on the main thread ──
    const aecConfig = configRef.current.aec || {};
    const aecEnabled = aecConfig.enabled !== false;

    if (aecEnabled) {
      try {
        // Evaluate Speex WASM on the main thread where self.location,
        // WebAssembly.compile, fetch, etc. all work correctly.
        // Chrome WebView 120's AudioWorklet scope can't compile WASM
        // (SpeexModule() hangs forever), so all DSP runs here instead.
        //
        // Try dynamic import from blob URL first (clean, no eval).
        // Fall back to new Function() for environments where blob
        // dynamic import isn't supported.
        let SpeexModuleFactory;
        try {
          const esBlob = new Blob(
            [speexWasmSource + '\nexport default SpeexModule;'],
            { type: 'text/javascript' }
          );
          const esUrl = URL.createObjectURL(esBlob);
          try {
            const mod = await import(/* @vite-ignore */ esUrl);
            SpeexModuleFactory = mod.default;
          } finally {
            URL.revokeObjectURL(esUrl);
          }
        } catch {
          // Fallback: new Function (works everywhere, needs unsafe-eval CSP)
          SpeexModuleFactory = new Function(speexWasmSource + ';\nreturn SpeexModule;')();
        }

        const speexMod = await SpeexModuleFactory();
        const frameSize = aecConfig.frame_size || 480;
        // Filter length must cover the full echo path on Android TV:
        // Chrome audio rendering → Android AudioTrack buffering →
        // DAC → speaker → room → mic → AudioBridge APK → WebSocket.
        // Shield TV measured at 400-500ms. Default 24000 = 500ms at 48kHz.
        const filterLength = aecConfig.filter_length || 24000;

        // Init Speex echo state
        const state = speexMod._speex_echo_state_init(frameSize, filterLength);
        const srPtr = speexMod._malloc(4);
        speexMod.setValue(srPtr, 48000, 'i32');
        speexMod._speex_echo_ctl(state, 24, srPtr); // SPEEX_ECHO_SET_SAMPLING_RATE
        speexMod._free(srPtr);

        // Init Speex preprocessor for residual echo suppression.
        // The adaptive filter alone leaves residual echo; the preprocessor
        // applies spectral subtraction using the echo state to suppress it.
        const ppState = speexMod._speex_preprocess_state_init(frameSize, 48000);
        // SPEEX_PREPROCESS_SET_ECHO_STATE (24): ptr IS the echo state
        // (unlike SET_SAMPLING_RATE which dereferences ptr to read an int).
        speexMod._speex_preprocess_ctl(ppState, 24, state);

        // Automatic gain for a far-field room mic. On 2026-11-19 the caller
        // could barely hear the living room: someone across the room reaches
        // the Shield's mic at -35 to -45 dBFS, and the fixed `gain` that suits
        // a near talker leaves them inaudible. A slow AGC lifts voice toward a
        // target, never by more than agc_max_gain_db.
        //
        // Hand-rolled because Speex's own AGC (SPEEX_PREPROCESS_SET_AGC) does
        // not move on real speech in this build: fed recorded speech at
        // -45 dBFS it added ~1 dB in ten seconds even when allowed 30 dB.
        //
        // It adapts only on frames well above the noise floor (so it never
        // pumps up hiss in a silent room) and FREEZES while the far end is
        // audible (refEnergy over the gate threshold), so it cannot learn to
        // amplify the caller's own echo. Off with `aec.agc: false`.
        const agcEnabled = aecConfig.agc !== false;
        // The static `gain` still applies after this, so the target is set
        // where AGC × gain lands voice near -16 dBFS RMS: loud on the phone,
        // with peaks left to the limiter rather than living in it.
        const agcTarget = Number(aecConfig.agc_target) || 0.158 / (Number(configRef.current.gain) || 2);
        const agcMaxGain = 10 ** ((Number(aecConfig.agc_max_gain_db) || 18) / 20);
        const AGC_UP = 10 ** (6 / 20 / 100);      // at most +6 dB/s, per 10ms frame
        const AGC_DOWN = 10 ** (-30 / 20 / 100);  // -30 dB/s: back off fast when someone gets loud
        let agcGain = 1;
        let agcLevel = 0;                          // smoothed voice RMS
        let noiseFloor = 1e-3;
        const applyAgc = (frame, frameRms, farActive) => {
          // Noise floor: follows quiet frames down at once, creeps up slowly.
          noiseFloor = frameRms < noiseFloor ? frameRms : noiseFloor * 1.002;
          const voiced = frameRms > Math.max(noiseFloor * 4, 3e-4);
          if (voiced && !farActive) {
            agcLevel = agcLevel === 0 ? frameRms : agcLevel + 0.05 * (frameRms - agcLevel);
            const want = Math.min(agcMaxGain, Math.max(1, agcTarget / agcLevel));
            agcGain = want > agcGain ? Math.min(want, agcGain * AGC_UP) : Math.max(want, agcGain * AGC_DOWN);
          }
          if (agcGain !== 1) for (let i = 0; i < frame.length; i++) frame[i] *= agcGain;
        };

        // Bulk delay on the reference. Speex can only cancel an echo that
        // arrives 0..filter_length after its reference sample. If the TV's
        // output path (HDMI → TV → speakers) is slower than that window, the
        // echo is out of reach however long the call runs. Pre-filling the
        // reference ring with silence makes every reference sample pair with
        // mic audio that much later, sliding the window to
        // ref_delay_ms .. ref_delay_ms + filter_length. Read `lagMs` in
        // `bridge-aec-diag` to choose it.
        const refDelaySamples = Math.round(48 * Math.max(0, Number(aecConfig.ref_delay_ms) || 0));

        // Pre-allocate WASM heap buffers (int16: 2 bytes per sample)
        const micPtr = speexMod._malloc(frameSize * 2);
        const refPtr = speexMod._malloc(frameSize * 2);
        const outPtr = speexMod._malloc(frameSize * 2);

        // Ring buffers for mic and ref on main thread (2s each)
        const RING_SIZE = 96000;
        const micRing = new Float32Array(RING_SIZE);
        let micWP = 0, micRP = 0, micCount = 0;
        const refRing = new Float32Array(RING_SIZE);
        let refWP = 0, refRP = 0, refCount = 0;
        let hasRef = false;

        // Echo suppression gate: attenuate mic when ref is active.
        // Works immediately (no convergence) — catches what AEC misses.
        // refEnergy tracks recent reference signal level with slow decay.
        let refEnergy = 0;
        let gateGain = 1.0;
        const GATE_ATTACK = 0.15;   // fast attack (suppress quickly)
        const GATE_RELEASE = 0.02;  // faster release (let mic recover quickly)
        const GATE_THRESHOLD = 0.01; // ref energy threshold to trigger (less sensitive)
        const GATE_FLOOR = 0.2;     // -14dB suppression when gate active

        // Diagnostics. Echo cancellation fails silently: the output just still
        // has the caller's voice in it. Two numbers say why. ERLE is how many
        // dB the canceller removed while the far end was talking (a healthy
        // Speex run is 15-25 dB; ~0 means it never converged). The lag is a
        // cross-correlation of decimated mic against reference: positive =
        // the reference leads the echo (causal, cancellable if inside the
        // filter window); negative = the reference has fallen behind the
        // echo and no adaptive filter can help until it is realigned.
        const DECIM = 24;                       // 48k -> 2k
        const DIAG_HIST = 4096;                 // ~2s at 2k
        const diagMic = new Float32Array(DIAG_HIST);
        const diagRef = new Float32Array(DIAG_HIST);
        let diagWP = 0, diagFill = 0, decimPhase = 0;
        let diagFrames = 0, farFrames = 0, micE = 0, outE = 0;
        const DIAG_EVERY_FRAMES = 500;          // 5s of 10ms frames
        const DIAG_FAR_THRESHOLD = 1e-4;        // -40 dBFS mean-square: audible, not just the gate's trip point
        let diagIdle = 0;                       // windows since the last report
        const lagEstimate = () => {
          const N = 1000;                       // last 0.5s of mic
          const MIN_LAG = -400, MAX_LAG = 1300; // -200ms .. +650ms
          const SPAN = N + MAX_LAG - MIN_LAG;   // history needed, newest last
          if (diagFill < SPAN) return null;
          // Linearize once (newest sample at index SPAN-1) so the loops below
          // are plain array reads: ~1.7M mult-adds, a few ms on a Shield.
          const mic = new Float32Array(SPAN), ref = new Float32Array(SPAN);
          for (let i = 0; i < SPAN; i++) {
            const idx = ((diagWP - SPAN + i) % DIAG_HIST + DIAG_HIST) % DIAG_HIST;
            mic[i] = diagMic[idx]; ref[i] = diagRef[idx];
          }
          // The mic block sits |MIN_LAG| samples back from the newest edge so a
          // negative lag (reference newer than mic) still reads inside the span.
          const micStart = SPAN - N + MIN_LAG;
          let micSq = 0; for (let n = 0; n < N; n++) micSq += mic[micStart + n] ** 2;
          if (micSq < 1e-6) return null;
          let best = 0, bestLag = 0;
          for (let lag = MIN_LAG; lag <= MAX_LAG; lag++) {
            const refStart = micStart - lag;    // lag > 0: reference earlier than mic
            let acc = 0, refSq = 0;
            for (let n = 0; n < N; n++) { const r = ref[refStart + n]; acc += mic[micStart + n] * r; refSq += r * r; }
            if (refSq < 1e-6) continue;
            const c = acc / Math.sqrt(micSq * refSq);
            if (Math.abs(c) > Math.abs(best)) { best = c; bestLag = lag; }
          }
          return { lagMs: Math.round(bestLag * DECIM / 48), peakCorr: Number(best.toFixed(3)) };
        };

        const aecState = {
          get hasRef() { return hasRef; },

          feedMic(int16Array) {
            const len = int16Array.length;
            for (let i = 0; i < len; i++) {
              micRing[micWP] = int16Array[i] / 32768;
              micWP = (micWP + 1) % RING_SIZE;
            }
            micCount = Math.min(micCount + len, RING_SIZE);
          },

          feedRef(float32Array) {
            if (!hasRef && refDelaySamples > 0) {
              // Ring starts zeroed; claiming those samples IS the delay.
              refWP = refDelaySamples % RING_SIZE;
              refCount = refDelaySamples;
            }
            const len = float32Array.length;
            for (let i = 0; i < len; i++) {
              refRing[refWP] = float32Array[i];
              refWP = (refWP + 1) % RING_SIZE;
            }
            refCount = Math.min(refCount + len, RING_SIZE);
            hasRef = true;
          },

          process() {
            const results = [];
            while (micCount >= frameSize && refCount >= frameSize) {
              // Read mic frame → WASM heap (Float32 → Int16)
              let frameMicEnergy = 0;
              for (let i = 0; i < frameSize; i++) {
                const m = micRing[micRP];
                frameMicEnergy += m * m;
                if (decimPhase === 0) { diagMic[diagWP] = m; }
                speexMod.HEAP16[(micPtr >> 1) + i] =
                  Math.max(-32768, Math.min(32767, m * 32768));
                micRP = (micRP + 1) % RING_SIZE;
                if (decimPhase === 0) { diagRef[diagWP] = refRing[(refRP + i) % RING_SIZE]; diagWP = (diagWP + 1) % DIAG_HIST; diagFill = Math.min(diagFill + 1, DIAG_HIST); }
                decimPhase = (decimPhase + 1) % DECIM;
              }
              micCount -= frameSize;

              // Read ref frame → WASM heap (Float32 → Int16)
              // Also compute ref frame energy for the suppression gate.
              let frameRefEnergy = 0;
              for (let i = 0; i < frameSize; i++) {
                const sample = refRing[refRP];
                frameRefEnergy += sample * sample;
                speexMod.HEAP16[(refPtr >> 1) + i] =
                  Math.max(-32768, Math.min(32767, sample * 32768));
                refRP = (refRP + 1) % RING_SIZE;
              }
              refCount -= frameSize;
              frameRefEnergy /= frameSize;

              // Update ref energy tracker (fast attack, slow release)
              if (frameRefEnergy > refEnergy) {
                refEnergy += GATE_ATTACK * (frameRefEnergy - refEnergy);
              } else {
                refEnergy += GATE_RELEASE * (frameRefEnergy - refEnergy);
              }

              // Run Speex echo cancellation (adaptive filter)
              speexMod._speex_echo_cancellation(state, micPtr, refPtr, outPtr);

              // Run preprocessor for residual echo suppression
              // (spectral subtraction using echo state estimate)
              speexMod._speex_preprocess_run(ppState, outPtr);

              // Compute target gate gain based on ref energy
              const targetGain = refEnergy > GATE_THRESHOLD ? GATE_FLOOR : 1.0;
              // Smooth gain transitions to avoid clicking
              gateGain += 0.1 * (targetGain - gateGain);

              // Int16 → Float32 output, then AGC, then the gate
              const output = new Float32Array(frameSize);
              let frameOutEnergy = 0;
              for (let i = 0; i < frameSize; i++) {
                const o = speexMod.HEAP16[(outPtr >> 1) + i] / 32768;
                frameOutEnergy += o * o;
                output[i] = o;
              }
              if (agcEnabled) applyAgc(output, Math.sqrt(frameOutEnergy / frameSize), refEnergy > GATE_THRESHOLD);
              if (gateGain !== 1) for (let i = 0; i < frameSize; i++) output[i] *= gateGain;
              results.push(output);

              // ERLE is only meaningful while the far end is audible.
              if (frameRefEnergy > DIAG_FAR_THRESHOLD) { farFrames += 1; micE += frameMicEnergy; outE += frameOutEnergy; }
              diagFrames += 1;
              if (diagFrames >= DIAG_EVERY_FRAMES) {
                diagIdle += 1;
                // Report when the far end was audible for >= 0.5s of the window,
                // and at least every 15s regardless so silence is visible too.
                if (farFrames >= 50 || diagIdle >= 3) {
                  const erleDb = farFrames ? Number((10 * Math.log10(Math.max(micE, 1e-9) / Math.max(outE, 1e-9))).toFixed(1)) : null;
                  logger().info('bridge-aec-diag', {
                    erleDb, farFrames, refEnergy: Number(refEnergy.toExponential(2)), gateGain: Number(gateGain.toFixed(2)),
                    // What the AGC is doing: a gain pinned at the max with a low
                    // voice level means the room is too far away for the cap.
                    agcGainDb: agcEnabled ? Number((20 * Math.log10(agcGain)).toFixed(1)) : null,
                    voiceDbfs: agcLevel > 0 ? Number((20 * Math.log10(agcLevel)).toFixed(1)) : null,
                    ...(lagEstimate() || { lagMs: null, peakCorr: null }),
                  });
                  diagIdle = 0;
                }
                diagFrames = 0; farFrames = 0; micE = 0; outE = 0;
              }
            }
            return results;
          },

          destroy() {
            speexMod._speex_preprocess_state_destroy(ppState);
            speexMod._speex_echo_state_destroy(state);
            speexMod._free(micPtr);
            speexMod._free(refPtr);
            speexMod._free(outPtr);
          },
        };

        if (stale()) { aecState.destroy(); return; }
        aecRef.current = aecState;
        logger().info('bridge-aec-status', {
          status: 'ready', frameSize, filterLength,
          refDelayMs: Math.round(refDelaySamples / 48),
          agc: agcEnabled ? { targetDbfs: Number((20 * Math.log10(agcTarget)).toFixed(1)), maxGainDb: Number((20 * Math.log10(agcMaxGain)).toFixed(1)) } : false,
        });
      } catch (err) {
        logger().warn('bridge-aec-status', { status: 'failed', error: err.message });
        aecRef.current = null;
      }
    } else {
      logger().info('bridge-aec-status', { status: 'disabled' });
    }

    // Gain boost × master → compressor (limiter) → destination
    // Compressor prevents clipping from the gain boost.
    const baseGain = configRef.current.gain || 2;
    const gainNode = ctx.createGain();
    gainNode.gain.value = baseGain * masterVolumeRef.current;
    gainNodeRef.current = gainNode;

    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.value = -6;  // start compressing 6dB below clipping
    compressor.knee.value = 6;        // soft knee for natural sound
    compressor.ratio.value = 20;      // heavy limiting near 0dB
    compressor.attack.value = 0.003;  // fast attack to catch transients
    compressor.release.value = 0.1;   // quick release

    const destination = ctx.createMediaStreamDestination();
    workletNode.connect(gainNode);
    gainNode.connect(compressor);
    compressor.connect(destination);

    // Volume metering from worklet
    let sampleCount = 0;
    let maxLevel = 0;

    workletNode.port.onmessage = (e) => {
      if (e.data.rms !== undefined) {
        setVolume(e.data.rms);
        sampleCount++;
        if (e.data.rms > maxLevel) maxLevel = e.data.rms;
        if (sampleCount % 500 === 0) {
          logger().sampled('bridge-volume', {
            maxLevel: Math.round(maxLevel * 1000) / 1000,
            samples: sampleCount,
          }, { maxPerMinute: 6, aggregate: true });
          maxLevel = 0;
        }
      }
      if (e.data.debug) {
        logger().sampled('bridge-buffer-levels', {
          ...e.data.debug,
          bufferedMs: Math.round(e.data.debug.buffered * 1000 / sampleRate),
        }, { maxPerMinute: 6 });
      }
      if (e.data.trim) {
        // Each trim is a short skip in what the far end hears; a steady stream
        // of them means bursts are routine and the cap is too tight.
        logger().sampled('bridge-latency-trim', {
          droppedMs: Math.round(e.data.trim.dropped * 1000 / sampleRate),
          trims: e.data.trim.trims,
          trimmedMs: Math.round(e.data.trim.trimmedSamples * 1000 / sampleRate),
          maxBufferMs,
          targetBufferMs,
        }, { maxPerMinute: 6, aggregate: true });
      }
    };

    setStream(destination.stream);
    setStatus('connected');
    logger().info('bridge-connected', {
      sampleRate,
      channels: format.channels,
      gain: gainNode.gain.value,
      aec: aecRef.current ? 'ready' : 'off',
    });

    // Store cleanup + worklet ref for PCM forwarding
    const cleanupFn = () => {
      workletNode.disconnect();
      gainNode.disconnect();
      compressor.disconnect();
      destination.disconnect();
      gainNodeRef.current = null;
    };
    cleanupFn._workletNode = workletNode;
    cleanupRef.current = cleanupFn;
  }, []);

  const connect = useCallback(() => {
    const { enabled: en, url: wsUrl } = configRef.current;
    if (!en || !wsUrl) return;

    setStatus('connecting');
    logger().info('bridge-connecting', { url: wsUrl, retry: retryRef.current });

    const ws = new WebSocket(wsUrl);
    ws.binaryType = 'arraybuffer';
    wsRef.current = ws;

    let headerReceived = false;

    ws.onopen = () => {
      logger().info('bridge-ws-open');
      retryRef.current = 0;
    };

    ws.onmessage = async (event) => {
      // A socket this hook already replaced or closed speaks for nothing.
      if (wsRef.current !== ws) return;
      // First text message is the format header
      if (!headerReceived && typeof event.data === 'string') {
        headerReceived = true;
        try {
          const format = JSON.parse(event.data);

          if (format.error) {
            logger().warn('bridge-server-error', { error: format.error });
            setStatus('unavailable');
            return;
          }

          logger().info('bridge-format', format);
          await setupAudioPipeline(format);
        } catch (err) {
          logger().error('bridge-format-parse-error', { error: err.message });
          setStatus('disconnected');
        }
        return;
      }

      // Binary messages are PCM data — process with AEC or forward raw
      if (event.data instanceof ArrayBuffer && cleanupRef.current) {
        const workletNode = cleanupRef.current._workletNode;
        if (!workletNode) return;

        const aecState = aecRef.current;
        if (aecState && aecState.hasRef) {
          // AEC mode: feed mic into ring buffer, process aligned frames.
          // Once ref has been received, ALL mic data goes through AEC —
          // never fall back to passthrough (would cause double audio).
          if (!aecState._loggedFirstRef) {
            aecState._loggedFirstRef = true;
            logger().info('bridge-aec-active', { mode: 'aec' });
          }
          aecState.feedMic(new Int16Array(event.data));
          const cleanFrames = aecState.process();
          if (cleanFrames.length > 0) {
            const totalLen = cleanFrames.reduce((s, f) => s + f.length, 0);
            const clean = new Float32Array(totalLen);
            let offset = 0;
            for (const f of cleanFrames) {
              clean.set(f, offset);
              offset += f.length;
            }
            workletNode.port.postMessage({ cleanPcm: clean.buffer }, [clean.buffer]);
          }
          // If no clean frames yet (accumulating), worklet plays from its
          // existing buffer or outputs silence — no data loss, AEC will
          // catch up on the next mic chunk.
          return;
        }

        // Passthrough: no AEC or ref signal not received yet — send raw PCM
        workletNode.port.postMessage({ pcm: event.data }, [event.data]);
      }
    };

    ws.onclose = (event) => {
      // close() fires this event asynchronously. When it is the hook's own
      // close (cleanup on unmount, disable or URL change) the socket is no
      // longer current: tearing down here would close the replacement
      // connection, and scheduling a retry would reconnect after unmount.
      if (wsRef.current !== ws) return;
      logger().info('bridge-ws-close', { code: event.code, reason: event.reason });
      cleanup();

      if (!configRef.current.enabled) {
        setStatus('idle');
        return;
      }

      // Don't retry if server explicitly rejected us
      if (event.code === 1008 || event.code === 1011) {
        setStatus('unavailable');
        return;
      }

      setStatus('disconnected');
      scheduleRetryRef.current();
    };

    ws.onerror = () => {
      // onclose will fire after this — handle retry there
      logger().debug('bridge-ws-error');
    };
  }, [cleanup, setupAudioPipeline]);

  const scheduleRetry = useCallback(() => {
    const delay = RETRY_DELAYS[Math.min(retryRef.current, RETRY_DELAYS.length - 1)];
    retryRef.current++;
    logger().info('bridge-retry-scheduled', { delay, attempt: retryRef.current });
    retryTimerRef.current = setTimeout(() => {
      retryTimerRef.current = null;
      if (configRef.current.enabled) {
        connect();
      }
    }, delay);
  }, [connect]);
  scheduleRetryRef.current = scheduleRetry;


  // Update gain in real-time when config gain or master volume changes.
  // Effective bridge gain = configured gain × master.
  useEffect(() => {
    if (gainNodeRef.current) {
      gainNodeRef.current.gain.value = gain * masterVolume;
    }
  }, [gain, masterVolume]);

  // Main effect: connect/disconnect based on enabled + url
  useEffect(() => {
    if (enabled && url) {
      connect();
    } else {
      cleanup();
      setStatus('idle');
    }

    return () => {
      cleanup();
    };
  }, [enabled, url, connect, cleanup]);

  // Feed reference signal from VideoCall's remote audio tap.
  // Called by VideoCall.jsx instead of posting to workletPort.
  const feedReference = useCallback((float32Array) => {
    if (aecRef.current) {
      aecRef.current.feedRef(float32Array);
    }
  }, []);

  return { stream, volume, status, feedReference };
};
