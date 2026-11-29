/**
 * Request Logger Middleware
 * @module infrastructure/http/middleware/requestLogger
 *
 * Logs one `http.response` line per request, from `res.on('finish')`.
 *
 * WHY 'finish' AND NOT res.json: this middleware existed before the
 * 2026-08-16 remount storm, and would have missed it even had it been mounted
 * globally — it wrapped `res.json`, while both hot paths of that incident end
 * in `res.redirect` (the Plex stream mint) and `proxyRes.pipe` (the media
 * passthrough). A response logger that only sees JSON is not a response
 * logger. The 'finish' event fires once the response is fully written,
 * whatever wrote it.
 *
 * Request bodies are never logged. They carry credentials, meal photos and
 * children's schoolwork, and no question worth asking of a log needs them.
 */

import { createLogger } from '../../logging/logger.mjs';

const defaultLogger = createLogger({ source: 'http', app: 'middleware' });

/**
 * Successful responses are budgeted: this runs on every request in the system,
 * and an unbounded line per request would swamp the log it is written into. In
 * a storm the per-minute aggregate is the diagnosis anyway.
 */
const DEFAULT_MAX_PER_MINUTE = 30;

/** User agents of test harnesses: headless Chromium/Firefox and Playwright. */
const HARNESS_UA = /HeadlessChrome|Playwright|HeadlessFirefox/i;

/**
 * Successful polls go straight to the per-minute aggregate, with no lines of
 * their own. The supervision bootstrap poll alone was 75% of the sample
 * budget (222K of 295K a week), so the "sample" of successful traffic was
 * mostly one poll. A failed poll is still logged in full.
 */
const POLL_PATHS = [/\/supervision\/bootstrap$/, /\/jobs\/claim$/];
const isPoll = (fullPath) => POLL_PATHS.some((re) => re.test(fullPath));

/**
 * Low-cardinality grouping for the aggregate.
 *
 * The sampler buckets string fields but keeps at most 20 distinct values per
 * field before collapsing the rest into `__other__`, and raw paths carry ids
 * (`/proxy/plex/stream/694719`), so an aggregate keyed on `path` would be
 * almost entirely `__other__` — the storm's shape lost precisely when it
 * matters. The first two segments are stable enough to count.
 *
 * @param {string} p
 * @returns {string}
 */
function routeGroup(p) {
  const parts = String(p || '/').split('/').filter(Boolean).slice(0, 2);
  return parts.length ? `/${parts.join('/')}` : '/';
}

function safePath(p) {
  return String(p || '/').replace(/((?:\/proxy)?\/libby\/stream\/)[^/]+/i, '$1:handle');
}

/**
 * Create request logger middleware
 * @param {Object} options
 * @param {Object} [options.logger] - injected logger (defaults to the module's)
 * @param {number} [options.maxPerMinute] - budget for successful responses
 * @returns {Function} Express middleware
 */
export function requestLoggerMiddleware(options = {}) {
  const { logger = defaultLogger, maxPerMinute = DEFAULT_MAX_PER_MINUTE } = options;

  return (req, res, next) => {
    const startTime = Date.now();
    // Where this middleware is mounted ('/api/v1'). By 'finish', a nested
    // router has rewritten req.path to ITS relative path (`/bootstrap`, of
    // which three routers have one), so the full path comes from originalUrl.
    const mount = req.baseUrl || '';
    let recorded = false;

    const record = () => {
      // 'close' fires after 'finish' on a normal response, so without this
      // guard every line in the system would appear twice.
      if (recorded) return;
      recorded = true;

      // A response the client walked away from never reaches 'finish'. That is
      // the shape a remount storm produces by the hundred — abandoned in-flight
      // media requests — and hooking only 'finish' would have left the log
      // saying it did not happen.
      const aborted = !res.writableEnded;

      // Deliberately without the query string: session ids and tokens ride in
      // query params and have no business here.
      const fullPath = String(req.originalUrl || req.url || '/').split('?')[0];
      const relPath = mount && fullPath.startsWith(mount) ? fullPath.slice(mount.length) || '/' : fullPath;
      const data = {
        method: req.method,
        path: safePath(fullPath),
        // Grouped on the path below the mount, so the groups stay `/supervision/bootstrap`,
        // not all `/api/v1`.
        route: routeGroup(relPath),
        status: res.statusCode,
        // Read THIS in an aggregate: the sampler sums numbers, so `status` is
        // left out of the aggregate (a sum of status codes means nothing).
        statusClass: `${Math.floor(res.statusCode / 100)}xx`,
        durationMs: Date.now() - startTime,
        // null, not absent: "the client sent no User-Agent" is a fact, and a
        // missing field would be indistinguishable from a field never captured.
        userAgent: req.headers['user-agent'] ?? null,
        // WHICH device. All frontend traffic arrives from the docker network,
        // so `path`+`status`+`ip` cannot tell the garage fitness kiosk from the
        // piano tablet — on 2026-08-16 that conflation sent the investigation
        // after the wrong screen. Stamped by deviceResolver (4_api).
        deviceId: req.deviceId ?? null,
        // Reading `deviceId` without this is a mistake: the value is a declared
        // device id in one case and a User-Agent string in another.
        //   'header'     the client sent X-Daylight-Device
        //   'user-agent' it did not; deviceId is the UA, which separates
        //                Shield WebView / tablet Chromium / garage Firefox but
        //                not two identical kiosks
        //   'none'       neither; deviceId is null
        //   'unresolved' deviceResolver did not run for this request — the
        //                request was NOT anonymous, we simply did not look
        deviceIdSource: req.deviceIdSource ?? 'unresolved',
        aborted,
        // A test harness (headless browser, Playwright) rather than a screen or a
        // person; present only when true, so a query can drop them.
        ...(HARNESS_UA.test(req.headers['user-agent'] || '') ? { harness: true } : {}),
      };

      // Failures skip the budget entirely. A 500 storm sampled away is exactly
      // the class of blindness this is here to remove. An abandoned request
      // counts as one: hundreds of them is the storm.
      if (res.statusCode >= 400 || aborted) {
        logger.warn('http.response', data);
      } else if (isPoll(fullPath)) {
        logger.sampled('http.response.poll', data, { maxPerMinute: 0, aggregateOmit: ['status'] });
      } else {
        logger.sampled('http.response', data, { maxPerMinute, aggregateOmit: ['status'] });
      }
    };

    res.on('finish', record);
    res.on('close', record);

    next();
  };
}

export default requestLoggerMiddleware;
