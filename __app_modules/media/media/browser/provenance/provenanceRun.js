// One provenance scene per run of the same show: the first episode opens with
// the service's scene, the episodes that follow it straight on do not.
//
// A run is the same title (`titleKey`: the server answers an episode as its
// show) started within the last play's length plus RUN_GAP_MS of that play's
// start. Each play of the show extends the run, so a whole evening of one show
// shows the scene once; another show, or the same show later, shows it again.
// Kept in sessionStorage so a screen reload mid-run does not restart it.
//
// Reference: __docs/reference/media/provenance.md ("One scene per run")
export const RUN_GAP_MS = 15 * 60 * 1000;
/** A play whose length is unknown keeps the run this long. */
export const UNKNOWN_LENGTH_MS = 60 * 60 * 1000;
const KEY = 'media.provenance.run';

let memory = null;

function read() {
  if (memory) return memory;
  try {
    const raw = typeof sessionStorage !== 'undefined' ? sessionStorage.getItem(KEY) : null;
    memory = raw ? JSON.parse(raw) : null;
  } catch { memory = null; }
  return memory;
}

function write(value) {
  memory = value;
  try { if (typeof sessionStorage !== 'undefined') sessionStorage.setItem(KEY, JSON.stringify(value)); } catch { /* memory still holds it */ }
}

/** A play's length in ms from a seconds (or, past a day, milliseconds) value; null when unknown. */
export function playLengthMs(duration) {
  const n = Number(duration);
  if (!Number.isFinite(n) || n <= 0) return null;
  return n > 24 * 3600 ? n : n * 1000;
}

/** True when a play of `titleKey` starting at `now` continues the current run (no scene). */
export function continuesRun(titleKey, now = Date.now()) {
  const run = read();
  return !!titleKey && !!run && run.titleKey === titleKey && now <= run.until;
}

/** A play of `titleKey` started at `now` (with or without the scene): the run reaches past its end. */
export function notePlay(titleKey, lengthMs, now = Date.now()) {
  if (!titleKey) return;
  write({ titleKey, until: now + (lengthMs ?? UNKNOWN_LENGTH_MS) + RUN_GAP_MS });
}

/** Tests only. */
export function resetRun() {
  memory = null;
  try { if (typeof sessionStorage !== 'undefined') sessionStorage.removeItem(KEY); } catch { /* ignore */ }
}
