// The destination list: ONE list of where a play can go, used everywhere a
// destination is chosen (owner ruling 2026-12-01, "play(dst) UX
// consolidated"):
//
//   - the header's "Plays on …" control (search/DestinationControl.jsx):
//     a pick changes where every plain ▶ plays from this browser;
//   - the ▾ of a Play control (browse/PlaySplitButton.jsx) and a right-click
//     or long press on a row's ▶ or a tile's disc (search/PlayChoice.jsx):
//     a pick plays that one item there, and the header's choice stays.
//
// Rows: the screens that can play the thing (a film never lists a speaker;
// browser tabs and this browser are not screens here), ranked by
// fleet/screenRanking.js — the screen ▶ would use, then habit weight, then
// what is on now, then by name — the top three, then More (k) in place. Each
// row says what a play there would do: "Ready", "Asleep · will wake",
// "Playing <title> · will be replaced". Another app's screen
// (fleet/appScreens.js: a piano or Fitness kiosk) is always under More unless
// it is the current choice. Then This device, always one press away, and,
// for a one-off play, "Choose several screens…" (the multi-screen picker).
//
// Opening the list only reads the fleet store: nothing is woken, powered or
// contacted. Logged as `dest.list-opened {current, screens, via}` and, on a
// pick, once, `dest.list-picked {from, to, via, rank, oneOff}`.
import React, { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Menu } from '@mantine/core';
import {
  IconCheck, IconChevronDown, IconDeviceDesktop, IconDeviceLaptop, IconDeviceMobile,
  IconDeviceTablet, IconDeviceTv, IconSpeakerphone, IconBrowser, IconDevicesPlus,
} from '@tabler/icons-react';
import { useDismissLayer } from '@/lib/ui/dismiss/useDismissLayer.js';
import { splitTopMore } from '@/lib/ui/splitTopMore.js';
import { FleetContext } from "../fleet/FleetProvider.jsx";
import { deviceName, deviceGlyph } from "../fleet/deviceDisplay.js";
import { rankScreens, SCREEN_TOP_N, isBrowserDevice } from "../fleet/screenRanking.js";
import { isAppScreen } from "../fleet/appScreens.js";
import { pickerStatus, deviceKind } from "../cast/castCopy.js";
import { aimKey } from "../habits/aimKey.js";
import { canPlayOn } from "../habits/playDestination.js";
import { itemKind } from "../habits/mediaHabits.js";
import { usePlayDestination } from "../habits/usePlayDestination.js";
import mediaLog from "../logging/mediaLog.js";

const NO_IDS = Object.freeze([]);
const FILM = Object.freeze({ type: 'movie' });
export const HERE_ROW_ID = 'local';
// Above the search results (Mantine popover layer, 300) and the item dialogs.
const LIST_Z_INDEX = 600;

export const GLYPHS = {
  tv: IconDeviceTv,
  desktop: IconDeviceDesktop,
  tablet: IconDeviceTablet,
  speaker: IconSpeakerphone,
  browser: IconBrowser,
  phone: IconDeviceMobile,
};

/**
 * The screens a list offers for `item` (a film when null), ranked. Pure.
 * Browser tabs and this browser are left out (This device is its own row);
 * another app's screen is never a preferred (top) screen.
 */
export function destinationScreens({ devices = [], item = null, localId = null, usualIds = [], weights = null } = {}) {
  const kind = item ? itemKind(item) : 'video';
  const screens = (devices ?? []).filter((d) => d?.id && d.id !== localId && !isBrowserDevice(d) && canPlayOn(d, kind));
  const preferred = (usualIds ?? []).filter((id) => !screens.some((d) => d.id === id && isAppScreen(d)));
  return rankScreens(screens, { preferredIds: preferred, weights });
}

/**
 * What a play on this screen would do, in words. Pure.
 * @returns {{ text: string, tone: 'idle'|'off'|'active', disabled: boolean }}
 */
export function destinationConsequence({ entry = null, device = null, contentId = null, oneOff = false } = {}) {
  // A phone listens only while its app is open: a play would sit unheard.
  if (deviceKind(device) === 'phone' && (!entry || entry.offline || entry.isStale)) {
    return { text: 'Open the app on the phone first', tone: 'off', disabled: oneOff };
  }
  const plain = pickerStatus(entry, device);
  if (plain.tone === 'off') return { text: 'Asleep · will wake', tone: 'off', disabled: false };
  if (plain.tone === 'active') {
    const snap = entry?.snapshot;
    const title = snap?.currentItem?.title ?? '';
    const paused = snap?.state === 'paused';
    if (contentId && snap?.currentItem?.contentId === contentId) {
      return { text: paused ? 'Paused on this · will start over' : 'Playing this · will start over', tone: 'active', disabled: false };
    }
    return { text: `${paused ? 'Paused on' : 'Playing'} ${title} · will be replaced`, tone: 'active', disabled: false };
  }
  return { text: 'Ready', tone: 'idle', disabled: false };
}

/** The checked row: an aim's key, This device ('local'), or null (▶ asks). */
export function currentRowId(destination) {
  if (!destination) return null;
  if (destination.source === 'ask') return null;
  return aimKey(destination.targetIds ?? NO_IDS);
}

