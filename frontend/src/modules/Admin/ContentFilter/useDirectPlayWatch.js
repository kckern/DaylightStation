import { useEffect, useRef } from 'react';
import getLogger from '../../../lib/logging/Logger.js';
import { previewStore } from '../../../../../__app_modules/media/media/browser/content-filter/adminWorkspace.mjs';

let _logger;
const logger = () => (_logger ||= getLogger().child({ component: 'content-filter-review-playback' }));

/**
 * Watches the review's own stream element (a direct file or an MSE remux) for the two ways it
 * dies quietly: a MediaError that cannot recover (decode 3, unsupported 4) and a stall, which is
 * `stallMs` of wanting to play with fewer than 3 frames ready. A paused, loaded stream is the
 * viewer's own pause and never counts; neither does a stretch where a review clip is playing.
 * A stream that has not loaded its first frame counts from mount, so a slow remux start gets
 * `stallMs` before it is called a stall. Calls `onFail` at most once per activation.
 */
export function useDirectPlayWatch({
  active, ratingKey, onFail,
  getStreamEl = () => previewStore.streamElement(),
  isClipActive = () => previewStore.getSnapshot().clipActive,
  stallMs = 8000, tickMs = 1000,
}) {
  const onFailRef = useRef(onFail);
  onFailRef.current = onFail;
  const getElRef = useRef(getStreamEl);
  getElRef.current = getStreamEl;
  const clipRef = useRef(isClipActive);
  clipRef.current = isClipActive;

  useEffect(() => {
    if (!active) return undefined;
    const key = String(ratingKey ?? '').replace(/\D/g, '');
    let failed = false; let el = null; let loadedOnce = false; let waited = 0;
    const fail = (failure) => {
      if (failed) return;
      failed = true;
      onFailRef.current?.(failure);
    };
    const onError = (e) => {
      const target = e?.target || el;
      const code = target?.error?.code ?? el?.error?.code ?? null;
      if (code !== 3 && code !== 4) return;
      logger().warn('content-filter.review-playback.error', { ratingKey: key, code, at: el?.currentTime ?? null });
      fail({ cause: code === 3 ? 'decode-error' : 'unsupported', code, at: el?.currentTime ?? null, waitedMs: null });
    };
    const onLoaded = () => { loadedOnce = true; };
    const attach = (next) => {
      if (el) { el.removeEventListener('error', onError); el.removeEventListener('loadeddata', onLoaded); }
      el = next;
      loadedOnce = false; waited = 0;
      if (el) {
        el.addEventListener('error', onError); el.addEventListener('loadeddata', onLoaded);
        // Events before this tick found the element are not replayed: read its state now.
        loadedOnce = el.readyState >= 2;
        if (el.error) onError({ target: el });
      }
    };
    const resolve = () => { const next = getElRef.current?.() || null; if (next !== el) attach(next); };
    resolve();
    const timer = setInterval(() => {
      resolve();
      if (failed || !el) return;
      const waiting = !clipRef.current() && el.readyState < 3 && (el.seeking || !el.paused || !loadedOnce);
      waited = waiting ? waited + tickMs : 0;
      if (waited >= stallMs) {
        logger().warn('content-filter.review-playback.stalled', { ratingKey: key, waitedMs: waited, readyState: el.readyState, at: el.currentTime });
        fail({ cause: 'stall', code: null, at: el.currentTime ?? null, waitedMs: waited });
      }
    }, tickMs);
    return () => { clearInterval(timer); attach(null); };
  }, [active, ratingKey, stallMs, tickMs]);
}

export default useDirectPlayWatch;
