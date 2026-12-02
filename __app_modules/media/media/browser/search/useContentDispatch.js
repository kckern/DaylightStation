// frontend/src/modules/Media/search/useContentDispatch.js
// Routes a selected content id to the right playback surface. Task 14 (spec
// D6) fixed the tap grammar to ONE rule used everywhere: a playable leaf
// tap plays now; a CONTAINER tap ALWAYS browses. The old precedence let a
// container tap CAST when a device was aimed (dock chip) — that's exactly
// the "accidental queue blowaway" this remediation exists to stop: picking
// "Van Halen" in a search box with a speaker aimed used to fan the whole
// discography out to that speaker on a single tap, with no undo. Sending a
// container anywhere is now an EXPLICIT verb — the ▶ action
// (playContainerAsQueue), wired from the row's trailing button — never an
// implicit side effect of tapping the row.
//
// `dispatch(id, item)` — what a TAP does (looking, never watching):
//   1. CONTAINER (any item.isContainer/itemType/type) → push the full browse
//      view (contentIdToBrowsePath). Browsing is a pure navigation — it never
//      touches any device's playback.
//   2. a camera or single photo → shows on this device (FIND.8b/AC3).
//   3. a playable leaf → OPENS its detail page. It never plays: playing is
//      the deliberate ▶ (a row's ▶, a tile's play disc, Detail's Play), which
//      goes where it says — see habits/playDestination.js.
// Returns which branch it took so callers can log the destination.
//
// `playContainerAsQueue(id, item, { shuffle })` — the ▶ verb, container rows
// only. Same destination precedence as above minus the browse branch
// (there's no "browse" reading of an explicit send-it-there action): the
// displayed aim wins, remote or local. The local branch reuses
// resultToQueueInput so the container's itemType/type/childCount markers
// survive into queue.playNow — the session layer expands them into playable
// children ASYNCHRONOUSLY (containerExpansion.js); no separate
// container-queueing logic needed here.
//
// `{ shuffle: true }` is the 🔀 verb (Task 15, browse header) riding the
// SAME function: local turns on session shuffle (config.setShuffle) before
// enqueueing — advancement.js only consults shuffle on the NEXT pick, not
// the item already loaded by playNow, so the tapped container starts on its
// natural first item and shuffles from there on, matching the transport
// bar's own shuffle toggle. Cast targets thread `shuffle:true` straight through
// dispatchToTarget -> buildDispatchUrl's `?shuffle=1`, the same deep-link
// param useUrlCommand.js already applies via config.setShuffle on the
// RECEIVING device — no separate remote-shuffle protocol invented here.
//
// `addContainerToQueue(id, item)` — the + verb (Task 15): same destination
// precedence again, but appends rather than replacing. Local calls
// queue.add (not playNow); cast targets send the container as `queue:` instead
// of `play:` on the dispatch payload — useUrlCommand.js's `cmd.queue` branch
// on the receiving device already resolves that to controller.queue.add.
//
// Every branch reports its outcome through the one outcome system
// (DispatchProvider, RELY.1a / PR-6): a cast is an attempt record that the
// tray names with the screen and its progress, then confirms or fails with
// its own Retry; a local action is a quiet record naming the item "here",
// carrying its Undo. No branch raises a second, ad-hoc toast.
import React, { useCallback, useContext, useMemo } from 'react';
import { useNav } from "../shell/NavProvider.jsx";
import { useDispatch } from "../cast/useDispatch.js";
import { useCastTarget } from "../cast/useCastTarget.js";
import { useSessionController } from "../controller/useSessionController.js";
import { isContainer } from "../../../../../__capabilities/content-catalog/browser/combobox-state.mjs";
import { contentIdToBrowsePath } from "../browse/browsePath.js";
import { resultToQueueInput } from "./resultToQueueInput.js";
import { PeekContext } from "../peek/PeekContext.js";
import { executeItemAction, createOperationId } from "../actions/itemAction.js";
import { FleetContext } from "../fleet/FleetProvider.jsx";
import { isShowItem } from "./showOn.js";
import { usePlaybackQuality } from "../quality/PlaybackQualityProvider.jsx";
import mediaLog from "../logging/mediaLog.js";
import { aimKey } from "../habits/aimKey.js";
import { usePlayDestination } from "../habits/usePlayDestination.js";
import { isContainerInput } from "../session/containerExpansion.js";
import { mediaPlayContext, containerLaunch } from "../lib/mediaPlayContext.js";
import { compactCollection } from '@shared-contracts/media/item-action.mjs';

