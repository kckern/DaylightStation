/**
 * Loudness leveling for a screen's Player (opt-in per screen: `audio.leveling: true`).
 *
 * A normalized clip (~-14 LUFS, YouTube) and a film (~-24 LUFS dialogue, wide
 * peaks, a 5.1 downmix) at the same element volume differ by about 10 dB. When
 * leveling is on, the screen's media element is routed through Web Audio:
 *
 *   element → MediaElementAudioSource ─┬→ makeup Gain → Compressor (gentle) → Limiter → speakers
 *                                      └→ K-weighting → Analyser (the loudness meter, pre-gain)
 *
 * The makeup gain lifts a quiet programme toward LEVELING_TARGET_LUFS and never
 * cuts a loud one (0..MAX_MAKEUP_DB). Its loudness is the one the source
 * declares (Plex `metadata.loudness`) when it has one, else a short-term meter
 * (BS.1770-style mean square over ~3 s windows, silence gated, smoothed). The
 * applied gain moves slowly up and faster down, so dialogue is lifted without
 * pumping. The limiter keeps the output under 0 dBFS.
 *
 * Constraints this module owns:
 *   - One AudioContext per page (browsers cap live contexts).
 *   - `createMediaElementSource` can be called once per element: an element is
 *     sourced once and kept; a remount's new element is sourced anew and the old
 *     source is disconnected.
 *   - A cross-origin element without CORS plays SILENT through Web Audio, so
 *     only a same-origin (proxy) or MSE blob source is leveled; others play
 *     directly, unleveled.
 *   - A suspended context (autoplay) would silence a routed element, so an
 *     element is routed only once the context runs; until then it plays
 *     directly and routing is retried on its next `play`.
 *   - The element's `volume` stays the person's volume (Chromium applies it
 *     before the source node), so the screen's volume control still works.
 *
 * Reference: __docs/reference/player/audio-leveling.md
 */

export const LEVELING_TARGET_LUFS = -16;
export const MAX_MAKEUP_DB = 12;
/** dB per second the applied gain may rise / fall. */
export const GAIN_RISE_DB_PER_S = 1;
export const GAIN_FALL_DB_PER_S = 6;
/** Below this a meter window is silence and does not count (the absolute gate). */
export const METER_GATE_LUFS = -50;
/** How often the meter reads, and how long a window it reads. */
export const METER_INTERVAL_MS = 500;

const COMPRESSOR = Object.freeze({ threshold: -24, ratio: 3, knee: 12, attack: 0.01, release: 0.25 });
const LIMITER = Object.freeze({ threshold: -1, ratio: 20, knee: 0, attack: 0.003, release: 0.1 });

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/** The makeup gain (dB) for a programme of this loudness: lift a quiet one, never cut. */
export function makeupGainDb(loudnessLufs, { target = LEVELING_TARGET_LUFS, max = MAX_MAKEUP_DB } = {}) {
  const l = Number(loudnessLufs);
  if (loudnessLufs == null || !Number.isFinite(l)) return 0;
  return clamp(target - l, 0, max);
}

/** BS.1770 loudness of a mean square: -0.691 + 10 log10(ms). */
export function lufsFromMeanSquare(meanSquare) {
  if (!(meanSquare > 0)) return -Infinity;
  return -0.691 + 10 * Math.log10(meanSquare);
}

/** One step of the applied gain toward its target over dtSeconds (slow up, faster down). */
export function stepGainDb(currentDb, targetDb, dtSeconds) {
  const delta = targetDb - currentDb;
  if (delta === 0) return currentDb;
  const limit = (delta > 0 ? GAIN_RISE_DB_PER_S : GAIN_FALL_DB_PER_S) * Math.max(0, dtSeconds);
  return Math.abs(delta) <= limit ? targetDb : currentDb + Math.sign(delta) * limit;
}

/** A loudness the source declares (LUFS), or null. Plex stamps `loudness` on an analysed stream. */
export function knownLoudnessLufs(meta) {
  if (!meta || typeof meta !== 'object') return null;
  const raw = meta.loudness ?? meta.metadata?.loudness;
  const v = Number(raw);
  if (raw == null || raw === '' || !Number.isFinite(v) || v >= 0 || v < -70) return null;
  return v;
}

