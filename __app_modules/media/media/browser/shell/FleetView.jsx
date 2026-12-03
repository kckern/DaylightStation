// frontend/src/modules/Media/shell/FleetView.jsx
// Every configured playback surface, live: state dot (the one stateColor
// source — status can't lie), current item, progress, stale/offline badges.
// Peek opens the remote control; Take Over appears only when a session is
// actually active (portability phase wires the action).
// House additions (P1/P2): every row shows its start progress or last
// failure to everyone (RQ-HOUSE-04), how its playback started (RQ-HOUSE-07),
// Add only with a way to switch it off (RQ-PLAY-10), the notes of a screen
// that can't show them with Put it back (RQ-STEER-21), the "(was …)" of a
// recent rename (RQ-HOUSE-06) and Stop "and turn the screen off" where the
// screen supports it (RQ-STEER-11). The view offers Pause all / Stop all /
// Resume all (RQ-STEER-13) and leads to screen admin and routine history.
// A card's Pause / Resume and Stop are the screen's intents (peek/intent.js),
// the same ones its handle and Peek show: the asked state at once, then the
// screen's answer, with plain words when it did not happen.
import React, { useCallback, useMemo, useRef, useState } from 'react';
import { Title, Text, Badge, Button, Progress, Group, Alert, Stack } from '@mantine/core';
import { IconDeviceRemote, IconAlertCircle, IconPlayerPlay, IconPlayerPauseFilled, IconDevices, IconHistory, IconArrowBarToDown } from '@tabler/icons-react';
import { useFleetContext } from "../fleet/useFleetContext.js";
import { useDevice } from "../fleet/useDevice.js";
import { FleetPlayPicker } from "../fleet/FleetPlayPicker.jsx";
import { deviceName, deviceLocation } from "../fleet/deviceDisplay.js";
import { DeviceIcon } from "../fleet/DeviceIcon.jsx";
import AudienceRow from "../fleet/AudienceRow.jsx";
import { useNav } from "./NavProvider.jsx";
import { usePeek } from "../peek/usePeek.js";
import { useIntent } from "../peek/useIntent.js";
import { intentCue, intentWords } from "../peek/intent.js";
import { useDevicePosition } from "../peek/useDevicePosition.js";
import { stateColor } from "../theme/mediaTheme.js";
import { deviceStateLabel } from "./stateCopy.js";
import Skeleton from '@/lib/ui/Skeleton.jsx';
import { Button as UiButton } from '@/lib/ui/Button.jsx';
import { LoadingState, StateMessage } from '@/lib/ui/states.jsx';
import { deviceKind } from "../cast/castCopy.js";
import { canShowNotes, wasNameLabel } from "../house/houseCopy.js";
import { useStartStatuses, useStartedByAll } from "../house/useHouseSignals.js";
import { useMoveHere } from "../household/useMoveHere.js";
import { useSlideshowStopGuard } from "./PlayerFeatureControls.jsx";
import { formatTime } from "./formatTime.js";
import { StartStatusLine, StartedByLine, AddOnlyNotice, RowNotes, ScreenStopControl } from "../house/RowExtras.jsx";
import { HouseQuietBar } from "../house/HouseQuietControls.jsx";
import { TopMoreList } from '@/lib/ui/TopMore.jsx';
import mediaLog from "../logging/mediaLog.js";
import "../house/House.scss";

// The Devices page leads with what is on; screens that are off or have not
// been heard from wait under one control (the fleet keeps them last already).
const OFF_STATES = new Set(['off', 'unknown']);
const isOnNow = (device) => !OFF_STATES.has(device?.displayState ?? device?.state);

const MOVE_HERE_UNAVAILABLE = "This screen's playback can't be moved here.";
const ACTIVE_STATES = new Set(['playing', 'paused', 'buffering', 'stalled']);

