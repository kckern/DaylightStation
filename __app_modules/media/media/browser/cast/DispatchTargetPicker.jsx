// frontend/src/modules/Media/cast/DispatchTargetPicker.jsx
// Tap-a-device cast picker. Tiles show what each device IS (icon, friendly
// name, room) and what it's DOING (live fleet snapshot) — never a raw kebab
// id. One tap selects, the CTA says exactly what will happen ("Cast to
// Living Room TV"), and a busy device warns before it gets steamrolled.
// Transfer/fork jargon never reaches the screen: when something is playing
// locally the choice reads "Move playback…" vs "Keep playing here too".
// One component for inline cast (rows), the detail page, and hand-off.
//
// `intent` controls what the chrome CLAIMS will happen, matching what
// useDispatchTargetPicker's submit() actually does:
//   - "dispatch" (default) — every pre-existing caller (CastButton,
//     NowPlayingView). A pick really does dispatch, so the CTA/mode-toggle/
//     busy-warning all speak in cast/dispatch terms.
//   - "destination" — DestinationLine's device sheet. Its picker mounts with
//     NO source, so submit() is a no-op dispatch (see the potential-content guard
//     in useDispatchTargetPicker.js) — it only changes the preferred
//     destination. The chrome must say that, not "Cast", or a button
//     labeled Cast would do nothing when pressed (2026-08-21 review
//     finding). Selection semantics (single/multi) are unchanged either way.
import React, { useId } from 'react';
import { useDispatchTargetPicker } from "./useDispatchTargetPicker.js";
import { useDevice } from "../fleet/useDevice.js";
import { useFleetContext } from "../fleet/useFleetContext.js";
import { deviceName, deviceIcon, deviceLocation } from "../fleet/deviceDisplay.js";
import { deviceStatusLine, describeBusy } from "./castCopy.js";
import { aimName } from "./AimLabel.jsx";
import { screenRoomsFromRegistry, sharedRoomGroups, neighbouringRoomGroups, driftWarningText } from "./screenRooms.js";
import mediaLog from "../logging/mediaLog.js";
import { MediaRadioOption } from '../shared/MediaRadioOption.jsx';
import { Button } from '@/lib/ui/Button.jsx';
import "./Cast.scss";

function DeviceTile({ device, pressed, onSelect }) {
  const { entry } = useDevice(device.id);
  const status = deviceStatusLine(entry);
  const location = deviceLocation(device);
  return (
    <Button bare
      type="button"
      data-testid={`picker-device-${device.id}`}
      className={`cast-tile ${pressed ? 'cast-tile--selected' : ''}`}
      aria-pressed={pressed}
      onClick={() => onSelect(device.id)}
    >
      <span className="cast-tile-icon" aria-hidden>{deviceIcon(device)}</span>
      <span className="cast-tile-main">
        <span className="cast-tile-name">{deviceName(device)}</span>
        {location && <span className="cast-tile-location">{location}</span>}
        {status && (
          <span
            className={`cast-tile-status cast-tile-status--${status.tone}`}
            data-testid={`picker-device-status-${device.id}`}
          >
            {status.text}
          </span>
        )}
      </span>
      <span className="cast-tile-check" aria-hidden>{pressed ? '✓' : ''}</span>
    </Button>
  );
}

// Warns only when we KNOW the device is mid-something (snapshot present);
// no snapshot means unknown, and unknown must not cry wolf. Wording matches
// `intent`: a destination-only pick never "replaces" anything right now.
function BusyWarning({ device, intent }) {
  const { entry } = useDevice(device.id);
  const busy = describeBusy(entry);
  if (!busy) return null;
  const consequence = intent === 'destination'
    ? 'future casts will go here'
    : 'casting will replace it';
  return (
    <div
      role="status"
      data-testid={`cast-busy-warning-${device.id}`}
      className="cast-picker-warning"
    >
      {deviceName(device)} is {busy.phrase} — {consequence}
    </div>
  );
}

