/**
 * The seamless stream-to-file swap of a quickstart share. While the stream keeps playing, a second, hidden
 * <video> loads the fetched file in the Player's shell, seeks a little ahead of the stream, waits until it can
 * play and has decoded the frame, starts (muted) the moment the stream reaches it, settles any drift, and is then
 * shown on one frame with the audio moved over. Only after that does the screen re-adopt the item (the Player's
 * state moves to the file), and the remounted VideoPlayer TAKES this element instead of loading the file again:
 * no spinner, no gap. Paused: the element is brought to the paused frame and swapped in paused.
 *
 * One `step()` per animation frame decides what to do next, so the order of operations is testable without a
 * browser. Anything that goes wrong (a media error, the budget, a refused unmute) fails the attempt and leaves the
 * stream exactly as it was; the caller retries later.
 *
 * Reference: __docs/reference/core/share.md (Quickstart: the seamless swap)
 */
import { stageHandoffElement, disposeHandoffElement } from '../../../../../__capabilities/playback/browser/player-support/mediaHandoff.js';

/** An attempt that is not ready to show within this long is given up (the stream keeps playing). */
export const HANDOFF_BUDGET_MS = 15_000;
/** How far ahead of the stream the file is parked while it loads, seconds (doubled each time the stream overtakes it). */
export const HANDOFF_LEAD_SEC = 1.5;
/** Close enough to swap: the two pictures within this many seconds. */
export const HANDOFF_TOLERANCE_SEC = 0.04;
/** A drift up to this is settled by playback rate; more is a new seek. */
const RATE_SETTLE_MAX_SEC = 0.5;
/** A frame decoded but never reported presented counts after this long (twice as long where the browser has the callback). */
const FRAME_FALLBACK_MS = 250;
const HAVE_CURRENT_DATA = 2;
const HAVE_FUTURE_DATA = 3;

const nowMs = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now());

/**
 * @param {{ stream: HTMLVideoElement, src: string, stage?: Function, now?: Function,
 *   leadSec?: number, budgetMs?: number, toleranceSec?: number }} args
 */
