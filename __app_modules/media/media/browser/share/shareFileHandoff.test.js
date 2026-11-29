// The seamless swap's state machine: the order of operations, the paused case, the viewer acting while it prepares,
// drift, and every way it gives up with the stream left exactly as it was.
import { describe, it, expect, vi } from 'vitest';
import { createFileHandoff, runFileHandoff, HANDOFF_BUDGET_MS, HANDOFF_LEAD_SEC } from './shareFileHandoff.js';

/** A media element with the parts the handoff touches; frames are presented when the test says. */
function fakeVideo(init = {}) {
  const listeners = {};
  const classes = new Set();
  const v = {
    currentTime: 0, readyState: 0, paused: true, seeking: false, muted: false, volume: 1, playbackRate: 1, isConnected: true,
    src: '', frameCallbacks: [], calls: [],
    classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c), contains: (c) => classes.has(c) },
    get classes() { return [...classes]; },
    addEventListener: (t, fn) => { (listeners[t] ||= []).push(fn); },
    emit: (t) => (listeners[t] || []).forEach((fn) => fn()),
    play: vi.fn(() => { v.paused = false; v.calls.push('play'); return Promise.resolve(); }),
    pause: vi.fn(() => { v.paused = true; v.calls.push('pause'); }),
    requestVideoFrameCallback: (cb) => { v.frameCallbacks.push(cb); return v.frameCallbacks.length; },
    presentFrame: () => { const cbs = v.frameCallbacks.splice(0); cbs.forEach((cb) => cb(0, {})); },
    removeAttribute: vi.fn((name) => { if (name === 'src') v.src = ''; }),
    load: vi.fn(), remove: vi.fn(() => { v.isConnected = false; }),
    ...init,
  };
  return v;
}

function setup({ stream: streamInit = {}, clock = { t: 0 } } = {}) {
  const stream = fakeVideo({ currentTime: 79.2, paused: false, readyState: 4, volume: 0.6, ...streamInit });
  const file = fakeVideo();
  const h = createFileHandoff({ stream, src: '/api/v1/share/jobs/s1/media', stage: () => file, now: () => clock.t });
  return { stream, file, h, clock };
}

/** The file parked and decoded at its target, a frame presented. */
function settleSeek(file) { file.seeking = false; file.readyState = 4; file.presentFrame(); }

describe('a playing stream', () => {
  it('parks the file ahead, starts it muted when the stream reaches it, then shows it and moves the audio', () => {
    const { stream, file, h, clock } = setup();
    expect(file.src).toBe('/api/v1/share/jobs/s1/media');
    expect(file.muted).toBe(false);   // staged by the capability (muted there); the fake starts as given
    expect(h.step().status).toBe('pending');            // no metadata yet
    file.readyState = 1;
    h.step();
    expect(h.mode).toBe('playing');
    expect(file.currentTime).toBeCloseTo(79.2 + HANDOFF_LEAD_SEC);
    file.seeking = true;
    expect(h.step().status).toBe('pending');            // seeking
    settleSeek(file);
    clock.t = 400;
    expect(h.step().status).toBe('pending');            // waiting for the stream to reach the parked frame
    expect(file.play).not.toHaveBeenCalled();
    stream.currentTime = 79.2 + HANDOFF_LEAD_SEC - 0.01;
    h.step();
    expect(file.play).toHaveBeenCalledTimes(1);
    expect(h.step().status).toBe('pending');            // playing, no frame presented since play yet
    file.currentTime = stream.currentTime + 0.01;
    file.presentFrame();
    expect(h.step().status).toBe('ready');
    // Nothing visible or audible changed yet.
    expect(file.classes).not.toContain('player-handoff-element--visible');
    expect(stream.muted).toBe(false);
    const reveal = h.show();
    expect(file.classes).toContain('player-handoff-element--visible');
    expect(file.muted).toBe(false);
    expect(file.volume).toBe(0.6);
    expect(stream.muted).toBe(true);
    expect(stream.pause).not.toHaveBeenCalled();         // the stream plays on, muted, until the remount
    expect(reveal).toMatchObject({ paused: false, gapMs: 0, frameConfirmed: true });
    expect(Math.abs(reveal.driftMs)).toBeLessThanOrEqual(40);
    expect(h.trace).toEqual(['src', 'mode:playing', 'seek:park', 'play', 'ready', 'reveal']);
  });

  it('a viewer already muted stays muted', () => {
    const { stream, file, h } = setup({ stream: { muted: true } });
    file.readyState = 1; h.step(); settleSeek(file);
    stream.currentTime = file.currentTime; h.step();
    file.currentTime = stream.currentTime; file.presentFrame();
    h.step(); h.show();
    expect(file.muted).toBe(true);
    expect(stream.muted).toBe(true);
  });

  it('a drift after starting is settled by playback rate, then the rate is put back', () => {
    const { stream, file, h } = setup();
    file.readyState = 1; h.step(); settleSeek(file);
    stream.currentTime = file.currentTime; h.step();
    file.currentTime = stream.currentTime + 0.2; file.presentFrame();
    expect(h.step().status).toBe('pending');
    expect(file.playbackRate).toBeCloseTo(0.9);
    file.currentTime = stream.currentTime + 0.01;
    expect(h.step().status).toBe('ready');
    expect(file.playbackRate).toBe(1);
    expect(h.trace).toContain('settle');
  });

  it('a stream that overtakes the parked file (a slow load) parks it further on', () => {
    const { stream, file, h } = setup();
    file.readyState = 1; h.step();
    const first = file.currentTime;
    stream.currentTime = first + 1;   // the stream played past it while it loaded
    settleSeek(file);
    h.step();
    expect(h.trace).toContain('seek:overtaken');
    expect(file.currentTime).toBeCloseTo(stream.currentTime + HANDOFF_LEAD_SEC * 2);
  });

  it('the viewer pausing while it prepares: the file follows to the paused frame and is swapped in paused', () => {
    const { stream, file, h } = setup();
    file.readyState = 1; h.step(); settleSeek(file);
    stream.paused = true; stream.currentTime = 80.0;
    h.step();
    expect(h.mode).toBe('paused');
    expect(file.currentTime).toBe(80.0);
    settleSeek(file);
    expect(h.step().status).toBe('ready');
    expect(h.show()).toMatchObject({ paused: true });
    expect(file.play).not.toHaveBeenCalled();
  });
});

