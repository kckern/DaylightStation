import { describe, it, expect, vi } from 'vitest';
import {
  LEVELING_TARGET_LUFS, MAX_MAKEUP_DB,
  makeupGainDb, lufsFromMeanSquare, stepGainDb, knownLoudnessLufs, canLevelElement,
  createLoudnessMeter, createAudioLeveler, RESUME_WAIT_MS,
} from './audioLeveling.js';

describe('the makeup gain rule', () => {
  it('lifts a quiet programme toward the target and leaves a loud one alone', () => {
    expect(LEVELING_TARGET_LUFS).toBe(-16);
    expect(makeupGainDb(-24)).toBe(8);     // a Plex film's dialogue level
    expect(makeupGainDb(-16)).toBe(0);
    expect(makeupGainDb(-14)).toBe(0);     // a normalized YouTube clip: never cut
    expect(makeupGainDb(-9)).toBe(0);
  });

  it('is clamped to 0..+12 dB, and unknown loudness is no gain', () => {
    expect(MAX_MAKEUP_DB).toBe(12);
    expect(makeupGainDb(-40)).toBe(12);
    expect(makeupGainDb(null)).toBe(0);
    expect(makeupGainDb(NaN)).toBe(0);
  });

  it('reads loudness from a mean square (BS.1770: -0.691 + 10 log10)', () => {
    expect(lufsFromMeanSquare(1)).toBeCloseTo(-0.691, 3);
    expect(lufsFromMeanSquare(0.01)).toBeCloseTo(-20.691, 3);
    expect(lufsFromMeanSquare(0)).toBe(-Infinity);
  });

  it('moves the applied gain slowly up and faster down, so a meter never pumps', () => {
    // up at most 1 dB per second, down at most 6 dB per second
    expect(stepGainDb(0, 8, 0.5)).toBeCloseTo(0.5);
    expect(stepGainDb(0, 8, 20)).toBe(8);
    expect(stepGainDb(8, 0, 0.5)).toBeCloseTo(5);
    expect(stepGainDb(3, 3, 1)).toBe(3);
  });

  it('takes a loudness the source declares (Plex metadata.loudness, or a top-level loudness)', () => {
    expect(knownLoudnessLufs({ metadata: { loudness: -23.4 } })).toBe(-23.4);
    expect(knownLoudnessLufs({ loudness: '-18' })).toBe(-18);
    expect(knownLoudnessLufs({ metadata: { loudness: 0 } })).toBeNull();      // not a real programme level
    expect(knownLoudnessLufs({ metadata: {} })).toBeNull();
    expect(knownLoudnessLufs(null)).toBeNull();
  });
});

describe('which elements can be leveled (Web Audio mutes a cross-origin source)', () => {
  const page = 'https://daylight.example/screen/office';
  const el = (src) => ({ currentSrc: src, src, crossOrigin: null });

  it('a same-origin URL, a relative proxy path, or an MSE blob of this page', () => {
    expect(canLevelElement(el('https://daylight.example/api/v1/proxy/plex/stream/1'), page)).toEqual({ ok: true });
    expect(canLevelElement(el('/api/v1/share/jobs/s1/media'), page)).toEqual({ ok: true });
    expect(canLevelElement(el('blob:https://daylight.example/1b2c'), page)).toEqual({ ok: true });
  });

  it('skips another origin (it would play silent), and an element with no source yet', () => {
    expect(canLevelElement(el('https://cdn.example/v.mp4'), page)).toEqual({ ok: false, reason: 'cross-origin' });
    expect(canLevelElement(el(''), page)).toEqual({ ok: false, reason: 'no-source' });
    expect(canLevelElement(null, page)).toEqual({ ok: false, reason: 'no-element' });
  });

  it('a cross-origin source the element fetches with CORS can be leveled', () => {
    expect(canLevelElement({ currentSrc: 'https://cdn.example/v.mp4', crossOrigin: 'anonymous' }, page)).toEqual({ ok: true });
  });
});