const noSubscribe = () => () => {};
const noEntry = () => null;

/** This screen's live fleet entry, without ever asking the screen anything. */
function useLiveEntry(deviceId) {
  const store = useContext(FleetContext)?.store ?? null;
  const subscribe = useCallback(
    (cb) => (store?.subscribeDevice ? store.subscribeDevice(deviceId, cb) : noSubscribe()),
    [store, deviceId],
  );
  const get = useCallback(() => (store?.getEntry ? store.getEntry(deviceId) : noEntry()), [store, deviceId]);
  return useSyncExternalStore(subscribe, get, get);
}

function RowBody({ name, status, tone, testId }) {
  return (
    <span className="media-dest-list-row-text">
      <span className="media-dest-list-row-name">{name}</span>
      {status && <span className="media-dest-list-row-status" data-tone={tone} data-testid={testId}>{status}</span>}
    </span>
  );
}

function ScreenRow({ device, checked, rank, onPick, testId, contentId, oneOff, moreRow }) {
  const entry = useLiveEntry(device.id);
  const state = destinationConsequence({ entry, device, contentId, oneOff });
  const Icon = GLYPHS[deviceGlyph(device)] ?? IconDeviceDesktop;
  return (
    <Menu.Item
      data-testid={`${testId}-row-${device.id}`}
      data-app-screen={isAppScreen(device) ? device.appScreen : undefined}
      data-more-row={moreRow || undefined}
      className="media-dest-list-row"
      data-current={checked || undefined}
      aria-current={checked ? 'true' : undefined}
      disabled={state.disabled}
      leftSection={<Icon size={18} stroke={1.6} aria-hidden />}
      rightSection={checked ? <IconCheck size={16} stroke={2.2} aria-label="Current" /> : null}
      onClick={() => onPick([device.id], rank)}
    >
      <RowBody name={deviceName(device)} status={state.text} tone={state.tone} testId={`${testId}-status-${device.id}`} />
    </Menu.Item>
  );
}

/** On open: the current row, else the first. */
function focusCurrentRow(dropdown) {
  if (!dropdown) return;
  const row = dropdown.querySelector('[role="menuitem"][aria-current="true"]')
    ?? dropdown.querySelector('[role="menuitem"]:not([data-disabled])');
  (row ?? dropdown).focus({ preventScroll: true });
}

/**
 * @param {object} p
 * @param {boolean} p.opened
 * @param {(open: boolean) => void} p.onOpenChange
 * @param {React.ReactElement} p.target - the control the list hangs from
 * @param {object|null} [p.item] - the item a one-off pick plays (kind-filters the screens); null: the header
 * @param {string|null} [p.checkedId] - the row to tick (currentRowId)
 * @param {(ids: string[], ctx: {rank: number}) => void} p.onPick
 * @param {(() => void)|null} [p.onChooseSeveral] - offers "Choose several screens…"
 * @param {string} [p.heading]
 * @param {string} p.via - for the log: 'header' | 'play-control' | 'row' | 'tile'
 * @param {boolean} [p.openOnTargetClick] - false: only the caller opens it (a row ▶'s click plays)
 * @param {React.RefObject|null} [p.returnFocusRef] - where focus goes on close (else the target)
 */
