import path from 'node:path';

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

/**
 * Opt-in CPU profile of the study-day rollover. `start()` runs a little before
 * the boundary, `stop(studyDay)` a little after, and writes
 * `<mediaDir>/logs/school/profiles/rollover-<weekday>.cpuprofile` (open it in
 * Chrome DevTools, Performance, Load profile). Seven names, overwritten weekly;
 * nothing is ever deleted. Any failure is logged and resolves null.
 */
export function createRolloverProfiler({
  openSession, writeFile, mediaDir, logger, leadMs = 10_000, tailMs = 60_000, // eslint-disable-line no-unused-vars
}) {
  let session = null;

  const close = () => { try { session?.disconnect?.(); } catch { /* already closed */ } session = null; };

  return {
    async start() {
      try {
        close();
        session = await openSession();
        await session.post('Profiler.enable');
        await session.post('Profiler.start');
      } catch (err) {
        logger?.warn?.('school.rollover.profile-failed', { phase: 'start', error: err?.message });
        close();
      }
    },
    async stop(studyDay) {
      if (!session) return null;
      try {
        const { profile } = await session.post('Profiler.stop');
        const dir = path.join(mediaDir, 'logs/school/profiles');
        const weekday = WEEKDAYS[new Date(`${studyDay}T12:00:00Z`).getUTCDay()];
        const file = path.join(dir, `rollover-${weekday}.cpuprofile`);
        const body = JSON.stringify(profile);
        await writeFile(file, body);
        const bytes = Buffer.byteLength(body);
        logger?.info?.('school.rollover.profile-written', { path: file, bytes, studyDay });
        return { path: file, bytes };
      } catch (err) {
        logger?.warn?.('school.rollover.profile-failed', { phase: 'stop', studyDay, error: err?.message });
        return null;
      } finally {
        close();
      }
    },
  };
}
