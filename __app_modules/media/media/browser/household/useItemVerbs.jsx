// frontend/src/modules/Media/household/useItemVerbs.jsx
// The full verb set for an item wherever it appears on the start page, in
// Played earlier, or in an item's details (FIND.9a/AC2, FIND.11a/AC3):
// open / play at the aim / shuffle / play next / play first / add / play on… /
// add on… / details, plus favourite (FIND.12a), watched marks (FIND.10a/AC6)
// and removal from the household list (FIND.13a).
//
// Play obeys the saved spots (PLAY.4a): one spot → continue from it with
// Start over on the confirmation; screens holding different spots → the
// person chooses; no spot → from the beginning.
import React, { useCallback, useState } from 'react';
import { peekApiResource } from "../../../../../frontend/src/lib/hooks/useApiResource.js";
import { useContentDispatch } from "../search/useContentDispatch.js";
import { useNav } from "../shell/NavProvider.jsx";
import { isContainer } from "../../../../../__capabilities/content-catalog/browser/combobox-state.mjs";
import { ItemDestinationPicker } from "../actions/ItemDestinationPicker.jsx";
import mediaLog from "../logging/mediaLog.js";
import { HOUSEHOLD_PATHS } from "./householdApi.js";
import { resolveHouseholdEntry, resumePlan } from "./householdModel.js";
import { useHouseholdActions, useScreenNamer } from "./useHousehold.js";
import { SpotChooser } from "./SpotChooser.jsx";
import { usePhoneKeeps } from "../cast/usePhoneKeeps.jsx";

/** The household entry (spots) for an item, from whatever the start page already loaded. */
function householdEntryFor(contentId) {
  const cached = path => ({ data: peekApiResource(path) });
  return resolveHouseholdEntry(contentId, cached(HOUSEHOLD_PATHS.carryOn), cached(HOUSEHOLD_PATHS.recent)).entry;
}

export function isCollection(item) {
  return !!item && item.itemType !== 'leaf' && isContainer(item);
}

export function useItemVerbs() {
  const { dispatch, dispatchLeafVerb, playContainerAsQueue, playItemsAsQueue, addContainerToQueue } = useContentDispatch();
  const { push } = useNav();
  const household = useHouseholdActions();
  const nameFor = useScreenNamer();
  const phoneKeeps = usePhoneKeeps();
  const [oneShot, setOneShot] = useState(null);
  const [choice, setChoice] = useState(null);

  const playLeaf = useCallback((item, entry, from) => {
    const plan = resumePlan(entry === undefined ? householdEntryFor(item.id) : entry);
    if (plan.kind === 'choose') {
      mediaLog.spotChoiceShown({ contentId: item.id, spots: plan.spots.length });
      setChoice({ item, spots: plan.spots, from });
      return 'choose';
    }
    // Continue from the named spot itself: the server's resume is the
    // record's last-written playhead, which may be another screen's.
    return plan.kind === 'continue'
      ? dispatchLeafVerb('playNow', item.id, item, { ...from, startAt: plan.spot.playhead })
      : dispatchLeafVerb('playNow', item.id, item, from);
  }, [dispatchLeafVerb]);

  // `ctx.entry` is the item's household entry (its saved spots).
  // `ctx.entryPoint` is where the tap was, `{point, section, position}`, and
  // `ctx.launchedFrom` the container page it was on: both ride the play's
  // context to the ledger (media tech doc, "The item channel").
  const run = useCallback((kind, item, ctx = {}) => {
    if (!item?.id) return undefined;
    // Keep on Phone / Remove / Cancel (lifecycle spec §3.2).
    if (phoneKeeps.run(kind, item)) return 'keep';
    const collection = isCollection(item);
    const from = {
      ...(ctx.entryPoint ? { entry: ctx.entryPoint } : {}),
      ...(ctx.launchedFrom ? { launchedFrom: ctx.launchedFrom } : {}),
    };
    switch (kind) {
      // A tap is a look: a collection opens its list, an item opens its
      // detail page. Playing is the tile's ▶ (`playNow`), never the tap.
      case 'tap':
      case 'open':
        return dispatch(item.id, item, { via: ctx.via ?? kind });
      case 'details':
        push('detail', { contentId: item.id });
        return 'detail';
      case 'playNow': {
        // `ctx.targetIds`: one play somewhere else, picked from the
        // destination list (the remembered destination stays).
        const at = Array.isArray(ctx.targetIds) ? { ...from, targetIds: ctx.targetIds } : from;
        const route = collection ? playContainerAsQueue(item.id, item, at) : playLeaf(item, ctx.entry, at);
        // A film nobody has chosen a screen for: ask where (Play on…).
        if (route === 'ask') { setOneShot({ kind: 'playOn', item, ...from }); return 'picker'; }
        return route;
      }
      // `ctx.items`: several leaf items played as one queue, in order (History's ▶).
      case 'playItems': {
        const items = Array.isArray(ctx.items) && ctx.items.length ? ctx.items : [item];
        const at = Array.isArray(ctx.targetIds) ? { ...from, targetIds: ctx.targetIds } : from;
        const route = playItemsAsQueue?.(items, at);
        if (route === 'ask') { setOneShot({ kind: 'playOn', item, items, ...from }); return 'picker'; }
        return route;
      }
      case 'playHere':
        return dispatchLeafVerb('playNow', item.id, collection ? { ...item, itemType: 'container' } : item,
          collection ? { ...from, targetIds: [], collection: true } : { ...from, targetIds: [] });
      case 'shuffle': {
        const route = playContainerAsQueue(item.id, item, { ...from, shuffle: true });
        if (route === 'ask') { setOneShot({ kind: 'playOn', item, ...from }); return 'picker'; }
        return route;
      }
      case 'add':
        return collection ? addContainerToQueue(item.id, item, from) : dispatchLeafVerb('add', item.id, item, from);
      case 'playNext':
      case 'playFirst':
        return dispatchLeafVerb(kind, item.id, collection ? { ...item, itemType: 'container' } : item, from);
      case 'playOn':
      case 'addOn':
        setOneShot({ kind, item, ...from });
        return 'picker';
      case 'favourite':
      case 'unfavourite':
        return household.toggleFavourite(item, kind === 'unfavourite');
      case 'watched':
      case 'unwatched':
        return household.markWatched(item, kind === 'watched');
      case 'hide':
        return household.removeFromList(item);
      default:
        return undefined;
    }
  }, [dispatch, playLeaf, push, playContainerAsQueue, playItemsAsQueue, addContainerToQueue, dispatchLeafVerb, household, phoneKeeps]);

  const choose = useCallback((startAt, spot) => {
    const current = choice;
    setChoice(null);
    if (!current) return;
    mediaLog.spotChosen({ contentId: current.item.id, startAt, deviceId: spot?.deviceId ?? null });
    if (dispatchLeafVerb('playNow', current.item.id, current.item, { ...current.from, startAt }) === 'ask') setOneShot({ kind: 'playOn', item: current.item, ...current.from });
  }, [choice, dispatchLeafVerb]);

  const overlays = (
    <>
      <ItemDestinationPicker action={oneShot} onClose={() => setOneShot(null)} />
      <SpotChooser choice={choice} nameFor={nameFor} onChoose={choose} onClose={() => setChoice(null)} />
    </>
  );

  return { run, overlays, nameFor };
}
export default useItemVerbs;
