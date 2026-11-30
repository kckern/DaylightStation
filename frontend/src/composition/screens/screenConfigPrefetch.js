// Start a screen's config fetch at page load, beside the route chunk preload in
// main.jsx, so it runs while the setup and supervision checks are still going
// instead of after them. ScreenRenderer takes the result once (useScreenConfig);
// a prefetch nobody takes within PREFETCH_TTL_MS is dropped, so a screen that
// mounts long after load (an approval wait) fetches a fresh config.
//
// Kept tiny and free of React: main.jsx imports it on every page.
import { DaylightAPI } from '../../lib/api.mjs';

export const PREFETCH_TTL_MS = 30_000;
const SCREEN_PATH = /^\/screens?(?:\/([^/?#]+))?\/?(?:[/?#]|$)/;
const ADHOC_SCREEN_ID = 'adhoc';

let pending = null;

/** The screen id a pathname shows: `/screen/office` → `office`, a bare `/screen` → the ad-hoc screen. */
export function screenIdFromPath(pathname) {
  const match = typeof pathname === 'string' ? pathname.match(SCREEN_PATH) : null;
  if (!match) return null;
  const id = match[1] ? decodeURIComponent(match[1]).trim() : '';
  return id || ADHOC_SCREEN_ID;
}

export function screenConfigPath(screenId) {
  return `api/v1/screens/${encodeURIComponent(screenId)}`;
}

/** Begin fetching the config for the screen at `pathname`; a no-op on other routes. */
export function prefetchScreenConfig(pathname, { api = DaylightAPI, now = () => Date.now() } = {}) {
  const screenId = screenIdFromPath(pathname);
  if (!screenId) return null;
  const promise = api(screenConfigPath(screenId));
  // Whoever takes it handles the rejection; an untaken one must not surface as unhandled.
  promise.catch(() => {});
  pending = { screenId, promise, startedAt: now() };
  return pending;
}

/** The prefetched fetch for `screenId`, once, if it is still fresh; otherwise null. */
export function takePrefetchedScreenConfig(screenId, { now = () => Date.now() } = {}) {
  const entry = pending;
  if (!entry || entry.screenId !== screenId) return null;
  pending = null;
  return now() - entry.startedAt <= PREFETCH_TTL_MS ? entry : null;
}
