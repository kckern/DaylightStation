// frontend/src/modules/Media/household/householdApi.js
// Client for the household media memory, played-earlier and
// suggestions routes (tech doc §2.4–2.9). Content ids travel in the body or
// query, never the path. Every call goes through DaylightAPI, so it carries
// this device's X-Daylight-Device id.
import { DaylightAPI } from "../../../../../frontend/src/lib/api.mjs";
import { invalidateApiResources } from "../../../../../frontend/src/lib/hooks/useApiResource.js";
import { isContainer } from "../../../../../__capabilities/content-catalog/browser/combobox-state.mjs";

const BASE = 'api/v1/media';

export const HOUSEHOLD_PATHS = Object.freeze({
  recent: `${BASE}/household/recent?limit=24`,
  // 12, not 20: each carry-on entry costs a catalog lookup on a cold start.
  // No ?deviceId=: the backend ranks for the X-Daylight-Device header DaylightAPI
  // sends (getDeviceId(), the id suggestionsPath names), so the path stays one
  // shared cache key and follows a browser id adopted after first paint.
  carryOn: `${BASE}/household/carry-on?limit=12`,
  favourites: `${BASE}/household/favourites`,
  // History (job 6): two weeks of plays in named sittings.
  history: `${BASE}/household/history?days=14&limit=60`,
});

export function suggestionsPath(deviceId) {
  return `${BASE}/suggestions?deviceId=${encodeURIComponent(deviceId)}`;
}

export function playedEarlierPath(screenId, { limit = 20 } = {}) {
  const query = new URLSearchParams({ limit: String(limit) });
  return `${BASE}/screens/${encodeURIComponent(screenId)}/played-earlier?${query.toString()}`;
}

/** Everything a household write can change: lists, suggestions, played earlier. */
export function refreshHouseholdViews() {
  invalidateApiResources(path => typeof path === 'string'
    && (path.startsWith(`${BASE}/household/`) || path.startsWith(`${BASE}/suggestions`)
      || /\/played-earlier/.test(path)));
}

export function addFavourite(item) {
  return DaylightAPI(`${BASE}/household/favourites`, {
    id: item.id,
    kind: item.kind === 'collection' || (item.itemType !== 'leaf' && isContainer(item)) ? 'collection' : 'item',
    ...(item.title ? { title: item.title } : {}),
    ...(item.thumbnail ? { thumbnail: item.thumbnail } : {}),
    ...(item.type ? { type: item.type } : {}),
  }, 'POST');
}

export function removeFavourite(id) {
  return DaylightAPI(`${BASE}/household/favourites?id=${encodeURIComponent(id)}`, {}, 'DELETE');
}

export function removeFromHouseholdList(id) {
  return DaylightAPI(`${BASE}/household/removed`, { id }, 'POST');
}

/** Undo of a removal (FIND.13a): the server shows the item again. */
export function restoreToHouseholdList(id) {
  return DaylightAPI(`${BASE}/household/removed?id=${encodeURIComponent(id)}`, {}, 'DELETE');
}

export function markWatched(contentId, watched) {
  return DaylightAPI(`${BASE}/household/watched`, { contentId, watched: !!watched }, 'POST');
}
