// peek/positionClock.js
// The position a screen's Remote draws between the screen's reports: the web
// counterpart of the phone app's PositionClock (__docs/reference/android/
// phone.md, "The position … glides"). Between reports it counts on at the
// playback rate while playing; a report less than GLIDE_MAX_OFFSET_S off what
// is drawn is absorbed over at least GLIDE_MIN_MS instead of jumping; a larger
// one snaps. A held seek (peek/intent.js) is drawn by the caller; when it
// closes, `absorb` hands back from the held value the same way.
//
// Pure: time is passed in (`at`, ms).

export const GLIDE_MAX_OFFSET_S = 1;
export const GLIDE_MIN_MS = 400;

const finite = (n) => typeof n === 'number' && Number.isFinite(n);

/** A clock `{ position, at, rate, playing }` read at `at`. */
export function clockAt(clock, at) {
  if (!clock) return 0;
  const elapsedS = clock.playing ? Math.max(0, at - clock.at) / 1000 : 0;
  return clock.position + elapsedS * clock.rate;
}

export function createPositionClock() {
  let anchor = null; // the screen's last report
  let glide = null; // { offset, startAt, ms }: drawn = clock + offset × (1 − progress)

  const read = (at) => {
    const base = clockAt(anchor, at);
    if (!glide) return base;
    const progress = (at - glide.startAt) / glide.ms;
    if (progress >= 1) return base;
    return base + glide.offset * (1 - Math.max(0, progress));
  };

  /** Glide from `shown` (what was drawn at `at`) onto the clock, or snap. */
  const absorb = (shown, at) => {
    const offset = finite(shown) ? shown - clockAt(anchor, at) : 0;
    glide = offset !== 0 && Math.abs(offset) < GLIDE_MAX_OFFSET_S
      ? { offset, startAt: at, ms: Math.max(GLIDE_MIN_MS, Math.abs(offset) * 1000) }
      : null;
  };

  return {
    report({ position, at, rate = 1, playing = false }) {
      if (!finite(position) || !finite(at)) return;
      const shown = anchor ? read(at) : null;
      anchor = { position, at, rate: finite(rate) && rate > 0 ? rate : 1, playing: playing === true };
      absorb(shown, at);
    },
    absorb,
    read: (at) => Math.max(0, read(at)),
    /** The screen's own clock (for a held seek's rate and play state). */
    anchor: () => anchor,
    /** True while a glide is still being absorbed. */
    gliding: (at) => glide != null && (at - glide.startAt) < glide.ms,
  };
}

export default createPositionClock;