describe('the short-term loudness meter', () => {
  it('ignores silence (the gate), so a quiet pause never raises the gain', () => {
    const meter = createLoudnessMeter();
    meter.push(lufsFromMeanSquare(1e-9));
    expect(meter.value()).toBeNull();
  });

  it('settles on a steady programme level, smoothed', () => {
    const meter = createLoudnessMeter({ smoothing: 0.5 });
    for (let i = 0; i < 20; i += 1) meter.push(-24);
    expect(meter.value()).toBeCloseTo(-24, 1);
    meter.push(-10);
    expect(meter.value()).toBeGreaterThan(-24);
    expect(meter.value()).toBeLessThan(-10);
  });
});

// A fake Web Audio graph: every node records what it connects to.
function fakeAudio({ state = 'running', sample = 0.05 } = {}) {
  const made = [];
  const node = (kind, extra = {}) => {
    const n = { kind, connected: [], connect: vi.fn((to) => { n.connected.push(to); return to; }), disconnect: vi.fn(() => { n.connected = []; }), ...extra };
    made.push(n);
    return n;
  };
  const param = (value) => ({ value, setTargetAtTime: vi.fn(function (v) { this.value = v; }) });
  const audio = { sample };
  class Ctx {
    constructor() {
      this.state = state; this.destination = { kind: 'destination' }; this.currentTime = 0;
      this.sampleRate = 48000; this.baseLatency = 0.01; this.outputLatency = 0.04; this.onstatechange = null;
      Ctx.instances.push(this);
    }
    resume = vi.fn(async () => { this.state = 'running'; });
    setState(next) { this.state = next; this.onstatechange?.(); }
    createMediaElementSource = vi.fn((el) => {
      if (el.__sourcedBy === this) throw new Error('InvalidStateError: already connected');
      el.__sourcedBy = this;
      return node('source', { el });
    });
    createGain() { return node('gain', { gain: param(1) }); }
    createDynamicsCompressor() {
      return node('compressor', { threshold: param(0), ratio: param(1), knee: param(0), attack: param(0), release: param(0) });
    }
    createBiquadFilter() { return node('biquad', { type: '', frequency: param(0), gain: param(0), Q: param(0) }); }
    createAnalyser() { return node('analyser', { fftSize: 0, getFloatTimeDomainData: vi.fn((buf) => buf.fill(audio.sample)) }); }
  }
  Ctx.instances = [];
  return { Ctx, made, audio };
}

const page = 'https://daylight.example/screen/office';
const media = (src = 'https://daylight.example/api/v1/proxy/plex/stream/1') => {
  const handlers = {};
  return { currentSrc: src, src, crossOrigin: null, paused: false, muted: false, volume: 1,
    addEventListener: vi.fn((k, fn) => { (handlers[k] ||= []).push(fn); }),
    removeEventListener: vi.fn((k, fn) => { handlers[k] = (handlers[k] || []).filter((f) => f !== fn); }),
    fire(k) { (handlers[k] || []).slice().forEach((fn) => fn()); }, handlers };
};
function leveler(audio, extra = {}) {
  const timers = [];
  let t = 0;
  const l = createAudioLeveler({
    AudioContextCtor: audio.Ctx, pageUrl: page, now: () => t,
    setIntervalFn: (fn) => { timers.push(fn); return timers.length; }, clearIntervalFn: (id) => { timers[id - 1] = null; },
    ...extra,
  });
  return { l, timers, advance(ms) { t += ms; timers.forEach((fn) => fn?.()); } };
}
const sourceOf = (made, el) => made.find((n) => n.kind === 'source' && n.el === el);

