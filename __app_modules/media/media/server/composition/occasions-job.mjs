/**
 * The nightly occasions rebuild on the existing scheduler: a `media-occasions`
 * handler on the media job executor, and a one-job store composed beside
 * jobs.yml (an entry there with the same id wins, so the time can be moved
 * without code). A rebuild also runs once shortly after boot when the stored
 * file is older than a day. The caller decides whether scheduled work runs at
 * all (production, or ENABLE_CRON): a dev backend never calls the gateway.
 *
 * Reference: __docs/reference/media/media-app-technical.md (Occasions).
 */
import { Job } from '#domains/scheduling/entities/Job.mjs';

export const OCCASIONS_JOB_ID = 'media-occasions';
export const OCCASIONS_SCHEDULE = '20 3 * * *';
const BOOT_DELAY_MS = 2 * 60 * 1000;

/**
 * @param {{occasions: import('../application/OccasionsService.mjs').OccasionsService, mediaExecutor: Object,
 *   householdId: string, logger: Object, setTimer?: Function}} deps
 * @returns {{jobStore: {loadJobs(): Promise<Job[]>, getJob(id): Promise<Job|null>}}}
 */
export function registerOccasionsJob({ occasions, mediaExecutor, householdId, logger, setTimer = setTimeout }) {
  mediaExecutor.register(OCCASIONS_JOB_ID, () => occasions.rebuild({ householdId }));
  const job = Job.fromObject({
    id: OCCASIONS_JOB_ID, name: 'Media occasions (worked out from lists and plays)',
    schedule: OCCASIONS_SCHEDULE, timeout: 15 * 60 * 1000, bucket: 'media',
  });
  // After boot, once the content registry (lists, Agenda) is complete.
  const timer = setTimer(() => {
    occasions.rebuildIfStale({ householdId }).catch((error) => {
      logger.warn?.('media.occasions.boot-rebuild-failed', { error: error?.message });
    });
  }, BOOT_DELAY_MS);
  timer?.unref?.();
  return {
    jobStore: {
      loadJobs: async () => [job],
      getJob: async (id) => (id === job.id || id === job.name ? job : null),
    },
  };
}

export default registerOccasionsJob;
