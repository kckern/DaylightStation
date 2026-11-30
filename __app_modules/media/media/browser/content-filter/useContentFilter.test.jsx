import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';

// Spy on the structured logger so we can assert observability events.
const mockLogger = vi.hoisted(() => ({ info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn(), sampled: vi.fn() }));
vi.mock("../../../../../frontend/src/lib/logging/singleton.js", () => ({ getChildLogger: () => mockLogger }));

import { useContentFilter, createSfxPlayer } from "./useContentFilter.js";
import { resetEffectAdjustedLog } from './contentFilter.js';
import * as fx from './__fixtures__/untrackedSegmentedBlur.js';
import { isSkipCardPaused } from "./skipCardState.js";

function makeFakeEl() {
  const handlers = {};
  const el = {
    currentTime: 0,
    muted: false,
    volume: 1,
    paused: false,
    addEventListener: (ev, fn) => { (handlers[ev] ||= []).push(fn); },
    removeEventListener: (ev, fn) => { handlers[ev] = (handlers[ev] || []).filter((h) => h !== fn); },
    fire: (ev) => (handlers[ev] || []).slice().forEach((h) => h()),
    listenerCount: () => Object.values(handlers).reduce((n, arr) => n + arr.length, 0),
  };
  el.pause = vi.fn(() => { el.paused = true; });
  el.play = vi.fn(() => { el.paused = false; });
  return el;
}

const profile = {
  categories: {
    'language/profanity': { effect: 'bleep', sound: 'car-horn' },
    'language/blasphemy': { effect: 'mute' },
    'violence/graphic': { effect: 'skip' },
    nudity: { effect: 'censor-bar' },
  },
};
const edl = {
  cues: [
    { id: 'ble', category: 'language/profanity/fuck', in: 10, out: 12 },
    { id: 'mut', category: 'language/blasphemy/god', in: 20, out: 22 },
    { id: 'skp', category: 'violence/graphic', in: 100, out: 130, label: 'fight' },
    { id: 'cen', category: 'nudity/toplessness', in: 200, out: 206, rect: { x: 0.4, y: 0.5, w: 0.2, h: 0.2 } },
  ],
};

function setup(overrides = {}) {
  const el = makeFakeEl();
  const transport = { seek: vi.fn((s) => { el.currentTime = s; }) };
  const sfx = { play: vi.fn(), stop: vi.fn() };
  // Stable identity, as in production (useCommonMediaController's useCallback):
  // an inline arrow here would re-run the hook's effect on every re-render.
  const getMediaEl = () => el;
  const hook = renderHook((p) => useContentFilter({
    getMediaEl, transport, sfx, edl, profile, enabled: true, ...overrides, ...p,
  }), { initialProps: {} });
  return { el, transport, sfx, hook };
}

