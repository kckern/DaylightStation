/**
 * The School router's write hook for the day-read index.
 *
 * Every School fact the board reacts to already drops the index's answers over
 * the bus. Some teacher and kiosk writes announce nothing (a note, an
 * attestation, a reassigned scan), and the console re-reads right after its
 * own write. So every SUCCESSFUL non-GET request through the School router
 * drops the answers it could have changed, once the response is finished
 * (the write has landed by then): the learner its path names
 * (`/learners/:learnerId/...`), or everyone when the path names nobody. A
 * body-named learner is not trusted to be the only one a write touches
 * (a reassignment names its target, not its source).
 *
 * Playback heartbeats are skipped: a story's progress pings arrive every few
 * seconds while it plays, and the read they lead to announces itself
 * (`story-read`).
 *
 * So are PER-ANSWER and heartbeat writes (2026-12-01): a card answered, a
 * quiz answer, a flashcard review, a lesson's position. They arrive every few
 * seconds while a child works, and with no learner in their path each one
 * dropped every learner's answers, so the index was empty for the whole
 * household during study time. The write that finishes the work (a sitting's
 * close, a session's outcome) still drops, and announces itself on the bus.
 *
 * A learner is named by `/learners/:id`, `/users/:id`, or
 * `/gratitude|debrief/:id/day/...`.
 */
const LEARNER_PATH_RES = [
  /\/learners\/([^/?#]+)/,
  /\/users\/([^/?#]+)/,
  /^\/(?:gratitude|debrief)\/([^/?#]+)\/day\//,
];
const HEARTBEAT_PATHS = new Set(['/reading/progress', '/reading/playing', '/reading/session/ack']);
const PROGRESS_PATH_RES = [
  /^\/card-ladder\/sittings\/[^/]+\/items\//,
  /^\/flashcards\/[^/]+\/(?:heartbeat|review|preview)$/,
  /^\/sessions\/[^/]+\/answer$/,
  /\/position$/,
  /^\/learning-probes\/interactions$/,
  /^\/mount-ack$/,
];

function learnerOf(path) {
  for (const re of LEARNER_PATH_RES) {
    const match = re.exec(path);
    if (!match) continue;
    try { return decodeURIComponent(match[1]); } catch { return null; }
  }
  return null;
}
const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export function createDayReadWriteObserver({ index } = {}) {
  if (typeof index?.invalidate !== 'function' || typeof index?.invalidateAll !== 'function') {
    throw new Error('createDayReadWriteObserver requires a day-read index');
  }
  return function dayReadWriteObserver(req, res, next) {
    if (READ_METHODS.has(req.method) || HEARTBEAT_PATHS.has(req.path)
      || PROGRESS_PATH_RES.some((re) => re.test(req.path))) return next();
    const path = req.path;
    res.on('finish', () => {
      if (res.statusCode >= 400) return;
      const learnerId = learnerOf(path);
      if (learnerId) index.invalidate(learnerId);
      else index.invalidateAll();
    });
    return next();
  };
}

export default createDayReadWriteObserver;
