// DispatchTargetPicker.jsx — the one "where does it play" list: Play on…,
// Add on…, Show briefly on…, the Cast popover, Now Playing's hand-off and the
// destination sheet.
//
// A plain list, calm by design (media-app.md "Visual system"):
//   - one row per screen: a monochrome icon for its kind, its name, and one
//     muted line "Room · status" in the same shape on every row; the screen
//     this browser usually uses for this kind of thing first, tagged "Usual";
//   - a tap IS the send. A screen that is playing something asks in its own
//     row ("Replace Arrival?" with one small confirm) instead of a CTA;
//   - this device is never one of the screens: it sits last, under a hairline,
//     as "Here (this Mac)", with the one "Stop it here" switch when something
//     plays here (on = Move, off = keep playing here too);
//   - "Choose several screens" is a quiet text button; only then does a
//     confirm button appear, naming the screens.
//
// `intent` controls what the chrome CLAIMS will happen, matching what
// useDispatchTargetPicker's submit() actually does:
//   - "dispatch" (default) — a pick really does dispatch.
//   - "destination" — DestinationLine's device sheet. It mounts with NO
//     source, so a pick only changes the preferred destination; the chrome
//     never says Cast or Play there (2026-08-21 review finding).
import React from 'react';
import { ActionIcon, Button, Loader, Switch, UnstyledButton } from '@mantine/core';
import {
  IconBrowser, IconCheck, IconDeviceDesktop, IconDeviceLaptop, IconDeviceMobile,
  IconDeviceTablet, IconDeviceTv, IconSpeakerphone, IconAlertCircle, IconMinus, IconPlus,
  IconChevronDown, IconChevronRight,
} from '@tabler/icons-react';
import { useDispatchTargetPicker, HERE_ID } from "./useDispatchTargetPicker.js";
import { useDevice } from "../fleet/useDevice.js";
import { useFleetContext } from "../fleet/useFleetContext.js";
import { deviceName, deviceGlyph, deviceLocation, isMachineDeviceLabel } from "../fleet/deviceDisplay.js";
import { pickerRowState, describeBusy } from "./castCopy.js";
import { DispatchContext } from "./DispatchProvider.jsx";
import { PeekContext } from "../peek/PeekContext.js";
import { useIntent } from "../peek/useIntent.js";
import { useCastTarget } from "./useCastTarget.js";
import { outcomePhase } from "./dispatchReducer.js";
import { aimName } from "./AimLabel.jsx";
import { screenRoomsFromRegistry, sharedRoomGroups, neighbouringRoomGroups, driftWarningText } from "./screenRooms.js";
import mediaLog from "../logging/mediaLog.js";
import { TopMoreList } from '@/lib/ui/TopMore.jsx';
import { SCREEN_TOP_N } from "../fleet/screenRanking.js";
import "./Cast.scss";

const GLYPHS = {
  tv: IconDeviceTv,
  desktop: IconDeviceDesktop,
  tablet: IconDeviceTablet,
  speaker: IconSpeakerphone,
  browser: IconBrowser,
  phone: IconDeviceMobile,
};

/** This browser's own icon: a phone on a touch-only screen, else a laptop. */
function hereGlyph() {
  try {
    if (typeof window !== 'undefined' && window.matchMedia?.('(hover: none) and (pointer: coarse)')?.matches) return IconDeviceMobile;
  } catch { /* no matchMedia: assume a computer */ }
  return IconDeviceLaptop;
}

/** "Room · status", either half alone when the other is missing. */
function metaLine(room, status) {
  return [room, status].filter(Boolean).join(' · ');
}

/** "Play on" / "Cast to" — the words in front of a screen's name. */
function verbOn(verb) {
  return verb === 'Cast' || verb === 'Hand off' ? `${verb} to` : `${verb} on`;
}

function ReplacePrompt({ id, what, confirmLabel, onConfirm }) {
  return (
    <div className="cast-row-confirm" role="status" data-testid={`cast-busy-warning-${id}`}>
      <span className="cast-row-confirm__text">Replace {what}?</span>
      <Button
        size="compact-sm"
        color="amber"
        className="cast-row-confirm__go"
        data-testid={`picker-replace-${id}`}
        onClick={onConfirm}
      >
        {confirmLabel}
      </Button>
    </div>
  );
}

/** Why a speaker row cannot take a film. */
const SOUND_ONLY_REASON = 'Sound only: plays music, not films';