export function createFileHandoff({
  stream, src, stage = (anchor) => stageHandoffElement(anchor), now = nowMs,
  leadSec = HANDOFF_LEAD_SEC, budgetMs = HANDOFF_BUDGET_MS, toleranceSec = HANDOFF_TOLERANCE_SEC,
}) {
  const trace = [];
  const startedAt = now();
  const element = stage(stream);
  let phase = element ? 'loading' : 'failed';
  let failure = element ? null : 'no-host';
  let target = null;
  let mode = null;            // 'playing' | 'paused': what the stream was doing when the file was parked
  let lead = leadSec;
  let presented = false;      // the element reported a presented frame since its last seek/play
  let frameWatchFrom = 0;
  let settleRate = null;
  let reveal = null;

  const mark = (what) => trace.push(what);
  const watchFrame = () => {
    presented = false;
    frameWatchFrom = now();
    if (typeof element.requestVideoFrameCallback === 'function') {
      try { element.requestVideoFrameCallback(() => { presented = true; }); } catch { /* fall back on readyState */ }
    }
  };
  // A presented frame (requestVideoFrameCallback), or, where the browser has none or never answers for a hidden
  // element, a decoded current frame held a moment.
  const frameShown = () => presented || (Number(element.readyState) >= HAVE_CURRENT_DATA
    && now() - frameWatchFrom >= (typeof element.requestVideoFrameCallback === 'function' ? FRAME_FALLBACK_MS * 2 : FRAME_FALLBACK_MS));
  const streamTime = () => Number(stream.currentTime) || 0;
  const seekTo = (t, why) => {
    target = Math.max(0, t);
    try { element.currentTime = target; } catch { /* reported by the element's error */ }
    phase = 'seeking';
    mark(`seek:${why}`);
    watchFrame();
  };
  const fail = (reason) => {
    if (phase === 'failed' || phase === 'revealed') return { status: phase === 'failed' ? 'failed' : 'revealed', reason: failure };
    phase = 'failed';
    failure = reason;
    mark(`fail:${reason}`);
    disposeHandoffElement(element);
    return { status: 'failed', reason };
  };

  if (element) {
    element.addEventListener?.('error', () => { if (phase !== 'revealed') fail('media-error'); });
    element.src = src;
    mark('src');
  }

  /** One frame's decision. @returns {{ status: 'pending'|'ready'|'failed'|'revealed', reason?: string }} */
  function step() {
    if (phase === 'failed') return { status: 'failed', reason: failure };
    if (phase === 'revealed') return { status: 'revealed' };
    if (phase === 'ready') return { status: 'ready' };
    if (now() - startedAt > budgetMs) return fail('budget');
    if (!stream.isConnected && stream.isConnected !== undefined) return fail('stream-gone');
    const streamPaused = stream.paused === true;

    if (phase === 'loading') {
      if (Number(element.readyState) < 1) return { status: 'pending' };
      mode = streamPaused ? 'paused' : 'playing';
      mark(`mode:${mode}`);
      seekTo(mode === 'paused' ? streamTime() : streamTime() + lead, 'park');
      return { status: 'pending' };
    }

    // The viewer paused, played or seeked while the file was being prepared: follow them.
    if (mode === 'playing' && streamPaused) {
      mode = 'paused';
      mark('mode:paused');
      try { element.pause(); } catch { /* not playing yet */ }
      element.playbackRate = 1;
      seekTo(streamTime(), 'viewer-paused');
      return { status: 'pending' };
    }
    if (mode === 'paused' && !streamPaused) {
      mode = 'playing';
      mark('mode:playing');
      seekTo(streamTime() + lead, 'viewer-played');
      return { status: 'pending' };
    }
    if (stream.seeking === true) return { status: 'pending' };

    if (phase === 'seeking') {
      if (element.seeking === true || Number(element.readyState) < HAVE_FUTURE_DATA) return { status: 'pending' };
      if (!frameShown()) return { status: 'pending' };
      if (mode === 'paused') {
        if (Math.abs(streamTime() - target) > toleranceSec) { seekTo(streamTime(), 'follow-pause'); return { status: 'pending' }; }
        phase = 'ready';
        mark('ready');
        return { status: 'ready' };
      }
      const ahead = target - streamTime();
      if (ahead < -0.25 || ahead > lead + 2) {
        // The stream overtook the parked file (a slow load) or jumped away (a seek): park further on.
        lead = ahead < 0 ? Math.min(lead * 2, 8) : leadSec;
        seekTo(streamTime() + lead, ahead < 0 ? 'overtaken' : 'stream-seeked');
        return { status: 'pending' };
      }
      if (ahead > toleranceSec / 2) return { status: 'pending' };   // wait for the stream to reach the parked frame
      phase = 'starting';
      element.playbackRate = Number(stream.playbackRate) || 1;
      try {
        const p = element.play();
        if (p && typeof p.catch === 'function') p.catch(() => fail('play-refused'));
      } catch { return fail('play-refused'); }
      mark('play');
      watchFrame();
      return { status: 'pending' };
    }

    if (phase === 'starting' || phase === 'settling') {
      if (element.paused === true || !frameShown()) return { status: 'pending' };
      const drift = (Number(element.currentTime) || 0) - streamTime();
      const rate = Number(stream.playbackRate) || 1;
      if (Math.abs(drift) <= toleranceSec) {
        element.playbackRate = rate;
        phase = 'ready';
        mark('ready');
        return { status: 'ready' };
      }
      if (Math.abs(drift) > RATE_SETTLE_MAX_SEC) {
        try { element.pause(); } catch { /* re-parked below */ }
        element.playbackRate = rate;
        seekTo(streamTime() + lead, 'drift');
        return { status: 'pending' };
      }
      // Ahead: run a little slower; behind: a little faster, until they meet.
      settleRate = rate * (drift > 0 ? 0.9 : 1.1);
      if (phase !== 'settling') mark('settle');
      phase = 'settling';
      element.playbackRate = settleRate;
      return { status: 'pending' };
    }
    return { status: 'pending' };
  }

  /**
   * Show the file on this frame and move the audio to it; the stream stays mounted, muted, until the remount.
   * @returns {{ paused: boolean, driftMs: number, frameConfirmed: boolean, gapMs: number|null, prepareMs: number }}
   */
  function show() {
    if (phase !== 'ready') return null;
    phase = 'revealed';
    const paused = stream.paused === true;
    element.classList?.add('player-handoff-element--visible');
    element.volume = Number.isFinite(Number(stream.volume)) ? Number(stream.volume) : 1;
    element.muted = stream.muted === true;
    stream.muted = true;
    mark('reveal');
    const driftMs = Math.round(((Number(element.currentTime) || 0) - streamTime()) * 1000);
    reveal = {
      paused, driftMs, frameConfirmed: presented === true,
      // A presented frame of the file was on the compositor before it was shown: nothing in between.
      gapMs: presented === true || Number(element.readyState) >= HAVE_CURRENT_DATA ? 0 : null,
      prepareMs: Math.round(now() - startedAt),
    };
    return reveal;
  }

  /** Undo a shown swap (the re-adopt was refused for good): the stream gets its audio and picture back. */
  function revert(reason) {
    if (phase === 'revealed') {
      stream.muted = element.muted;
      mark(`revert:${reason}`);
    }
    phase = 'failed';
    failure = reason;
    disposeHandoffElement(element);
  }

  /** While shown and before the remount: keep the file doing what the stream (the Player's element) does. */
  function follow() {
    if (phase !== 'revealed') return;
    if (stream.paused === true && element.paused !== true) { try { element.pause(); } catch { /* best effort */ } }
    else if (stream.paused !== true && element.paused === true) { try { element.play()?.catch?.(() => {}); } catch { /* best effort */ } }
  }

  return {
    element, trace, step, show, revert, follow,
    get phase() { return phase; }, get mode() { return mode; }, get failure() { return failure; }, get reveal() { return reveal; },
  };
}

/**
 * Run `handoff.step()` once per frame until it is ready (then show it) or fails.
 * @returns {Promise<{ ok: true, reveal: object }|{ ok: false, reason: string }>}
 */
export function runFileHandoff(handoff, { frame = (cb) => requestAnimationFrame(cb), signal = null } = {}) {
  return new Promise((resolve) => {
    const tick = () => {
      if (signal?.aborted) { handoff.revert('aborted'); resolve({ ok: false, reason: 'aborted' }); return; }
      const out = handoff.step();
      if (out.status === 'failed') { resolve({ ok: false, reason: out.reason }); return; }
      if (out.status === 'ready') {
        // Shown on the next frame boundary, so the switch lands between two painted frames.
        frame(() => {
          if (signal?.aborted) { handoff.revert('aborted'); resolve({ ok: false, reason: 'aborted' }); return; }
          resolve({ ok: true, reveal: handoff.show() });
        });
        return;
      }
      frame(tick);
    };
    tick();
  });
}
