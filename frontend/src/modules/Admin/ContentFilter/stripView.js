import { useSyncExternalStore } from 'react';

/**
 * The window the timing strip shows, `[from, to]` seconds, or null when no strip is open. The strip
 * publishes it; the timeline lanes outline it, so the parent can see where the zoomed view sits in
 * the film (owner, 2026-11-30). The lanes can ask the strip for a window (`request`); the strip
 * listens with `onRequest` and adopts it.
 */
let view = null;
const listeners = new Set();
// A window someone else wants the strip to show (a range dragged on the lanes, 2026-11-30). The open
// strip adopts it; with no strip open it goes nowhere.
const requests = new Set();

export const stripView = {
  get: () => view,
  set(next) {
    const v = Array.isArray(next) ? [next[0], next[1]] : null;
    if (v === view || (v && view && v[0] === view[0] && v[1] === view[1])) return;
    view = v;
    listeners.forEach((fn) => fn());
  },
  subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  request(next) {
    if (!Array.isArray(next) || !Number.isFinite(next[0]) || !Number.isFinite(next[1])) return;
    requests.forEach((fn) => fn([next[0], next[1]]));
  },
  onRequest(fn) { requests.add(fn); return () => requests.delete(fn); },
};

export function useStripView() {
  return useSyncExternalStore(stripView.subscribe, stripView.get, stripView.get);
}

export default stripView;
