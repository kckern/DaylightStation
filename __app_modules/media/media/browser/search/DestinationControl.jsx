// Where a plain ▶ plays from this browser, said once, in the header: "Plays on
// Office Screen" with the screen's icon, beside the search box and outside its
// border (owner ruling 2026-12-01). A press always opens the destination list
// (DestinationList.jsx) and never changes anything by itself; a choice is made
// from rows the person can see. Tab is never captured by it or by the search
// box. On the phone a compact form (icon and name) sits at the right end of the
// search launcher and beside the full-screen search's box, with the same list.
//
// What it names is always where a film's ▶ goes now: an aimed screen; This
// device (chosen, or where a new browser starts); with nothing chosen, the
// learned film screen, or "Choose where to play" when ▶ would ask. Names come
// from the fleet as it is now: an aim at a screen that left a settled fleet is
// let go (logged `search.destination-stale`), never shown by id. Until the
// fleet answers the aim is named as it stands, since row ▶ still sends there.
import React, { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { UnstyledButton } from '@mantine/core';
import { useMergedRef } from '@mantine/hooks';
import { IconChevronDown, IconDeviceDesktop, IconDeviceLaptop, IconHelpCircle } from '@tabler/icons-react';
import { CastTargetContext } from "../cast/CastTargetProvider.jsx";
import { FleetContext } from "../fleet/FleetProvider.jsx";
import { ClientIdentityContext } from "../identity/ClientIdentityProvider.jsx";
import { deviceName, deviceGlyph } from "../fleet/deviceDisplay.js";
import { aimKey } from "../habits/aimKey.js";
import { usePlayDestination } from "../habits/usePlayDestination.js";
import { useDestinationInteraction } from "../cast/destinationInteraction.js";
import mediaLog from "../logging/mediaLog.js";
import { DestinationMenu, GLYPHS, HERE_ROW_ID } from "./DestinationList.jsx";
import "./Search.scss";

const NO_IDS = Object.freeze([]);
export const HERE_LABEL = 'This device';
export const ASK_LABEL = 'Choose where to play';
const ASK_SHORT_LABEL = 'Choose';
const UNKNOWN_SCREEN = 'Screen';
const FILM = Object.freeze({ type: 'movie' });

/**
 * Has the fleet answered successfully (so a screen missing from it is really
 * gone)? Loading, errored or empty is not an answer.
 */
export function fleetHasSettled(fleet) {
  return !!fleet && !fleet.loading && !fleet.error && (fleet.devices?.length ?? 0) > 0;
}

/**
 * What the control names. Pure.
 * @returns {{ source: 'aim'|'here'|'learned'|'ask', targetIds: string[], devices: object[],
 *   label: string, checkedId: string|null, stale: boolean }}
 */
export function describeDestination({ targetIds = NO_IDS, here = false, devices = NO_IDS, usual = null, settled = false }) {
  const unaimed = () => {
    if (usual?.source === 'learned') {
      return { source: 'learned', targetIds: NO_IDS, devices: usual.devices, label: usual.devices.map((d) => deviceName(d)).join(' + '), checkedId: aimKey(usual.targetIds), stale: false };
    }
    if (usual?.source === 'ask') return { source: 'ask', targetIds: NO_IDS, devices: NO_IDS, label: ASK_LABEL, checkedId: null, stale: false };
    return { source: 'here', targetIds: NO_IDS, devices: NO_IDS, label: HERE_LABEL, checkedId: HERE_ROW_ID, stale: false };
  };
  if (targetIds.length === 0) {
    return here ? { source: 'here', targetIds: NO_IDS, devices: NO_IDS, label: HERE_LABEL, checkedId: HERE_ROW_ID, stale: false } : unaimed();
  }
  const found = targetIds.map((id) => devices.find((d) => d.id === id));
  if (found.every(Boolean)) {
    return { source: 'aim', targetIds, devices: found, label: found.map((d) => deviceName(d)).join(' + '), checkedId: aimKey(targetIds), stale: false };
  }
  if (!settled) {
    const label = targetIds.length === 1 ? UNKNOWN_SCREEN : `${targetIds.length} screens`;
    return { source: 'aim', targetIds, devices: found.filter(Boolean), label, checkedId: aimKey(targetIds), stale: false };
  }
  return { ...unaimed(), stale: true };
}

/** The header destination: what it names, and a pick that changes it. */
export function useDestination() {
  const aim = useContext(CastTargetContext);
  const fleet = useContext(FleetContext);
  const { destinationFor } = usePlayDestination({ aimIds: NO_IDS, here: false });
  const devices = fleet?.devices ?? NO_IDS;
  const usual = destinationFor(FILM);
  const usualKey = usual.source === 'learned' ? usual.targetIds.join(',') : usual.source;
  const targetIds = aim?.targetIds ?? NO_IDS;
  const here = aim?.here === true;
  const settled = fleetHasSettled(fleet);
  const current = useMemo(
    () => describeDestination({ targetIds, here, devices, usual, settled }),
    // usual: re-described when what is learned changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [targetIds, here, devices, usualKey, settled],
  );
  const setTargets = aim?.setTargets;
  // The list logs the pick (`dest.list-picked`); this only writes it.
  const pick = useCallback((ids) => {
    if (!setTargets) return false;
    const next = Array.isArray(ids) ? ids : NO_IDS;
    setTargets(next, { here: next.length === 0 });
    return true;
  }, [setTargets]);
  return { current, pick, available: !!aim };
}

function DestinationIcon({ current, size = 18 }) {
  if (current.source === 'ask') return <IconHelpCircle size={size} stroke={1.6} aria-hidden />;
  if (current.source === 'here') return <IconDeviceLaptop size={size} stroke={1.6} aria-hidden />;
  const Icon = GLYPHS[deviceGlyph(current.devices[0])] ?? IconDeviceDesktop;
  return <Icon size={size} stroke={1.6} aria-hidden />;
}

/**
 * @param {{ compact?: boolean, controlRef?: React.Ref, open?: boolean,
 *   onOpenChange?: (open: boolean) => void, returnFocusRef?: React.RefObject }} props
 *   `compact`: the phone's narrow row. `open` / `onOpenChange`: the list's state when
 *   the surface also opens it (Alt+↓ in the search box); uncontrolled otherwise.
 *   `returnFocusRef`: where focus goes when the list closes (else the control).
 */
export function DestinationControl({
  compact = false, controlRef = null, open: openProp, onOpenChange, returnFocusRef = null,
} = {}) {
  const aim = useContext(CastTargetContext);
  const fleet = useContext(FleetContext);
  const identity = useContext(ClientIdentityContext);
  const interaction = useDestinationInteraction();
  const { current, pick } = useDestination();
  const [ownOpen, setOwnOpen] = useState(false);
  const open = openProp ?? ownOpen;
  const setOpenRaw = onOpenChange ?? setOwnOpen;
  const setInteractionActive = interaction?.setActive;
  const ownRef = useRef(null);
  const ref = useMergedRef(ownRef, controlRef);
  const setOpen = useCallback((next) => {
    setOpenRaw(next);
    setInteractionActive?.(next);
  }, [setOpenRaw, setInteractionActive]);

  // Let go of an aim at a screen that is gone — only once the fleet has
  // actually answered (a restored aim must survive the first, empty render).
  const settled = fleetHasSettled(fleet);
  const targetIds = aim?.targetIds ?? NO_IDS;
  const setTargets = aim?.setTargets;
  useEffect(() => {
    if (!current.stale || !settled || !setTargets) return;
    const present = targetIds.filter((id) => fleet.devices.some((d) => d.id === id));
    mediaLog.searchDestinationStale({ targetIds: targetIds.filter((id) => !present.includes(id)) });
    setTargets(present, { here: present.length === 0 });
  }, [current.stale, settled, setTargets, targetIds, fleet]);

  if (!aim) return null;
  const asks = current.source === 'ask';
  const shown = asks && compact ? ASK_SHORT_LABEL : current.label;
  const spoken = asks ? `${ASK_LABEL}. Choose where things play` : `Plays on ${current.label}. Change where things play`;
  const control = (
    <UnstyledButton
      ref={ref}
      data-testid="search-destination-chip"
      className="media-destination-control"
      data-compact={compact || undefined}
      data-here={current.source === 'here' || undefined}
      data-asks={asks || undefined}
      aria-label={spoken}
      aria-haspopup="menu"
      aria-expanded={open}
      title={asks ? ASK_LABEL : `Plays on ${current.label}`}
      // A press here keeps an open search open, with its words and focus.
      onPointerDown={() => setInteractionActive?.(true)}
      onMouseDown={(e) => e.preventDefault()}
      onKeyDown={(e) => {
        if (e.key !== 'ArrowDown' || open) return;
        e.preventDefault();
        e.stopPropagation();
        setOpen(true);
      }}
      onClick={() => {
        // Reaching for the destination answers the naming prompt anchored here.
        if (identity?.firstUse) identity.completeFirstUse?.('skipped');
      }}
    >
      <DestinationIcon current={current} />
      <span className="media-destination-control-text">
        {!compact && !asks && <span className="media-destination-control-lead">Plays on </span>}
        <span className="media-destination-control-name">{shown}</span>
      </span>
      <IconChevronDown className="media-destination-control-caret" size={16} stroke={2} aria-hidden />
    </UnstyledButton>
  );
  return (
    <span className="media-destination-group" data-testid="search-destination-group" data-compact={compact || undefined}>
      <DestinationMenu
        opened={open}
        onOpenChange={setOpen}
        target={control}
        checkedId={current.checkedId}
        onPick={(ids) => pick(ids)}
        heading="Plays on"
        via="header"
        compact={compact}
        returnFocusRef={returnFocusRef ?? ownRef}
      />
      <span className="media-sr-only" role="status" aria-live="polite" data-testid="search-destination-announcement">
        {asks ? ASK_LABEL : `Plays on ${current.label}`}
      </span>
    </span>
  );
}

export default DestinationControl;
