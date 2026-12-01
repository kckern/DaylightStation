// watchLog.js
/** The unsigned-in kiosk user: not a household member, never an audience. */
const GUEST = 'guest';

/** A course's launch id: a bare Plex id gets `plex:`, a namespaced id is kept. */
export function courseLaunchId(courseId) {
  if (courseId == null || courseId === '') return null;
  const id = String(courseId);
  return /^[a-z][a-z0-9-]*:/i.test(id) ? id : `plex:${id}`;
}

/**
 * How a Piano play started, for the play ledger: the Piano app played it as
 * part of its own activity, so the Media app's start page does not file it as
 * someone choosing to watch it. `course` is `{ id, title }` of the course a
 * lesson belongs to; `collection` the title of a song collection (Singalong)
 * when there is no course. The same object goes on the item handed to the
 * shared Player (`playContext`) and on this app's own reports, so whichever
 * report opens the ledger row carries it.
 */
export function pianoPlayContext({ userId, course, collection } = {}) {
  let launchedFrom = null;
  if (course?.id || course?.title) launchedFrom = { kind: 'course', id: course.id ?? null, name: course.title ?? null };
  else if (collection) launchedFrom = { kind: 'collection', id: null, name: collection };
  return {
    surface: 'piano',
    initiation: 'app',
    ...(userId && userId !== GUEST ? { audience: [userId] } : {}),
    ...(launchedFrom ? { launchedFrom } : {}),
  };
}

/**
 * Build the POST api/v1/play/log payload (mirrors the fitness convention).
 * `context` (pianoPlayContext) goes on every report.
 */
export function buildWatchLogPayload({ contentId, title, seconds, duration, reason, userId, engaged, practice, course, collection }) {
  const s = Number.isFinite(seconds) ? Math.max(0, seconds) : 0;
  const d = Number.isFinite(duration) && duration > 0 ? duration : 0;
  const percent = d ? Math.round((s / d) * 100) : 0;
  const naturalEnd = d > 0 && s >= d * 0.98;
  return {
    title: title || '',
    type: 'plex',
    assetId: contentId,
    seconds: Math.round(s),
    percent,
    status: naturalEnd ? 'completed' : (s > 0 ? 'in_progress' : 'none'),
    naturalEnd,
    duration: Math.round(d),
    reason: reason || 'progress',
    ...(userId ? { userId } : {}),
    ...(engaged !== undefined ? { engaged } : {}),
    ...(practice ? { practice } : {}),
    context: pianoPlayContext({ userId, course, collection }),
  };
}
