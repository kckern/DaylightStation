// Where a plain ▶ plays from this browser (the header's "Plays on …"): one
// stored choice per browser, kept in localStorage with no expiry
// (cast/aimState.js). A browser with nothing stored starts on This device.
//
// Another app's screen (fleet/appScreens.js: a piano or Fitness kiosk) is
// only ever aimed by a person picking it on this page. An aim at one that was
// restored from storage is let go once the fleet names it as an app screen,
// and the destination falls back to This device.
import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { browserPreference } from "../../../../../frontend/src/lib/browserPreference.js";
import { FleetContext } from "../fleet/FleetProvider.jsx";
import mediaLog from "../logging/mediaLog.js";
import { restoreAimState, storedAim } from "./aimState.js";

export const CAST_TARGET_KEY = 'media-app.cast-target';
export const CastTargetContext = createContext(null);

const aimPreference = browserPreference(CAST_TARGET_KEY, null);
const NO_SCREENS = new Map();

export function CastTargetProvider({ children }) {
  const fleet = useContext(FleetContext);
  const appScreens = fleet?.appScreens ?? NO_SCREENS;
  // Without a fleet that reads the list (tests, kiosk shells) nothing is pending.
  const appScreensPending = fleet?.appScreensStatus === 'loading';
  // An initializer, not a mount effect: a blank first render would be written
  // over the stored aim before it could be read.
  const [initial] = useState(() => restoreAimState(aimPreference.read()));
  // `picked`: chosen by a person on this page (not restored from storage).
  const [aim, setAim] = useState(() => ({ ...initial.state, picked: false }));

  useEffect(() => {
    if (initial.restored) mediaLog.aimRestored({ targetIds: initial.state.targetIds, here: initial.state.here, migrated: initial.migrated });
  // Mounts once: restoration itself is synchronous.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => { aimPreference.write(JSON.stringify(storedAim(aim))); }, [aim]);

  // A restored aim at another app's screen is let go (never a pick). Read from
  // the app-screen list itself, so it does not wait on the device roster.
  useEffect(() => {
    if (aim.picked || aim.targetIds.length === 0 || appScreensPending) return;
    const appIds = aim.targetIds.filter((id) => appScreens.has(id));
    if (appIds.length === 0) return;
    const rest = aim.targetIds.filter((id) => !appIds.includes(id));
    mediaLog.aimAppScreenReleased({ targetIds: appIds, kept: rest });
    setAim((previous) => ({ ...previous, targetIds: rest, here: rest.length === 0 }));
  }, [aim.picked, aim.targetIds, appScreens, appScreensPending]);
  const unconfirmed = !aim.picked && aim.targetIds.length > 0 && appScreensPending;

  const setMode = useCallback((m) => {
    if (m !== 'transfer' && m !== 'fork') return;
    setAim((previous) => ({ ...previous, mode: m }));
  }, []);

  const toggleTarget = useCallback((id) => {
    if (typeof id !== 'string' || !id) return;
    setAim((previous) => {
      const targetIds = previous.targetIds.includes(id)
        ? previous.targetIds.filter((targetId) => targetId !== id)
        : [...previous.targetIds, id];
      return { ...previous, targetIds, here: false, picked: true };
    });
  }, []);

  // `{ here: true }` with no ids = This device chosen on purpose (a film's ▶
  // then plays here instead of following a learned screen or asking).
  // Callers log the change (`dest.list-picked`).
  const setTargets = useCallback((ids, { here = false } = {}) => {
    const targetIds = [...new Set((Array.isArray(ids) ? ids : []).filter((id) => typeof id === 'string' && id))];
    setAim((previous) => ({ ...previous, targetIds, here: here === true && targetIds.length === 0, picked: true }));
  }, []);

  // Start fresh: back to where a new browser starts, This device.
  const clearTargets = useCallback(() => {
    setAim((previous) => ({ ...previous, targetIds: [], here: true, picked: true }));
    mediaLog.aimActivity({ source: 'start-fresh', targetIds: [] });
  }, []);

  const value = useMemo(
    () => ({ mode: aim.mode, targetIds: aim.targetIds, here: aim.here === true, unconfirmed, setMode, toggleTarget, setTargets, clearTargets }),
    [aim.mode, aim.targetIds, aim.here, unconfirmed, setMode, toggleTarget, setTargets, clearTargets]
  );

  return <CastTargetContext.Provider value={value}>{children}</CastTargetContext.Provider>;
}

export default CastTargetProvider;
