/**
 * Review clips in the player (Admin review, owner 2026-11-30): pure helpers for useClipStage.
 * A clip is a short MP4 of the film from `start` to `end` (film seconds); clip time 0 is film time `start`.
 * Reference: __docs/reference/core/content-filter-review-page.md (Review clips).
 */

/** A clip is not entered this close to its end: there would be nothing to play before the hand-back. */
export const CLIP_ENTER_TAIL_SEC = 0.5;

/**
 * The clip to play film time `t` from, or null: of those holding `t`, the one that runs on longest.
 * @param {{ start: number, end: number, url: string }[]} clips
 * @param {Set<string>} [bad] - urls that failed to play this visit
 */
export function clipAt(clips, t, bad = null) {
  if (!Number.isFinite(t)) return null;
  let best = null;
  const ok = (clips || []).filter((c) => !bad?.has(c.url));
  for (const c of ok) if (c.start <= t && t < c.end && (!best || c.end > best.end)) best = c;
  // Its last moment is worth entering only when another clip carries straight on from its end.
  if (best && best.end - t < CLIP_ENTER_TAIL_SEC && !ok.some((c) => c !== best && c.start <= best.end && c.end > best.end)) return null;
  return best;
}

/**
 * The clip element seen on the film's timeline, for the content filter and the review transport: it
 * reads and seeks in film seconds (clip time + `offset()`), and passes everything else to the
 * element (play state, sound, events, frame callbacks), so the filter mutes, bleeps and blurs the
 * clip exactly as it does the stream.
 * @param {HTMLMediaElement} el
 * @param {() => number} offset - the playing clip's `start`
 */
export function clipFacade(el, offset) {
  const facade = {
    el,
    get currentTime() { const t = el.currentTime; return Number.isFinite(t) ? t + offset() : t; },
    set currentTime(v) { if (Number.isFinite(v)) el.currentTime = Math.max(0, v - offset()); },
    get duration() { const d = el.duration; return Number.isFinite(d) ? d + offset() : d; },
    get paused() { return el.paused; },
    get ended() { return el.ended; },
    get seeking() { return el.seeking; },
    get readyState() { return el.readyState; },
    get currentSrc() { return el.currentSrc; },
    get muted() { return el.muted; },
    set muted(v) { el.muted = v; },
    get volume() { return el.volume; },
    set volume(v) { el.volume = v; },
    get playbackRate() { return el.playbackRate; },
    set playbackRate(v) { el.playbackRate = v; },
    play: (...a) => el.play(...a),
    pause: () => el.pause(),
    addEventListener: (...a) => el.addEventListener(...a),
    removeEventListener: (...a) => el.removeEventListener(...a),
    dispatchEvent: (e) => el.dispatchEvent(e),
  };
  if (typeof el.requestVideoFrameCallback === 'function') {
    facade.requestVideoFrameCallback = (cb) => el.requestVideoFrameCallback(cb);
    facade.cancelVideoFrameCallback = (h) => el.cancelVideoFrameCallback?.(h);
  }
  return facade;
}
