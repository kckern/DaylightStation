// One recovery read for a household read that came back `degraded: true`
// (a catalog lookup ran out of time, so some rows lack their display fields).
// While the page is visible, ten seconds later the resource is polled once
// per resource key; it is never retried twice. The same rule as the start
// page's (HomeView.jsx, which still holds its own copy of this hook).
import { useEffect, useRef } from 'react';
import { whileDocumentVisible } from "../../../../../frontend/src/lib/hooks/useVisibleRefresh.js";
import mediaLog from "../logging/mediaLog.js";

export const DEGRADED_RELOAD_MS = 10_000;

/**
 * @param {{data: any, resourceKey: string, revalidating: boolean, poll: Function}} resource - a useApiResource result
 * @param {string|null} deviceId - for the log line
 */
export function useRetryDegradedResource({ data, resourceKey, revalidating, poll }, deviceId) {
  const retriedKeys = useRef(new Set());
  const degraded = data?.degraded === true;
  useEffect(() => {
    if (!degraded || revalidating || retriedKeys.current.has(resourceKey)) return undefined;
    return whileDocumentVisible(() => {
      if (retriedKeys.current.has(resourceKey)) return undefined;
      const timer = setTimeout(() => {
        retriedKeys.current.add(resourceKey);
        mediaLog.householdDegradedReload({ deviceId, resource: resourceKey });
        poll();
      }, DEGRADED_RELOAD_MS);
      return () => clearTimeout(timer);
    });
  }, [degraded, revalidating, resourceKey, poll, deviceId]);
}

export default useRetryDegradedResource;
