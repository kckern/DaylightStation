// peek/useIntent.js
// The one read a screen control makes for a commanded value: the intent while
// its gap is open, else the screen's actual (peek/intent.js). Reads the store
// PeekProvider owns, so every surface showing a screen agrees. Null when there
// is no store (this device's own player has no gap to show).
import { useCallback, useContext, useSyncExternalStore } from 'react';
import { PeekContext } from "./PeekContext.js";

const NO_INTENT = () => () => {};
const NULL_VIEW = () => null;

export function useIntent(deviceId, control) {
  const store = useContext(PeekContext)?.intents ?? null;
  const active = store && typeof deviceId === 'string' && deviceId.length > 0;
  const subscribe = useCallback(
    (notify) => (active ? store.subscribe(deviceId, notify) : NO_INTENT()),
    [active, store, deviceId],
  );
  const get = useCallback(
    () => (active ? store.view(deviceId, control) : null),
    [active, store, deviceId, control],
  );
  return useSyncExternalStore(active ? subscribe : NO_INTENT, active ? get : NULL_VIEW, active ? get : NULL_VIEW);
}

export default useIntent;