// Screens that apply an item action's start position: Media sessions (named
// browsers, and screens commanded over the websocket). Others load by URL and
// ignore `seconds`, so a play there must not claim where it continues.
function honoursStartPosition(targetId, devices) {
  if (typeof targetId !== 'string') return false;
  if (targetId.startsWith('browser:')) return true;
  const device = (devices ?? []).find(d => d?.id === targetId);
  return device?.content_control?.type === 'websocket';
}

// How this play started (media tech doc, "The item channel"): put on the item
// handed to the local Player, or on the item action sent to a screen, whose
// own Player then reports it. `opts.entry` is where the tap was
// ({point, section, position}); `opts.launchedFrom` the container page it was
// started from. A whole container played names itself.
function withPlayContext(input, id, item, opts, { remote = false, resumed = false, container = isContainerInput(input) } = {}) {
  const launchedFrom = container ? containerLaunch(id, item) : (opts.launchedFrom ?? null);
  return { ...input, playContext: mediaPlayContext({ remote, resumed, entry: opts.entry, launchedFrom }) };
}

// Every verb without a one-off destination goes where the ▶ says: the aim,
// else the screen this browser usually plays that kind of thing on, else
// here. Queue edits follow it too — after "Play on Office Screen", Play Next
// belongs in the Office Screen's queue, not this device's idle one. Only
// plays that START something teach where things are watched.
const PLAY_KINDS = new Set(['playNow', 'shuffle']);

// History's ▶ replays at most this many of a sitting's items (the server keeps 50).
export const MAX_QUEUE_ITEMS = 50;

const LOCAL_KIND = { playNow: 'play', shuffle: 'shuffle', add: 'add', playNext: 'playNext', playFirst: 'playFirst' };