describe('a paused stream', () => {
  it('prepares the file at the paused frame, never plays it, swaps it in paused', () => {
    const { stream, file, h } = setup({ stream: { paused: true } });
    file.readyState = 1;
    h.step();
    expect(h.mode).toBe('paused');
    expect(file.currentTime).toBe(79.2);
    settleSeek(file);
    expect(h.step().status).toBe('ready');
    const reveal = h.show();
    expect(reveal).toMatchObject({ paused: true, gapMs: 0 });
    expect(file.play).not.toHaveBeenCalled();
    expect(stream.paused).toBe(true);
    expect(stream.play).not.toHaveBeenCalled();
    expect(h.trace).toEqual(['src', 'mode:paused', 'seek:park', 'ready', 'reveal']);
  });

  it('a browser that never presents a hidden frame still swaps once the frame is decoded (frame not confirmed)', () => {
    const clock = { t: 0 };
    const { file, h } = setup({ stream: { paused: true }, clock });
    file.readyState = 1; h.step();
    file.seeking = false; file.readyState = 4;          // decoded, no frame callback
    expect(h.step().status).toBe('pending');
    clock.t = 600;
    expect(h.step().status).toBe('ready');
    expect(h.show()).toMatchObject({ frameConfirmed: false, gapMs: 0 });
  });
});

describe('giving up leaves the stream as it was', () => {
  it('not ready within the budget', () => {
    const clock = { t: 0 };
    const { stream, file, h } = setup({ clock });
    expect(h.step().status).toBe('pending');
    clock.t = HANDOFF_BUDGET_MS + 1;
    expect(h.step()).toEqual({ status: 'failed', reason: 'budget' });
    expect(file.remove).toHaveBeenCalled();
    expect(file.src).toBe('');
    expect(stream.muted).toBe(false);
    expect(stream.pause).not.toHaveBeenCalled();
  });

  it('a media error on the file', () => {
    const { stream, file, h } = setup();
    file.emit('error');
    expect(h.step()).toEqual({ status: 'failed', reason: 'media-error' });
    expect(file.remove).toHaveBeenCalled();
    expect(stream.muted).toBe(false);
  });

  it('nowhere to stage it', () => {
    const stream = fakeVideo({ paused: false });
    const h = createFileHandoff({ stream, src: '/x', stage: () => null, now: () => 0 });
    expect(h.step()).toEqual({ status: 'failed', reason: 'no-host' });
  });

  it('a shown swap that must be undone gives the stream back its audio', () => {
    const { stream, file, h } = setup({ stream: { paused: true } });
    file.readyState = 1; h.step(); settleSeek(file); h.step(); h.show();
    expect(stream.muted).toBe(true);
    h.revert('adopt-refused');
    expect(stream.muted).toBe(false);
    expect(file.remove).toHaveBeenCalled();
  });

  it('while shown and before the remount, the file follows the Player pausing the stream', () => {
    const { stream, file, h } = setup();
    file.readyState = 1; h.step(); settleSeek(file);
    stream.currentTime = file.currentTime; h.step();
    file.currentTime = stream.currentTime; file.presentFrame(); h.step(); h.show();
    stream.paused = true;
    h.follow();
    expect(file.paused).toBe(true);
  });
});

describe('runFileHandoff', () => {
  it('steps once per frame and shows it on the frame after it is ready', async () => {
    const { stream, file, h } = setup({ stream: { paused: true } });
    const frames = [];
    const frame = (cb) => frames.push(cb);
    const done = runFileHandoff(h, { frame });
    file.readyState = 1;
    frames.shift()();   // park
    settleSeek(file);
    frames.shift()();   // ready: the show is queued for the next frame
    expect(file.classes).not.toContain('player-handoff-element--visible');
    frames.shift()();
    await expect(done).resolves.toMatchObject({ ok: true, reveal: { paused: true } });
    expect(file.classes).toContain('player-handoff-element--visible');
    expect(stream.muted).toBe(true);
  });

  it('resolves not ok when the attempt fails', async () => {
    const { file, h } = setup();
    file.emit('error');
    await expect(runFileHandoff(h, { frame: (cb) => cb() })).resolves.toEqual({ ok: false, reason: 'media-error' });
  });
});
