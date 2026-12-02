import { useCallback, useEffect, useRef, useState } from 'react';
import getLogger from '../../../lib/logging/Logger.js';
import { DaylightAPI } from '../../../lib/api.mjs';
import { previewStore } from '../../../../../__app_modules/media/media/browser/content-filter/adminWorkspace.mjs';
import { chooseReviewPlayback } from './reviewPlayback.js';

let _logger;
const logger = () => (_logger ||= getLogger().child({ component: 'content-filter-review-playback' }));

/** Rating keys whose direct/stream play failed this page load: they transcode from then on. */
const fellBack = new Set();
export function __resetReviewPlaybackMemory() { fellBack.clear(); }

export const defaultProbe = typeof document === 'undefined'
  ? null
  : (mime) => document.createElement('video').canPlayType(mime);

const PENDING = { mode: 'pending', reason: null, startSeconds: null };

/**
 * Decides, before the Player mounts, how the review plays a film: reads its Plex metadata once
 * (3 s budget), asks the browser, and falls back to the capped transcode exactly once if the
 * direct file or uncapped remux fails.
 * @returns {{mode:'pending'|'direct'|'stream'|'transcode', reason:string|null, startSeconds:number|null, fallBack:(failure:object)=>void}}
 */
export function useReviewPlayback(ratingKey, { api = DaylightAPI, probe = defaultProbe, timeoutMs = 3000 } = {}) {
  const rk = String(ratingKey ?? '').replace(/\D/g, '');
  const [state, setState] = useState(PENDING);
  const stateRef = useRef(state);
  stateRef.current = state;
  const probeRef = useRef(probe);
  probeRef.current = probe;

  useEffect(() => {
    let alive = true;
    const started = Date.now();
    const settle = (media, reasonOverride) => {
      if (!alive) return;
      const d = chooseReviewPlayback({ media, probe: probeRef.current, fallenBack: fellBack.has(rk) });
      const reason = reasonOverride && d.reason === 'metadata-unavailable' ? reasonOverride : d.reason;
      logger().info('content-filter.review-playback.decided', {
        ratingKey: rk, mode: d.mode, reason, container: d.container, videoCodec: d.videoCodec,
        audioCodec: d.audioCodec, mime: d.mime, decideMs: Date.now() - started,
      });
      setState({ mode: d.mode, reason, startSeconds: null });
    };
    if (!rk) { setState(PENDING); return undefined; }
    if (fellBack.has(rk)) { settle(null); return () => { alive = false; }; }

    setState(PENDING);
    const controller = new AbortController();
    let timer;
    const timedOut = new Promise((resolve) => {
      timer = setTimeout(() => { controller.abort(); resolve('timeout'); }, timeoutMs);
    });
    let call;
    try { call = Promise.resolve(api(`/api/v1/info/plex/${rk}`, {}, 'GET', { signal: controller.signal })); }
    catch (error) { call = Promise.reject(error); }
    const read = call.then((media) => ({ media }), (error) => ({ error }));
    Promise.race([read, timedOut]).then((out) => {
      clearTimeout(timer);
      if (!alive) return;
      if (out === 'timeout') return settle(null, 'metadata-timeout');
      if (out.error) {
        logger().warn('content-filter.review-playback.metadata-failed', { ratingKey: rk, error: out.error?.message });
        return settle(null, 'metadata-unavailable');
      }
      return settle(out.media);
    });
    return () => { alive = false; clearTimeout(timer); controller.abort(); };
  }, [rk, api, timeoutMs]);

  const fallBack = useCallback((failure = {}) => {
    const { mode } = stateRef.current;
    if (mode !== 'direct' && mode !== 'stream') return;
    fellBack.add(rk);
    const at = previewStore.currentTime() ?? failure.at ?? 0;
    const next = { mode: 'transcode', reason: 'fell-back', startSeconds: Math.floor(at) };
    stateRef.current = next;
    logger().warn('content-filter.review-playback.fallback', {
      ratingKey: rk, from: mode, cause: failure.cause ?? null, code: failure.code ?? null, at: failure.at ?? null,
    });
    setState(next);
  }, [rk]);

  return { ...state, fallBack };
}
