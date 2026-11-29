/**
 * emulatorFetch — fetch for the player's own requests (saves, checkpoints,
 * effects), carrying who is asking.
 *
 * The server decides whose saves a request may touch and whether it may run a
 * household effect from the request's identity (EmulatorAccessPolicy): a
 * signed-in person (Bearer token or the session cookie) or a declared fleet
 * screen (`X-Daylight-Device: fleet:<id>`). The save and effect clients use a
 * bare fetch, so this adds the same headers DaylightAPI sends, with the host's
 * fleet id in place of the page's own device id when the host names one.
 */

import { buildHeaders } from "../../../../../frontend/src/lib/api.mjs";
import { getToken } from "../../../../../frontend/src/lib/auth.js";

function token() {
  try { return getToken(); } catch { return null; }
}

/** Header overrides for DaylightAPI calls made for this host. */
export function requestDeviceHeaders(requestDevice) {
  return requestDevice ? { 'X-Daylight-Device': requestDevice } : undefined;
}

/**
 * @param {object} [opts]
 * @param {string|null} [opts.requestDevice]  e.g. `fleet:garage-tv`; null keeps the page's id
 * @param {Function} [opts.fetchImpl]
 * @returns {(url: string, init?: object) => Promise<Response>}
 */
export function createEmulatorFetch({ requestDevice = null, fetchImpl = (...a) => globalThis.fetch(...a) } = {}) {
  return (url, init = {}) => {
    const base = buildHeaders(token(), false);
    if (requestDevice) base['X-Daylight-Device'] = requestDevice;
    return fetchImpl(url, { ...init, headers: { ...base, ...(init.headers || {}) } });
  };
}

export default createEmulatorFetch;
