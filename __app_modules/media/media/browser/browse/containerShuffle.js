// The Shuffle switch on a container page (playlist, album, show, season,
// collection): remembered per container in this browser, off by default.
// One localStorage key holds every container switched on
// (`media-app.container-shuffle`, `{ <contentId>: true }`); switching off
// removes the entry. Storage that is blocked or full only loses the memory.
import { useCallback, useState } from 'react';
import { browserPreference } from "../../../../../frontend/src/lib/browserPreference.js";
import mediaLog from "../logging/mediaLog.js";

export const CONTAINER_SHUFFLE_KEY = 'media-app.container-shuffle';

const decode = (raw) => {
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch { return null; }
};
const store = browserPreference(CONTAINER_SHUFFLE_KEY, {}, decode);

/** Is shuffle switched on for this container? */
export function readContainerShuffle(contentId) {
  if (!contentId) return false;
  return store.read()[contentId] === true;
}

/** Switch shuffle on or off for this container. */
export function writeContainerShuffle(contentId, on) {
  if (!contentId) return;
  const next = { ...store.read() };
  if (on) next[contentId] = true; else delete next[contentId];
  store.write(JSON.stringify(next));
}

/** `[on, setOn]` for one container; a change is remembered and logged. */
export function useContainerShuffle(contentId) {
  const [state, setState] = useState(() => ({ id: contentId, on: readContainerShuffle(contentId) }));
  // Another container's page reuses the component: read its own switch.
  const current = state.id === contentId ? state : { id: contentId, on: readContainerShuffle(contentId) };
  if (current !== state) setState(current);
  const setOn = useCallback((on) => {
    writeContainerShuffle(contentId, on);
    setState({ id: contentId, on: on === true });
    mediaLog.browseShuffleToggled({ contentId, on: on === true });
  }, [contentId]);
  return [current.on, setOn];
}
