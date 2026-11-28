/**
 * Loudness leveling for a screen's Player (opt-in per screen: `audio.leveling: true`).
 *
 * A normalized clip (~-14 LUFS, YouTube) and a film (~-24 LUFS dialogue, wide
 * peaks, a 5.1 track downmixed to the screen's stereo by the browser) at the
 * same element volume differ by about 10 dB. When leveling is on, each Player's
 * media element is routed through Web Audio:
 *
 *   element → source ─┬→ its makeup Gain ─┐
 *                     │                   ├→ shared Compressor (gentle) → Limiter → speakers
 *   (another element) ┼→ its makeup Gain ─┘
 *                     └→ its K-weighting → its Analyser (the meter, pre-gain)
 *
 * Every routed element has its own chain (source, makeup gain, meter, slew),
 * so a second Player (Show briefly, music behind a slideshow, an audio layer)
 * never touches the first. The makeup gain lifts a quiet programme toward
 * LEVELING_TARGET_LUFS and never cuts a loud one (0..MAX_MAKEUP_DB). Its
 * loudness is the one the source declares (Plex `metadata.loudness`) when it
 * has one, else a short-term meter: a 2048-sample snapshot read every 500 ms
 * (BS.1770 mean square), normalised by the element's own volume (Chromium
 * applies `volume` before the source node, so the knob and a filter duck are
 * never "undone"), silence gated, smoothed. The applied gain moves slowly up
 * and faster down, so dialogue is lifted without pumping. The limiter keeps
 * the output under 0 dBFS.
 *
 * Constraints this module owns:
 *   - One AudioContext per page (browsers cap live contexts).
 *   - `createMediaElementSource` can be called once per element: an element is
 *     sourced once and kept for its life. `release(el)` takes it off the chain
 *     and sends it straight to the speakers, so a captured element that keeps
 *     playing is never silent; attaching it again re-routes the same source.
 *   - A cross-origin element without CORS plays SILENT through Web Audio, so
 *     only a same-origin (proxy) or MSE blob source is leveled; others play
 *     directly, unleveled.
 *   - A suspended context (autoplay) would silence a routed element, so an
 *     element is routed only once the context runs; until then it plays
 *     directly and routing is retried on its next `play`. A routed element that
 *     plays on a context that stopped resumes it; a closed context drops the
 *     graph and asks each routed element's Player to reload the item (a new
 *     element), and the next element gets a fresh context.
 *   - The element's `volume` stays the person's volume.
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
/** How long attach waits on resume(): on a screen with no gesture it may never settle. */
export const RESUME_WAIT_MS = 300;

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
/** An element's own volume as the source node hears it (Chromium applies it before the node). */
const effectiveVolume = (el) => (el?.muted ? 0 : (Number.isFinite(el?.volume) ? el.volume : 1));

