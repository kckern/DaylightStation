// Load a screen's config: the prefetched request when there is one, otherwise a
// fresh fetch. A stale response for an earlier screenId never wins (the request
// is aborted and ignored). A failure retries by itself with backoff, because a
// kiosk that boots during a backend restart has nobody to press Retry; a 404
// does not, since the screen does not exist until someone adds its YAML.
import { useCallback, useEffect, useRef, useState } from 'react';
import { DaylightAPI } from '../../lib/api.mjs';
import getLogger from '../../lib/logging/Logger.js';
import { screenConfigPath, takePrefetchedScreenConfig } from './screenConfigPrefetch.js';

export const RETRY_DELAYS_MS = Object.freeze([2000, 4000, 8000, 15000, 30000]);

let _logger;
function logger() {
  if (!_logger) _logger = getLogger().child({ component: 'ScreenRenderer' });
  return _logger;
}

const LOADING = Object.freeze({ status: 'loading', data: null, error: null });
const monotonic = () => performance.now();

/**
 * @returns {{status: 'loading'|'ready'|'error'|'not-found', data: object|null, error: Error|null,
 *   attempt: number, retrying: boolean, retry: () => void}}
 */
export function useScreenConfig(screenId, {
  api = DaylightAPI,
  take = takePrefetchedScreenConfig,
  retryDelays = RETRY_DELAYS_MS,
  clock = monotonic,
} = {}) {
  // Defaults are module constants: a fresh function per render would re-run the fetch.
  const [state, setState] = useState({ screenId, ...LOADING });
  const [tick, setTick] = useState(0);
  const attempt = useRef({ screenId, n: 0 });
  if (attempt.current.screenId !== screenId) attempt.current = { screenId, n: 0 };

  useEffect(() => {
    if (!screenId) {
      setState({ screenId, status: 'error', data: null, error: new Error('No screen ID provided') });
      return undefined;
    }
    const n = attempt.current.n;
    let live = true;
    let timer = null;
    const controller = new AbortController();
    const prefetched = n === 0 ? take(screenId) : null;
    const startedAt = clock();
    logger().info('screen.config.requested', { screenId, attempt: n, prefetched: !!prefetched });
    const request = prefetched?.promise
      ?? api(screenConfigPath(screenId), {}, 'GET', { signal: controller.signal });

    request.then(
      (data) => {
        if (!live) return;
        logger().info('screen.config.loaded', {
          screenId, attempt: n, prefetched: !!prefetched, ms: Math.round(clock() - startedAt),
        });
        setState({ screenId, status: 'ready', data, error: null });
      },
      (error) => {
        if (!live || error?.name === 'AbortError') return;
        const notFound = error?.status === 404;
        const retryInMs = notFound ? null : retryDelays[Math.min(n, retryDelays.length - 1)];
        logger().warn('screen.config.failed', {
          screenId, attempt: n, prefetched: !!prefetched, ms: Math.round(clock() - startedAt),
          status: error?.status ?? null, error: String(error?.message ?? error), retryInMs,
        });
        setState({ screenId, status: notFound ? 'not-found' : 'error', data: null, error });
        if (retryInMs != null) {
          timer = setTimeout(() => { attempt.current.n = n + 1; setTick((t) => t + 1); }, retryInMs);
        }
      },
    );
    return () => { live = false; controller.abort(); clearTimeout(timer); };
  }, [screenId, tick, api, take, retryDelays, clock]);

  const retry = useCallback(() => { attempt.current.n += 1; setTick((t) => t + 1); }, []);
  const current = state.screenId === screenId ? state : { screenId, ...LOADING };
  return {
    status: current.status,
    data: current.data,
    error: current.error,
    attempt: attempt.current.n,
    retrying: current.status === 'error',
    retry,
  };
}
