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
 */
const LEARNER_PATH_RE = /\/learners\/([^/?#]+)/;
const HEARTBEAT_PATHS = new Set(['/reading/progress', '/reading/playing', '/reading/session/ack']);
const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export function createDayReadWriteObserver({ index } = {}) {
  if (typeof index?.invalidate !== 'function' || typeof index?.invalidateAll !== 'function') {
    throw new Error('createDayReadWriteObserver requires a day-read index');
  }
  return function dayReadWriteObserver(req, res, next) {
    if (READ_METHODS.has(req.method) || HEARTBEAT_PATHS.has(req.path)) return next();
    const path = req.path;
    res.on('finish', () => {
      if (res.statusCode >= 400) return;
      const match = LEARNER_PATH_RE.exec(path);
      let learnerId = null;
      if (match) {
        try { learnerId = decodeURIComponent(match[1]); } catch { learnerId = null; }
      }
      if (learnerId) index.invalidate(learnerId);
      else index.invalidateAll();
    });
    return next();
  };
}

export default createDayReadWriteObserver;