describe('the leveling graph', () => {
  it('routes an element through its own makeup gain into the shared compressor and limiter', async () => {
    const a = fakeAudio();
    const { l } = leveler(a);
    const el = media();
    expect(await l.attach(el, { contentId: 'plex:1', loudness: -24 })).toMatchObject({ ok: true });
    const source = sourceOf(a.made, el);
    const gain = source.connected.find((n) => n.kind === 'gain');
    const [compressor, limiter] = a.made.filter((n) => n.kind === 'compressor');
    expect(gain.connected).toContain(compressor);
    expect(compressor.connected).toContain(limiter);
    expect(limiter.connected[0]).toMatchObject({ kind: 'destination' });
    expect({ t: compressor.threshold.value, r: compressor.ratio.value, k: compressor.knee.value, a: compressor.attack.value, rel: compressor.release.value })
      .toEqual({ t: -24, r: 3, k: 12, a: 0.01, rel: 0.25 });
    expect(limiter.threshold.value).toBeLessThanOrEqual(-1);
    expect(limiter.ratio.value).toBeGreaterThanOrEqual(20);
    expect(el.volume).toBe(1);
  });

  it('a declared loudness sets the gain target at once (a quiet film is lifted, a loud clip is not)', async () => {
    const a = fakeAudio();
    const { l } = leveler(a);
    expect((await l.attach(media(), { contentId: 'plex:1', loudness: -24 })).targetDb).toBe(8);
    expect((await l.attach(media(), { contentId: 'youtube:x', loudness: -14 })).targetDb).toBe(0);
  });

  // C1: a second Player (Show briefly, music behind a slideshow, an audio layer)
  // must never silence the first one.
  it('a second element never disconnects the first: both stay routed and audible', async () => {
    const a = fakeAudio();
    const { l } = leveler(a);
    const programme = media();
    const brief = media('https://daylight.example/api/v1/proxy/plex/stream/2');
    await l.attach(programme, { contentId: 'plex:1' });
    await l.attach(brief, { contentId: 'plex:2' });
    const pSource = sourceOf(a.made, programme);
    expect(pSource.disconnect).not.toHaveBeenCalled();
    expect(pSource.connected.some((n) => n.kind === 'gain')).toBe(true);
    // The brief one ends (its Player unmounts): the programme resumes, still routed.
    l.release(brief);
    expect(pSource.connected.some((n) => n.kind === 'gain')).toBe(true);
    expect(a.Ctx.instances).toHaveLength(1);
  });

  it('the same element and item again is a no-op; the same element with a new item restarts its gain', async () => {
    const a = fakeAudio();
    const { l } = leveler(a);
    const el = media();
    await l.attach(el, { contentId: 'plex:1', loudness: -24 });
    await l.attach(el, { contentId: 'plex:1', loudness: -24 });
    expect(a.made.filter((n) => n.kind === 'source')).toHaveLength(1);
    const next = await l.attach(el, { contentId: 'plex:2', loudness: -14 });
    expect(next).toMatchObject({ ok: true, gainDb: 0, targetDb: 0 });
    expect(a.made.filter((n) => n.kind === 'source')).toHaveLength(1);   // sourced once, for its life
  });

  it('release stops the meter and takes the element off the chain; a captured element that keeps playing goes straight out', async () => {
    const a = fakeAudio();
    const { l, timers } = leveler(a);
    const el = media();
    await l.attach(el, { contentId: 'plex:1' });
    expect(timers.filter(Boolean)).toHaveLength(1);
    l.release(el);
    expect(timers.filter(Boolean)).toHaveLength(0);
    const source = sourceOf(a.made, el);
    expect(source.connected).toEqual([expect.objectContaining({ kind: 'destination' })]);
    // Reused later: re-attached through its one source, no second capture.
    await l.attach(el, { contentId: 'plex:3' });
    expect(a.made.filter((n) => n.kind === 'source')).toHaveLength(1);
    expect(source.connected.some((n) => n.kind === 'gain')).toBe(true);
    expect(source.connected.some((n) => n.kind === 'destination')).toBe(false);
  });

  it('skips a cross-origin element, leaving it playing directly (never silent)', async () => {
    const a = fakeAudio();
    const { l } = leveler(a);
    expect(await l.attach(media('https://cdn.example/v.mp4'), { contentId: 'x' })).toEqual({ ok: false, reason: 'cross-origin' });
    expect(a.made.some((n) => n.kind === 'source')).toBe(false);
  });

  it('does not route an element while the AudioContext cannot run (autoplay); it is routed on the next play', async () => {
    const a = fakeAudio({ state: 'suspended' });
    let allow = false;
    class Held extends a.Ctx { resume = vi.fn(async () => { if (allow) this.state = 'running'; }); }
    Held.instances = a.Ctx.instances;
    const { l } = leveler({ ...a, Ctx: Held });
    const el = media();
    expect(await l.attach(el, { contentId: 'plex:1' })).toEqual({ ok: false, reason: 'context-suspended' });
    expect(a.made.some((n) => n.kind === 'source')).toBe(false);
    allow = true;
    el.fire('play');
    await vi.waitFor(() => expect(sourceOf(a.made, el)).toBeTruthy());
  });

  it('logs the context it runs on: sample rate and latencies', async () => {
    const a = fakeAudio();
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), sampled: vi.fn() };
    const { l } = leveler(a, { logger });
    await l.attach(media(), { contentId: 'plex:1' });
    expect(logger.info).toHaveBeenCalledWith('audio-leveling.attached', expect.objectContaining({ sampleRate: 48000, baseLatency: 0.01, outputLatency: 0.04 }));
  });

  it('no Web Audio at all: nothing happens', async () => {
    const { l } = leveler({ Ctx: null });
    expect(await l.attach(media(), { contentId: 'plex:1' })).toEqual({ ok: false, reason: 'no-web-audio' });
  });
});