const VOLUME_STEP = 5;
const ACTIVE_STATES = new Set(['playing', 'paused', 'buffering', 'stalled']);

/** The in-flight start on a screen (running / sent), if any: its row is busy. */
function startingOn(outcomes, deviceId) {
  if (!outcomes) return null;
  let newest = null;
  for (const record of outcomes.values()) {
    if (record?.distance !== 'far' || (record.targetId ?? record.deviceId) !== deviceId) continue;
    const phase = record.phase ?? outcomePhase(record);
    if (phase !== 'running' && phase !== 'sent') continue;
    if (!newest || String(record.createdAt ?? '') >= String(newest.createdAt ?? '')) newest = record;
  }
  return newest;
}

// Addendum item 2: the screen ▶ plays on shows its volume inline, in steps —
// never a slider on touch (house rule). The level is the screen's volume
// intent (peek/intent.js, CONTROL_SPECS.volume), shared with Peek: only a
// report within ±2, or a newer press, replaces the asked level, and a step
// counts from it. A failure is said in words, naming the screen.
const OPEN_VOLUME_PHASES = new Set(['sent', 'pending', 'catching-up', 'lost']);
export function RowVolume({ deviceId, name, volume }) {
  const peek = React.useContext(PeekContext);
  const setVolume = peek?.getController?.(deviceId)?.config?.setVolume;
  const intent = useIntent(deviceId, 'volume');
  const shown = intent?.showIntent ? intent.value : volume;
  if (typeof setVolume !== 'function' || !Number.isFinite(shown)) return null;
  const words = intent && intent.state !== 'idle' && (intent.state === 'lost' || !intent.showIntent) ? intent.cue : null;
  const step = (delta) => {
    const from = peek?.intents ? peek.intents.valueOr(deviceId, 'volume', volume) : shown;
    const next = Math.max(0, Math.min(100, from + delta));
    if (next === from) return;
    mediaLog.pickerVolumeStep({ deviceId, from, to: next });
    Promise.resolve(setVolume(next)).catch((error) => {
      mediaLog.pickerVolumeFailed({ deviceId, error: error?.message ?? String(error) });
    });
  };
  return (
    <div className="cast-row__volume" data-testid={`picker-volume-${deviceId}`} role="group" aria-label={`Volume on ${name}`}
      data-intent={OPEN_VOLUME_PHASES.has(intent?.state) ? intent.state : undefined}>
      <ActionIcon variant="subtle" color="gray" size={36} aria-label={`Volume down on ${name}`} data-testid={`picker-volume-down-${deviceId}`}
        disabled={shown <= 0} onClick={() => step(-VOLUME_STEP)}>
        <IconMinus size={16} />
      </ActionIcon>
      <span className="cast-row__volume-value" data-testid={`picker-volume-value-${deviceId}`} aria-live="polite">{shown}%</span>
      <ActionIcon variant="subtle" color="gray" size={36} aria-label={`Volume up on ${name}`} data-testid={`picker-volume-up-${deviceId}`}
        disabled={shown >= 100} onClick={() => step(VOLUME_STEP)}>
        <IconPlus size={16} />
      </ActionIcon>
      {/* The pending cue is announced only: the level already shows the asked value. */}
      {intent?.showIntent && intent.state !== 'lost' && intent.cue && (
        <span className="media-sr-only" role="status" data-testid={`picker-volume-cue-${deviceId}`}>{intent.cue}</span>
      )}
      {words && (
        <span className="cast-row__volume-words" data-testid={`picker-volume-words-${deviceId}`} role="status">{words}</span>
      )}
    </div>
  );
}

