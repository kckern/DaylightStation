// One play somewhere else: a right-click or a long press on any ▶ (a row's ▶,
// a start-page tile's disc) opens the destination list for that one play,
// and the header's choice stays as it was. A plain click still plays where
// the ▶ says; when ▶ would ask ("Play on…"), the click opens the list too.
//
// `usePressChoose` is the gesture, first built for the tile disc
// (browse/HomeTile.jsx, 2026-11-30): a 500 ms hold or a contextmenu, never
// both, never the browser's own menu, and the release that ends a hold is
// not a play.
import React, { cloneElement, useCallback, useEffect, useRef, useState } from 'react';
import { DestinationMenu, currentRowId } from "./DestinationList.jsx";
import { usePlayDestination } from "../habits/usePlayDestination.js";
import { useDestinationInteraction } from "../cast/destinationInteraction.js";

// How long a ▶ is held before it asks where to play instead of playing.
export const DISC_HOLD_MS = 500;

/**
 * @param {{ enabled: boolean, onChoose: (gesture: 'long-press'|'context-menu') => void, holdMs?: number }} p
 * @returns {{ bind: object, guardClick: (fn: Function) => (event) => void, reset: () => void }}
 *   `bind`: pointer and contextmenu handlers for the ▶; `guardClick(fn)`: the
 *   click handler, which ignores the release that ended a hold.
 */
export function usePressChoose({ enabled, onChoose, holdMs = DISC_HOLD_MS }) {
  const holdTimer = useRef(null);
  const heldRef = useRef(false);
  const cancelHold = useCallback(() => { clearTimeout(holdTimer.current); holdTimer.current = null; }, []);
  useEffect(() => cancelHold, [cancelHold]);
  const onPointerDown = (event) => {
    heldRef.current = false;
    if (!enabled || (event.pointerType === 'mouse' && event.button !== 0)) return;
    cancelHold();
    holdTimer.current = setTimeout(() => { heldRef.current = true; holdTimer.current = null; onChoose('long-press'); }, holdMs);
  };
  const onContextMenu = (event) => {
    // A long press on touch also fires contextmenu: never open twice, never the browser's menu.
    event.preventDefault();
    event.stopPropagation();
    cancelHold();
    if (!enabled || heldRef.current) return;
    heldRef.current = true;
    onChoose('context-menu');
  };
  const guardClick = (fn, onSwallowed = null) => (event) => {
    if (heldRef.current) {
      heldRef.current = false;
      onSwallowed?.();
      event?.preventDefault?.();
      event?.stopPropagation?.();
      return;
    }
    fn?.(event);
  };
  // The list closed: the press that opened it is over, so the next click
  // (Enter on the ▶ after Escape, say) is a play again.
  const reset = useCallback(() => { cancelHold(); heldRef.current = false; }, [cancelHold]);
  return {
    bind: { onPointerDown, onPointerUp: cancelHold, onPointerLeave: cancelHold, onPointerCancel: cancelHold, onContextMenu },
    guardClick,
    reset,
  };
}

/**
 * Wraps one ▶ (`children`, a single element with its own onClick that plays)
 * with the destination list for `item`.
 * @param {object} p
 * @param {object} p.item - what a pick plays
 * @param {React.ReactElement} p.children - the ▶
 * @param {(ids: string[]) => void} p.onPlayOn - play `item` on these screens ([] = here), once
 * @param {(() => void)|null} [p.onChooseSeveral]
 * @param {boolean} [p.enabled] - false: the ▶ is something else now (a pause)
 * @param {boolean} [p.asks] - ▶ would ask where: a click opens the list instead of playing
 * @param {string} [p.via] - 'row' | 'tile'
 */
export function PlayChoice({ item, children, onPlayOn, onChooseSeveral = null, enabled = true, asks = false, via = 'row' }) {
  const [open, setOpenRaw] = useState(false);
  const interaction = useDestinationInteraction();
  const setActive = interaction?.setActive;
  const setOpen = useCallback((next) => {
    setOpenRaw(next);
    // An open search stays open while its row's list is in use.
    setActive?.(next);
  }, [setActive]);
  const { destinationFor } = usePlayDestination();
  const { bind, guardClick, reset } = usePressChoose({ enabled, onChoose: () => setOpen(true) });
  const ownClick = children.props.onClick;
  const title = item?.title ? String(item.title) : null;
  // Focus comes back to the ▶ when the list closes.
  const anchorRef = useRef(null);
  // The release that ends a hold reaches the list's own toggle too: it must
  // not close the list it just opened.
  const keepOpenRef = useRef(false);
  const button = cloneElement(children, {
    ref: anchorRef,
    ...bind,
    onClick: guardClick((event) => {
      if (enabled && asks) {
        event?.preventDefault?.();
        event?.stopPropagation?.();
        setOpen(true);
        return;
      }
      ownClick?.(event);
    }, () => {
      // Only for this same click: the toggle runs right after it.
      keepOpenRef.current = true;
      setTimeout(() => { keepOpenRef.current = false; }, 0);
    }),
    'aria-haspopup': enabled ? 'menu' : undefined,
    title: enabled && children.props.title ? `${children.props.title}. Right-click or hold to choose where` : children.props.title,
  });
  if (!enabled) return children;
  return (
    <DestinationMenu
      opened={open}
      onOpenChange={(next) => {
        if (!next && keepOpenRef.current) { keepOpenRef.current = false; return; }
        if (!next) reset();
        setOpen(next);
      }}
      target={button}
      item={item}
      checkedId={currentRowId(destinationFor(item))}
      onPick={(ids) => onPlayOn(ids)}
      onChooseSeveral={onChooseSeveral}
      heading={title ? `Play ${title} on` : 'Play on'}
      via={via}
      openOnTargetClick={false}
      returnFocusRef={anchorRef}
      testId={`${via}-dest-list`}
    />
  );
}

export default PlayChoice;