export function DestinationMenu({
  opened, onOpenChange, target, item = null, checkedId = null, onPick, onChooseSeveral = null,
  heading = 'Plays on', via, openOnTargetClick = true, returnFocusRef = null, compact = false,
  testId = 'dest-list', position = 'bottom-end',
}) {
  const fleet = useContext(FleetContext);
  const oneOff = item != null;
  const { destinationFor, screenWeightsFor } = usePlayDestination({ aimIds: NO_IDS, here: false });
  const subject = item ?? FILM;
  const usual = destinationFor(subject);
  const usualKey = usual.source === 'learned' ? usual.targetIds.join(',') : '';
  const weights = screenWeightsFor(subject);
  const devices = fleet?.devices ?? NO_IDS;
  const localId = fleet?.identity?.deviceId ?? null;
  const screens = useMemo(
    () => destinationScreens({ devices, item, localId, usualIds: usualKey ? usualKey.split(',') : NO_IDS, weights }),
    [devices, item, localId, usualKey, weights],
  );
  // Top three ordinary screens; another app's screen only ever under More
  // (shown on top only while it is the current choice).
  const split = useMemo(() => {
    const ordinary = screens.filter((d) => !isAppScreen(d));
    const apps = screens.filter((d) => isAppScreen(d));
    const keep = checkedId && checkedId !== HERE_ROW_ID ? [checkedId] : [];
    const parts = splitTopMore(ordinary, { n: SCREEN_TOP_N, keepIds: keep });
    const appsOnTop = apps.filter((d) => keep.includes(d.id));
    return {
      top: rankScreens([...parts.top, ...appsOnTop], { preferredIds: screens.map((d) => d.id) }),
      more: [...parts.more, ...apps.filter((d) => !keep.includes(d.id))],
    };
  }, [screens, checkedId]);
  const [expanded, setExpanded] = useState(false);
  const dropdownRef = useRef(null);
  // A stable ref: React calls it when the dropdown mounts (once per opening)
  // and unmounts, never on a re-render, so a fleet update while the list is
  // open does not pull focus back to the ticked row.
  const attachDropdown = useCallback((node) => {
    dropdownRef.current = node;
    if (node) focusCurrentRow(node);
  }, []);
  const focusFirstMore = useRef(false);
  useEffect(() => { if (!opened) setExpanded(false); }, [opened]);
  useLayoutEffect(() => {
    if (!expanded || !focusFirstMore.current) return;
    focusFirstMore.current = false;
    dropdownRef.current?.querySelector('[data-more-row]')?.focus({ preventScroll: false });
  }, [expanded]);

  const close = useCallback((refocus = true) => {
    onOpenChange(false);
    if (refocus) returnFocusRef?.current?.focus?.({ preventScroll: true });
  }, [onOpenChange, returnFocusRef]);
  useDismissLayer(opened, close);

  useEffect(() => {
    if (!opened) return;
    mediaLog.destListOpened({ current: checkedId, screens: screens.length + 1, via, oneOff });
    // Logged once per opening; the list's contents moving while open is not a new open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opened]);

  const pick = useCallback((ids, rank) => {
    mediaLog.destListPicked({ from: checkedId ?? 'none', to: aimKey(ids), via, rank, oneOff, contentId: item?.id ?? null });
    close(true);
    onPick(ids, { rank });
  }, [checkedId, via, oneOff, item, close, onPick]);

  const onDropdownKeys = (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close(true);
    } else if (event.key === 'Tab') {
      // Tab is never captured: the list closes and focus moves on as usual.
      close(false);
    }
  };

  const ranked = [...split.top, ...split.more];
  const rankOf = (device) => ranked.indexOf(device) + 1;
  return (
    <Menu
      opened={opened}
      onChange={(next) => {
        if (next) { if (openOnTargetClick) onOpenChange(true); return; }
        close(false);
      }}
      position={position}
      offset={4}
      withinPortal
      zIndex={LIST_Z_INDEX}
      closeOnEscape={false}
      trapFocus={false}
      returnFocus={false}
      transitionProps={{ duration: 0 }}
    >
      <Menu.Target>{target}</Menu.Target>
      <Menu.Dropdown
        data-testid={testId}
        className={`media-dest-list${compact ? ' media-dest-list--compact' : ''}`}
        ref={attachDropdown}
        onKeyDownCapture={onDropdownKeys}
        // A press in the list is inside whatever surface opened it (an open search stays open).
        onMouseDown={(e) => e.stopPropagation()}
        onTouchStart={(e) => e.stopPropagation()}
      >
        <Menu.Label>{heading}</Menu.Label>
        {split.top.map((device) => (
          <ScreenRow key={device.id} device={device} checked={checkedId === device.id} rank={rankOf(device)}
            onPick={pick} testId={testId} contentId={item?.id ?? null} oneOff={oneOff} />
        ))}
        {split.more.length > 0 && !expanded && (
          <Menu.Item
            data-testid={`${testId}-more`}
            className="ds-top-more"
            closeMenuOnClick={false}
            aria-expanded={false}
            rightSection={<IconChevronDown size={14} aria-hidden />}
            onClick={(event) => {
              event.stopPropagation?.();
              focusFirstMore.current = true;
              setExpanded(true);
              mediaLog.listMoreExpanded({ surface: 'dest-list', shown: split.top.length, hidden: split.more.length });
            }}
          >
            {`More (${split.more.length})`}
          </Menu.Item>
        )}
        {expanded && split.more.length > 0 && <Menu.Divider />}
        {expanded && split.more.map((device) => (
          <ScreenRow key={device.id} device={device} checked={checkedId === device.id} rank={rankOf(device)}
            onPick={pick} testId={testId} contentId={item?.id ?? null} oneOff={oneOff} moreRow />
        ))}
        <Menu.Divider />
        <Menu.Item
          data-testid={`${testId}-row-${HERE_ROW_ID}`}
          className="media-dest-list-row"
          data-current={checkedId === HERE_ROW_ID || undefined}
          aria-current={checkedId === HERE_ROW_ID ? 'true' : undefined}
          leftSection={<IconDeviceLaptop size={18} stroke={1.6} aria-hidden />}
          rightSection={checkedId === HERE_ROW_ID ? <IconCheck size={16} stroke={2.2} aria-label="Current" /> : null}
          onClick={() => pick(NO_IDS, ranked.length + 1)}
        >
          <RowBody name="This device" status="Plays here" tone="idle" />
        </Menu.Item>
        {onChooseSeveral && (
          <Menu.Item
            data-testid={`${testId}-several`}
            className="media-dest-list-several"
            leftSection={<IconDevicesPlus size={16} stroke={1.6} aria-hidden />}
            onClick={() => {
              // Not a change yet: the several-screens picker logs its own send.
              close(false);
              onChooseSeveral();
            }}
          >
            Choose several screens…
          </Menu.Item>
        )}
      </Menu.Dropdown>
    </Menu>
  );
}

export default DestinationMenu;
