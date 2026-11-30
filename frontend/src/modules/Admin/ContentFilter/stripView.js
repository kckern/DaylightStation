import { useSyncExternalStore } from 'react';

/**
 * The window the timing strip shows, `[from, to]` seconds, or null when no strip is open. The strip
 * publishes it; the timeline lanes outline it, so the parent can see where the zoomed view sits in
 * the film (owner, 2026-11-30).
 */
let view = null;
const listeners = new Set();

export const stripView = {
  get: () => view,
  set(next) {
    const v = Array.isArray(next) ? [next[0], next[1]] : null;
    if (v === view || (v && view && v[0] === view[0] && v[1] === view[1])) return;
    view = v;
    listeners.forEach((fn) => fn());
  },
  subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
};

export function useStripView() {
  return useSyncExternalStore(stripView.subscribe, stripView.get, stripView.get);
}

export default stripView;