/** Whether Web Audio can take this element without silencing it. */
export function canLevelElement(el, pageUrl = (typeof location !== 'undefined' ? location.href : '')) {
  if (!el) return { ok: false, reason: 'no-element' };
  const src = el.currentSrc || el.src || '';
  if (!src) return { ok: false, reason: 'no-source' };
  if (el.crossOrigin === 'anonymous' || el.crossOrigin === 'use-credentials') return { ok: true };
  try {
    const page = new URL(pageUrl);
    const url = new URL(src, page);
    // An MSE source (dash.js / hls.js) is a blob of this page; its bytes came through our proxy.
    const origin = url.protocol === 'blob:' ? new URL(url.pathname).origin : url.origin;
    return origin === page.origin ? { ok: true } : { ok: false, reason: 'cross-origin' };
  } catch {
    return { ok: false, reason: 'bad-source' };
  }
}

/** Short-term loudness: gated (silence is ignored) and exponentially smoothed. */
export function createLoudnessMeter({ smoothing = 0.1, gate = METER_GATE_LUFS } = {}) {
  let value = null;
  return {
    push(lufs) {
      if (!Number.isFinite(lufs) || lufs < gate) return value;
      value = value == null ? lufs : value + smoothing * (lufs - value);
      return value;
    },
    value: () => value,
    reset() { value = null; },
  };
}

const dbToGain = (db) => 10 ** (db / 20);

/**
 * The page's leveler. attach(el, { contentId, loudness }) routes an element and
 * (re)starts its item's gain; detach() stops the meter.
 */