export function useContentDispatch() {
  const { push } = useNav();
  const { dispatchToTarget, recordLocal, resolveLocal } = useDispatch();
  const { targetIds, mode } = useCastTarget();
  const { controller, queue, config } = useSessionController('local');
  const quality = usePlaybackQuality();
  const peek = useContext(PeekContext);
  const fleetDevices = useContext(FleetContext)?.devices ?? null;
  const { destinationFor, recordPlay } = usePlayDestination({ aimIds: targetIds });

  // The aim's mode for a play on the aimed screens — a one-off pick of the
  // aimed screen itself included; any other destination forks.
  const aimedKey = aimKey(targetIds);
  const modeFor = useCallback((dest) => (
    dest.source === 'aim' || (dest.targetIds.length > 0 && aimKey(dest.targetIds) === aimedKey) ? mode : 'fork'
  ), [mode, aimedKey]);

  // A local action's outcome: one quiet record naming the item "here".
  const confirmLocal = useCallback((kind, input) => recordLocal?.({
    kind: LOCAL_KIND[kind] ?? kind,
    phase: 'confirmed',
    item: { contentId: input?.contentId ?? null, title: input?.title ?? null },
    command: { kind, item: input },
  }), [recordLocal]);

  // Shared by dispatch()'s cast branch and playContainerAsQueue()'s /
  // addContainerToQueue()'s cast branches. `verb: 'queue'` (Task 15's +
  // button) sends the container as an append rather than a replace. The
  // attempt's own outcome record (DispatchProvider) names the screen and its
  // progress, so nothing else is shown here.
  const castTo = useCallback((castTargetIds, castMode, id, title, opts = {}) => {
    const { shuffle = false, verb = 'play', itemAction, startOver = false, resumedFrom = null } = opts;
    // An aimed content pick starts new playback; it is not an ownership
    // transfer. Keep the transfer guard reserved for snapshot handoff while
    // allowing a fresh/default destination aim to dispatch normally.
    const mode = castMode === 'transfer' ? 'fork' : castMode;
    const targetPayload = verb === 'queue' ? { queue: id } : { play: id };
    return dispatchToTarget({
      targetIds: castTargetIds,
      ...targetPayload,
      mode,
      title,
      ...(shuffle ? { shuffle: true } : {}),
      ...(itemAction ? { itemAction } : {}),
      ...(startOver ? { startOver: true, resumedFrom } : {}),
    });
  }, [dispatchToTarget]);

  const runAction = useCallback((kind, id, item, opts = {}) => {
    let input = resultToQueueInput({ ...item, id }) ?? { contentId: id, title: item?.title };
    input = { ...input, ...quality?.getOverrides(id) };
    // PLAY.4a: `startAt` is an explicit start the person chose (a screen's
    // spot, or 0 for the beginning) and rides the item; `resumedFrom` says the
    // play continues from a saved spot, so its confirmation offers Start over.
    if (kind === 'playNow' && Number.isFinite(opts.startAt)) input = { ...input, seconds: opts.startAt, resume: false };
    const resumedFrom = kind !== 'playNow' ? null
      : Number.isFinite(opts.startAt) ? (opts.startAt > 0 ? opts.startAt : null)
        : (Number.isFinite(opts.resumedFrom) && opts.resumedFrom > 0 ? opts.resumedFrom : null);
    const operationId = createOperationId();
    // `opts.targetIds`: a one-off destination for this action only (Add to
    // this queue, STEER.1b/AC7; Play here) — the aim itself is never read or
    // changed. A play with no one-off destination goes where its ▶ said.
    const explicit = Array.isArray(opts.targetIds);
    const played = !explicit ? destinationFor(item) : null;
    // A film nobody has chosen a screen for: the caller opens Play on…
    // instead (its ▶ read "Play on…"). Queue edits just stay here.
    if (played?.source === 'ask' && PLAY_KINDS.has(kind)) return 'ask';
    const actionTargets = explicit ? opts.targetIds : (played ? played.targetIds : targetIds);
    const oneOff = explicit || played?.source === 'learned';
    const remote = actionTargets.length > 0;
    const honoured = actionTargets.every(target => honoursStartPosition(target, fleetDevices));
    const resume = resumedFrom != null && honoured ? { startOver: true, resumedFrom } : {};
    input = withPlayContext(input, id, item, opts, { remote, resumed: resumedFrom != null });
    // `opts.collectionItems`: several leaf items played as one queue, in order
    // (playItemsAsQueue). The owner applies them as one item action.
    const collectionItems = Array.isArray(opts.collectionItems) && opts.collectionItems.length
      ? opts.collectionItems.map(entry => withPlayContext(
        { ...(resultToQueueInput({ ...entry, id: entry.id }) ?? { contentId: entry.id, title: entry.title ?? null }), ...quality?.getOverrides(entry.id) },
        entry.id, entry, opts, { remote, resumed: false, container: false },
      ))
      : undefined;
    if (PLAY_KINDS.has(kind)) {
      // Only choices teach: a screen picked (Play on…, Play here), the aim,
      // or the learned screen's own named ▶. A play that went here because
      // nothing else was known teaches nothing.
      const chose = explicit || ['aim', 'learned'].includes(played?.source);
      if (chose && !opts.noLearn) recordPlay(item, actionTargets);
      mediaLog.playSent({
        contentId: id, kind, targetIds: actionTargets,
        source: explicit ? 'chosen' : (played?.source ?? 'aim'),
        initiation: input.playContext.initiation,
        entry: input.playContext.entry ?? null,
      });
    }
    const destination = remote ? {
      id: actionTargets.join(','),
      execute: command => {
        castTo(actionTargets, oneOff ? 'fork' : mode, id, item?.title, {
          verb: ['add', 'playNext', 'playFirst'].includes(kind) ? 'queue' : 'play',
          // Several items ride a GET query: each cut to its id and title, one shared context.
          shuffle: kind === 'shuffle', itemAction: collectionItems ? compactCollection(command) : command, ...resume,
        });
        return { ok: true, pending: true, operationId: command.operationId };
      },
      undo: async operation => {
        const results = await Promise.all(actionTargets.map(target => peek?.getController?.(target)?.undo(operation)
          ?? { ok: false, code: 'ITEM_ACTION_UNSUPPORTED' }));
        return results.find(result => !result?.ok) ?? { ok: true };
      },
    } : controller;
    // Older embedders expose just the queue facade. Keep their additive API
    // working while full Media owners always use the common operation seam.
    if (!destination) {
      if ((kind === 'playNow' || kind === 'shuffle') && collectionItems) {
        // As the owner does for a collection: played in its order, shuffle off.
        config?.setShuffle?.(false);
        queue.playNow(collectionItems[0], { clearRest: true });
        for (const entry of collectionItems.slice(1)) queue.add(entry);
      } else if (kind === 'playNow' || kind === 'shuffle') {
        if (kind === 'shuffle') config?.setShuffle?.(true);
        queue.playNow(input, { clearRest: !!opts.collection || kind === 'shuffle' });
      } else if (kind === 'playNext') queue.addUpNext?.(input);
      else if (kind === 'playFirst') queue.playNext?.(input);
      else queue.add(input);
      confirmLocal(kind, input);
      return 'local';
    }
    let attemptId = null;
    executeItemAction({ kind, item: input, collectionItems, destination, operationId, options: {
      onStarted: () => {
        if (remote) return;
        // Undo is offered at tap time, on the outcome itself (RELY.4a).
        attemptId = recordLocal?.({
          kind: LOCAL_KIND[kind] ?? kind,
          phase: 'running',
          item: { contentId: input.contentId, title: input.title ?? item?.title ?? null },
          command: { kind, item: input },
          undo: { operationId, expiresAt: Date.now() + 10000, run: destination.undo },
          ...resume,
        }) ?? null;
      },
    } }).then(result => {
      if (remote) return;
      if (result?.ok === false) {
        resolveLocal?.(attemptId, { phase: 'failed', reason: result.reason ?? result.code ?? 'Could not apply action' });
      } else {
        resolveLocal?.(attemptId, { phase: 'confirmed', ordinal: Number.isInteger(result?.ordinal) ? result.ordinal : null, count: Number.isInteger(result?.count) ? result.count : null });
      }
    }).catch(error => {
      if (!remote) resolveLocal?.(attemptId, { phase: 'failed', reason: error?.message ?? 'Could not apply action' });
    });
    return remote ? 'cast' : 'local';
  }, [targetIds, mode, castTo, controller, queue, config, peek, recordLocal, resolveLocal, confirmLocal, fleetDevices, quality, destinationFor, recordPlay]);

  // `opts.replaceHistoryEntry` is for a caller that is itself occupying the
  // current history entry and is about to close: the mobile Search Mode. Its
  // browse push must REPLACE that entry rather than stack on top of it —
  // otherwise the surface's exit path traverses back over the marker and
  // un-does the navigation the tap just made (a container tap landed the user
  // back on Home). Only threaded through when true so every other caller's
  // push call is byte-identical to before.
  const dispatch = useCallback((id, item, opts = {}) => {
    const title = item?.title ?? null;
    // Containers ALWAYS browse — see header comment. Checked first so it
    // wins over both the peek view and an aimed cast target. The opened
    // browse view carries the tapped item along as `containerItem` (Task
    // 15) so BrowseView can render its own ▶/🔀/+ header without a second
    // fetch — the List API item BrowseView already has for nested drills
    // gets the same treatment below in BrowseView.jsx itself.
    if (item && isContainer(item)) {
      const browseParams = {
        path: contentIdToBrowsePath(id),
        label: title ?? id,
        containerItem: { ...item, id: item.id ?? id },
      };
      if (opts.replaceHistoryEntry) push('browse', browseParams, { replaceEntry: true });
      else push('browse', browseParams);
      return 'browse';
    }
    // FIND.8b/AC3: a camera or single photo shows on the device in hand,
    // whatever is aimed; "Show on…" is how it goes to another screen.
    if (item && isShowItem(item)) {
      mediaLog.shownHere({ contentId: id, aimed: targetIds.length });
      // Showing a camera here is looking, not a choice of where films play.
      if (controller) return runAction('playNow', id, item, { targetIds: [], noLearn: true, entry: opts.entry, launchedFrom: opts.launchedFrom });
      const input = withPlayContext(resultToQueueInput({ ...item, id }) ?? { contentId: id, title, thumbnail: item?.thumbnail ?? null }, id, item, opts);
      queue.playNow(input, { clearRest: true });
      confirmLocal('playNow', input);
      return 'local';
    }
    // Looking is not watching: a playable item OPENS (its detail page, with
    // the art, the facts and a ▶ that names where it will play). Nothing
    // starts until that ▶, or a row's own ▶, is pressed on purpose.
    // Opened from search (`opts.from: 'search'`): the info view lands on its
    // PLAY (a second Enter is that button's own activation) and Back returns
    // to the same results (useReturnFromSearchDetail).
    mediaLog.itemOpened({ contentId: id, via: opts.via ?? 'tap', ...(opts.from ? { from: opts.from } : {}) });
    const detailParams = opts.from === 'search'
      ? { contentId: id, focusPlay: true, from: 'search' }
      : { contentId: id };
    if (opts.replaceHistoryEntry) push('detail', detailParams, { replaceEntry: true });
    else push('detail', detailParams);
    return 'detail';
  }, [push, targetIds, queue, controller, runAction, confirmLocal]);

  // Explicit leaf actions from the ResultRow ⋯ menu share the aimed-target
  // route without inheriting selection's clearRest policy: More → Play Now
  // starts this item while retaining the local queue tail. Only these two
  // verbs are centralized here; Play Next/Up Next remain local queue edits.
  const dispatchLeafVerb = useCallback((verb, id, item, opts = {}) => {
    const kind = ({ upNext: 'playFirst', playOn: 'playNow', addOn: 'add' })[verb] ?? verb;
    if (!['playNow', 'add', 'playNext', 'playFirst', 'shuffle'].includes(kind)) return undefined;
    if (controller || Object.keys(quality?.getOverrides(id) ?? {}).length || !['playNow', 'add'].includes(kind)) return runAction(kind, id, item, opts);
    const title = item?.title ?? null;
    const dest = Array.isArray(opts.targetIds) ? { targetIds: opts.targetIds, source: 'chosen' } : destinationFor(item);
    if (dest.source === 'ask' && kind === 'playNow') return 'ask';
    if (dest.targetIds.length > 0) {
      castTo(dest.targetIds, modeFor(dest), id, title, { verb: verb === 'add' ? 'queue' : 'play' });
      return 'cast';
    }
    const input = withPlayContext((item && resultToQueueInput({ ...item, id: item.id ?? id }))
      ?? { contentId: id, title, thumbnail: item?.thumbnail ?? null }, id, item, opts);
    if (verb === 'playNow') queue.playNow(input);
    else queue.add(input);
    confirmLocal(verb === 'playNow' ? 'playNow' : 'add', input);
    return 'local';
  }, [modeFor, queue, castTo, controller, runAction, confirmLocal, quality, destinationFor]);

  // The ▶ verb on a container row: explicitly send the WHOLE container to
  // the current destination, replacing the queue. Same destination
  // precedence as leaves (the displayed aim, then local) — there's just no
  // browse reading of an explicit "send it"
  // action, so that branch is absent here. `opts.shuffle` (Task 15's 🔀
  // verb, see header comment) rides the same two branches; when it's
  // false/omitted every payload is byte-identical to the pre-Task-15 shape.
  const playContainerAsQueue = useCallback((id, item, opts = {}) => {
    const { shuffle = false } = opts;
    // A one-off pick from the ▾ list (`opts.targetIds`, [] = here) rides
    // along: without it runAction falls back to the aim, and a speaker picked
    // for a shuffle played here instead (2026-12-01).
    if (controller || Object.keys(quality?.getOverrides(id) ?? {}).length) {
      return runAction(shuffle ? 'shuffle' : 'playNow', id, { ...item, itemType: 'container' }, {
        collection: true, entry: opts.entry,
        ...(Array.isArray(opts.targetIds) ? { targetIds: opts.targetIds } : {}),
      });
    }
    const title = item?.title ?? null;
    // `opts.targetIds`: a one-off destination picked for this play (the
    // destination list from a Play control's ▾ or a ▶'s right-click).
    const dest = Array.isArray(opts.targetIds) ? { targetIds: opts.targetIds, source: 'chosen' } : destinationFor(item);
    if (dest.source === 'ask') return 'ask';
    if (dest.targetIds.length > 0) {
      castTo(dest.targetIds, modeFor(dest), id, title, { shuffle });
      return 'cast';
    }
    const input = withPlayContext((item && resultToQueueInput({ ...item, id: item.id ?? id }))
      ?? { contentId: id, title, thumbnail: item?.thumbnail ?? null }, id, item, opts, { container: true });
    // Set BEFORE enqueueing: advancement.js only reads config.shuffle when
    // picking the NEXT item, so this can't reorder what's about to load —
    // it just guarantees no listener ever observes a full queue with
    // shuffle still off after the 🔀 verb fired.
    if (shuffle) config?.setShuffle?.(true);
    queue.playNow(input, { clearRest: true });
    confirmLocal(shuffle ? 'shuffle' : 'playNow', input);
    return 'local';
  }, [modeFor, queue, config, castTo, controller, runAction, confirmLocal, quality, destinationFor]);

  // Several leaf items as one queue, in the order given (History's ▶ on a
  // sitting): one item action whose `collectionItems` the owner applies with
  // playNowMany, here or on a screen, the same seam a screen's batch add and
  // Play on… use. The first item names the action; at most 50 are sent.
  const playItemsAsQueue = useCallback((items, opts = {}) => {
    const list = (Array.isArray(items) ? items : []).filter(entry => entry?.id).slice(0, MAX_QUEUE_ITEMS);
    if (!list.length) return undefined;
    if (list.length === 1) return runAction('playNow', list[0].id, list[0], opts);
    return runAction('playNow', list[0].id, list[0], { ...opts, collectionItems: list });
  }, [runAction]);

  // The + verb on a container row (Task 15): append the WHOLE container to
  // the current destination's queue instead of replacing it. Same
  // destination precedence as ▶, but local calls queue.add and cast targets
  // send the container as `queue:` (append) rather than `play:` (replace) —
  // see castTo's verb option and the header comment above.
  const addContainerToQueue = useCallback((id, item, opts = {}) => {
    if (controller || Object.keys(quality?.getOverrides(id) ?? {}).length) return runAction('add', id, { ...item, itemType: 'container' }, { entry: opts.entry });
    const title = item?.title ?? null;
    const dest = destinationFor(item);
    if (dest.targetIds.length > 0) {
      castTo(dest.targetIds, modeFor(dest), id, title, { verb: 'queue' });
      return 'cast';
    }
    const input = withPlayContext((item && resultToQueueInput({ ...item, id: item.id ?? id }))
      ?? { contentId: id, title, thumbnail: item?.thumbnail ?? null }, id, item, opts, { container: true });
    queue.add(input);
    confirmLocal('add', input);
    return 'local';
  }, [modeFor, queue, castTo, controller, runAction, confirmLocal, quality, destinationFor]);

  // Add to this queue (STEER.1b/AC7, RQ-STEER-22): one addition to one
  // screen's queue — a leaf or a whole container — without touching the aim.
  const addToScreen = useCallback((deviceId, id, item) => {
    if (typeof deviceId !== 'string' || !deviceId || !id) return null;
    const asItem = item && isContainer(item) ? { ...item, itemType: 'container' } : item;
    runAction('add', id, asItem, { targetIds: [deviceId] });
    return 'add-to-screen';
  }, [runAction]);

  return useMemo(
    () => ({ dispatch, dispatchLeafVerb, playContainerAsQueue, playItemsAsQueue, addContainerToQueue, addToScreen }),
    [dispatch, dispatchLeafVerb, playContainerAsQueue, playItemsAsQueue, addContainerToQueue, addToScreen]
  );
}

export default useContentDispatch;