// PLACE.4a/AC6 (RQ-PLACE-10): several screens in the same or a neighbouring
// room drift apart audibly; say so while they are being chosen.
function DriftWarning({ targetIds, devices }) {
  const { registry } = useFleetContext();
  const rooms = React.useMemo(() => screenRoomsFromRegistry(registry), [registry]);
  const groups = sharedRoomGroups(targetIds, devices, rooms);
  const neighbours = neighbouringRoomGroups(targetIds, devices, rooms);
  const text = driftWarningText(groups, neighbours);
  const key = [...groups.map((group) => `${group.room}:${group.names.join('|')}`), ...neighbours.map((n) => `${n.rooms.join('+')}:${n.names.join('|')}`)].join(';');
  React.useEffect(() => {
    if (key) {
      mediaLog.aimDriftWarned({
        state: 'shown', targetIds, rooms: groups.map((group) => group.room), neighbouringRooms: neighbours.map((n) => n.rooms),
      });
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps -- once per distinct warning
  }, [key]);
  if (!text) return null;
  return <div role="status" data-testid="picker-drift-warning" className="cast-picker-warning">{text}</div>;
}

export function DispatchTargetPicker({ source, onComplete, autoFocus = true, verb = 'Cast', intent = 'dispatch' }) {
  const radioName = `picker-mode-${useId()}`;
  const {
    devices, selected, multi, mode, asksKeepOrStop, canSubmit, localPlaying, hasPotentialContent, moveSupported, moveUnavailable, dispatchError,
    select, toggleMulti, setMode, submit,
  } = useDispatchTargetPicker({ source, onComplete, intent });

  const isDestination = intent === 'destination';
  const hasMoveSnapshot = !!(source?.getSnapshot || source?.snapshot);
  const selectedDevices = devices.filter((d) => selected.has(d.id));
  const targetLabel = selectedDevices.length === 1
    ? deviceName(selectedDevices[0])
    : selectedDevices.length > 1
      ? aimName(selectedDevices.map((d) => d.id), devices)
      : null;

  const ctaLabel = canSubmit
    ? (isDestination ? `Set destination: ${targetLabel}` : `${verb} to ${targetLabel}`)
    : 'Select a device';

  return (
    <div data-testid="dispatch-target-picker" className="cast-picker" data-intent={intent}>
      <div className="cast-picker-label">{isDestination ? 'Destination' : 'Cast to'}</div>
      {devices.length === 0 && (
        <div data-testid="picker-no-devices" className="cast-picker-empty">
          {isDestination ? 'No other devices available.' : 'No devices available.'}
        </div>
      )}
      <div className="cast-picker-devices">
        {isDestination && (
          <Button bare
            type="button"
            data-testid="picker-this-device"
            className={`cast-tile ${selected.size === 0 ? 'cast-tile--selected' : ''}`}
            aria-pressed={selected.size === 0}
            onClick={() => onComplete?.({ targetIds: [], mode })}
          >
            <span className="cast-tile-icon" aria-hidden>📱</span>
            <span className="cast-tile-main">
              <span className="cast-tile-name">This device</span>
            </span>
            <span className="cast-tile-check" aria-hidden>{selected.size === 0 ? '✓' : ''}</span>
          </Button>
        )}
        {devices.map((d) => (
          <DeviceTile key={d.id} device={d} pressed={selected.has(d.id)} onSelect={select} />
        ))}
      </div>
      {devices.length > 1 && (
        <Button bare
          type="button"
          data-testid="picker-multi-toggle"
          className="cast-picker-multi"
          aria-pressed={multi}
          onClick={toggleMulti}
        >
          {multi ? 'Several screens: on' : 'Choose several screens'}
        </Button>
      )}
      {selectedDevices.map((d) => <BusyWarning key={d.id} device={d} intent={intent} />)}
      {multi && selectedDevices.length > 1 && <DriftWarning targetIds={selectedDevices.map((d) => d.id)} devices={devices} />}
      {/* The transfer/fork choice only makes sense when a dispatch is
          actually about to happen — a destination-only pick never plays or
          moves anything, so the choice would be pure noise (and a lie about
          what pressing the CTA does). */}
      {(hasMoveSnapshot || asksKeepOrStop) && devices.length > 0 && !isDestination && !source?.brief && (
        <div className="cast-picker-mode" role="radiogroup" aria-label="What happens to playback here">
          {/* Only a session can be moved; a plain play source has no choice to make, so no group at all. */}
          <MediaRadioOption
            name={radioName}
            value="transfer"
            checked={mode === 'transfer'}
            testId="picker-mode-transfer"
            className="cast-picker-mode-option"
            contentClassName="cast-picker-mode-option__content"
            disabled={!moveSupported && !asksKeepOrStop}
            onChange={setMode}
          >
            {asksKeepOrStop ? `Move: stop playing here${targetLabel ? `, play on ${targetLabel}` : ''}` : `Move playback to ${targetLabel ?? 'device'}`}
          </MediaRadioOption>
          {!moveSupported && !asksKeepOrStop && <div data-testid="picker-move-unavailable" className="cast-picker-warning" role="status">
            {selected.size > 1
              ? 'Move playback to one screen at a time.'
              : 'Move playback is not available yet for a single item. Keep playing here instead.'}
          </div>}
          <MediaRadioOption
            name={radioName}
            value="fork"
            checked={mode === 'fork'}
            testId="picker-mode-fork"
            className="cast-picker-mode-option"
            contentClassName="cast-picker-mode-option__content"
            onChange={setMode}
          >
            {localPlaying ? 'Keep playing here too' : 'Play on device without moving playback'}
          </MediaRadioOption>
        </div>
      )}
      {dispatchError && <div data-testid="picker-dispatch-failed" className="cast-picker-warning" role="status">{dispatchError}</div>}
      <Button bare
        type="button"
        data-testid="picker-submit"
        className="cast-picker-cta"
        autoFocus={autoFocus}
        disabled={!canSubmit || moveUnavailable}
        onClick={() => submit()}
      >
        {ctaLabel}
      </Button>
    </div>
  );
}

export default DispatchTargetPicker;
