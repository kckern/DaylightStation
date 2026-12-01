/**
 * previewStore — the content-filter preview surround's view of the playing title.
 *
 * The player's filter hook (useMediaVideoPresentation) publishes its live state here
 * and binds the transport and actions; the surround modules (rail, timeline) read it
 * with useFilterPreview() and call the actions. A module singleton because the
 * producer (inside VideoPlayer) and the consumers (surround modules mounted by
 * SurroundFrame) share no props path. Works with no subscribers and no open surround:
 * every action is a safe no-op until a player binds.
 */
import { useSyncExternalStore } from 'react';

/** Jump/replay lead: seek this many seconds before a cue's `in`. */
export const PREVIEW_LEAD_SEC = 4;
const SPAN_WATCH_MS = 50;
let spanWatch = null;

const INITIAL = Object.freeze({
  ratingKey: null,
  title: null,
  cues: [],
  scenes: [],
  certification: null,
  summary: '',
  override: null,
  profile: null,
  lastFired: null,
  // The cue id playing unfiltered right now (W in Admin review), or null.
  peeking: null,
  // Unsaved timing drafts from Admin review, { cueId: [in, out] }, or null.
  drafts: null,
  filterActive: false,
  open: false,
  // Admin review is playing a review clip (useClipStage), not the film's stream.
  clipActive: false,
});

const NO_CLIPS = Object.freeze([]);
// Review clips a host (Admin review) found for one title: [{ start, end, url }] by start. Host-owned
// like `forced`: they outlive a player reset.
let clipList = { ratingKey: null, clips: NO_CLIPS };

const NOOP_BINDING = Object.freeze({
  position: () => null,
  duration: () => null,
  streamEl: () => null,
  seek() {},
  play() {},
  hold() {},
  togglePlay: () => null,
  peek() {},
  unpeek() {},
  refresh: async () => false,
  close() {},
});

let snapshot = INITIAL;
let binding = NOOP_BINDING;
let owner = null;
// One jump asked for before any player bound (a permalink opening); applied on bind, newest wins.
let pendingJump = null;
// The title a host forces the filter on for (Admin review player). Outlives a player reset:
// the host owns it, not the player.
let forced = null;
const digits = (id) => String(id ?? '').replace(/[^0-9]/g, '');
const listeners = new Set();

function notify() {
  listeners.forEach((fn) => { try { fn(); } catch (_) { /* a broken subscriber must not stop the rest */ } });
}

/** `play: false` leaves the film paused at the cue's lead-in (a host arriving with a part in hand). */
function jumpTo(cue, { play = true } = {}) {
  if (!cue || !Number.isFinite(cue.in)) return;
  if (binding === NOOP_BINDING) { pendingJump = { cue, play }; return; }
  const at = Math.max(0, cue.in - PREVIEW_LEAD_SEC);
  binding.seek(at);
  if (play) binding.play(); else binding.hold(at);
}