function FleetCard({ deviceId, startStatus, startedBy }) {
  const { device, entry } = useDevice(deviceId);
  const localId = useFleetContext()?.identity?.deviceId ?? null;
  const { push } = useNav();
  const { getController } = usePeek();
  const moveHere = useMoveHere();
  // Inline "play something on this device" panel (FleetPlayPicker).
  const [playOpen, setPlayOpen] = useState(false);
  const playOpenerRef = useRef(null);
  const closePlay = useCallback(() => setPlayOpen(false), []);
  const offline = !!entry?.offline;
  const snap = entry?.snapshot;
  // The merged fleet row's state (browser liveness, or the two-minute
  // uncertainty mergeCanonicalFleetState applies to physical screens) is
  // what the list sorts by — the card must read the same, not the raw
  // snapshot. The offline label still wins below.
  const reportedState = device?.state ?? snap?.state ?? 'unknown';
  // The asked play state while its intent is open (every surface shows it).
  const playIntent = useIntent(deviceId, 'playState');
  const stopIntent = useIntent(deviceId, 'stop');
  const stopping = stopIntent?.showIntent === true;
  const devState = playIntent?.showIntent && ACTIVE_STATES.has(reportedState) ? playIntent.value : reportedState;
  // A line surface: it shows the pending cue and the words alike, a stop first.
  const lineWords = intentWords(stopIntent) ?? intentCue(stopIntent)
    ?? intentWords(playIntent) ?? intentCue(playIntent);
  const item = snap?.currentItem;
  const duration = item?.duration ?? 0;
  // The screen's clock (the one its Remote draws), re-read once a second
  // while it plays (peek/useDevicePosition.js).
  // This device's own card (as fleet/usePlayingOn.js decides) never asks
  // for a remote controller; an idle or offline card asks for nothing.
  const isThisDevice = device?.isLocal === true || (localId != null && deviceId === localId);
  const position = useDevicePosition(item && !offline ? deviceId : null, {
    entry, playing: !offline && !entry?.isStale && snap?.state === 'playing', remote: !isThisDevice,
  }) ?? snap?.position ?? 0;
  const isActive = !offline && !stopping && ACTIVE_STATES.has(devState);
  const isPaused = devState === 'paused';
  const location = deviceLocation(device);
  const name = deviceName(device, deviceId);
  const was = wasNameLabel(device);
  const controls = !offline ? snap?.controls ?? null : null;
  // Move here needs the playback-owner identity the move transaction checks
  // before it stops the other screen (household/useMoveHere.js).
  const canMoveHere = !!snap?.meta?.playbackOwner;
  // Stopping a slideshow with music behind asks "Keep the music?" here too,
  // and the answer rides the stop command (never inferred from who sent it).
  const [guardStop, stopGuardDialog] = useSlideshowStopGuard({ deviceId }, snap ?? null, { available: isActive });
  // A failure is the intent's to say (Contradicted / Lost words below); the
  // rejection is logged here, never swallowed silently.
  const sendTransport = (action, opts) => {
    let result;
    try { result = getController(deviceId)?.transport?.[action]?.(opts); } catch (error) { result = Promise.reject(error); }
    result?.catch?.((error) => mediaLog.fleetCommandFailed({ deviceId, action, error: error?.message ?? String(error) }));
  };

  return (
    <li data-testid={`fleet-card-${deviceId}`} className="fleet-card">
      <div className="fleet-card-head">
        <span
          className="fleet-card-dot"
          style={{ backgroundColor: stateColor(devState, { offline }), borderColor: offline ? 'currentColor' : 'transparent' }}
          aria-hidden
        />
        <span className="fleet-card-icon" aria-hidden><DeviceIcon device={device} /></span>
        <span className="fleet-card-titles">
          <span className="fleet-card-name">
            {name}
            {was && <span className="house-was-name" data-testid={`fleet-was-name-${deviceId}`}> {was}</span>}
          </span>
          {device?.isLocal && (
            <span data-testid={`fleet-this-device-${deviceId}`} className="fleet-card-this-device">This device</span>
          )}
          {location && <span className="fleet-card-location">{location}</span>}
        </span>
        <span className="fleet-card-state" data-testid={`fleet-state-${deviceId}`}>
          {deviceStateLabel(offline ? (snap?.state ?? devState) : devState, { offline })}
        </span>
        {entry?.isStale && <Badge size="xs" color="yellow" variant="light" className="fleet-card-stale">Out of date</Badge>}
      </div>
      {lineWords && (
        <Text size="xs" className="fleet-card-intent" data-testid={`fleet-intent-${deviceId}`} role="status" aria-live="polite">{lineWords}</Text>
      )}
      {entry?.isStale && (
        <Text data-testid={`fleet-uncertain-${deviceId}`} size="xs" c="yellow">
          Last heard {entry.lastSeenAt ? new Date(entry.lastSeenAt).toLocaleString() : 'at an unknown time'}; control results may not be confirmed.
        </Text>
      )}
      <StartStatusLine deviceId={deviceId} status={startStatus} kind={deviceKind(device)} />
      {item ? (
        <div className="fleet-card-item">
          {item.thumbnail && <img className="fleet-card-thumb" src={item.thumbnail} alt="" loading="lazy" />}
          <div className="fleet-card-item-meta">
            <Text size="sm" fw={600} lineClamp={1}>{item.title ?? item.contentId}</Text>
            {duration > 0 && (
              <Group gap="xs" wrap="nowrap">
                <Text size="xs" c="dimmed">{formatTime(position)}</Text>
                <Progress aria-label={`Playback progress on ${name}`} value={(100 * position) / duration} size="xs" style={{ flex: 1 }} />
                <Text size="xs" c="dimmed">{formatTime(duration)}</Text>
              </Group>
            )}
          </div>
        </div>
      ) : (devState === 'unknown' && !offline) ? (
        // An idle card is one line (the state label above says so); only a device
        // that has not reported yet explains itself.
        <Text size="xs" c="dimmed" className="fleet-card-hint">This device hasn't reported yet</Text>
      ) : null}
      <AudienceRow audience={snap?.audience} deviceId={deviceId} />
      {isActive && <StartedByLine deviceId={deviceId} info={startedBy ?? null} />}
      <AddOnlyNotice deviceId={deviceId} name={name} controls={controls} />
      {!canShowNotes(device) && <RowNotes deviceId={deviceId} name={name} controls={controls} />}
      <Group gap="xs" className="fleet-card-actions">
        {deviceKind(device) === 'phone' && (
          <Button
            data-testid={`fleet-keeps-${deviceId}`}
            size="compact-sm"
            variant="default"
            onClick={() => push('phone-keeps', { deviceId })}
          >
            On this phone
          </Button>
        )}
        <Button
          data-testid={`fleet-peek-${deviceId}`}
          size="compact-sm"
          variant="default"
          leftSection={<IconDeviceRemote size={16} />}
          onClick={() => push('peek', { deviceId })}
        >
          Remote
        </Button>
        <Button
          ref={playOpenerRef}
          data-testid={`fleet-play-${deviceId}`}
          size="compact-sm"
          variant="default"
          leftSection={<IconPlayerPlay size={16} />}
          aria-expanded={playOpen}
          onClick={() => setPlayOpen((v) => !v)}
        >
          Play…
        </Button>
        {isActive && (
          <>
            <Button
              data-testid={`fleet-${isPaused ? 'resume' : 'pause'}-${deviceId}`}
              size="compact-sm"
              variant="default"
              leftSection={isPaused
                ? <IconPlayerPlay size={14} aria-hidden />
                : <IconPlayerPauseFilled size={14} aria-hidden />}
              onClick={() => sendTransport(isPaused ? 'play' : 'pause')}
            >
              {isPaused ? 'Resume' : 'Pause'}
            </Button>
            <ScreenStopControl device={device ?? { id: deviceId }} name={name} onStop={event => guardStop((opts) => sendTransport('stop', opts), event.currentTarget)} />
            {stopGuardDialog}
            {!device?.isLocal && (
              <Button
                data-testid={`fleet-takeover-${deviceId}`}
                size="compact-sm"
                variant="default"
                leftSection={<IconArrowBarToDown size={16} aria-hidden />}
                disabled={!canMoveHere}
                title={canMoveHere ? undefined : MOVE_HERE_UNAVAILABLE}
                onClick={() => moveHere(deviceId, { contentId: item?.contentId ?? null, title: item?.title ?? null })}
              >
                Move here
              </Button>
            )}
            {!device?.isLocal && !canMoveHere && (
              <Text data-testid={`fleet-takeover-unavailable-${deviceId}`} size="xs" c="dimmed">
                {MOVE_HERE_UNAVAILABLE}
              </Text>
            )}
          </>
        )}
      </Group>
      {playOpen && <FleetPlayPicker deviceId={deviceId} onClose={closePlay} openerRef={playOpenerRef} />}
    </li>
  );
}

