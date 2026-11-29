import React, { createContext, useCallback, useContext, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { browserPreference } from "../../../../../frontend/src/lib/browserPreference.js";
import { FleetContext } from "../fleet/FleetProvider.jsx";
import { PeekContext } from "../peek/PeekContext.js";
import mediaLog from "../logging/mediaLog.js";
import { useHotkey } from '@/lib/hooks/useHotkey.js';
import { ANY_WINDOW_KEY } from '../menu/remoteKeys.js';
import {
  advanceAimLifetime,
  renewAimActivity,
  restoreAimState,
} from "./aimLifetime.js";

export const CAST_TARGET_KEY = 'media-app.cast-target';
export const CastTargetContext = createContext(null);

const aimPreference = browserPreference(CAST_TARGET_KEY, null);

export function CastTargetProvider({ children }) {
  const fleet = useContext(FleetContext);
  const peek = useContext(PeekContext);
  const fleetStore = fleet?.store ?? null;
  // This must be an initializer, not a mount effect: a blank first render
  // would persist over a real remote aim before restoration could happen.
  const [initial] = useState(() => {
    const now = Date.now();
    const restored = restoreAimState(aimPreference.read(), { now });
    // A matching confirmed send/steer plus a fresh playing snapshot is current
    // positive evidence, even during restoration. Everything else still
    // expires before first layout so stale destinations never flash onscreen.
    const initialExemption = getAimExemption(
      restored.state.targetIds,
      fleetStore,
      peek?.getSteeringActivity
    );
    const expiry = advanceAimLifetime(restored.state, { now, exemption: initialExemption });
    return { ...restored, state: expiry.state, expired: expiry.expired };
  });
  const [aim, setAim] = useState(initial.state);
  const subscribeFleet = useCallback(
    (notify) => fleetStore?.subscribeAll?.(notify) ?? (() => {}),
    [fleetStore]
  );
  const getFleetSnapshot = useCallback(
    () => fleetStore?.getAll?.() ?? EMPTY_FLEET,
    [fleetStore]
  );
  useSyncExternalStore(subscribeFleet, getFleetSnapshot, getFleetSnapshot);

  const exemption = getAimExemption(aim.targetIds, fleetStore, peek?.getSteeringActivity);

  useEffect(() => {
    if (initial.restored) mediaLog.aimRestored({ migrated: initial.migrated, targetIds: aim.targetIds });
    if (initial.expired) mediaLog.aimExpired({ targetIds: initial.state.targetIds });
  // Intentionally mounts once: restoration itself is synchronous.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => { aimPreference.write(JSON.stringify(aim)); }, [aim]);

  const reconcileLifetime = useCallback(() => {
    setAim((previous) => {
      const result = advanceAimLifetime(previous, { exemption, now: Date.now() });
      if (result.expired) mediaLog.aimExpired({ targetIds: previous.targetIds });
      else if (result.exemptionChanged) {
        mediaLog.aimExemption({ active: result.state.exemptionStartedAt != null, targetIds: previous.targetIds });
      }
      return result.state;
    });
  }, [exemption]);

  useEffect(() => {
    reconcileLifetime();
    // No idle timer: the aim is sticky, so there is nothing to wait for.
  }, [exemption, reconcileLifetime]);

  const renew = useCallback(() => {
    setAim((previous) => {
      const next = renewAimActivity(previous, { now: Date.now() });
      mediaLog.aimActivity({ source: 'interaction', targetIds: previous.targetIds });
      return next;
    });
  }, []);
  useEffect(() => {
    document.addEventListener('pointerdown', renew, { capture: true });
    return () => document.removeEventListener('pointerdown', renew, { capture: true });
  }, [renew]);
  // Any key renews the aim, in the capture phase, including keys inside aria-modal
  // dialogs and during IME composition (ANY_WINDOW_KEY opts out of both skips).
  useHotkey(null, renew, { ...ANY_WINDOW_KEY, target: 'document', capture: true });

  const setMode = useCallback((m) => {
    if (m !== 'transfer' && m !== 'fork') return;
    setAim((previous) => {
      const next = renewAimActivity({ ...previous, mode: m }, { now: Date.now() });
      mediaLog.aimActivity({ source: 'mode', targetIds: next.targetIds });
      return next;
    });
  }, []);

  const toggleTarget = useCallback((id) => {
    if (typeof id !== 'string' || !id) return;
    setAim((previous) => {
      const targetIds = previous.targetIds.includes(id)
        ? previous.targetIds.filter((targetId) => targetId !== id)
        : [...previous.targetIds, id];
      const next = renewAimActivity({ ...previous, targetIds, here: false }, { now: Date.now() });
      mediaLog.aimActivity({ source: 'target-selection', targetIds });
      return next;
    });
  }, []);

  // `{ here: true }` with no ids = This device chosen on purpose (a film's ▶
  // then plays here instead of following a learned screen or asking).
  const setTargets = useCallback((ids, { here = false } = {}) => {
    const targetIds = [...new Set((Array.isArray(ids) ? ids : []).filter((id) => typeof id === 'string' && id))];
    setAim((previous) => {
      const next = renewAimActivity({ ...previous, targetIds, here: here === true && targetIds.length === 0, exemptionStartedAt: null }, { now: Date.now() });
      mediaLog.aimActivity({ source: 'search-cycle', targetIds });
      return next;
    });
  }, []);

  const clearTargets = useCallback(() => {
    setAim((previous) => {
      const next = renewAimActivity({ ...previous, targetIds: [], here: false, exemptionStartedAt: null }, { now: Date.now() });
      mediaLog.aimActivity({ source: 'this-device', targetIds: [] });
      return next;
    });
  }, []);

  const value = useMemo(
    () => ({ mode: aim.mode, targetIds: aim.targetIds, here: aim.here === true, setMode, toggleTarget, setTargets, clearTargets }),
    [aim.mode, aim.targetIds, aim.here, setMode, toggleTarget, setTargets, clearTargets]
  );

  return <CastTargetContext.Provider value={value}>{children}</CastTargetContext.Provider>;
}

const EMPTY_FLEET = new Map();

function matchesSteeringPlayback(entry, activity) {
  const playback = activity?.playback;
  const provenanceOwner = activity?.ownerId;
  const snapshot = entry?.snapshot;
  const owner = snapshot?.meta?.playbackOwner;
  return !entry?.offline
    && !entry?.isStale
    && snapshot?.state === 'playing'
    && (provenanceOwner == null || provenanceOwner === snapshot?.meta?.ownerId)
    && typeof playback?.sessionId === 'string'
    && playback.sessionId === snapshot.sessionId
    && typeof playback?.contentId === 'string'
    && playback.contentId === snapshot.currentItem?.contentId
    && (playback.queueItemId == null || playback.queueItemId === snapshot.currentItem?.queueItemId)
    && (playback.ownerInstanceId == null || playback.ownerInstanceId === owner?.ownerInstanceId)
    && (playback.playbackRevision == null || playback.playbackRevision === owner?.playbackRevision);
}

// Unknown fleet state is not receiver-idle, but it is not a positive reason
// to pause this browser's inactivity timer either. Source provenance is also unknown today:
// snapshot.meta.ownerId belongs to the target device, not the sending client.
// The active-steering branch below is therefore the only truthful exemption
// until the origin contract is widened by Task7.
function getAimExemption(targetIds, fleetStore, getSteeringActivity) {
  if (targetIds.length === 0) return false;
  let unknown = false;
  for (const targetId of targetIds) {
    const entry = fleetStore?.getEntry?.(targetId);
    if (!entry || entry.isStale) {
      unknown = true;
      continue;
    }
    if (matchesSteeringPlayback(entry, getSteeringActivity?.(targetId))) return true;
  }
  return unknown ? null : false;
}

export default CastTargetProvider;