describe('useContentFilter', () => {
  beforeEach(() => vi.clearAllMocks());

  it('logs a resolved summary (effect breakdown) at info on load', () => {
    setup();
    const call = mockLogger.info.mock.calls.find((c) => c[0] === 'content-filter.resolved');
    expect(call, 'content-filter.resolved emitted').toBeTruthy();
    expect(call[1].effects.mute).toBeGreaterThan(0);
    expect(call[1].effects['censor-bar']).toBeGreaterThan(0);
  });

  it('logs a rate-limited apply event (info-visible) when a cue activates', () => {
    const { el } = setup();
    act(() => { el.currentTime = 21; el.fire('timeupdate'); });
    const call = mockLogger.sampled.mock.calls.find((c) => c[0] === 'content-filter.applied');
    expect(call, 'content-filter.applied emitted').toBeTruthy();
    expect(call[1].effect).toBe('mute');
  });

  it('logs a session summary at unmount', () => {
    const { el, hook } = setup();
    act(() => { el.currentTime = 21; el.fire('timeupdate'); });
    hook.unmount();
    const call = mockLogger.info.mock.calls.find((c) => c[0] === 'content-filter.session');
    expect(call, 'content-filter.session emitted').toBeTruthy();
    expect(call[1].applied).toBeTruthy();
  });

  it('logs every run that did something, even when two runs look the same (one intro per episode)', () => {
    const { el, hook } = setup();
    const visit = () => { act(() => { el.currentTime = 21; el.fire('timeupdate'); }); act(() => { el.currentTime = 0; el.fire('timeupdate'); }); };
    visit();
    act(() => { hook.rerender({ override: { cueOverrides: {} } }); }); // a re-resolve ends the run
    visit();
    hook.unmount();
    const sums = mockLogger.info.mock.calls.filter((c) => c[0] === 'content-filter.session');
    expect(sums).toHaveLength(2);
    expect(sums[0][1]).toEqual(sums[1][1]);
  });

  it('does not log a run that did nothing', () => {
    const { hook } = setup();
    hook.unmount();
    expect(mockLogger.info.mock.calls.filter((c) => c[0] === 'content-filter.session')).toHaveLength(0);
  });

  it('logs resolved again for another title or part with the same filter shape', () => {
    const { hook } = setup({ edl: { ...edl, contentId: 'plex:1' } });
    act(() => { hook.rerender({ edl: { ...edl, contentId: 'plex:2' } }); });
    act(() => { hook.rerender({ edl: { ...edl, contentId: 'plex:2' }, part: 'p2' }); });
    act(() => { hook.rerender({ edl: { ...edl, contentId: 'plex:2' }, part: 'p2', override: { cueOverrides: {} } }); }); // same title, part, shape
    const resolved = mockLogger.info.mock.calls.filter((c) => c[0] === 'content-filter.resolved');
    expect(resolved).toHaveLength(3);
    expect(resolved[0][1]).toEqual(resolved[1][1]); // the identity is in the dedupe key, not the payload
    expect(resolved[0][1]).not.toHaveProperty('contentId');
  });

  it('seeks past a skip cue (past its widened end)', () => {
    const { el, transport } = setup();
    act(() => { el.currentTime = 110; el.fire('timeupdate'); });
    const arg = transport.seek.mock.calls[0][0];
    expect(arg).toBeGreaterThan(130);
    expect(arg).toBeLessThan(131);
  });

  it('releases an active mute when the user seeks away before the cue ends', () => {
    const { el } = setup();
    act(() => { el.currentTime = 21; el.fire('timeupdate'); });
    expect(el.muted).toBe(true);
    act(() => { el.currentTime = 500; el.fire('seeking'); });
    expect(el.muted).toBe(false); // seek releases the mute immediately
  });

  it('re-arms on the seeked event (not just timeupdate)', () => {
    const { el } = setup();
    act(() => { el.currentTime = 21; el.fire('seeked'); });
    expect(el.muted).toBe(true);
  });

  it('mutes during a mute cue and unmutes on exit', () => {
    const { el } = setup();
    act(() => { el.currentTime = 21; el.fire('timeupdate'); });
    expect(el.muted).toBe(true);
    act(() => { el.currentTime = 23; el.fire('timeupdate'); });
    expect(el.muted).toBe(false);
  });

  it('bleeps: mutes source and plays the SFX during a bleep cue', () => {
    const { el, sfx } = setup();
    act(() => { el.currentTime = 11; el.fire('timeupdate'); });
    expect(el.muted).toBe(true);
    expect(sfx.play).toHaveBeenCalledWith('car-horn', { volume: 1 });
    act(() => { el.currentTime = 13; el.fire('timeupdate'); });
    expect(sfx.stop).toHaveBeenCalled();
    expect(el.muted).toBe(false);
  });

  it('exposes active overlay cues (censor-bar) with their effect name', () => {
    const { el, hook } = setup();
    act(() => { el.currentTime = 202; el.fire('timeupdate'); });
    const ov = hook.result.current.activeOverlays;
    expect(ov).toHaveLength(1);
    expect(ov[0].effect).toBe('censor-bar');
    expect(ov[0].cue.id).toBe('cen');
    act(() => { el.currentTime = 210; el.fire('timeupdate'); });
    // On exit the overlay stays mounted, hidden, for the fade (removal: next test).
    expect(hook.result.current.activeOverlays).toEqual([expect.objectContaining({ effect: 'censor-bar', visible: false })]);
  });

  it('fades an overlay OUT: lingers visible:false for the fade window, then removes it', () => {
    vi.useFakeTimers();
    try {
      // Stable getMediaEl/transport/sfx so the effect does NOT re-run on each
      // setState (matches the real app's useCallback/useMemo) — otherwise the fade
      // lifecycle would be torn down every render and never linger.
      const el = makeFakeEl();
      const getMediaEl = () => el;
      const transport = { seek: vi.fn() };
      const sfx = { play: vi.fn(), stop: vi.fn() };
      const hook = renderHook(() => useContentFilter({ getMediaEl, transport, sfx, edl, profile, enabled: true }));

      act(() => { el.currentTime = 202; el.fire('timeupdate'); }); // cue active
      expect(hook.result.current.activeOverlays).toEqual([
        expect.objectContaining({ effect: 'censor-bar', visible: true }),
      ]);

      act(() => { el.currentTime = 210; el.fire('timeupdate'); }); // cue exits → fade out
      expect(hook.result.current.activeOverlays).toEqual([
        expect.objectContaining({ effect: 'censor-bar', visible: false }),
      ]);

      act(() => { vi.advanceTimersByTime(300); }); // fade window elapses → unmount
      expect(hook.result.current.activeOverlays).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('cancels a pending fade-out if the cue re-activates within the window', () => {
    vi.useFakeTimers();
    try {
      const el = makeFakeEl();
      const getMediaEl = () => el;
      const transport = { seek: vi.fn() };
      const sfx = { play: vi.fn(), stop: vi.fn() };
      const hook = renderHook(() => useContentFilter({ getMediaEl, transport, sfx, edl, profile, enabled: true }));

      act(() => { el.currentTime = 202; el.fire('timeupdate'); });      // active
      act(() => { el.currentTime = 210; el.fire('timeupdate'); });      // fading out
      act(() => { el.currentTime = 203; el.fire('timeupdate'); });      // back in-cue
      expect(hook.result.current.activeOverlays).toEqual([
        expect.objectContaining({ effect: 'censor-bar', visible: true }),
      ]);
      // The earlier removal timer must NOT fire now that it's visible again.
      act(() => { vi.advanceTimersByTime(300); });
      expect(hook.result.current.activeOverlays).toEqual([
        expect.objectContaining({ effect: 'censor-bar', visible: true }),
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not double-render a title-card as both an overlay and activeCard', () => {
    const tcEdl = { cues: [{ id: 'tc', effect: 'title-card', category: 'meta/x', in: 20, out: 24, text: 'Skipped a scene.' }] };
    const { el, hook } = setup({ edl: tcEdl, profile: { categories: {} } });
    act(() => { el.currentTime = 21; el.fire('timeupdate'); });
    expect(hook.result.current.activeOverlays.some((o) => o.effect === 'title-card')).toBe(true);
    expect(hook.result.current.activeCard).toBeNull(); // rendered via overlay only
  });

  it('filterActive: false at t=0, true inside a mute cue, false after leaving it', () => {
    const { el, hook } = setup();
    expect(hook.result.current.filterActive).toBe(false);
    act(() => { el.currentTime = 21; el.fire('timeupdate'); });
    expect(hook.result.current.filterActive).toBe(true);
    act(() => { el.currentTime = 30; el.fire('timeupdate'); });
    expect(hook.result.current.filterActive).toBe(false);
  });

  it('filterActive: true while a skip-card is showing', () => {
    vi.useFakeTimers();
    const scEdl = { cues: [{ id: 'sc', effect: 'skip-card', category: 'x', in: 10, out: 40, text: 'Skipped.', holdSec: 2.5 }] };
    const { el, hook } = setup({ edl: scEdl, profile: { categories: {} } });
    act(() => { el.currentTime = 11; el.fire('timeupdate'); });
    expect(hook.result.current.filterActive).toBe(true);
    act(() => { vi.advanceTimersByTime(2600); });
    act(() => { el.fire('timeupdate'); });
    expect(hook.result.current.filterActive).toBe(false);
    vi.useRealTimers();
  });

  it('fireCount counts a skip-card once', () => {
    vi.useFakeTimers();
    const scEdl = { cues: [{ id: 'sc', effect: 'skip-card', category: 'x', in: 10, out: 40, text: 'Skipped a scene.', holdSec: 2.5 }] };
    const { el, hook } = setup({ edl: scEdl, profile: { categories: {} } });
    act(() => { el.currentTime = 11; el.fire('timeupdate'); });
    expect(hook.result.current.fireCount).toBe(1);
    act(() => { vi.advanceTimersByTime(2600); });
    act(() => { el.fire('timeupdate'); });
    expect(hook.result.current.fireCount).toBe(1);
    vi.useRealTimers();
  });

  it('fireCount does not count a title-card (it filters nothing)', () => {
    const tcEdl = { cues: [{ id: 'tc', effect: 'title-card', category: 'meta/x', in: 20, out: 24, text: 'Heads up.' }] };
    const { el, hook } = setup({ edl: tcEdl, profile: { categories: {} } });
    act(() => { el.currentTime = 21; el.fire('timeupdate'); });
    expect(hook.result.current.fireCount).toBe(0);
  });

  it('skip-card: seeks past, pauses (buffer behind card), shows card, resumes after hold', () => {
    vi.useFakeTimers();
    const scEdl = { cues: [{ id: 'sc', effect: 'skip-card', category: 'x', in: 10, out: 40, text: 'Skipped a scene.', holdSec: 2.5 }] };
    const el = makeFakeEl();
    const transport = { seek: vi.fn((s) => { el.currentTime = s; }) };
    const hook = renderHook(() => useContentFilter({ getMediaEl: () => el, transport, edl: scEdl, profile: { categories: {} }, enabled: true }));
    act(() => { el.currentTime = 11; el.fire('timeupdate'); });
    expect(transport.seek).toHaveBeenCalledWith(expect.closeTo(40.05, 2)); // jump to resume point
    expect(el.pause).toHaveBeenCalled();                                    // freeze/buffer behind card
    expect(hook.result.current.activeCard.text).toBe('Skipped a scene.');
    expect(isSkipCardPaused()).toBe(true);                                  // loading spinner suppressed
    act(() => { vi.advanceTimersByTime(2600); });                          // hold elapses (real-time)
    expect(el.play).toHaveBeenCalled();                                    // resume instantly
    expect(hook.result.current.activeCard).toBeNull();
    expect(isSkipCardPaused()).toBe(false);                                // spinner re-enabled
    vi.useRealTimers();
  });

  it('skip-card: a film the viewer had paused stays paused after the card', () => {
    vi.useFakeTimers();
    const scEdl = { cues: [{ id: 'sc', effect: 'skip-card', category: 'x', in: 10, out: 40, text: 'Skipped.', holdSec: 2.5 }] };
    const el = makeFakeEl();
    el.paused = true;
    const transport = { seek: vi.fn((s) => { el.currentTime = s; }) };
    const hook = renderHook(() => useContentFilter({ getMediaEl: () => el, transport, edl: scEdl, profile: { categories: {} }, enabled: true }));
    act(() => { el.currentTime = 11; el.fire('timeupdate'); });
    expect(hook.result.current.activeCard.text).toBe('Skipped.');
    expect(transport.seek).toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(2600); });
    expect(el.play).not.toHaveBeenCalled();
    expect(hook.result.current.activeCard).toBeNull();
    expect(isSkipCardPaused()).toBe(false);
    vi.useRealTimers();
  });

  it('skip-card: rewinding into a skipped scene skips it again', () => {
    vi.useFakeTimers();
    const scEdl = { cues: [{ id: 'sc', effect: 'skip-card', category: 'x', in: 10, out: 40, text: 'Skipped.', holdSec: 2.5 }] };
    const el = makeFakeEl();
    const transport = { seek: vi.fn((s) => { el.currentTime = s; }) };
    renderHook(() => useContentFilter({ getMediaEl: () => el, transport, edl: scEdl, profile: { categories: {} }, enabled: true }));
    act(() => { el.currentTime = 11; el.fire('timeupdate'); });
    act(() => { vi.advanceTimersByTime(2600); });
    act(() => { el.fire('timeupdate'); });                       // landed past the scene
    expect(transport.seek).toHaveBeenCalledTimes(1);
    act(() => { el.currentTime = 30; el.fire('seeking'); el.fire('seeked'); }); // rewind into it
    expect(transport.seek).toHaveBeenCalledTimes(2);
    expect(transport.seek).toHaveBeenLastCalledWith(expect.closeTo(40.05, 2));
    vi.useRealTimers();
  });

  it('skip-card: a seek that did not land is redone when the card ends', () => {
    vi.useFakeTimers();
    const scEdl = { cues: [{ id: 'sc', effect: 'skip-card', category: 'x', in: 10, out: 40, text: 'Skipped.', holdSec: 2.5 }] };
    const el = makeFakeEl();
    const transport = { seek: vi.fn() };                         // the seek never lands
    renderHook(() => useContentFilter({ getMediaEl: () => el, transport, edl: scEdl, profile: { categories: {} }, enabled: true }));
    act(() => { el.currentTime = 11; el.fire('timeupdate'); });
    act(() => { vi.advanceTimersByTime(2600); });
    expect(transport.seek).toHaveBeenCalledTimes(2);             // retried before resuming inside the scene
    vi.useRealTimers();
  });

  it('does nothing when disabled', () => {
    const { el, transport } = setup({ enabled: false });
    act(() => { el.currentTime = 110; el.fire('timeupdate'); });
    act(() => { el.currentTime = 11; el.fire('timeupdate'); });
    expect(transport.seek).not.toHaveBeenCalled();
    expect(el.muted).toBe(false);
  });

  it('ignores cues whose effect has no registered handler', () => {
    const weird = { cues: [{ id: 'x', category: 'x', in: 10, out: 12, effect: 'no-such-effect' }] };
    const { el, transport, hook } = setup({ edl: weird, profile: { categories: {} } });
    act(() => { el.currentTime = 11; el.fire('timeupdate'); });
    expect(transport.seek).not.toHaveBeenCalled();
    expect(hook.result.current.activeOverlays).toEqual([]);
  });

  it('a bleep cue with no sound starts the tone through the sfx player', () => {
    const sfx = { play: vi.fn(), tone: vi.fn(), stop: vi.fn() };
    const { el } = setup({
      sfx,
      profile: { categories: { language: { effect: 'bleep' } } },
      edl: { cues: [{ id: 'b1', category: 'language/profanity/damn', in: 10, out: 11, precision: 'ms' }] },
    });
    act(() => { el.currentTime = 10.5; el.fire('timeupdate'); });
    expect(sfx.tone).toHaveBeenCalledTimes(1);
    expect(el.muted).toBe(true);
  });

  it('fireCount increments once per cue entry', () => {
    const { el, hook } = setup();
    expect(hook.result.current.fireCount).toBe(0);
    act(() => { el.currentTime = 20.5; el.fire('timeupdate'); });
    act(() => { el.currentTime = 20.7; el.fire('timeupdate'); }); // same cue, no new entry
    expect(hook.result.current.fireCount).toBe(1);
  });

  describe('overlapping word cues (padded windows overlap)', () => {
    // "damn" 10.0–10.3 and "hell" 10.6–10.9 resolve with pads to 9.80–10.45 and
    // 10.40–11.05. The first cue's exit must not release audio the second holds.
    const words = { cues: [
      { id: 'damn', category: 'language/profanity/damn', in: 10.0, out: 10.3, precision: 'ms' },
      { id: 'hell', category: 'language/profanity/hell', in: 10.6, out: 10.9, precision: 'ms' },
    ] };
    const tickAt = (el, t) => act(() => { el.currentTime = t; el.fire('timeupdate'); });

    it('resolves to the overlapping padded windows', () => {
      const { hook } = setup({ edl: words, profile: { categories: { language: { effect: 'mute' } } } });
      const [a, b] = hook.result.current.effectiveCues;
      expect([+a.in.toFixed(2), +a.out.toFixed(2)]).toEqual([9.8, 10.45]);
      expect([+b.in.toFixed(2), +b.out.toFixed(2)]).toEqual([10.4, 11.05]);
    });

    it('mute: stays muted from the first exit until the second cue ends', () => {
      const { el } = setup({ edl: words, profile: { categories: { language: { effect: 'mute' } } } });
      tickAt(el, 10.0);
      tickAt(el, 10.42); // both entered
      tickAt(el, 10.5); // first exits, second still entered
      expect(el.muted).toBe(true);
      tickAt(el, 11.0);
      expect(el.muted).toBe(true);
      tickAt(el, 11.2);
      expect(el.muted).toBe(false);
    });

    it('bleep: the first exit does not stop the tone the second cue relies on', () => {
      const sfx = { play: vi.fn(), tone: vi.fn(), stop: vi.fn() };
      const { el } = setup({ sfx, edl: words, profile: { categories: { language: { effect: 'bleep' } } } });
      tickAt(el, 10.0);
      tickAt(el, 10.42);
      tickAt(el, 10.5);
      tickAt(el, 11.0);
      expect(el.muted).toBe(true);
      expect(sfx.stop).not.toHaveBeenCalled();
      tickAt(el, 11.2);
      expect(el.muted).toBe(false);
      expect(sfx.stop).toHaveBeenCalled();
    });
  });

  it('survives an unstable getMediaEl/transport identity (new arrow every render)', () => {
    const el = makeFakeEl();
    const sfx = { play: vi.fn(), tone: vi.fn(), stop: vi.fn() };
    const hook = renderHook(() => useContentFilter({
      getMediaEl: () => el, transport: { seek: (s) => { el.currentTime = s; } },
      sfx, edl, profile, enabled: true,
    }));
    act(() => { el.currentTime = 20.5; el.fire('timeupdate'); });
    expect(el.muted).toBe(true);
    expect(hook.result.current.fireCount).toBe(1);
    act(() => { el.currentTime = 21; el.fire('timeupdate'); });
    act(() => { el.currentTime = 21.5; el.fire('timeupdate'); });
    expect(el.muted).toBe(true);
    expect(hook.result.current.fireCount).toBe(1);
  });

  describe('bleep tone across pause and stall', () => {
    const bleepEdl = { cues: [{ id: 'b1', category: 'language/profanity/damn', in: 10, out: 12, precision: 'ms' }] };
    const bleepProfile = { categories: { language: { effect: 'bleep' } } };

    for (const ev of ['pause', 'waiting']) {
      it(`stops the tone on ${ev} but keeps the video muted, and restarts it on playing`, () => {
        const sfx = { play: vi.fn(), tone: vi.fn(), stop: vi.fn() };
        const { el } = setup({ sfx, edl: bleepEdl, profile: bleepProfile });
        act(() => { el.currentTime = 11; el.fire('timeupdate'); });
        expect(sfx.tone).toHaveBeenCalledTimes(1);
        act(() => { el.fire(ev); });
        expect(sfx.stop).toHaveBeenCalledTimes(1);
        expect(el.muted).toBe(true);
        el.volume = 0.4;
        act(() => { el.fire('playing'); });
        expect(sfx.tone).toHaveBeenCalledTimes(2);
        expect(sfx.tone).toHaveBeenLastCalledWith({ volume: 0.4 });
        expect(el.muted).toBe(true);
      });
    }

    it('does not restart the tone on playing once the bleep cue has ended', () => {
      const sfx = { play: vi.fn(), tone: vi.fn(), stop: vi.fn() };
      const { el } = setup({ sfx, edl: bleepEdl, profile: bleepProfile });
      act(() => { el.currentTime = 11; el.fire('timeupdate'); });
      act(() => { el.fire('pause'); });
      act(() => { el.currentTime = 30; el.fire('playing'); });
      expect(sfx.tone).toHaveBeenCalledTimes(1);
      expect(el.muted).toBe(false);
    });

    it('pause with no bleep entered leaves the sfx player alone', () => {
      const sfx = { play: vi.fn(), tone: vi.fn(), stop: vi.fn() };
      const { el } = setup({ sfx });
      act(() => { el.currentTime = 21; el.fire('timeupdate'); }); // a mute cue
      act(() => { el.fire('pause'); });
      expect(sfx.stop).not.toHaveBeenCalled();
    });
  });
});

describe('createSfxPlayer', () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => vi.unstubAllGlobals());

  const flush = () => new Promise((r) => setTimeout(r, 0));
  const fakeTone = () => ({ start: vi.fn(() => true), stop: vi.fn() });
  const degradedReasons = () => mockLogger.sampled.mock.calls
    .filter((c) => c[0] === 'content-filter.bleep.degraded').map((c) => c[1].reason);
  function stubAudio({ throws = false, rejects = false } = {}) {
    const made = [];
    vi.stubGlobal('Audio', vi.fn(function FakeAudio(url) {
      if (throws) throw new Error('bad src');
      const a = { url, loop: false, pause: vi.fn(), play: vi.fn(() => (rejects ? Promise.reject(new Error('NotAllowed')) : Promise.resolve())) };
      made.push(a);
      return a;
    }));
    return made;
  }

  it('pauses the previous looping sound before starting another', () => {
    const made = stubAudio();
    const sfx = createSfxPlayer({ horn: '/horn.mp3' }, { tone: fakeTone() });
    sfx.play('horn');
    sfx.play('horn');
    expect(made).toHaveLength(2);
    expect(made[0].pause).toHaveBeenCalled();
    expect(made[1].pause).not.toHaveBeenCalled();
  });

  it('falls back to the tone and logs when the Audio element cannot be built', () => {
    stubAudio({ throws: true });
    const tone = fakeTone();
    createSfxPlayer({ horn: '/horn.mp3' }, { tone }).play('horn');
    expect(tone.start).toHaveBeenCalledTimes(1);
    expect(degradedReasons()).toContain('audio-error');
  });

  it('falls back to the tone and logs when play() rejects', async () => {
    stubAudio({ rejects: true });
    const tone = fakeTone();
    createSfxPlayer({ horn: '/horn.mp3' }, { tone }).play('horn');
    await flush();
    expect(tone.start).toHaveBeenCalledTimes(1);
    expect(degradedReasons()).toContain('play-rejected');
  });

  it('does not start the tone for a rejection that lands after stop()', async () => {
    stubAudio({ rejects: true });
    const tone = fakeTone();
    const sfx = createSfxPlayer({ horn: '/horn.mp3' }, { tone });
    sfx.play('horn');
    sfx.stop();
    await flush();
    expect(tone.start).not.toHaveBeenCalled();
  });

  it('passes the volume to the tone and sets it on a named sound', () => {
    const made = stubAudio();
    const tone = fakeTone();
    const sfx = createSfxPlayer({ horn: '/horn.mp3' }, { tone });
    sfx.tone({ volume: 0.5 });
    expect(tone.start).toHaveBeenCalledWith({ volume: 0.5 });
    sfx.play('horn', { volume: 0.2 });
    expect(made[0].volume).toBe(0.2);
  });

  it('plays the tone and logs for a sound name with no URL', () => {
    const tone = fakeTone();
    createSfxPlayer({}, { tone }).play('horn');
    expect(tone.start).toHaveBeenCalledTimes(1);
    expect(degradedReasons()).toContain('unknown-sound');
  });
});

describe('useContentFilter — media element replaced under a stable getMediaEl', () => {
  beforeEach(() => vi.clearAllMocks());

  it('rebinds to the new element (re-keyed <video>) and releases the old one', () => {
    const oldEl = makeFakeEl();
    const newEl = makeFakeEl();
    let current = oldEl;
    const getMediaEl = () => current;
    const transport = { seek: vi.fn() };
    const sfx = { play: vi.fn(), tone: vi.fn(), stop: vi.fn() };
    const hook = renderHook(() => useContentFilter({ getMediaEl, transport, sfx, edl, profile, enabled: true }));
    act(() => { oldEl.currentTime = 21; oldEl.fire('timeupdate'); });
    expect(oldEl.muted).toBe(true);

    current = newEl; // VideoPlayer re-keyed the element; getMediaEl identity unchanged
    hook.rerender();
    expect(oldEl.listenerCount()).toBe(0);
    expect(oldEl.muted).toBe(false); // hold released on the old element
    act(() => { newEl.currentTime = 21; newEl.fire('timeupdate'); });
    expect(newEl.muted).toBe(true);
    const call = mockLogger.info.mock.calls.find((c) => c[0] === 'content-filter.element.rebound');
    expect(call?.[1]).toEqual({ from: 'detached', gen: 1 });
  });

  it('binds once an element appears after the first commit', () => {
    let current = null;
    const getMediaEl = () => current;
    const sfx = { play: vi.fn(), tone: vi.fn(), stop: vi.fn() };
    const hook = renderHook(() => useContentFilter({ getMediaEl, transport: { seek: vi.fn() }, sfx, edl, profile, enabled: true }));
    const el = makeFakeEl();
    current = el;
    hook.rerender();
    act(() => { el.currentTime = 21; el.fire('timeupdate'); });
    expect(el.muted).toBe(true);
    const call = mockLogger.info.mock.calls.find((c) => c[0] === 'content-filter.element.rebound');
    expect(call?.[1]).toEqual({ from: 'none', gen: 1 });
  });
});

describe('useContentFilter — preview: re-resolve, bypass, lastFired', () => {
  beforeEach(() => vi.clearAllMocks());

  it('re-resolve while inside an already-done skip does not seek again', () => {
    vi.useFakeTimers();
    const mk = () => ({ cues: [{ id: 'sc', effect: 'skip-card', category: 'x', in: 10, out: 40, text: 'Skipped.', holdSec: 2.5 }] });
    const el = makeFakeEl();
    const transport = { seek: vi.fn() };                         // the seek is still in flight: playhead stays inside
    const getMediaEl = () => el;
    const pf = { categories: {} };
    const hook = renderHook(({ e }) => useContentFilter({ getMediaEl, transport, edl: e, profile: pf, enabled: true }), { initialProps: { e: mk() } });
    act(() => { el.currentTime = 11; el.fire('timeupdate'); });
    expect(transport.seek).toHaveBeenCalledTimes(1);
    act(() => { vi.advanceTimersByTime(2600); });                // card ends; reseek (did not land)
    const after = transport.seek.mock.calls.length;
    hook.rerender({ e: mk() });                                  // refresh: new effectiveCues, same skip id
    act(() => { el.currentTime = 12; el.fire('timeupdate'); });
    expect(transport.seek).toHaveBeenCalledTimes(after);
    vi.useRealTimers();
  });

  it('an entered mute whose cue disappears after re-resolve is released', () => {
    const el = makeFakeEl();
    const transport = { seek: vi.fn() };
    const getMediaEl = () => el;
    const pf = { categories: {} };
    const withMute = { cues: [{ id: 'm', effect: 'mute', category: 'language/x', in: 20, out: 30 }] };
    const hook = renderHook(({ e }) => useContentFilter({ getMediaEl, transport, edl: e, profile: pf, enabled: true }), { initialProps: { e: withMute } });
    act(() => { el.currentTime = 21; el.fire('timeupdate'); });
    expect(el.muted).toBe(true);
    act(() => { hook.rerender({ e: { cues: [] } }); });
    expect(el.muted).toBe(false);
    act(() => { el.currentTime = 22; el.fire('timeupdate'); });
    expect(el.muted).toBe(false);
  });

  it('a mute still present after re-resolve stays muted with no gap', () => {
    const el = makeFakeEl();
    const getMediaEl = () => el;
    const pf = { categories: {} };
    const mk = () => ({ cues: [{ id: 'm', effect: 'mute', category: 'language/x', in: 20, out: 30 }] });
    const hook = renderHook(({ e }) => useContentFilter({ getMediaEl, transport: { seek: vi.fn() }, edl: e, profile: pf, enabled: true }), { initialProps: { e: mk() } });
    act(() => { el.currentTime = 21; el.fire('timeupdate'); });
    act(() => { hook.rerender({ e: mk() }); });
    expect(el.muted).toBe(true); // re-applied in the same commit, not on the next tick
  });

  it('unmounting mid-mute releases it', () => {
    const el = makeFakeEl();
    const getMediaEl = () => el;
    const e = { cues: [{ id: 'm', effect: 'mute', category: 'language/x', in: 20, out: 30 }] };
    const hook = renderHook(() => useContentFilter({ getMediaEl, transport: { seek: vi.fn() }, edl: e, profile: { categories: {} }, enabled: true }));
    act(() => { el.currentTime = 21; el.fire('timeupdate'); });
    expect(el.muted).toBe(true);
    hook.unmount();
    expect(el.muted).toBe(false);
  });

  it('a re-resolve inside a mute neither re-enters it nor counts another fire', () => {
    const el = makeFakeEl();
    const getMediaEl = () => el;
    const pf = { categories: {} };
    const mk = () => ({ cues: [{ id: 'm', effect: 'mute', category: 'language/x', in: 20, out: 30 }] });
    const hook = renderHook(({ e }) => useContentFilter({ getMediaEl, transport: { seek: vi.fn() }, edl: e, profile: pf, enabled: true }), { initialProps: { e: mk() } });
    act(() => { el.currentTime = 21; el.fire('timeupdate'); });
    act(() => { hook.rerender({ e: mk() }); });
    act(() => { el.currentTime = 22; el.fire('timeupdate'); });
    expect(hook.result.current.fireCount).toBe(1);
    act(() => { el.currentTime = 31; el.fire('timeupdate'); });
    expect(el.muted).toBe(false); // one hold, released once
  });

  it("peek('va1'): the mute does not apply inside va1; after passing va1.out it applies again on a later pass", () => {
    const el = makeFakeEl();
    const getMediaEl = () => el;
    const pf = { categories: {} };
    const e = { cues: [{ id: 'va1', effect: 'mute', category: 'language/x', in: 20, out: 30 }] };
    const bypass = new Set(['va1']);
    renderHook(() => useContentFilter({ getMediaEl, transport: { seek: vi.fn() }, edl: e, profile: pf, enabled: true, bypass }));
    act(() => { el.currentTime = 21; el.fire('timeupdate'); });
    expect(el.muted).toBe(false);
    act(() => { el.currentTime = 31; el.fire('timeupdate'); });   // passed va1.out
    expect(bypass.has('va1')).toBe(false);
    act(() => { el.currentTime = 21; el.fire('seeking'); el.fire('seeked'); }); // a later pass
    expect(el.muted).toBe(true);
  });

  it('bypass by scene id covers that scene’s pieces and its skip-card', () => {
    const el = makeFakeEl();
    const transport = { seek: vi.fn() };
    const getMediaEl = () => el;
    const e = { cues: [
      { id: 's1#0', scene: 's1', effect: 'blackout', category: 'scene/v', in: 10, out: 15 },
      { id: 's2', scene: 's2', effect: 'skip-card', category: 'scene/v', in: 50, out: 60 },
    ] };
    const bypass = new Set(['s1', 's2']);
    const hook = renderHook(() => useContentFilter({ getMediaEl, transport, edl: e, profile: { categories: {} }, enabled: true, bypass }));
    act(() => { el.currentTime = 11; el.fire('timeupdate'); });
    expect(hook.result.current.activeOverlays).toEqual([]);
    act(() => { el.currentTime = 51; el.fire('timeupdate'); });
    expect(transport.seek).not.toHaveBeenCalled();
    expect(bypass.has('s1')).toBe(false); // passed s1's out on the way
  });

  it('logs a cue blackout with its cue ids and counts its seconds in the session summary', () => {
    const el = makeFakeEl();
    const e = { cues: [
      { id: 'run@1', effect: 'blackout', category: 'x', in: 10, out: 16, firstPiece: true, cues: ['a', 'b'] },
    ] };
    const hook = renderHook(() => useContentFilter({ getMediaEl: () => el, transport: { seek: vi.fn() }, edl: e, profile: { categories: {} }, enabled: true }));
    act(() => { el.currentTime = 11; el.fire('timeupdate'); });
    const shown = mockLogger.info.mock.calls.find((c) => c[0] === 'content-filter.blackout.shown');
    expect(shown[1]).toMatchObject({ cue: 'run@1', cues: ['a', 'b'] });
    hook.unmount();
    const sum = mockLogger.info.mock.calls.find((c) => c[0] === 'content-filter.session');
    expect(sum[1].blackoutSec).toBeGreaterThanOrEqual(6);
    expect(sum[1].blackoutSec).toBeCloseTo(shown[1].sec, 1);
    expect(sum[1].blurAudioSec).toBe(sum[1].blackoutSec);
  });

  it('lastFired is the most recently entered cue (skip-cards count, title-cards do not)', () => {
    vi.useFakeTimers();
    const el = makeFakeEl();
    const transport = { seek: vi.fn() };
    const getMediaEl = () => el;
    const e = { cues: [
      { id: 'm', effect: 'mute', category: 'language/x', in: 20, out: 22 },
      { id: 't', effect: 'title-card', category: 'info', in: 30, out: 32, text: 'Hi' },
      { id: 'sc', effect: 'skip-card', category: 'x', in: 40, out: 45, holdSec: 1 },
    ] };
    const hook = renderHook(() => useContentFilter({ getMediaEl, transport, edl: e, profile: { categories: {} }, enabled: true }));
    expect(hook.result.current.lastFired).toBeNull();
    act(() => { el.currentTime = 21; el.fire('timeupdate'); });
    expect(hook.result.current.lastFired.id).toBe('m');
    act(() => { el.currentTime = 31; el.fire('timeupdate'); });
    expect(hook.result.current.lastFired.id).toBe('m');
    act(() => { el.currentTime = 41; el.fire('timeupdate'); });
    expect(hook.result.current.lastFired.id).toBe('sc');
    vi.useRealTimers();
  });
});

describe('bleep level at playback', () => {
  it('the default SFX tone sounds at the profile level, read live', async () => {
    vi.resetModules();
    const gains = [];
    const param = () => ({ value: 0, setValueAtTime() {}, cancelScheduledValues() {}, linearRampToValueAtTime: (v) => gains.push(v) });
    vi.stubGlobal('AudioContext', function Ctx() {
      return { state: 'running', currentTime: 1, destination: {}, createGain: () => ({ gain: param(), connect() {}, disconnect() {} }),
        createOscillator: () => ({ frequency: param(), connect() {}, disconnect() {}, start() {}, stop() {} }) };
    });
    const { createSfxPlayer: make } = await import('./useContentFilter.js');
    let level = 0.4;
    const sfx = make({}, { level: () => level });
    sfx.tone(); sfx.stop(); level = 0.1; sfx.tone();
    expect(gains.filter((g) => g > 0)).toEqual([0.4, 0.1]);
    vi.unstubAllGlobals();
  });

  it('a cue with its own bleepLevel bleeps at it, others at the film level', async () => {
    vi.resetModules();
    const gains = [];
    const param = () => ({ value: 0, setValueAtTime() {}, cancelScheduledValues() {}, linearRampToValueAtTime: (v) => gains.push(v) });
    vi.stubGlobal('AudioContext', function Ctx() {
      return { state: 'running', currentTime: 1, destination: {}, createGain: () => ({ gain: param(), connect() {}, disconnect() {} }),
        createOscillator: () => ({ frequency: param(), connect() {}, disconnect() {}, start() {}, stop() {} }) };
    });
    const { useContentFilter: useCF } = await import('./useContentFilter.js');
    const el = makeFakeEl();
    const getMediaEl = () => el;
    const transport = { seek: vi.fn() };
    // The film level (0.4) is already merged into the profile; cue `own` carries its own 0.8.
    const prof = { bleepLevel: 0.4, categories: { 'language/profanity': { effect: 'bleep' } } };
    const e = { cues: [
      { id: 'own', category: 'language/profanity/x', in: 10, out: 12 },
      { id: 'film', category: 'language/profanity/x', in: 20, out: 22 },
    ] };
    const override = { cueOverrides: { own: { bleepLevel: 0.8 } } };
    const hook = renderHook(() => useCF({ getMediaEl, transport, edl: e, profile: prof, override, enabled: true }));
    expect(hook.result.current.effectiveCues.find((c) => c.id === 'own')).toMatchObject({ effect: 'bleep', bleepLevel: 0.8 });
    act(() => { el.currentTime = 11; el.fire('timeupdate'); });
    act(() => { el.currentTime = 15; el.fire('timeupdate'); });
    act(() => { el.currentTime = 21; el.fire('timeupdate'); });
    // A pause and resume inside a cue sounds the tone at that cue's level again.
    act(() => { el.fire('pause'); el.fire('playing'); });
    expect(gains.filter((g) => g > 0)).toEqual([0.8, 0.4, 0.4]);
    act(() => { el.currentTime = 11; el.fire('seeked'); el.fire('timeupdate'); });
    act(() => { el.fire('pause'); el.fire('playing'); });
    expect(gains.filter((g) => g > 0).slice(-1)).toEqual([0.8]);
    hook.unmount();
    vi.unstubAllGlobals();
  });
});

// 2026-11-23 review: an untracked Blur on a long two-segment part. With an unsaved timing draft the
// player showed two identical blackout pieces (#0 and #1) and logged both on every scrub.
describe('useContentFilter — an untracked segmented blur (live film shape)', () => {
  beforeEach(() => { vi.clearAllMocks(); resetEffectAdjustedLog(); });
  const shownCalls = () => mockLogger.info.mock.calls.filter((c) => c[0] === 'content-filter.blackout.shown');
  // The household settings choose this blur (a parent's own Blur no longer becomes a blackout, 2026-11-30).
  const PROFILE = fx.householdProfile(5); // stable, as the player's is: a new profile each render re-resolves
  const RULED_PROFILE = fx.profile(5);
  const mount = (props = {}) => {
    const el = makeFakeEl();
    const getMediaEl = () => el;
    const transport = { seek: vi.fn() };
    const hook = renderHook((p) => useContentFilter({ getMediaEl, transport, edl: fx.edl, override: fx.householdOverride,
      profile: PROFILE, part: fx.PART, enabled: true, ...p }), { initialProps: props });
    return { el, hook };
  };

  it('a drafted span plays as ONE blackout piece, logged once while the grown-up scrubs and drags', () => {
    const { el, hook } = mount({ drafts: { va3283906: [3801.48, 3830] } });
    act(() => { el.currentTime = 3803; el.fire('timeupdate'); });
    expect(hook.result.current.activeOverlays.filter((o) => o.visible)).toHaveLength(1);
    expect(hook.result.current.activeOverlays[0].effect).toBe('blackout');
    // Scrubbing inside the part (a dragged handle seeks the player) and the drag moving the draft.
    for (const [t, out] of [[3804, 3829], [3803.5, 3828], [3805, 3827.5], [3804.2, 3827]]) {
      act(() => { el.currentTime = t; el.fire('seeking'); el.fire('seeked'); });
      act(() => { hook.rerender({ drafts: { va3283906: [3801.48, out] } }); });
      act(() => { el.fire('timeupdate'); });
    }
    expect(hook.result.current.activeOverlays.filter((o) => o.visible)).toHaveLength(1);
    expect(shownCalls()).toHaveLength(1);
  });

  it('a scrub inside a blackout does not count its seconds again in the session summary', () => {
    const { el, hook } = mount({ drafts: { va3283906: [3801.48, 3830] } });
    act(() => { el.currentTime = 3803; el.fire('timeupdate'); });
    for (const t of [3804, 3806, 3805, 3807]) act(() => { el.currentTime = t; el.fire('seeking'); el.fire('seeked'); });
    hook.unmount();
    // Every session summary together (a re-resolve starts a new one) counts the piece's seconds once.
    const sums = mockLogger.info.mock.calls.filter((c) => c[0] === 'content-filter.session');
    const total = sums.reduce((n, c) => n + c[1].blackoutSec, 0);
    expect(total).toBeCloseTo(shownCalls()[0][1].sec, 1);
  });

  it('blackout.shown is logged once per entry, also after a peek ends', () => {
    const peek = new Set(['va3283906']);
    const { el } = mount({ bypass: peek });
    for (let f = 0; f <= 5 * 30; f++) {
      const t = 3801 + f / 30;
      if (t >= 3802 && peek.size) peek.clear();
      act(() => { el.currentTime = t; el.fire('timeupdate'); });
    }
    expect(shownCalls()).toHaveLength(1);
  });

  it('three identical re-resolves log one resolved, one session and one effect.adjusted', () => {
    // The part's own Blur ruling (blur -> full-blur is the one adjustment logged).
    const { el, hook } = mount({ override: fx.override, profile: RULED_PROFILE });
    for (let i = 0; i < 3; i++) act(() => { hook.rerender({ override: structuredClone(fx.override) }); });
    act(() => { el.currentTime = 10; el.fire('timeupdate'); });
    const named = (n) => [...mockLogger.info.mock.calls, ...mockLogger.sampled.mock.calls].filter((c) => c[0] === n);
    expect(named('content-filter.resolved')).toHaveLength(1);
    expect(named('content-filter.effect.adjusted')).toHaveLength(1);
    expect(named('content-filter.session').length).toBeLessThanOrEqual(1);
  });
});