// I1: Chromium applies element.volume before the source node, so the meter
// reads post-volume audio. Each read is normalised by the element's own volume,
// or turning the master down (or a filter duck) would be "undone" by the lift.
describe('the meter reads the programme, not the volume knob', () => {
  const ms = (lufs) => 10 ** ((lufs + 0.691) / 10);   // mean square for a loudness
  const amplitudeFor = (lufs) => Math.sqrt(ms(lufs));

  it('a -14 LUFS clip at master 0.3 gets no lift', async () => {
    const a = fakeAudio();
    const { l, advance } = leveler(a);
    const el = media();
    el.volume = 0.3;
    a.audio.sample = amplitudeFor(-14) * 0.3;            // what the analyser hears after the volume
    await l.attach(el, { contentId: 'youtube:x' });
    for (let i = 0; i < 40; i += 1) advance(500);
    expect(l.stateOf(el).targetDb).toBe(0);
    expect(l.stateOf(el).appliedDb).toBe(0);
  });

  it('a filter duck to 0.3 is not undone, and a muted element is not read at all', async () => {
    const a = fakeAudio();
    const { l, advance } = leveler(a);
    const el = media();
    a.audio.sample = amplitudeFor(-20);
    await l.attach(el, { contentId: 'plex:1' });
    for (let i = 0; i < 40; i += 1) advance(500);
    const before = l.stateOf(el).targetDb;
    expect(before).toBeCloseTo(4, 0);
    el.volume = 0.3; a.audio.sample = amplitudeFor(-20) * 0.3;   // the duck
    for (let i = 0; i < 20; i += 1) advance(500);
    expect(l.stateOf(el).targetDb).toBeCloseTo(before, 0);
    el.muted = true; a.audio.sample = 0;
    for (let i = 0; i < 20; i += 1) advance(500);
    expect(l.stateOf(el).targetDb).toBeCloseTo(before, 0);
  });
});

// I2: a context that stops must not leave the screen silent.
describe('a context that stops running', () => {
  it('a routed element that plays while the context is suspended resumes it and says so', async () => {
    const a = fakeAudio();
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), sampled: vi.fn() };
    const { l } = leveler(a, { logger });
    const el = media();
    await l.attach(el, { contentId: 'plex:1' });
    const ctx = a.Ctx.instances[0];
    el.paused = true;                  // stopped while paused: nothing to resume for yet
    ctx.setState('suspended');
    ctx.resume.mockClear();
    el.paused = false;
    el.fire('playing');
    expect(ctx.resume).toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith('audio-leveling.context-not-running', expect.objectContaining({ state: 'suspended', contentId: 'plex:1' }));
  });

  it('a closed context drops the graph, asks each routed element\'s player to reload it, and the next element gets a fresh context', async () => {
    const a = fakeAudio();
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), sampled: vi.fn() };
    const { l } = leveler(a, { logger });
    const el = media();
    const onLost = vi.fn();
    await l.attach(el, { contentId: 'plex:1', onLost });
    a.Ctx.instances[0].setState('closed');
    expect(logger.error).toHaveBeenCalledWith('audio-leveling.context-closed', expect.anything());
    expect(onLost).toHaveBeenCalledWith('context-closed');
    expect(l.stateOf(el)).toBeNull();
    const fresh = media();
    expect(await l.attach(fresh, { contentId: 'plex:1' })).toMatchObject({ ok: true });
    expect(a.Ctx.instances).toHaveLength(2);
  });
});

