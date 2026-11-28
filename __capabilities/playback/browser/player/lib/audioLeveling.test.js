import { describe, it, expect, vi } from 'vitest';
import {
  LEVELING_TARGET_LUFS, MAX_MAKEUP_DB,
  makeupGainDb, lufsFromMeanSquare, stepGainDb, knownLoudnessLufs, canLevelElement,
  createLoudnessMeter, createAudioLeveler,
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
function fakeAudio({ state = 'running' } = {}) {
  const made = [];
  const node = (kind, extra = {}) => {
    const n = { kind, connected: [], connect: vi.fn((to) => { n.connected.push(to); return to; }), disconnect: vi.fn(() => { n.connected = []; }), ...extra };
    made.push(n);
    return n;
  };
  const param = (value) => ({ value, setTargetAtTime: vi.fn(function (v) { this.value = v; }) });
  class Ctx {
    constructor() { this.state = state; this.destination = { kind: 'destination' }; this.currentTime = 0; Ctx.count += 1; }
    resume = vi.fn(async () => { this.state = 'running'; });
    addEventListener() {}
    createMediaElementSource = vi.fn((el) => {
      if (el.__sourced) throw new Error('InvalidStateError: already connected');
      el.__sourced = true;
      return node('source', { el });
    });
    createGain() { return node('gain', { gain: param(1) }); }
    createDynamicsCompressor() {
      return node('compressor', { threshold: param(0), ratio: param(1), knee: param(0), attack: param(0), release: param(0) });
    }
    createBiquadFilter() { return node('biquad', { type: '', frequency: param(0), gain: param(0), Q: param(0) }); }
    createAnalyser() { return node('analyser', { fftSize: 0, getFloatTimeDomainData: vi.fn((buf) => buf.fill(0.05)) }); }
  }
  Ctx.count = 0;
  return { Ctx, made };
}

const page = 'https://daylight.example/screen/office';
const media = (src = 'https://daylight.example/api/v1/proxy/plex/stream/1') => {
  const handlers = {};
  return { currentSrc: src, src, crossOrigin: null, paused: false, volume: 0.4,
    addEventListener: vi.fn((k, fn) => { handlers[k] = fn; }), removeEventListener: vi.fn(), handlers };
};

describe('the leveling graph', () => {
  it('routes an element through makeup gain, the gentle compressor and a limiter to the speakers', async () => {
    const { Ctx, made } = fakeAudio();
    const leveler = createAudioLeveler({ AudioContextCtor: Ctx, pageUrl: page, setIntervalFn: () => 1, clearIntervalFn: () => {} });
    const el = media();
    expect(await leveler.attach(el, { contentId: 'plex:1', loudness: -24 })).toMatchObject({ ok: true, gainDb: expect.any(Number) });
    const source = made.find((n) => n.kind === 'source');
    const gain = made.find((n) => n.kind === 'gain');
    const [compressor, limiter] = made.filter((n) => n.kind === 'compressor');
    expect(source.connected).toContain(gain);
    expect(gain.connected).toContain(compressor);
    expect(compressor.connected).toContain(limiter);
    expect(limiter.connected[0]).toMatchObject({ kind: 'destination' });
    expect({ t: compressor.threshold.value, r: compressor.ratio.value, k: compressor.knee.value, a: compressor.attack.value, rel: compressor.release.value })
      .toEqual({ t: -24, r: 3, k: 12, a: 0.01, rel: 0.25 });
    expect(limiter.threshold.value).toBeLessThanOrEqual(-1);
    expect(limiter.ratio.value).toBeGreaterThanOrEqual(20);
    // The element's own volume stays the person's volume.
    expect(el.volume).toBe(0.4);
  });

  it('a declared loudness sets the gain target at once (a quiet film is lifted)', async () => {
    const { Ctx } = fakeAudio();
    const leveler = createAudioLeveler({ AudioContextCtor: Ctx, pageUrl: page, setIntervalFn: () => 1, clearIntervalFn: () => {} });
    const out = await leveler.attach(media(), { contentId: 'plex:1', loudness: -24 });
    expect(out.targetDb).toBe(8);
    const loud = await leveler.attach(media(), { contentId: 'youtube:x', loudness: -14 });
    expect(loud.targetDb).toBe(0);
  });

  it('one AudioContext per page; an element is sourced once, and a remounted element is wired anew', async () => {
    const { Ctx, made } = fakeAudio();
    const leveler = createAudioLeveler({ AudioContextCtor: Ctx, pageUrl: page, setIntervalFn: () => 1, clearIntervalFn: () => {} });
    const a = media();
    await leveler.attach(a, { contentId: 'plex:1' });
    await leveler.attach(a, { contentId: 'plex:1' });     // the same element again (a re-render): no second source
    const b = media();
    await leveler.attach(b, { contentId: 'plex:1' });     // a recovery remount's new element
    expect(Ctx.count).toBe(1);
    const sources = made.filter((n) => n.kind === 'source');
    expect(sources).toHaveLength(2);
    expect(sources[0].disconnect).toHaveBeenCalled();     // the old element no longer feeds the chain
  });

  it('skips a cross-origin element, leaving it playing directly (never silent)', async () => {
    const { Ctx, made } = fakeAudio();
    const leveler = createAudioLeveler({ AudioContextCtor: Ctx, pageUrl: page, setIntervalFn: () => 1, clearIntervalFn: () => {} });
    expect(await leveler.attach(media('https://cdn.example/v.mp4'), { contentId: 'x' })).toEqual({ ok: false, reason: 'cross-origin' });
    expect(made.some((n) => n.kind === 'source')).toBe(false);
  });

  it('does not route an element while the AudioContext cannot run (autoplay): it plays directly, and is routed on the next play', async () => {
    const { Ctx, made } = fakeAudio({ state: 'suspended' });
    Ctx.prototype.constructor = Ctx;
    const leveler = createAudioLeveler({ AudioContextCtor: class extends Ctx { resume = vi.fn(async () => {}); }, pageUrl: page, setIntervalFn: () => 1, clearIntervalFn: () => {} });
    const el = media();
    expect(await leveler.attach(el, { contentId: 'plex:1' })).toEqual({ ok: false, reason: 'context-suspended' });
    expect(made.some((n) => n.kind === 'source')).toBe(false);
    expect(el.addEventListener).toHaveBeenCalledWith('play', expect.any(Function), expect.anything());
  });

  it('no Web Audio at all: nothing happens', async () => {
    const leveler = createAudioLeveler({ AudioContextCtor: null, pageUrl: page });
    expect(await leveler.attach(media(), { contentId: 'plex:1' })).toEqual({ ok: false, reason: 'no-web-audio' });
  });
});
