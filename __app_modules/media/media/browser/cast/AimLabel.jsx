import React, { useCallback, useContext, useSyncExternalStore } from 'react';
import { deviceLocation, deviceName, displayDeviceName } from "../fleet/deviceDisplay.js";
import { useCastTarget } from "./useCastTarget.js";
import { useFleetContext } from "../fleet/useFleetContext.js";
import { ClientIdentityContext } from "../identity/ClientIdentityProvider.jsx";
import { useLocalPlaybackActive } from "./useDispatchTargetPicker.js";
import { getDeviceId } from "../../../../../frontend/src/lib/deviceIdentity.js";

const EMPTY_FLEET = new Map();

function normalizedDeviceId(deviceId) {
  if (typeof deviceId !== 'string' || !deviceId) return null;
  if (!deviceId.startsWith('fleet:')) return deviceId;
  return deviceId.slice('fleet:'.length) || null;
}

function isCurrentDeviceOrigin(originId, { clientId = null, deviceId = null } = {}) {
  const normalizedOrigin = normalizedDeviceId(originId);
  if (!normalizedOrigin) return false;

  // Browser playback is represented in the fleet by the canonical id built
  // from ClientIdentityContext.clientId. The HTTP/device identity carries its
  // own provenance; named screens use their configured fleet id in snapshots.
  if (typeof clientId === 'string' && clientId
    && normalizedOrigin === normalizedDeviceId(`browser:${clientId}`)) return true;
  return normalizedOrigin === normalizedDeviceId(deviceId);
}

export function busyOriginName(targetIds = [], devices = [], entries = EMPTY_FLEET, currentIdentity = {}) {
  if (targetIds.length !== 1) return null;
  const entry = entries.get?.(targetIds[0]);
  if (!entry || entry.offline || entry.isStale
    || !['playing', 'paused', 'buffering', 'stalled'].includes(entry.snapshot?.state)) return null;
  const origin = entry.snapshot?.meta?.origin;
  if (origin?.kind === 'device' && typeof origin.id === 'string' && origin.id) {
    if (isCurrentDeviceOrigin(origin.id, currentIdentity)) return null;
    const originDeviceId = normalizedDeviceId(origin.id);
    const device = devices.find((candidate) => normalizedDeviceId(candidate.id) === originDeviceId);
    // An unrecognised id is not human provenance; never leak or humanise it.
    return device ? deviceName(device, origin.id) : null;
  }
  if (origin?.kind === 'routine' && typeof origin.name === 'string' && origin.name.trim()) {
    return `${origin.name.trim()} routine`;
  }
  return null;
}

export function aimName(targetIds = [], devices = [], localName = null) {
  // A made-up "Browser 4778f429" is no name: an unnamed browser is just "This device".
  const named = localName ? displayDeviceName(localName, { fallback: '' }) : '';
  if (targetIds.length === 0) return named ? `This device · ${named}` : 'This device';
  if (targetIds.length > 1) {
    // PLACE.4a/AC2: "Kitchen + Living Room". A screen this device does not
    // know (yet) or a long list reads as a count — never a raw id.
    const known = targetIds.map((id) => devices.find((candidate) => candidate.id === id) ?? null);
    if (targetIds.length <= 3 && known.every(Boolean)) return known.map((device) => deviceName(device, device.id)).join(' + ');
    return `${targetIds.length} screens`;
  }
  const targetId = targetIds[0];
  const device = devices.find((candidate) => candidate.id === targetId);
  const location = deviceLocation(device) || device?.room?.trim?.() || '';
  return `${deviceName(device, targetId)}${location ? ` · ${location}` : ''}`;
}

/**
 * The destination control's name: where the next Play goes, in one phrase.
 * This browser reads its own name ("Mac") or "this device" when unnamed;
 * several screens read "Kitchen + Living Room". Never a hash.
 */
export function destinationName(targetIds = [], devices = [], localName = null) {
  if (targetIds.length === 0) return displayDeviceName(localName, { fallback: 'This device' });
  const label = aimName(targetIds, devices, localName);
  // A single screen's name reads alone here; its room is the picker's detail.
  if (targetIds.length === 1) {
    const device = devices.find((candidate) => candidate.id === targetIds[0]);
    return deviceName(device, targetIds[0]) || label;
  }
  return label;
}

export function AimLabel({
  targetIds = [], devices = [], localName = null, busyOrigin = null,
  localPlaying = false, mode = 'transfer', compact = false, prefix = 'Playing on',
}) {
  const label = aimName(targetIds, devices, localName);
  const behavior = localPlaying && targetIds.length > 0
    ? (mode === 'fork' ? 'keep playing here too' : 'move playback')
    : null;
  return (
    <span className={`cast-aim-label${compact ? ' cast-aim-label--compact' : ''}`} data-testid="aim-label">
      <span className="cast-aim-label-prefix">{prefix}</span>{' '}
      <strong>{label}</strong>
      {busyOrigin && (
        <span className="cast-aim-busy" data-testid="aim-busy-origin"> · Busy — started from {busyOrigin}</span>
      )}
      {behavior && (
        <span className="cast-aim-behavior" data-testid="aim-behavior"> · Next tap will {behavior}</span>
      )}
    </span>
  );
}

export function GlobalAimLabel({ compact = false, prefix = undefined }) {
  const { targetIds, mode } = useCastTarget();
  const { devices, store } = useFleetContext();
  const identity = useContext(ClientIdentityContext);
  const localName = identity?.displayName ?? null;
  const currentIdentity = { clientId: identity?.clientId ?? null, deviceId: getDeviceId() };
  const localPlaying = useLocalPlaybackActive();
  const subscribe = useCallback((notify) => store?.subscribeAll?.(notify) ?? (() => {}), [store]);
  const getSnapshot = useCallback(() => store?.getAll?.() ?? EMPTY_FLEET, [store]);
  const entries = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  return (
    <AimLabel
      targetIds={targetIds}
      devices={devices}
      localName={localName}
      busyOrigin={busyOriginName(targetIds, devices, entries, currentIdentity)}
      localPlaying={localPlaying}
      mode={mode}
      prefix={prefix}
      compact={compact}
    />
  );
}

export default AimLabel;
