import { useEffect, useState } from 'react';
import { DaylightAPI } from '../../../lib/api.mjs';
import getLogger from '../../../lib/logging/Logger.js';

let _logger;
const logger = () => (_logger ||= getLogger().child({ component: 'content-filter-review-list' }));

/**
 * Screen names by device id, for the list's "Flagged on TV (<name>)" tooltip: one read of the
 * device list per page load, and only once a flagged part is on the list (`enabled`). A failure leaves the Map empty (the tooltip falls back to the id).
 */
export function useScreenNames({ api = DaylightAPI, enabled = true } = {}) {
  const [names, setNames] = useState(() => new Map());
  useEffect(() => {
    if (!enabled) return undefined;
    let stopped = false;
    (async () => {
      try {
        const body = await api('/api/v1/device');
        const list = Array.isArray(body?.devices ?? body) ? (body.devices ?? body) : [];
        const map = new Map();
        for (const d of list) if (d?.id && d.name) map.set(d.id, d.name);
        if (!stopped) setNames(map);
      } catch (err) {
        logger().warn('content_filter.review.screen-names.failed', { error: err?.message });
      }
    })();
    return () => { stopped = true; };
  }, [api, enabled]);
  return names;
}