export function createAudioLeveler({
  AudioContextCtor = (typeof globalThis !== 'undefined' ? (globalThis.AudioContext || globalThis.webkitAudioContext) : null),
  pageUrl,
  logger = null,
  now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now()),
  setIntervalFn = (fn, ms) => setInterval(fn, ms),
  clearIntervalFn = (id) => clearInterval(id),
} = {}) {
  let ctx = null;
  let chain = null;                 // { gain, compressor, limiter, meterIn, analyser }
  const sources = new WeakMap();    // element -> MediaElementAudioSourceNode (once per element)
  let current = null;               // { el, source, item, appliedDb, targetDb, meter, timer, lastAt }
  const pendingPlay = new WeakMap();

  const log = (level, event, data) => {
    try {
      if (level === 'sampled') logger?.sampled?.(event, data, { maxPerMinute: 4, aggregate: true });
      else logger?.[level]?.(event, data);
    } catch { /* logging never breaks playback */ }
  };

  const ensureContext = () => {
    if (ctx) return ctx;
    if (!AudioContextCtor) return null;
    ctx = new AudioContextCtor();
    const gain = ctx.createGain();
    gain.gain.value = 1;
    const compressor = ctx.createDynamicsCompressor();
    const limiter = ctx.createDynamicsCompressor();
    for (const [node, cfg] of [[compressor, COMPRESSOR], [limiter, LIMITER]]) {
      node.threshold.value = cfg.threshold;
      node.ratio.value = cfg.ratio;
      node.knee.value = cfg.knee;
      node.attack.value = cfg.attack;
      node.release.value = cfg.release;
    }
    gain.connect(compressor);
    compressor.connect(limiter);
    limiter.connect(ctx.destination);
    // K-weighting approximation: a high shelf (+4 dB above ~1.5 kHz) and a high pass (~38 Hz).
    const shelf = ctx.createBiquadFilter();
    shelf.type = 'highshelf';
    shelf.frequency.value = 1500;
    shelf.gain.value = 4;
    const highpass = ctx.createBiquadFilter();
    highpass.type = 'highpass';
    highpass.frequency.value = 38;
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 2048;
    shelf.connect(highpass);
    highpass.connect(analyser);
    chain = { gain, compressor, limiter, meterIn: shelf, analyser };
    return ctx;
  };

  const applyGain = (db) => {
    if (!chain) return;
    const g = dbToGain(db);
    if (typeof chain.gain.gain.setTargetAtTime === 'function') chain.gain.gain.setTargetAtTime(g, ctx.currentTime ?? 0, 0.2);
    else chain.gain.gain.value = g;
  };

  const stopMeter = () => {
    if (current?.timer != null) clearIntervalFn(current.timer);
    if (current) current.timer = null;
  };

  const readMeter = () => {
    if (!current || !chain) return;
    const t = now();
    const dt = (t - (current.lastAt ?? t)) / 1000;
    current.lastAt = t;
    if (!current.declared && !current.el.paused) {
      const buf = new Float32Array(chain.analyser.fftSize || 2048);
      chain.analyser.getFloatTimeDomainData(buf);
      let sum = 0;
      for (let i = 0; i < buf.length; i += 1) sum += buf[i] * buf[i];
      const measured = current.meter.push(lufsFromMeanSquare(sum / buf.length));
      if (measured != null) current.targetDb = makeupGainDb(measured);
    }
    const next = stepGainDb(current.appliedDb, current.targetDb, dt);
    if (next !== current.appliedDb) {
      current.appliedDb = next;
      applyGain(next);
      log('sampled', 'audio-leveling.applied', {
        gainDb: Math.round(next * 10) / 10, targetDb: Math.round(current.targetDb * 10) / 10,
        contentId: current.item?.contentId ?? null, source: current.declared ? 'declared' : 'meter',
      });
    }
  };

  const route = (el) => {
    let source = sources.get(el);
    if (!source) {
      source = ctx.createMediaElementSource(el);
      sources.set(el, source);
    }
    if (current?.source && current.source !== source) {
      try { current.source.disconnect(); } catch { /* already gone */ }
    }
    source.connect(chain.gain);
    source.connect(chain.meterIn);
    return source;
  };

  async function attach(el, item = {}) {
    const usable = canLevelElement(el, pageUrl);
    if (!usable.ok) {
      log('info', 'audio-leveling.skipped', { reason: usable.reason, contentId: item?.contentId ?? null });
      return usable;
    }
    if (!ensureContext()) return { ok: false, reason: 'no-web-audio' };
    if (ctx.state !== 'running') {
      try { await ctx.resume?.(); } catch { /* resumed on a later play */ }
    }
    if (ctx.state !== 'running' && !sources.has(el)) {
      // Routing into a suspended graph would silence the element: play it directly for now.
      if (!pendingPlay.has(el)) {
        const onPlay = () => { pendingPlay.delete(el); attach(el, item); };
        pendingPlay.set(el, onPlay);
        el.addEventListener?.('play', onPlay, { once: true });
      }
      log('info', 'audio-leveling.deferred', { reason: 'context-suspended', contentId: item?.contentId ?? null });
      return { ok: false, reason: 'context-suspended' };
    }
    const sameItem = current?.el === el && current?.item?.contentId === item?.contentId;
    const source = route(el);
    if (sameItem) return { ok: true, gainDb: current.appliedDb, targetDb: current.targetDb };
    stopMeter();
    const declared = knownLoudnessLufs(item);
    const targetDb = makeupGainDb(declared);
    // A new item starts at unity and rises to its target: no blast at the first frame.
    current = {
      el, source, item, declared: declared != null,
      appliedDb: 0, targetDb, meter: createLoudnessMeter(), timer: null, lastAt: now(),
    };
    applyGain(0);
    current.timer = setIntervalFn(readMeter, METER_INTERVAL_MS);
    log('info', 'audio-leveling.attached', { contentId: item?.contentId ?? null, declaredLufs: declared, targetDb });
    return { ok: true, gainDb: 0, targetDb };
  }

  function detach() {
    stopMeter();
  }

  return { attach, detach, get context() { return ctx; }, get current() { return current; } };
}

let pageLeveler = null;
/** The page's one leveler (one AudioContext per page). */
export function getAudioLeveler(options) {
  pageLeveler ??= createAudioLeveler(options);
  return pageLeveler;
}
