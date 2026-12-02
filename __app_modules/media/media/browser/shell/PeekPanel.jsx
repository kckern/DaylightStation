import { QualityMenuItem } from "../quality/PlaybackQualityButtons.jsx";
// frontend/src/modules/Media/shell/PeekPanel.jsx
// Remote control for one device. The shared TransportBar remains target-bound;
// this panel supplies only the remote overlay policy (predicted state and
// pending fields) rather than a second set of transport controls.
import React, { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Button, Title, Text, Group, Stack, Badge, Menu } from '@mantine/core';
import { ActionMenu } from '@/lib/ui/ActionMenu.jsx';
import { IconPlaylistAdd, IconSwitchHorizontal } from '@tabler/icons-react';
import { UiIcon } from '@/lib/ui/UiIcon.jsx';
import { useSessionController } from "../controller/useSessionController.js";
import { usePeek } from "../peek/usePeek.js";
import { useDevice } from "../fleet/useDevice.js";
import { FleetContext } from "../fleet/FleetProvider.jsx";
import mediaLog from "../logging/mediaLog.js";
import { deviceName, deviceLocation } from "../fleet/deviceDisplay.js";
import { DeviceIcon } from "../fleet/DeviceIcon.jsx";
import { useStatusOverlay } from "../../../../../frontend/src/hooks/useStatusOverlay.js";
import { useIntent } from "../peek/useIntent.js";
import { useNav } from "./NavProvider.jsx";
import { QueuePanel } from "./QueuePanel.jsx";
import { SeekBar } from "./SeekBar.jsx";
import { TransportBar } from "./TransportBar.jsx";
import { remoteStatusLine, playbackStateLabel } from "./stateCopy.js";
import { heroSubtitle } from "./nowPlayingModel.js";
import { useRemoteStopFeedback } from "./useRemoteStopFeedback.js";
import { SessionControlFrame } from "../controller/SessionControlFrame.jsx";
import { SessionControlsPanel, SessionControlMenuItems } from "./SessionControlsPanel.jsx";
import { useSearchLauncher } from "./SearchLauncherContext.js";
import { LineUpOffer } from "./LineUpOffer.jsx";
import { MoveToMenu } from "./MoveToMenu.jsx";
import { StartedByLine } from "../house/RowExtras.jsx";
import { GlobalAimLabel } from "../cast/AimLabel.jsx";
import { useCastTarget } from "../cast/useCastTarget.js";
import { TopMoreMenu } from '@/lib/ui/TopMore.jsx';
import { rankScreens, screenCanTop, SCREEN_TOP_N } from "../fleet/screenRanking.js";
import { liveRank } from "../fleet/browserLiveness.js";
import { usePlayDestination } from "../habits/usePlayDestination.js";
import { RehearsalPanel } from "../content-filter/rehearsal/RehearsalPanel.jsx";