function PickerRow({
  testId, Icon, name, meta, metaTone, usual = false, pressed, showCheck, pending, replaceWhat, confirmLabel,
  onPress, onConfirm, autoFocus, statusTestId, busy = false, playingThis = false, disabled = false, trailing = null,
  soundOnly = false,
}) {
  const statusId = React.useId();
  return (
    <div className={`cast-row${pending ? ' cast-row--asking' : ''}${pressed && showCheck ? ' cast-row--selected' : ''}${disabled || soundOnly ? ' cast-row--disabled' : ''}`}
      data-state={busy ? 'busy' : playingThis ? 'playing-this' : metaTone}>
      <UnstyledButton
        data-testid={testId}
        className="cast-row__button"
        aria-pressed={showCheck ? pressed : undefined}
        aria-expanded={replaceWhat ? pending : undefined}
        aria-describedby={meta ? statusId : undefined}
        aria-busy={busy || undefined}
        disabled={disabled}
        aria-disabled={soundOnly || undefined}
        data-autofocus={autoFocus || undefined}
        onClick={soundOnly ? undefined : onPress}
      >
        <Icon className="cast-row__icon" size={20} stroke={1.6} aria-hidden />
        <span className="cast-row__text">
          <span className="cast-row__name-line">
            <span className="cast-row__name">{name}</span>
            {usual && <span className="cast-row__usual" data-testid={`${testId}-usual`}>Usual</span>}
          </span>
          {meta && (
            <span className={`cast-row__meta cast-row__meta--${metaTone}`} data-testid={statusTestId} id={statusId}>
              {playingThis && <IconCheck size={14} stroke={2.2} aria-hidden className="cast-row__meta-check" />}
              {meta}
            </span>
          )}
        </span>
        {busy && <Loader size={16} color="gray" className="cast-row__spinner" data-testid={`${testId}-busy`} aria-hidden />}
        {showCheck && !busy && (
          <span className="cast-row__check" aria-hidden>{pressed ? <IconCheck size={18} stroke={2.2} /> : null}</span>
        )}
      </UnstyledButton>
      {trailing}
      {pending && replaceWhat && (
        <ReplacePrompt id={testId.replace(/^picker-(device-)?/, '')} what={replaceWhat} confirmLabel={confirmLabel} onConfirm={onConfirm} />
      )}
    </div>
  );
}

function DeviceRow({ device, pressed, showCheck, usual, pending, verb, onSelect, onConfirm, autoFocus, sourceContentId, aimed, chooseOnly = false, soundOnly = false }) {
  // One install of a phone (`phone#<installId>`) reads its phone's own status.
  const fleetId = device.fleetId ?? device.id;
  const { entry } = useDevice(fleetId);
  const outcomes = React.useContext(DispatchContext)?.outcomes ?? null;
  const starting = startingOn(outcomes, fleetId);
  const status = pickerRowState({ entry, device, starting, sourceContentId });
  const busy = describeBusy(entry);
  const snap = entry?.offline ? null : entry?.snapshot;
  const showVolume = aimed && !status.busy && !!snap?.currentItem && ACTIVE_STATES.has(snap.state) && Number.isFinite(snap.config?.volume);
  const Icon = GLYPHS[deviceGlyph(device)] ?? IconDeviceDesktop;
  return (
    <PickerRow
      testId={`picker-device-${device.id}`}
      statusTestId={`picker-device-status-${device.id}`}
      Icon={Icon}
      name={deviceName(device)}
      meta={soundOnly ? metaLine(deviceLocation(device), SOUND_ONLY_REASON) : metaLine(deviceLocation(device), status.text)}
      metaTone={soundOnly ? 'off' : status.tone}
      soundOnly={soundOnly}
      usual={usual}
      pressed={pressed}
      showCheck={showCheck}
      pending={pending}
      replaceWhat={busy ? entry?.snapshot?.currentItem?.title : null}
      confirmLabel={`${verb} here instead`}
      onPress={() => onSelect(device.id)}
      onConfirm={() => onConfirm(device.id)}
      autoFocus={autoFocus}
      busy={status.busy}
      playingThis={status.playingThis}
      // Choosing a destination never sends, so nothing there is pointless to pick.
      disabled={status.disabled && !chooseOnly}
      trailing={showVolume ? <RowVolume deviceId={device.id} name={deviceName(device)} volume={snap.config.volume} /> : null}
    />
  );
}