export const previewStore = {
  getSnapshot: () => snapshot,
  subscribe(fn) {
    listeners.add(fn);
    return () => { listeners.delete(fn); };
  },
  /** Merge `partial` into the snapshot (a new object) and notify once. */
  publish(partial) {
    snapshot = { ...snapshot, ...partial };
    notify();
  },
  /**
   * Bind the player: `{ position(), seek(s), play(), hold(), peek(id), refresh(), close() }` (any subset).
   * `hold(at)` keeps the film paused at `at` seconds until the viewer plays it, even if it has not started yet.
   * Returns an unbind that only clears this binding (a newer player keeps its own).
   */
  bind(handlers) {
    const mine = { ...NOOP_BINDING, ...handlers };
    binding = mine;
    owner = mine;
    if (pendingJump) { const { cue, play } = pendingJump; pendingJump = null; jumpTo(cue, { play }); }
    const unbind = () => { if (binding === mine) binding = NOOP_BINDING; };
    // Empty the store, but only while this binding is still the latest one bound.
    unbind.reset = () => { if (owner === mine) previewStore.reset(); };
    return unbind;
  },
  /** Back to the empty, closed snapshot with no binding (player unmount; tests). */
  reset() {
    binding = NOOP_BINDING;
    owner = null;
    pendingJump = null;
    snapshot = INITIAL;
    notify();
  },

  seekTo(seconds) { if (Number.isFinite(seconds)) binding.seek(Math.max(0, seconds)); },
  jumpToCue(cue, options) { jumpTo(cue, options); },
  /** Drop a jump parked before any player bound (host leaving the film). */
  clearPending() { pendingJump = null; },
  replayLast() { jumpTo(snapshot.lastFired); },
  /** Play if paused, pause if playing (Admin review: Space). Returns 'playing' | 'paused' | null (no player). */
  togglePlay() { return binding.togglePlay ? binding.togglePlay() : null; },
  pause() { binding.pause?.(); },
  /**
   * Play `from`..`to` once and pause past `to` (Admin review's editing loop, owner 2026-11-30). A
   * newer span replaces this one; a seek away from it (before `from` or past `to` by another hand)
   * stands the watch down without pausing.
   */
  playSpan(from, to) {
    if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) return;
    clearInterval(spanWatch);
    const start = Math.max(0, from);
    binding.seek(start);
    binding.play?.();
    spanWatch = setInterval(() => {
      const t = binding.position();
      if (!Number.isFinite(t)) return;
      if (t >= to) { clearInterval(spanWatch); spanWatch = null; binding.pause?.(); }
      else if (t < start - 0.5) { clearInterval(spanWatch); spanWatch = null; }
    }, SPAN_WATCH_MS);
  },
  stopSpan() { clearInterval(spanWatch); spanWatch = null; },
  peek(id, options) { if (id != null) binding.peek(String(id), options); },
  /** Unsaved timing the preview plays (Admin review); null or {} clears. */
  setDrafts(map) {
    const next = map && Object.keys(map).length ? map : null;
    if (JSON.stringify(next) === JSON.stringify(snapshot.drafts)) return;
    previewStore.publish({ drafts: next });
  },
  /** End an unfiltered peek now (the host moved on: replay, another part). */
  unpeek() { binding.unpeek(); },
  /** The bound player's position in seconds, or null. */
  currentTime() { const t = binding.position(); return Number.isFinite(t) ? t : null; },
  /** The bound film's length in seconds, or null (not loaded). */
  duration() { const d = binding.duration(); return Number.isFinite(d) ? d : null; },
  /** The Player's stream element (progressive or MSE), never a review clip's; null when nothing is bound. Read-only. */
  streamElement() { return binding.streamEl() ?? null; },
  /** Force the filter on for one title (rating key or content id); null clears. */
  forceFilter(id) { forced = id == null ? null : digits(id); },
  isForced(id) { return forced != null && forced !== '' && digits(id) === forced; },
  /**
   * Review clips for one title (Admin review): `[{ start, end, url }]`, film seconds. Only clips the
   * player can play are kept; null or [] clears. A new list with the same clips keeps its reference.
   */
  setClips(id, clips) {
    const ratingKey = id == null ? null : digits(id) || null;
    const list = (clips || []).filter((c) => c && Number.isFinite(c.start) && Number.isFinite(c.end) && c.end > c.start && typeof c.url === 'string')
      .map(({ start, end, url }) => ({ start, end, url })).sort((a, b) => a.start - b.start);
    const next = ratingKey && list.length ? list : NO_CLIPS;
    if (ratingKey === clipList.ratingKey && JSON.stringify(next) === JSON.stringify(clipList.clips)) return;
    clipList = { ratingKey: next === NO_CLIPS ? null : ratingKey, clips: next };
    notify();
  },
  /** The review clips set for this title (rating key or content id), else an empty list. */
  clipsFor(id) { return id != null && clipList.ratingKey && digits(id) === clipList.ratingKey ? clipList.clips : NO_CLIPS; },
  async refresh() {
    const renderer = binding;
    const accepted = await renderer.refresh();
    return binding === renderer && accepted === true;
  },
  close() { binding.close(); },
};

/** Only the timing drafts (a stable reference): the player re-renders when they change, not on every publish. */
const getDrafts = () => snapshot.drafts;
export function useTimingDrafts() {
  return useSyncExternalStore(previewStore.subscribe, getDrafts, getDrafts);
}

/** The review clips for one title (a stable reference until they change). */
export function useReviewClipList(id) {
  const get = () => previewStore.clipsFor(id);
  return useSyncExternalStore(previewStore.subscribe, get, get);
}

/** The live preview snapshot, for surround modules. */
export function useFilterPreview() {
  return useSyncExternalStore(previewStore.subscribe, previewStore.getSnapshot, previewStore.getSnapshot);
}