export function FleetView() {
  const { devices, loading, error, connected, store, refresh } = useFleetContext();
  const { push } = useNav();
  const deviceIds = useMemo(() => devices.map((d) => d.id), [devices]);
  const startStatuses = useStartStatuses(deviceIds);
  // What plays where: a change re-reads "Started by" for every row.
  const playingKey = devices.map((d) => {
    const item = store?.getEntry?.(d.id)?.snapshot?.currentItem;
    return `${d.id}:${d.state ?? ''}:${item?.contentId ?? ''}`;
  }).join('|');
  const startedBy = useStartedByAll(playingKey);

  if (loading) {
    return (
      <LoadingState data-testid="fleet-loading" role="status" label="devices">
        <Stack gap="sm">
          {[0, 1, 2].map((i) => <Skeleton key={i} height={120} radius="md" />)}
        </Stack>
      </LoadingState>
    );
  }
  if (error) {
    return (
      <StateMessage data-testid="fleet-error" state="error" role="alert" title="Couldn’t load your devices">
        <UiButton density="compact" variant="secondary" onClick={refresh}>Retry</UiButton>
        <details className="error-detail">
          <summary>Technical details</summary>
          {error.message}
        </details>
      </StateMessage>
    );
  }
  if (!devices.length) {
    return <Text data-testid="fleet-empty" c="dimmed">No devices set up yet.</Text>;
  }

  return (
    <div data-testid="fleet-view" className="fleet-view">
      <Group justify="space-between" align="center" mb="sm" wrap="wrap" gap="xs">
        <Title order={1}>Devices</Title>
        <Group gap="xs">
          <Button data-testid="fleet-open-screens" variant="subtle" className="house-action" leftSection={<IconDevices size={16} aria-hidden />} onClick={() => push('screens', {})}>
            Screens
          </Button>
          <Button data-testid="fleet-open-routines" variant="subtle" className="house-action" leftSection={<IconHistory size={16} aria-hidden />} onClick={() => push('routines', {})}>
            Routines
          </Button>
        </Group>
      </Group>
      <HouseQuietBar />
      {connected === false && (
        <Alert data-testid="fleet-connection-warning" color="yellow" variant="light" icon={<IconAlertCircle size={18} />}>
          This device has lost touch with the house. Information may be out of date; it will reconnect automatically.
        </Alert>
      )}
      <ul className="fleet-cards">
        <TopMoreList
          items={devices}
          n={Infinity}
          canTop={isOnNow}
          moreAs="li"
          testId="fleet"
          moreLabel={(count) => `Off or not heard from (${count})`}
          onExpand={(counts) => mediaLog.listMoreExpanded({ surface: 'devices', ...counts })}
          renderItem={(d) => (
            <FleetCard key={d.id} deviceId={d.id} startStatus={startStatuses.get(d.id) ?? null} startedBy={startedBy.get(d.id) ?? null} />
          )}
        />
      </ul>
    </div>
  );
}

export default FleetView;