function HereRow({ device, intent, selected, pending, verb, localNow, onPress, onConfirm }) {
  const rawName = device?.name ?? null;
  const ownName = rawName && !isMachineDeviceLabel(rawName) ? deviceName(device) : null;
  // Only something actually on here is worth a line; an idle "Here" is plain.
  const status = localNow?.title
    ? { text: `${localNow.state === 'paused' ? 'Paused' : 'Playing'}: ${localNow.title}`, tone: 'active' }
    : null;
  const busyTitle = localNow?.title ?? null;
  return (
    <PickerRow
      testId="picker-this-device"
      statusTestId="picker-this-device-status"
      Icon={hereGlyph()}
      name={ownName ? `Here (this ${ownName})` : 'Here'}
      meta={status?.text ?? null}
      metaTone={status?.tone ?? 'idle'}
      pressed={selected}
      showCheck={intent === 'destination'}
      pending={pending}
      replaceWhat={busyTitle}
      confirmLabel={`${verb} here instead`}
      onPress={onPress}
      onConfirm={onConfirm}
    />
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
  return <div role="status" data-testid="picker-drift-warning" className="cast-picker-note">{text}</div>;
}

/**
 * "Speakers and headphones (N)": the sound-only devices, after the screens.
 * Collapsed until a person opens it, or until one of its devices is chosen,
 * aimed, asking, or the usual one for this item. For a film the rows stay
 * disabled: there is no path for only a film's sound.
 */
function SpeakersSection({ outputs, disabled, kind, autoOpen, holdsSelection, renderRow }) {
  const [userOpen, setUserOpen] = React.useState(null);
  // Never closed over a selection the person has made.
  const open = holdsSelection || (userOpen ?? (autoOpen && !disabled));
  const listId = React.useId();
  if (outputs.length === 0) return null;
  const toggle = () => {
    if (open && holdsSelection) return;
    const next = !open;
    setUserOpen(next);
    mediaLog.pickerSpeakersToggled({ open: next, count: outputs.length, kind: kind ?? 'unknown', disabled });
  };
  const Chevron = open ? IconChevronDown : IconChevronRight;
  return (
    <div className="cast-picker__speakers" data-testid="picker-speakers-section">
      <UnstyledButton
        className="cast-picker__speakers-toggle"
        data-testid="picker-speakers-toggle"
        aria-expanded={open}
        aria-controls={listId}
        onClick={toggle}
      >
        <Chevron size={16} stroke={1.8} aria-hidden />
        <span>Speakers and headphones ({outputs.length})</span>
      </UnstyledButton>
      <div id={listId} className="cast-picker__list" role="group" aria-label="Speakers and headphones" data-testid="picker-speakers" hidden={!open}>
        {open && outputs.map(renderRow)}
      </div>
    </div>
  );
}

function Note({ testId, children, tone = 'plain' }) {
  return (
    <div role="status" data-testid={testId} className={`cast-picker-note cast-picker-note--${tone}`}>
      {tone === 'error' && <IconAlertCircle size={16} stroke={1.8} aria-hidden className="cast-picker-note__icon" />}
      <span>{children}</span>
    </div>
  );
}

export function DispatchTargetPicker({ source, onComplete, autoFocus = true, verb = 'Cast', intent = 'dispatch', heading = null }) {
  const {
    devices, audioOutputs, audioOutputsDisabled, kind, selected, multi, mode, asksKeepOrStop, canSubmit, localPlaying, moveUnavailable, dispatchError,
    usualIds, here, pendingId, localNow, canTop,
    select, toggleMulti, setMode, submit, playHere, confirmReplace,
  } = useDispatchTargetPicker({ source, onComplete, intent });

  const isDestination = intent === 'destination';
  const { targetIds: aimIds = [] } = useCastTarget();
  const aimSet = new Set(aimIds);
  const sourceContentId = source?.itemAction?.item?.contentId ?? source?.itemAction?.item?.id
    ?? source?.item?.contentId ?? source?.item?.id ?? source?.play ?? null;
  const hasMoveSnapshot = !!(source?.getSnapshot || source?.snapshot);
  // Sound-only devices are chosen like screens, except for a film (disabled).
  const pickable = audioOutputsDisabled ? devices : [...devices, ...audioOutputs];
  const selectedDevices = pickable.filter((d) => selected.has(d.id));
  const targetLabel = selectedDevices.length === 1
    ? deviceName(selectedDevices[0])
    : selectedDevices.length > 1
      ? aimName(selectedDevices.map((d) => d.id), pickable)
      : null;
  const usual = new Set(usualIds);
  const showsChecks = multi || isDestination;
  const showsStopSwitch = (hasMoveSnapshot || asksKeepOrStop) && pickable.length > 0 && !isDestination && !source?.brief;
  const moveNeedsOne = hasMoveSnapshot && multi && mode === 'transfer' && selectedDevices.length > 1;
  const ctaLabel = isDestination ? `Set destination: ${targetLabel}` : `${verbOn(verb)} ${targetLabel}`;
  const hasFooter = pickable.length > 1 || multi;
  const usualOrChosen = new Set([...selected, ...aimIds, ...usualIds, ...(pendingId ? [pendingId] : [])]);
  const speakersAutoOpen = audioOutputs.some((d) => usualOrChosen.has(d.id) || usualOrChosen.has(d.fleetId));

  return (
    <div data-testid="dispatch-target-picker" className="cast-picker" data-intent={intent}>
      {heading && <div className="cast-picker__heading">{heading}</div>}
      {pickable.length === 0 && (
        <div data-testid="picker-no-devices" className="cast-picker__empty">
          {isDestination ? 'No other screens are available.' : 'No screens are available.'}
        </div>
      )}
      <div className="cast-picker__list" role="group" aria-label="Screens">
        {/* The first few screens, the rest (asleep, browser tabs) under More.
            What is chosen, aimed or asking is always shown. */}
        <TopMoreList
          items={devices}
          n={SCREEN_TOP_N}
          canTop={canTop}
          keepIds={[...selected, ...aimIds, ...(pendingId ? [pendingId] : [])]}
          testId="picker"
          moreClassName="cast-picker__more"
          onExpand={(counts) => mediaLog.listMoreExpanded({ surface: 'play-on', ...counts })}
          renderItem={(d, index) => (
          <DeviceRow
            key={d.id}
            device={d}
            pressed={selected.has(d.id)}
            showCheck={showsChecks}
            usual={usual.has(d.id)}
            pending={pendingId === d.id}
            verb={verb}
            onSelect={select}
            onConfirm={confirmReplace}
            autoFocus={autoFocus && index === 0}
            sourceContentId={sourceContentId}
            aimed={aimSet.has(d.id)}
            chooseOnly={isDestination}
          />
          )}
        />
      </div>
      <SpeakersSection
        outputs={audioOutputs}
        disabled={audioOutputsDisabled}
        kind={kind}
        autoOpen={speakersAutoOpen}
        holdsSelection={audioOutputs.some((d) => selected.has(d.id))}
        renderRow={(d) => (
          <DeviceRow
            key={d.id}
            device={d}
            pressed={selected.has(d.id)}
            showCheck={showsChecks}
            usual={usual.has(d.id)}
            pending={pendingId === d.id}
            verb={verb}
            onSelect={select}
            onConfirm={confirmReplace}
            autoFocus={false}
            sourceContentId={sourceContentId}
            aimed={aimSet.has(d.id)}
            chooseOnly={isDestination}
            soundOnly={audioOutputsDisabled}
          />
        )}
      />
      {(here || showsStopSwitch) && (
        <div className="cast-picker__here">
          {here && !multi && (
            <HereRow
              device={here.device}
              intent={intent}
              selected={isDestination && selected.size === 0}
              pending={pendingId === HERE_ID}
              verb={verb}
              localNow={localNow}
              onPress={() => playHere()}
              onConfirm={() => confirmReplace(HERE_ID)}
            />
          )}
          {showsStopSwitch && (
            <Switch
              className="cast-picker__stop"
              data-testid="picker-stop-here"
              size="sm"
              color="amber"
              labelPosition="left"
              label="Stop it here"
              checked={mode === 'transfer'}
              onChange={(event) => setMode(event.currentTarget.checked ? 'transfer' : 'fork')}
            />
          )}
        </div>
      )}
      {multi && selectedDevices.length > 1 && <DriftWarning targetIds={selectedDevices.map((d) => d.id)} devices={devices} />}
      {moveNeedsOne && (
        <Note testId="picker-move-unavailable">Moving goes to one screen. Turn off Stop it here to play on several.</Note>
      )}
      {dispatchError && <Note testId="picker-dispatch-failed" tone="error">{dispatchError}</Note>}
      {hasFooter && (
        <div className="cast-picker__footer">
          {pickable.length > 1 && (
            <UnstyledButton
              data-testid="picker-multi-toggle"
              className="cast-picker__multi"
              aria-pressed={multi}
              onClick={toggleMulti}
            >
              {multi ? 'Choose one screen' : 'Choose several screens'}
            </UnstyledButton>
          )}
          {multi && (
            <Button
              data-testid="picker-submit"
              className="cast-picker__cta"
              color="amber"
              disabled={!canSubmit || moveUnavailable}
              onClick={() => submit()}
            >
              {canSubmit ? ctaLabel : 'Choose screens'}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

export default DispatchTargetPicker;