export function PeekPanel({ deviceId }) {
  const { enterPeek, exitPeek } = usePeek();
  useEffect(() => {
    enterPeek(deviceId);
    return () => exitPeek(deviceId);
  }, [deviceId, enterPeek, exitPeek]);

  const ctl = useSessionController({ deviceId });
  const realSnap = ctl.snapshot;
  const { device, entry } = useDevice(deviceId);
  const { push, pop, backDestination } = useNav();
  const visit = useRef(null);
  useLayoutEffect(() => {
    visit.current = {};
    return () => { visit.current = null; };
  }, [deviceId]);
  const captureLocalMoveNavigation = () => {
    // A stopped screen can remove MoveToMenu before its claim settles. The
    // selected Peek visit still owns navigation until the user leaves it.
    const startedIn = visit.current;
    return () => {
      if (startedIn && visit.current === startedIn) push('nowPlaying', {});
    };
  };
  const devices = useContext(FleetContext)?.devices ?? [];
  // Steer another screen in one step (STEER.1b/AC3): the controls move to it; my aim is untouched.
  // Every screen with something on, then the few this browser uses most; the
  // rest under More.
  const { screenWeightsFor } = usePlayDestination();
  const switchWeights = screenWeightsFor(null);
  const steerable = devices.filter((d) => typeof d?.id === 'string' && d.id !== deviceId);
  const onNowIds = steerable.filter((d) => liveRank(d) <= 1).map((d) => d.id);
  const otherScreens = rankScreens(steerable, { preferredIds: onNowIds, weights: switchWeights });
  const usedFirst = screenCanTop({ weights: switchWeights });
  // The three slots are for screens beyond the ones with something on.
  const switchCanTop = (d) => !onNowIds.includes(d.id) && usedFirst(d);
  const switchTo = (toId) => {
    mediaLog.peekSwitched({ from: deviceId, to: toId });
    push('peek', { deviceId: toId });
  };
  const { targetIds: aimIds = [] } = useCastTarget() ?? {};
  const aimIsThisScreen = aimIds.length === 1 && aimIds[0] === deviceId;
  const queueRef = useRef(null);
  const searchLauncher = useSearchLauncher();
  const { queueKeptCount, noteStop } = useRemoteStopFeedback(deviceId, realSnap, entry);

  // useStatusOverlay is map-based (it can serve multi-device admins); wrap
  // the single device in a one-entry Map.
  const realMap = useMemo(
    () => new Map([[deviceId, realSnap ?? {}]]),
    [deviceId, realSnap],
  );
  const { statusView, pending } = useStatusOverlay(realMap);
  // Play/pause is the screen's intent (peek/intent.js), shared with the
  // handle, the fleet and the Home rows: the asked state shows until the
  // screen reports it, a newer press supersedes, nothing is disabled.
  const playIntent = useIntent(deviceId, 'playState');
  const overlaid = statusView.get(deviceId);
  const snap = useMemo(
    () => (playIntent?.showIntent && overlaid ? { ...overlaid, state: playIntent.value } : overlaid),
    [overlaid, playIntent],
  );

  const itemTitle = snap?.currentItem?.title ?? snap?.currentItem?.contentId ?? null;
  const heroIndex = snap?.queue?.currentIndex ?? -1;
  const heroEntry = heroIndex >= 0 ? snap?.queue?.items?.[heroIndex] ?? null : null;
  const heroSub = heroSubtitle(snap?.currentItem ?? null, heroEntry);
  const heroArt = snap?.currentItem?.thumbnail ?? heroEntry?.thumbnail ?? null;
  const [artFailed, setArtFailed] = useState(null);
  const statusLine = remoteStatusLine(snap?.state, itemTitle);
  const location = deviceLocation(device);
  const pendingFields = snap?._pending;
  const statePending = playIntent?.showIntent === true;
  const currentItemPending = pendingFields?.has('currentItem');
  const availability = useMemo(() => {
    if (entry?.offline) return { available: false, reason: 'This device is offline' };
    if (entry?.isStale) return { available: false, reason: 'This device state is out of date' };
    if (!realSnap) return { available: false, reason: 'Playback state is unavailable for this device' };
    return { available: true };
  }, [entry?.isStale, entry?.offline, realSnap]);

  // Return the actual ack promise to TransportBar. It displays a plain failure
  // when an optimistic remote command cannot be confirmed; swallowing it here
  // would make a rejected command look like success.
  const handleCommand = useCallback((action, invoke) => {
    if (action === 'stop') {
      // Stop is an intent in the controller ("Stopping Office…" until the
      // screen reports it, STEER.3a/AC3); the queue-kept note follows it.
      const result = invoke();
      noteStop(result);
      return result;
    }
    // Play/pause, a seek, a ±10 s and a speed change are intents in the
    // controller (peek/intent.js): the bar shows the target until the screen
    // reports it, and a newer press replaces the older one rather than waiting.
    if (action === 'skipNext' || action === 'skipPrev') pending(deviceId, ['currentItem']);
    return invoke();
  }, [deviceId, noteStop, pending]);

  const pendingActions = useMemo(() => ({
    skipNext: currentItemPending,
    skipPrev: currentItemPending,
  }), [currentItemPending]);

  return (
    <Stack data-testid="peek-panel" className="peek-panel" gap="sm">
      <Group justify="space-between">
        <Button data-testid="peek-back" variant="subtle" color="gray" onClick={() => pop()}>
          <UiIcon name="back" /> {backDestination ?? 'Home'}
        </Button>
        {otherScreens.length > 0 && (
          <ActionMenu
            position="bottom-start" withinPortal shadow="md"
            dropdownProps={{ 'data-testid': 'peek-switch-menu' }}
            trigger={
              <Button data-testid="peek-switch" className="session-controls-btn" variant="subtle" color="gray" leftSection={<IconSwitchHorizontal size={16} aria-hidden />}>
                Switch screen
              </Button>
            }
          >
            <Menu.Label>Steer another screen</Menu.Label>
            <TopMoreMenu
              items={otherScreens}
              n={SCREEN_TOP_N}
              keepIds={onNowIds}
              canTop={switchCanTop}
              testId="peek-switch"
              onExpand={(counts) => mediaLog.listMoreExpanded({ surface: 'peek-switch', ...counts })}
              renderItem={(d) => (
                <Menu.Item key={d.id} data-testid={`peek-switch-${d.id}`} className="session-controls-menu-item" onClick={() => switchTo(d.id)}>
                  {deviceName(d, d.id)}{deviceLocation(d) ? ` · ${deviceLocation(d)}` : ''}
                </Menu.Item>
              )}
            />
          </ActionMenu>
        )}
        {entry?.isStale && <Badge color="yellow" variant="light">Out of date</Badge>}
        {entry?.offline && <Badge color="gray" variant="light">Offline</Badge>}
      </Group>

      <Title order={1} className="peek-title">
        <DeviceIcon device={device} size={24} style={{ verticalAlign: 'text-bottom', marginRight: 8 }} />{deviceName(device, deviceId)}
      </Title>
      {location && <Text size="sm" c="dimmed" className="peek-location">{location}</Text>}

      {/* One hero for the far session (Now Playing ruling 2026-11-27): its
          picture, the title once, a subtitle, and the state in one word. */}
      <div className={`np-head np-head--remote${heroArt ? '' : ' np-head--bare'}`}>
        {heroArt && artFailed !== heroArt && (
          <img className="np-art np-art--remote" data-testid="peek-art" src={heroArt} alt="" onError={() => setArtFailed(heroArt)} />
        )}
        <div className="np-titles">
          {snap?.currentItem && <h2 className="now-playing-title peek-item-title" data-testid="peek-item-title">{itemTitle}</h2>}
          {heroSub && <div className="np-subtitle">{heroSub}</div>}
          <Text
            size="sm"
            className="peek-status np-where"
            data-pending={statePending || currentItemPending ? 'true' : undefined}
          >
            {/* The screen is named once, in the header; the state is a word. */}
            {snap?.currentItem ? (playbackStateLabel(snap?.state) || 'Waiting') : statusLine}
          </Text>
          {snap?.currentItem && (
            <StartedByLine deviceId={deviceId} contentId={snap.currentItem.contentId ?? null} />
          )}
        </div>
      </div>

      {/* The aim (where the next ▶ goes) only when it is somewhere else
          (peek UX 2026-11-27): aimed at this very screen it repeated the
          header's name and room, and its "Busy — started from" repeated the
          Started by line above. */}
      {/* On another screen's page "Playing on <aim>" read as where THIS
          screen's item plays (2026-12-01): name it as the next Play. */}
      {!aimIsThisScreen && <GlobalAimLabel prefix="Your next Play goes to" />}

      <SessionControlFrame targetKind="remote">
      {snap?.currentItem && <SeekBar
        target={{ deviceId }}
        availability={availability}
        onCommand={handleCommand}
        pendingAction={pendingActions.seekAbs}
      />}

      <TransportBar
        target={{ deviceId }}
        seekReason={false}
        snapshot={snap}
        targetLabel={deviceName(device, deviceId)}
        onCommand={handleCommand}
        pendingActions={pendingActions}
        availability={availability}
        playOn={snap?.currentItem ? (
          <MoveToMenu key={deviceId} sourceId={deviceId} available={availability.available !== false} title={itemTitle}
            captureLocalMoveNavigation={captureLocalMoveNavigation} />
        ) : null}
        settingsItems={availability.available
          ? <QualityMenuItem target={{ deviceId }} targetLabel={deviceName(device, deviceId)} />
          : null}
        moreItems={<SessionControlMenuItems target={{ deviceId }} targetName={deviceName(device, deviceId)} />}
      />

      <SessionControlsPanel target={{ deviceId }} targetName={deviceName(device, deviceId)} />
      {/* The filter rehearsal: only while this screen filters the film it plays. */}
      <RehearsalPanel deviceId={deviceId} snapshot={snap} onCommand={handleCommand} />
      {availability.available && <LineUpOffer target={{ deviceId }} targetName={deviceName(device, deviceId)} />}

      {queueKeptCount != null && (
        <Group data-testid="peek-queue-kept" role="status" gap="xs">
          <Text>Queue kept: {queueKeptCount} item{queueKeptCount === 1 ? '' : 's'}</Text>
          <Button
            data-testid="peek-open-queue"
            size="compact-sm"
            variant="subtle"
            onClick={() => {
              queueRef.current?.scrollIntoView?.({ block: 'start' });
              queueRef.current?.focus?.();
            }}
          >
            Open queue
          </Button>
        </Group>
      )}

      <Group gap="xs">
        {searchLauncher && (
          <Button
            data-testid="peek-add-to-queue"
            className="session-controls-btn"
            variant="default"
            size="sm"
            radius="xl"
            leftSection={<IconPlaylistAdd size={16} />}
            disabled={availability.available === false}
            onClick={() => searchLauncher.openAddToQueue({ deviceId, name: deviceName(device, deviceId) })}
          >
            Add to this queue
          </Button>
        )}
      </Group>

      <div ref={queueRef} tabIndex={-1}>
        <QueuePanel target={{ deviceId }} availability={availability} />
      </div>
      </SessionControlFrame>
    </Stack>
  );
}

export default PeekPanel;
