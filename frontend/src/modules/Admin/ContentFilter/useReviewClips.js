import { useEffect } from 'react';
import { DaylightAPI } from '../../../lib/api.mjs';
import getLogger from '../../../lib/logging/Logger.js';
import { reviewPeaks } from './reviewPeaks.js';
import { previewStore } from '../../../../../__app_modules/media/media/browser/content-filter/adminWorkspace.mjs';

/** While the worker is still cutting, look for new clips this often; afterwards, now and then. */
export const CLIPS_PENDING_POLL_MS = 5000;
export const CLIPS_IDLE_POLL_MS = 60000;

let _logger;
const logger = () => (_logger ||= getLogger().child({ component: 'content-filter-review-clips' }));

/**
 * Review clips for the film in review (owner, 2026-11-30): ask the app for the clips its list lacks
 * (the filter worker cuts them), then hand the ones that exist to the player through previewStore,
 * which plays a clip instead of the live transcode while the playhead is in its window.
 * Nothing waits on them: with none, the film streams as before.
 */
export function useReviewClips(ratingKey, { api = DaylightAPI, pendingMs = CLIPS_PENDING_POLL_MS, idleMs = CLIPS_IDLE_POLL_MS } = {}) {
  useEffect(() => {
    const rk = String(ratingKey ?? '').replace(/[^0-9]/g, '');
    if (!rk) return undefined;
    let stopped = false; let timer = null; let count = null;
    const load = async () => {
      let next = idleMs;
      try {
        const res = await api(`/api/v1/content-filter/${rk}/clips`);
        if (stopped) return;
        const clips = Array.isArray(res?.clips) ? res.clips : [];
        previewStore.setClips(rk, clips);
        reviewPeaks.setClips(rk, clips);
        if (clips.length !== count) logger().info('content-filter.review-clips.loaded', { ratingKey: rk, clips: clips.length, pending: !!res?.pending });
        count = clips.length;
        if (res?.pending || res?.peaksPending) next = pendingMs; // peaks still being cut: look again soon so the wave appears
      } catch (error) {
        if (stopped) return;
        logger().warn('content-filter.review-clips.load-failed', { ratingKey: rk, error: error?.message });
      }
      timer = setTimeout(load, next);
    };
    api(`/api/v1/content-filter/${rk}/clips/want`, {}, 'POST')
      .then((r) => { if (r?.queued) logger().info('content-filter.review-clips.wanted', { ratingKey: rk, windows: r.windows?.length ?? 0 }); })
      .catch((error) => logger().warn('content-filter.review-clips.want-failed', { ratingKey: rk, error: error?.message }))
      .finally(() => { if (!stopped) load(); });
    return () => { stopped = true; clearTimeout(timer); previewStore.setClips(null, []); reviewPeaks.setClips(null, []); };
  }, [ratingKey, api, pendingMs, idleMs]);
}
