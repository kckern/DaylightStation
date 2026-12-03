// peek/useDevicePosition.js
// A low-rate surface's read of a screen's position (M16): the fleet card and
// Home "Playing now" draw the same clock the screen's Remote draws
// (controller.clock, peek/positionClock.js, holding a seek intent while it is
// open), re-read once a second while the screen plays. One interval per
// mounted surface, cleared on unmount; none while nothing plays. Callers pass
// a deviceId only while the screen has an item, so an idle or offline card
// never makes a controller.
//
// Without a remote controller (this device's own card, or no PeekProvider)
// the spot is the last report carried forward (cast/reportedSpot.js).
import { useContext, useEffect, useMemo, useState } from 'react';
import { PeekContext } from "./PeekContext.js";
import { useIntent } from "./useIntent.js";
import { reportedSpot } from "../cast/reportedSpot.js";

export const DEVICE_POSITION_TICK_MS = 1000;

/**
 * @param {string|null} deviceId
 * @param {{ entry?: object|null, playing?: boolean, remote?: boolean }} opts
 *   `entry` is the fleet entry (snapshot + receivedAt); `remote: false` never
 *   asks for a controller (this device's own card).
 * @returns {number|null} seconds, clamped to the item's length
 */
export function useDevicePosition(deviceId, { entry = null, playing = false, remote = true } = {}) {
  const peek = useContext(PeekContext);
  const controller = useMemo(
    () => (remote && typeof deviceId === 'string' && deviceId ? peek?.getController?.(deviceId) ?? null : null),
    [peek, deviceId, remote],
  );
  // A new held seek (or its close) re-renders at once, even while paused.
  useIntent(controller ? deviceId : null, 'seek');
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!playing) return undefined;
    const id = setInterval(() => setTick((t) => t + 1), DEVICE_POSITION_TICK_MS);
    return () => clearInterval(id);
  }, [playing]);

  const snap = entry?.snapshot ?? null;
  const now = Date.now();
  const read = controller?.clock?.read;
  const fromClock = typeof read === 'function' ? read(now) : null;
  const seconds = Number.isFinite(fromClock) ? fromClock : reportedSpot(snap, entry?.receivedAt, now);
  if (!Number.isFinite(seconds)) return Number.isFinite(snap?.position) ? snap.position : null;
  const duration = snap?.currentItem?.duration;
  return Number.isFinite(duration) && duration > 0 ? Math.min(Math.max(0, seconds), duration) : Math.max(0, seconds);
}

export default useDevicePosition;