/**
 * The page's leveler.
 *   attach(el, { contentId, loudness, onLost }) routes an element (or restarts its item)
 *   release(el)   takes it off the chain (straight to the speakers), stops its meter
 *   appliedGain(el) its current makeup gain as a factor (1 when not leveled)
 *   stateOf(el)   its chain's state, for tests and diagnostics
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
  let shared = null;                 // { compressor, limiter }
  let sources = new WeakMap();       // element -> its one MediaElementAudioSourceNode (in ctx)
  const chains = new Map();          // element -> chain
  const pendingPlay = new WeakMap();
  // Bumped by release(el): an attach that waited on the context sees its element let go.
  const generations = new WeakMap();
  const generationOf = (el) => generations.get(el) ?? 0;

  // resume() may stay pending forever without a gesture (the spec neither resolves nor
  // rejects it): wait briefly, and let the deferral (route on the next play) take over.
  const resumeBriefly = async () => {
    let timer = null;
    try {
      await Promise.race([
        Promise.resolve(ctx?.resume?.()).catch(() => {}),
        new Promise((resolve) => { timer = setTimeout(resolve, RESUME_WAIT_MS); }),
      ]);
    } finally { clearTimeout(timer); }
  };

  const log = (level, event, data) => {
    try {
      if (level === 'sampled') logger?.sampled?.(event, data);
      else logger?.[level]?.(event, data);
    } catch { /* logging never breaks playback */ }
  };

  const dropContext = () => {
    for (const chain of chains.values()) {
      if (chain.timer != null) clearIntervalFn(chain.timer);
      chain.unlisten?.();
    }
    const lost = [...chains.values()];
    chains.clear();
    ctx = null;
    shared = null;
    sources = new WeakMap();
    return lost;
  };

  const ensureContext = () => {
    if (ctx) return ctx;
    if (!AudioContextCtor) return null;
    const created = new AudioContextCtor();
    ctx = created;
    const compressor = created.createDynamicsCompressor();
    const limiter = created.createDynamicsCompressor();
    for (const [node, cfg] of [[compressor, COMPRESSOR], [limiter, LIMITER]]) {
      node.threshold.value = cfg.threshold;
      node.ratio.value = cfg.ratio;
      node.knee.value = cfg.knee;
      node.attack.value = cfg.attack;
      node.release.value = cfg.release;
    }
    compressor.connect(limiter);
    limiter.connect(created.destination);
    shared = { compressor, limiter };
    created.onstatechange = () => {
      if (created !== ctx) return;
      log('info', 'audio-leveling.context-state', { state: created.state });
      if (created.state !== 'running' && created.state !== 'closed') {
        // Stopped mid-playback (an output device change, an interruption): no new
        // `play` comes, so a playing routed element would stay silent. Resume now.
        const playing = [...chains.values()].find((c) => c.el && !c.el.paused);
        if (playing) {
          log('warn', 'audio-leveling.context-not-running', { state: created.state, contentId: playing.item?.contentId ?? null });
          try { Promise.resolve(created.resume?.()).catch(() => {}); } catch { /* retried on the next play */ }
        }
      }
      if (created.state === 'closed') {
        const lost = dropContext();
        log('error', 'audio-leveling.context-closed', { routed: lost.length });
        // A routed element on a closed context can never sound again: its Player
        // reloads the item (a new element, routed afresh or played directly).
        for (const chain of lost) {
          try { chain.item?.onLost?.('context-closed'); } catch { /* a reload failure is the player's */ }
        }
      }
    };
    return created;
  };

  const applyGain = (chain, db) => {
    const g = dbToGain(db);
    if (typeof chain.gain.gain.setTargetAtTime === 'function') chain.gain.gain.setTargetAtTime(g, ctx?.currentTime ?? 0, 0.2);
    else chain.gain.gain.value = g;
  };

  const readMeter = (chain) => {
    const t = now();
    const dt = (t - (chain.lastAt ?? t)) / 1000;
    chain.lastAt = t;
    const vol = effectiveVolume(chain.el);
    if (!chain.declared && !chain.el.paused && vol >= 0.01) {
      const buf = new Float32Array(chain.analyser.fftSize || 2048);
      chain.analyser.getFloatTimeDomainData(buf);
      let sum = 0;
      for (let i = 0; i < buf.length; i += 1) sum += buf[i] * buf[i];
      // Undo the element's own volume: the meter measures the programme, not the knob.
      const programme = lufsFromMeanSquare(sum / buf.length) - 20 * Math.log10(vol);
      const measured = chain.meter.push(programme);
      if (measured != null) chain.targetDb = makeupGainDb(measured);
    }
    const next = stepGainDb(chain.appliedDb, chain.targetDb, dt);
    if (next !== chain.appliedDb) {
      chain.appliedDb = next;
      applyGain(chain, next);
      log('sampled', 'audio-leveling.applied', {
        gainDb: Math.round(next * 10) / 10, targetDb: Math.round(chain.targetDb * 10) / 10,
        contentId: chain.item?.contentId ?? null, source: chain.declared ? 'declared' : 'meter',
      });
    }
  };

  const startItem = (chain, item) => {
    const declared = knownLoudnessLufs(item);
    chain.item = item;
    chain.declared = declared != null;
    chain.targetDb = makeupGainDb(declared);
    chain.appliedDb = 0;                 // each item starts at unity and rises: no blast
    chain.meter.reset();
    chain.lastAt = now();
    applyGain(chain, 0);
    return declared;
  };

  const buildChain = (el, source, reused) => {
    const gain = ctx.createGain();
    gain.gain.value = 1;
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
    // A released element was going straight out: take it off that direct path.
    if (reused) { try { source.disconnect(); } catch { /* no edges */ } }
    source.connect(gain);
    gain.connect(shared.compressor);
    source.connect(shelf);
    shelf.connect(highpass);
    highpass.connect(analyser);
    const chain = { el, source, gain, shelf, highpass, analyser, meter: createLoudnessMeter(), item: null, declared: false, targetDb: 0, appliedDb: 0, timer: null, lastAt: now(), unlisten: null };
    // A routed element that plays on a context that stopped: resume it, and say so.
    const onPlay = () => {
      if (!ctx || ctx.state === 'running') return;
      log('warn', 'audio-leveling.context-not-running', { state: ctx.state, contentId: chain.item?.contentId ?? null });
      try { ctx.resume?.()?.catch?.(() => {}); } catch { /* retried on the next play */ }
    };
    el.addEventListener?.('play', onPlay);
    el.addEventListener?.('playing', onPlay);
    chain.unlisten = () => { el.removeEventListener?.('play', onPlay); el.removeEventListener?.('playing', onPlay); };
    chain.timer = setIntervalFn(() => readMeter(chain), METER_INTERVAL_MS);
    return chain;
  };

  async function attach(el, item = {}) {
    const usable = canLevelElement(el, pageUrl);
    if (!usable.ok) {
      log('info', 'audio-leveling.skipped', { reason: usable.reason, contentId: item?.contentId ?? null });
      return usable;
    }
    if (!ensureContext()) return { ok: false, reason: 'no-web-audio' };
    const generation = generationOf(el);
    if (ctx.state !== 'running') await resumeBriefly();
    // Its Player went (or the element left the page) while the context was asked to run.
    if (generationOf(el) !== generation || el.isConnected === false) return { ok: false, reason: 'released' };
    if (!ctx) return { ok: false, reason: 'context-closed' };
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
    let chain = chains.get(el);
    if (chain && chain.item?.contentId === item?.contentId) {
      chain.item = { ...chain.item, ...item };
      return { ok: true, gainDb: chain.appliedDb, targetDb: chain.targetDb };
    }
    if (!chain) {
      let source = sources.get(el);
      const reused = Boolean(source);
      if (!source) {
        source = ctx.createMediaElementSource(el);
        sources.set(el, source);
      }
      chain = buildChain(el, source, reused);
      chains.set(el, chain);
    }
    const declared = startItem(chain, item);
    log('info', 'audio-leveling.attached', {
      contentId: item?.contentId ?? null, declaredLufs: declared, targetDb: chain.targetDb, routed: chains.size,
      sampleRate: ctx.sampleRate ?? null, baseLatency: ctx.baseLatency ?? null, outputLatency: ctx.outputLatency ?? null,
    });
    return { ok: true, gainDb: 0, targetDb: chain.targetDb };
  }

  function release(el) {
    generations.set(el, generationOf(el) + 1);
    const pending = pendingPlay.get(el);
    if (pending) { el.removeEventListener?.('play', pending); pendingPlay.delete(el); }
    const chain = chains.get(el);
    if (!chain) return;
    chains.delete(el);
    if (chain.timer != null) clearIntervalFn(chain.timer);
    chain.unlisten?.();
    for (const n of [chain.gain, chain.shelf, chain.highpass]) { try { n.disconnect(); } catch { /* gone */ } }
    // The element stays captured: if it keeps playing it goes straight to the speakers.
    try { chain.source.disconnect(); chain.source.connect(ctx.destination); } catch { /* context gone */ }
    log('info', 'audio-leveling.released', { contentId: chain.item?.contentId ?? null, routed: chains.size });
  }

  return {
    attach,
    release,
    appliedGain: (el) => { const c = chains.get(el); return c ? dbToGain(c.appliedDb) : 1; },
    stateOf: (el) => { const c = chains.get(el); return c ? { appliedDb: c.appliedDb, targetDb: c.targetDb, declared: c.declared, contentId: c.item?.contentId ?? null } : null; },
    get context() { return ctx; },
  };
}

let pageLeveler = null;
/** The page's one leveler (one AudioContext per page). */
export function getAudioLeveler(options) {
  pageLeveler ??= createAudioLeveler(options);
  return pageLeveler;
}

/** The makeup gain (a factor) leveling applies to this element right now; 1 when none. */
export function appliedLevelingGain(el) {
  return pageLeveler ? pageLeveler.appliedGain(el) : 1;
}
