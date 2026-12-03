// frontend/src/modules/Media/shell/MoveToMenu.jsx
// "Move to…" on another screen's controls (PLACE.9a, RQ-PLACE-13): lists
// every other screen, including this device; the destination picks up at
// the same moment and the original stops (cast/screenMove.js). The result is
// one outcome, named with the destination. Remote controls can open Now
// Playing after moving to this device.
import React, { useContext, useState } from 'react';
import { Button, Menu } from '@mantine/core';
import { ActionMenu } from '@/lib/ui/ActionMenu.jsx';
import { IconArrowForwardUp } from '@tabler/icons-react';
import { useFleetContext } from "../fleet/useFleetContext.js";
import { deviceName, deviceLocation } from "../fleet/deviceDisplay.js";
import { LocalSessionContext } from "../session/LocalSessionContext.js";
import { ClientIdentityContext } from "../identity/ClientIdentityProvider.jsx";
import { DispatchContext } from "../cast/DispatchProvider.jsx";
import { PeekContext } from "../peek/PeekContext.js";
import { moveScreenPlayback, moveFailureReason } from "../cast/screenMove.js";
import { canPlayOn } from "../habits/playDestination.js";
import { rankScreens, SCREEN_TOP_N } from "../fleet/screenRanking.js";
import { moveMenuEntries } from "../actions/itemMenuTable.js";
import { itemKind } from "../habits/mediaHabits.js";
import { usePlayDestination } from "../habits/usePlayDestination.js";
import { TopMoreMenu } from '@/lib/ui/TopMore.jsx';
import mediaLog from "../logging/mediaLog.js";
import "./SessionControls.scss";

/**
 * Screens playback can move to: content screens other than the source that
 * can play this kind of thing (a film never lists a headset; a display listed
 * for the house view only, with no receiver, is never listed). Order
 * (fleet/screenRanking.js): `preferredIds` first (the screen this browser
 * usually uses), then habit `weights`, then what is on now, then by name.
 */
export function moveDestinations(devices = [], sourceId, { kind = null, preferredIds = [], weights = null } = {}) {
  return rankScreens(devices.filter((device) => typeof device?.id === 'string'
    && device.id !== sourceId
    && !device.id.startsWith('browser:')
    && (device.content_control || device.fleet === true)
    && canPlayOn(device, kind)), { preferredIds, weights });
}

export function MoveToMenu({ sourceId, available = true, title = null, captureLocalMoveNavigation }) {
  const { devices = [], store, identity: fleetIdentity } = useFleetContext();
  const localController = useContext(LocalSessionContext)?.controller ?? null;
  const identity = useContext(ClientIdentityContext);
  const outcomes = useContext(DispatchContext);
  // The source shows it stopping on every surface once the claim is OK (M35).
  const intentStore = useContext(PeekContext)?.intents ?? null;
  const [moving, setMoving] = useState(false);
  // What plays there decides where it can go (no film to a speaker) and which
  // screens come first (the one this browser uses for that kind of thing).
  const playing = store?.getEntry?.(sourceId)?.snapshot?.currentItem ?? null;
  const { destinationFor, screenWeightsFor } = usePlayDestination({ here: false });
  const usual = playing ? destinationFor(playing) : null;
  const choices = moveDestinations(devices, sourceId, {
    kind: itemKind(playing),
    preferredIds: usual && usual.source !== 'here' ? usual.targetIds : [],
    weights: screenWeightsFor(playing),
  });
  // Addendum item 7: the heading and "This device" come from the one menu table.
  const menu = moveMenuEntries(choices.map((device) => ({
    id: device.id,
    label: `${deviceName(device, device.id)}${deviceLocation(device) ? ` · ${deviceLocation(device)}` : ''}`,
  })));

  const move = async (destinationId) => {
    if (moving) return;
    const navigateAfterMove = destinationId === 'local' ? captureLocalMoveNavigation?.() : null;
    setMoving(true);
    const destinationName = destinationId === 'local' ? null : deviceName(devices.find((d) => d.id === destinationId), destinationId);
    // PLACE.7a/AC3: the confirmation says which screen it came from.
    const sourceName = deviceName(devices.find((d) => d.id === sourceId) ?? { id: sourceId }, sourceId);
    const originId = fleetIdentity?.deviceId ?? (identity?.clientId ? `browser:${identity.clientId}` : null);
    const attemptId = outcomes?.recordLocal?.({
      kind: 'move', phase: 'running', item: { title: title ?? 'what was playing' },
      targetId: destinationId, targetName: destinationName, command: { sourceId, sourceName },
    }) ?? null;
    const result = await moveScreenPlayback({
      sourceId, destinationId, fleetStore: store, localController, intentStore,
      origin: originId ? { kind: 'device', id: originId, ...(identity?.displayName ? { name: String(identity.displayName).slice(0, 80) } : {}) } : null,
    });
    setMoving(false);
    if (result.ok) {
      outcomes?.resolveLocal?.(attemptId, { phase: 'confirmed' });
      navigateAfterMove?.();
    } else {
      outcomes?.resolveLocal?.(attemptId, { phase: 'failed', reason: moveFailureReason(result) });
    }
  };

  return (
    <ActionMenu
      position="bottom-start" withinPortal shadow="md" disabled={!available || moving}
      dropdownProps={{ 'data-testid': 'move-to-menu' }}
      trigger={
        <Button
          data-testid="peek-move-to"
          className="session-controls-btn np-play-on"
          variant="default"
          size="sm"
          radius="xl"
          aria-label="Move to…"
          title="Move to…"
          leftSection={<IconArrowForwardUp size={16} />}
          disabled={!available || moving}
          loading={moving}
        >
          Move to…
        </Button>
      }
    >
      <Menu.Label>{menu.heading}</Menu.Label>
      {/* This device, then the first few screens; the rest under More. */}
      <TopMoreMenu
        items={menu.entries}
        n={SCREEN_TOP_N + 1}
        getId={(entry) => entry.kind}
        keepIds={['local']}
        testId="move-to"
        onExpand={(counts) => mediaLog.listMoreExpanded({ surface: 'move-to', ...counts })}
        renderItem={(entry) => (
          <Menu.Item
            key={entry.kind}
            data-testid={`move-to-${entry.kind}`}
            className="session-controls-menu-item"
            onClick={() => move(entry.kind)}
          >
            {entry.label}
          </Menu.Item>
        )}
      />
    </ActionMenu>
  );
}

export default MoveToMenu;
