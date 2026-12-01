/**
 * Tiny reactive singleton flagging that a content-filter skip-card is currently
 * PAUSED (deliberately, to buffer behind the card). useContentFilter sets it;
 * PlayerOverlayLoading reads it (via useSyncExternalStore) to suppress the
 * buffering spinner during that intentional pause — otherwise the seek/pause reads
 * as a stall and the spinner covers the card.
 *
 * A module singleton (not React state/context) because the producer (a hook inside
 * VideoPlayer) and the consumer (PlayerOverlayLoading, a sibling under Player.jsx)
 * live in different subtrees with no shared props path.
 */
let paused = false;
// A review clip covers the stream (Admin review, useClipStage): the stream is paused or still
// loading underneath on purpose, which is not a stall either.
let covering = false;
const listeners = new Set();
const notify = () => listeners.forEach((cb) => { try { cb(); } catch (_) { /* ignore */ } });

export function setSkipCardPaused(next) {
  const v = !!next;
  if (v === paused) return;
  paused = v;
  notify();
}

export function setClipCovering(next) {
  const v = !!next;
  if (v === covering) return;
  covering = v;
  notify();
}

/** Loading suppression: a skip-card's pause, or a review clip over the stream. */
export function isSkipCardPaused() {
  return paused || covering;
}

/** Subscribe to changes (for useSyncExternalStore). Returns an unsubscribe fn. */
export function subscribeSkipCard(cb) {
  listeners.add(cb);
  return () => listeners.delete(cb);
}
