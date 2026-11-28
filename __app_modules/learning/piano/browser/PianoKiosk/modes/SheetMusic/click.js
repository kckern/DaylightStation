// click.js — a tiny WebAudio metronome blip. Import-safe (no AudioContext at
// module load; created lazily on first playClick). No-ops where WebAudio is
// unavailable (SSR / jsdom test env), so importers never crash.

let ctx = null;

function audioContext() {
  if (ctx) return ctx;
  if (typeof window === 'undefined') return null;
  const Ctor = window.AudioContext || window.webkitAudioContext;
  if (!Ctor) return null;
  ctx = new Ctor();
  return ctx;
}

export { audioContext };

/** Schedule the standard ~1kHz/40ms blip at an exact AudioContext time. */
export function scheduleBlipAt(ac, t, { accent = false, gain = 0.18 } = {}) {
  try {
    const osc = ac.createOscillator();
    const gainNode = ac.createGain();
    osc.type = 'square';
    osc.frequency.value = accent ? 1450 : 1000;
    gainNode.gain.setValueAtTime(accent ? (gain / 0.18) * 0.25 : gain, t);
    gainNode.gain.exponentialRampToValueAtTime(0.0001, t + (accent ? 0.055 : 0.04));
    osc.connect(gainNode).connect(ac.destination);
    osc.start(t);
    osc.stop(t + (accent ? 0.06 : 0.045));
    // A handle to silence it before it sounds (clickScheduler.stop on a take's end).
    return { cancel() { try { gainNode.gain.cancelScheduledValues(0); gainNode.gain.value = 0; osc.disconnect(); } catch { /* already gone */ } } };
  } catch { /* audio device gone — ignore */ }
  return null;
}

/** Emit a short ~1kHz tick with a ~40ms decay envelope. Silent no-op if no WebAudio. */
export function playClick() {
  const ac = audioContext();
  if (!ac) return;
  try {
    if (ac.state === 'suspended') ac.resume();
    scheduleBlipAt(ac, ac.currentTime);
  } catch { /* audio device gone — ignore */ }
}

/**
 * Two clicks at one loudness, a beat apart: what the click-volume sheet sounds when a level is tapped,
 * so the choice is made by ear. Silent no-op if no WebAudio.
 */
export function playClickPair(gain, { gapS = 0.32 } = {}) {
  const ac = audioContext();
  if (!ac) return false;
  try {
    if (ac.state === 'suspended') ac.resume();
    const at = ac.currentTime + 0.02;
    scheduleBlipAt(ac, at, { gain });
    scheduleBlipAt(ac, at + gapS, { gain });
    return true;
  } catch { return false; }
}

export default playClick;
