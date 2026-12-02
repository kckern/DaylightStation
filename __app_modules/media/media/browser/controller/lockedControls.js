// The controls a screen or speaker says it cannot honour, from the session
// snapshot's optional `config.locked` (shared contract shapes.mjs): any of
// shuffle, repeat, queueEdit, rate, subtitles, input. Absent means nothing is
// locked, so screens are unchanged; a playback-hub speaker publishes all six.
// A locked control is not offered (it would only be refused).
export const LOCKABLE_CONTROLS = Object.freeze(['shuffle', 'repeat', 'queueEdit', 'rate', 'subtitles', 'input']);

/** @param {object|null|undefined} snapshot @returns {Set<string>} */
export function lockedControls(snapshot) {
  const locked = snapshot?.config?.locked;
  if (!Array.isArray(locked)) return new Set();
  return new Set(locked.filter((name) => LOCKABLE_CONTROLS.includes(name)));
}

export default lockedControls;
