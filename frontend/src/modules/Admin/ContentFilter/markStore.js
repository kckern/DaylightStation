import { useSyncExternalStore } from 'react';

/**
 * A new part's in point, marked with I away from the part in hand and waiting for O (seconds), or
 * null. The review page sets and clears it; the caption (MarkMode.jsx) and the pending band on the
 * timeline lanes and the strip (PendingMark.jsx) read it. The shape of stripView.js.
 */
let mark = null;
const listeners = new Set();

export const markStore = {
  get: () => mark,
  set(next) {
    const v = Number.isFinite(next) ? next : null;
    if (v === mark) return;
    mark = v;
    listeners.forEach((fn) => fn());
  },
  subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
};

export function usePendingMark() {
  return useSyncExternalStore(markStore.subscribe, markStore.get, markStore.get);
}

export default markStore;