describe('appliedLevelingGain (for a content-filter bleep over a lifted film)', () => {
  it('is the element\'s applied makeup gain as a factor, 1 when it is not leveled', async () => {
    const a = fakeAudio();
    const { l, advance } = leveler(a);
    const el = media();
    await l.attach(el, { contentId: 'plex:1', loudness: -24 });
    for (let i = 0; i < 40; i += 1) advance(500);
    expect(l.appliedGain(el)).toBeCloseTo(10 ** (8 / 20), 3);
    expect(l.appliedGain(media())).toBe(1);
  });
});

// A gesture-less screen: resume() may never settle (the spec has it neither
// resolve nor reject). The wait is bounded, and an element released (or gone)
// while it waited never gets a chain.
describe('a resume that never settles', () => {
  const never = (a) => { class Stuck extends a.Ctx { resume = vi.fn(() => new Promise(() => {})); } Stuck.instances = a.Ctx.instances; return Stuck; };

  it('is waited on briefly, then the element is deferred to its next play (not hung)', async () => {
    vi.useFakeTimers();
    try {
      const a = fakeAudio({ state: 'suspended' });
      const { l } = leveler({ ...a, Ctx: never(a) });
      const el = media();
      el.isConnected = true;
      const pending = l.attach(el, { contentId: 'plex:1' });
      await vi.advanceTimersByTimeAsync(RESUME_WAIT_MS + 10);
      await expect(pending).resolves.toEqual({ ok: false, reason: 'context-suspended' });
      expect(a.made.some((n) => n.kind === 'source')).toBe(false);
    } finally { vi.useRealTimers(); }
  });

  it('an element released (or taken out of the page) during the wait gets no chain', async () => {
    vi.useFakeTimers();
    try {
      const a = fakeAudio({ state: 'suspended' });
      let resolveResume;
      class Late extends a.Ctx { resume = vi.fn(() => new Promise((r) => { resolveResume = () => { this.state = 'running'; r(); }; })); }
      Late.instances = a.Ctx.instances;
      const { l, timers } = leveler({ ...a, Ctx: Late });
      const el = media();
      el.isConnected = true;
      const pending = l.attach(el, { contentId: 'plex:1' });
      l.release(el);                       // its Player went while the context waited
      resolveResume();
      await expect(pending).resolves.toEqual({ ok: false, reason: 'released' });
      expect(a.made.some((n) => n.kind === 'source')).toBe(false);
      expect(timers.filter(Boolean)).toHaveLength(0);

      const gone = media();
      gone.isConnected = true;
      a.Ctx.instances[0].state = 'suspended';
      const p2 = l.attach(gone, { contentId: 'plex:2' });
      gone.isConnected = false;            // removed from the page
      resolveResume();
      await expect(p2).resolves.toEqual({ ok: false, reason: 'released' });
    } finally { vi.useRealTimers(); }
  });
});

// The output device changed mid-film: the context suspends or is interrupted
// while an element plays, and no new `play` event comes.
describe('a context that stops during playback', () => {
  it('resumes at once when a routed element is playing', async () => {
    const a = fakeAudio();
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), sampled: vi.fn() };
    const { l } = leveler(a, { logger });
    const el = media();
    await l.attach(el, { contentId: 'plex:1' });
    const ctx = a.Ctx.instances[0];
    ctx.resume.mockClear();
    ctx.setState('interrupted');
    expect(ctx.resume).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith('audio-leveling.context-not-running', expect.objectContaining({ state: 'interrupted', contentId: 'plex:1' }));
  });

  it('leaves a context alone when nothing routed is playing', async () => {
    const a = fakeAudio();
    const { l } = leveler(a);
    const el = media();
    el.paused = true;
    await l.attach(el, { contentId: 'plex:1' });
    const ctx = a.Ctx.instances[0];
    ctx.resume.mockClear();
    ctx.setState('suspended');
    expect(ctx.resume).not.toHaveBeenCalled();
  });
});
