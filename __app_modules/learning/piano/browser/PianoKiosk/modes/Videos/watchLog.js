// watchLog.js
/**
 * Build the POST api/v1/play/log payload (mirrors the fitness convention).
 * `context` goes on every report: the Piano app played this as part of its
 * own activity (a lesson in a course), so the Media app's start page does not
 * file it as someone choosing to watch it. `course` is `{ id, title }` of the
 * course the lesson belongs to, when the caller knows it.
 */
export function buildWatchLogPayload({ contentId, title, seconds, duration, reason, userId, engaged, practice, course }) {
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
    context: {
      surface: 'piano',
      initiation: 'app',
      ...(userId ? { audience: [userId] } : {}),
      ...(course?.id || course?.title ? { launchedFrom: { kind: 'course', id: course.id ?? null, name: course.title ?? null } } : {}),
    },
  };
}
