import React from 'react';
import { FormDialog } from '@/lib/ui/FormDialog.jsx';
import { useOverlayFocusReturn } from '@/lib/ui/dismiss/useOverlayFocusReturn.js';
import { DispatchTargetPicker } from "../cast/DispatchTargetPicker.jsx";
import { resultToQueueInput } from "../search/resultToQueueInput.js";
import { isContainerInput } from "../session/containerExpansion.js";
import { isShowItem } from "../search/showOn.js";
import { mediaPlayContext, containerLaunch } from "../lib/mediaPlayContext.js";
import { compactCollection } from '@shared-contracts/media/item-action.mjs';

/** "Play Sonic the Hedgehog on…" — the one heading names the item. */
export function pickerHeading(verb, title) {
  const name = typeof title === 'string' ? title.trim() : '';
  return name ? `${verb} ${name} on…` : `${verb} on…`;
}

// Above the search dropdown (Mantine popover layer, 300): a picker opened from a search row must sit over
// the still-open results, not under them (FIND.1a/AC5).
const PICKER_Z_INDEX = 600;

export function ItemDestinationPicker({ action, onClose, returnFocusRef }) {
  const open = Boolean(action);
  useOverlayFocusReturn(open && Boolean(returnFocusRef), returnFocusRef);
  if (!open) return null;
  const modalProps = { opened: true, onClose, returnFocus: !returnFocusRef, zIndex: PICKER_Z_INDEX };
  const item = resultToQueueInput(action.item);
  if (action.kind === 'showBrieflyOn') {
    // Show briefly (RQ-PLAY-11): over the screen's programme, which then returns.
    return <FormDialog {...modalProps} title={pickerHeading('Show briefly', item.title)}>
      <DispatchTargetPicker source={{ play: item.contentId, title: item.title, brief: true }} verb="Show briefly" onComplete={onClose} />
    </FormDialog>;
  }
  const adding = action.kind === 'addOn';
  const showing = !adding && isShowItem(action.item);
  // Sent to a screen, whose Player reports how it started (media tech doc,
  // "The item channel"). `action.entry` / `action.launchedFrom`: where the tap was.
  const container = isContainerInput(item);
  const playContext = mediaPlayContext({
    remote: true,
    entry: action.entry,
    launchedFrom: container ? containerLaunch(item.contentId, action.item) : action.launchedFrom,
  });
  // `action.items`: several leaf items played as one queue (History's ▶).
  const collectionItems = !adding && Array.isArray(action.items) && action.items.length > 1
    ? action.items.map(entry => ({ ...resultToQueueInput(entry), playContext: mediaPlayContext({ remote: true, entry: action.entry, launchedFrom: action.launchedFrom }) }))
    : null;
  const source = {
    [adding ? 'queue' : 'play']: item.contentId, title: item.title,
    // Several items ride a GET query to a screen: compacted (id and title, one shared context).
    itemAction: compactCollection({
      kind: adding ? 'add' : 'playNow', item: { ...item, playContext }, clearRest: !adding && (container || !!collectionItems),
      ...(collectionItems ? { collectionItems } : {}),
    }),
  };
  return <FormDialog {...modalProps} title={pickerHeading(adding ? 'Add' : (showing ? 'Show' : 'Play'), item.title)}>
    <DispatchTargetPicker source={source} verb={adding ? 'Add' : (showing ? 'Show' : 'Play')} onComplete={onClose} />
  </FormDialog>;
}
