/**
 * Who touched the Learn drill? Telling a real finger from an untrusted synthetic event, a device that
 * reports no pointer type, or a screen-wake side effect needs more than `pointerType`, so every
 * `piano.learn.touch` carries this detail and every take ends with a tally (`piano.learn.touch-summary`).
 */

const sourceOf = (event) => {
  if (event.pointerType === 'touch') return 'finger';
  if (event.pointerType === 'pen') return 'pen';
  if (event.pointerType === 'mouse') return 'mouse';
  return event.isTrusted ? 'unknown-device' : 'synthetic';
};

const round = (value) => (Number.isFinite(value) ? Math.round(value) : null);

/** The fields of one pointer event worth keeping. `lastNoteAt` and `now` share the performance.now clock. */
export function touchDetail(event, { lastNoteAt, now }) {
  const target = event.target;
  const targetClass = typeof target?.className === 'string' ? target.className.trim().split(/\s+/)[0] || null : null;
  return {
    trusted: Boolean(event.isTrusted),
    pointer: event.pointerType || null,
    pointerId: event.pointerId ?? null,
    primary: event.isPrimary ?? null,
    width: round(event.width),
    height: round(event.height),
    pressure: event.pressure ?? null,
    x: round(event.clientX),
    y: round(event.clientY),
    targetTag: target?.tagName ? target.tagName.toLowerCase() : null,
    targetClass,
    msSinceNote: Number.isFinite(lastNoteAt) ? Math.round(now - lastNoteAt) : null,
    source: sourceOf(event),
  };
}

/** Counts a take's touches by source and by zone. */
export function createTouchTally() {
  let state = { total: 0, bySource: {}, byZone: {} };
  return {
    add({ source, zone }) {
      state.total += 1;
      state.bySource[source] = (state.bySource[source] ?? 0) + 1;
      state.byZone[zone] = (state.byZone[zone] ?? 0) + 1;
    },
    summary: () => ({ total: state.total, bySource: { ...state.bySource }, byZone: { ...state.byZone } }),
    reset() { state = { total: 0, bySource: {}, byZone: {} }; },
  };
}
