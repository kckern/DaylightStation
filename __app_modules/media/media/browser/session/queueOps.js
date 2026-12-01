// frontend/src/modules/Media/session/queueOps.js
// Queue operations — pure functions implementing the Plex MP model
// (requirements C3 / technical doc §4.4). Rebuilt from spec.
//
// Two invariants the previous generation violated, now structural:
// 1. "Current" is tracked by ITEM IDENTITY, not index. Every op resolves the
//    current item's id first and recomputes currentIndex afterwards, so
//    reordering around the playing item can never change what's playing.
// 2. The Up Next band is POSITIONAL: the consecutive run of priority='upNext'
//    items immediately after the current item. Items behind the current item
//    are spent regardless of their priority flag; advancement and insertion
//    both reason about the band, never about a global upNext count.

import { normalizePlaybackQuality } from '@shared-contracts/media/playbackQuality.mjs';
import { withInitiation } from "../../../../../__capabilities/playback/browser/player/lib/playContextFields.js";

function uid() {
  try {
    if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  } catch { /* ignore */ }
  return `qi-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function toQueueItem(input, { priority = 'queue' } = {}) {
  if (input && input.queueItemId && input.contentId) {
    return { ...input, priority: input.priority ?? priority };
  }
  return {
    queueItemId: uid(),
    ...normalizePlaybackQuality(input),
    contentId: input.contentId,
    title: input.title ?? input.contentId,
    format: input.format ?? null,
    duration: input.duration ?? null,
    thumbnail: input.thumbnail ?? null,
    addedAt: new Date().toISOString(),
    priority,
    // Container-expanded children carry their show/album title for display;
    // only present when set, so plain items keep their exact shape.
    ...(input.containerTitle != null ? { containerTitle: input.containerTitle } : {}),
    // ...and the content id of that container (the pin target on the phone).
    ...(input.containerContentId != null ? { containerContentId: input.containerContentId } : {}),
    // A track played straight from search carries its artist/album so Now
    // Playing can show "<artist> — <album>". Whitelisted like the fields
    // above — omitted when absent so non-music items are unchanged.
    ...(input.artist != null ? { artist: input.artist } : {}),
    ...(input.album != null ? { album: input.album } : {}),
    ...(input.mediaType != null ? { mediaType: input.mediaType } : {}),
    ...(input.contentTimeline ? { contentTimeline: { ...input.contentTimeline } } : {}),
    ...(input.isLive != null ? { isLive: !!input.isLive } : {}),
    // "Keep similar things playing" marks what it added (RQ-STEER-19) and the
    // next-episode countdown recognises episodes (RQ-STEER-20); both are
    // whitelisted like the fields above and omitted when absent.
    ...(input.addedBy === 'auto-continue' ? { addedBy: 'auto-continue' } : {}),
    ...(input.type === 'episode' ? { type: 'episode' } : {}),
    // PLAY.4a: an explicitly chosen start (a screen's spot, or the
    // beginning) rides the item to the Player, which honours `seconds` as
    // the start offset and `resume: false` as "don't apply the server's".
    ...(Number.isFinite(input.seconds) ? { seconds: input.seconds } : {}),
    ...(input.resume === false ? { resume: false } : {}),
    // How the play started (media tech doc, "The item channel"): the Player
    // forwards it on every progress report.
    ...(isPlayContext(input.playContext) ? { playContext: input.playContext } : {}),
  };
}

function isPlayContext(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/**
 * An entry that does not start now is reached later by the queue, not by the
 * tap that queued it. Its context says so (`initiation: 'queue'`), or the
 * ledger would start a new "started by" run at it. Entries with no context
 * are left alone (the ledger keeps its plain gap rule for them).
 */
function queued(item) {
  return withInitiation(item, 'queue');
}

function toQueueItems(inputs, opts) {
  return (Array.isArray(inputs) ? inputs : [inputs]).map((i) => toQueueItem(i, opts));
}

/**
 * The snapshot with one entry's context initiation changed (a person started
 * it: Play on a held queue, a tap on its row). The current item follows when
 * it is that entry. Entries with no context are unchanged.
 */
export function markInitiation(snapshot, queueItemId, initiation) {
  const items = snapshot.queue.items;
  const index = items.findIndex((item) => item.queueItemId === queueItemId);
  if (index < 0) return snapshot;
  const marked = withInitiation(items[index], initiation);
  if (marked === items[index]) return snapshot;
  const next = { ...snapshot, queue: { ...snapshot.queue, items: items.map((item, i) => (i === index ? marked : item)) } };
  if (snapshot.queue.currentIndex === index && snapshot.currentItem) next.currentItem = withInitiation(snapshot.currentItem, initiation);
  return next;
}

/** Queue entries none of which starts now. */
function toQueuedItems(inputs, opts) {
  return toQueueItems(inputs, opts).map(queued);
}

function countUpNext(items) {
  return items.filter((i) => i.priority === 'upNext').length;
}

function currentIdOf(snapshot) {
  const { items, currentIndex } = snapshot.queue;
  return currentIndex >= 0 && items[currentIndex] ? items[currentIndex].queueItemId : null;
}

function itemFields(entry) {
  return {
    ...normalizePlaybackQuality(entry),
    contentId: entry.contentId,
    format: entry.format,
    title: entry.title,
    duration: entry.duration,
    thumbnail: entry.thumbnail,
    ...(entry.containerTitle != null ? { containerTitle: entry.containerTitle } : {}),
    ...(entry.containerContentId != null ? { containerContentId: entry.containerContentId } : {}),
    ...(entry.artist != null ? { artist: entry.artist } : {}),
    ...(entry.album != null ? { album: entry.album } : {}),
    ...(entry.mediaType != null ? { mediaType: entry.mediaType } : {}),
    ...(entry.contentTimeline ? { contentTimeline: { ...entry.contentTimeline } } : {}),
    ...(entry.isLive != null ? { isLive: !!entry.isLive } : {}),
    // PLAY.4a: an explicitly chosen start reaches the Player (see toQueueItem).
    ...(Number.isFinite(entry.seconds) ? { seconds: entry.seconds } : {}),
    ...(entry.resume === false ? { resume: false } : {}),
    ...(isPlayContext(entry.playContext) ? { playContext: entry.playContext } : {}),
  };
}

/**
 * Rebuild the snapshot's queue around an items array and the id of the item
 * that should be current. currentIndex is recomputed from identity;
 * currentItem follows it. `currentId: null` clears the current item.
 */
function withQueue(snapshot, items, currentId, executionOrder = undefined) {
  const currentIndex = currentId == null
    ? -1
    : items.findIndex((i) => i.queueItemId === currentId);
  const currentItem = currentIndex >= 0 ? itemFields(items[currentIndex]) : null;
  const queue = { ...snapshot.queue, items, currentIndex, upNextCount: countUpNext(items) };
  if (Array.isArray(executionOrder)) queue.executionOrder = [...executionOrder];
  else delete queue.executionOrder;
  return {
    ...snapshot,
    queue,
    currentItem,
  };
}

function existingExecutionOrder(snapshot) {
  return Array.isArray(snapshot.queue.executionOrder)
    ? [...snapshot.queue.executionOrder]
    : null;
}

function rebuiltExecutionOrder(snapshot, items, currentId) {
  if (!Array.isArray(snapshot.queue.executionOrder) || currentId == null) return undefined;
  const index = items.findIndex((item) => item.queueItemId === currentId);
  if (index < 0) return [];
  if (snapshot.config?.shuffle) return [currentId];
  const forward = items.slice(index).map((item) => item.queueItemId);
  return snapshot.config?.repeat === 'all' && index > 0
    ? [...forward, ...items.slice(0, index).map((item) => item.queueItemId)]
    : forward;
}

/** Length of the consecutive upNext band immediately after `index`. */
export function upNextBandLength(items, index) {
  let n = 0;
  for (let i = index + 1; i < items.length && items[i].priority === 'upNext'; i += 1) n += 1;
  return n;
}

/**
 * Play Now (§4.4 play-now): the new item REPLACES the current item in place.
 * clearRest=true additionally drops everything else.
 */
export function playNow(snapshot, input, opts) {
  return playNowMany(snapshot, [input], opts);
}

/**
 * Batch Play Now (container expansion): the FIRST item replaces the current
 * item in place and becomes current; the rest follow it immediately, in
 * order. With one input this is exactly `playNow`.
 */
export function playNowMany(snapshot, inputs, { clearRest = false, startIndex = 0 } = {}) {
  const created = toQueueItems(inputs);
  if (created.length === 0) return snapshot;
  // `startIndex`: an ordered work (a book) is queued whole, in order, and starts
  // at its part in progress; the parts before it stay behind the cursor.
  const start = Number.isInteger(startIndex) && startIndex > 0 && startIndex < created.length ? startIndex : 0;
  // Only the entry that starts now was started by the tap; the rest are queued.
  const newItems = created.map((item, index) => (index === start ? item : queued(item)));
  const startId = newItems[start].queueItemId;
  if (clearRest) {
    return withQueue(snapshot, newItems, startId,
      existingExecutionOrder(snapshot) ? newItems.slice(start).map((item) => item.queueItemId) : undefined);
  }
  const { items, currentIndex } = snapshot.queue;
  const currentId = currentIdOf(snapshot);
  const next = [...items];
  if (currentIndex >= 0) next.splice(currentIndex, 1, ...newItems);
  else next.unshift(...newItems);
  const order = existingExecutionOrder(snapshot);
  const nextOrder = order && currentId != null
    ? [...newItems.slice(start).map((item) => item.queueItemId), ...order.slice(1).filter((id) => id !== currentId)]
    : undefined;
  return withQueue(snapshot, next, startId, nextOrder);
}

/**
 * Play Next (J2): insert directly after the current item, AT THE FRONT of
 * the Up Next band — "interrupts the existing up-next ordering". Carries
 * upNext priority so advancement honors it.
 */
export function playNext(snapshot, input) {
  return playNextMany(snapshot, [input]);
}

/**
 * Batch Play Next (container expansion): the whole batch lands at the FRONT
 * of the Up Next band, preserving the batch's internal order.
 */
export function playNextMany(snapshot, inputs) {
  const newItems = toQueuedItems(inputs, { priority: 'upNext' });
  if (newItems.length === 0) return snapshot;
  const { items, currentIndex } = snapshot.queue;
  const next = [...items];
  next.splice(currentIndex >= 0 ? currentIndex + 1 : 0, 0, ...newItems);
  const order = existingExecutionOrder(snapshot);
  const nextOrder = order?.length
    ? [order[0], ...newItems.map((item) => item.queueItemId), ...order.slice(1)]
    : order;
  return withQueue(snapshot, next, currentIdOf(snapshot), nextOrder ?? undefined);
}

/**
 * Add to Up Next (J2): append to the END of the Up Next band (after current
 * + any existing band members, before the regular queue).
 */
export function addUpNext(snapshot, input) {
  return addUpNextMany(snapshot, [input]);
}

/**
 * Batch Add to Up Next (container expansion): the whole batch appends to the
 * END of the band, preserving the batch's internal order.
 */
export function addUpNextMany(snapshot, inputs) {
  const newItems = toQueuedItems(inputs, { priority: 'upNext' });
  if (newItems.length === 0) return snapshot;
  const { items, currentIndex } = snapshot.queue;
  const next = [...items];
  const insertAt = currentIndex >= 0
    ? currentIndex + 1 + upNextBandLength(items, currentIndex)
    : upNextBandLength(items, -1); // no current: band starts at 0
  next.splice(insertAt, 0, ...newItems);
  const order = existingExecutionOrder(snapshot);
  let nextOrder = order;
  if (order?.length) {
    const oldById = new Map(items.map((item) => [item.queueItemId, item]));
    let plannedInsert = 1;
    while (plannedInsert < order.length && oldById.get(order[plannedInsert])?.priority === 'upNext') {
      plannedInsert += 1;
    }
    nextOrder = [...order.slice(0, plannedInsert), ...newItems.map((item) => item.queueItemId), ...order.slice(plannedInsert)];
  }
  return withQueue(snapshot, next, currentIdOf(snapshot), nextOrder ?? undefined);
}

/** Add to Queue: append to the end without changing playback selection. */
export function add(snapshot, input) {
  return addMany(snapshot, [input]);
}

/** Result copy for a completed Add, derived only from an owner snapshot. */
export function addResultFromSnapshot(snapshot) {
  const queueRevision = snapshot?.meta?.playbackOwner?.queueRevision;
  const ordinal = snapshot?.queue?.items?.length;
  if (!Number.isInteger(queueRevision) || queueRevision < 0
    || !Number.isInteger(ordinal) || ordinal < 1) return null;
  return { queueRevision, ordinal };
}

/** Batch Add to Queue: append in order without changing playback selection. */
export function addMany(snapshot, inputs) {
  const newItems = toQueuedItems(inputs);
  if (newItems.length === 0) return snapshot;
  const items = [...snapshot.queue.items, ...newItems];
  const currentId = currentIdOf(snapshot);
  const order = existingExecutionOrder(snapshot);
  const nextOrder = order?.length
    ? [...order, ...newItems.map((item) => item.queueItemId)]
    : order;
  const next = withQueue(snapshot, items, currentId, nextOrder ?? undefined);

  // Clearing a queue deliberately leaves its source playing outside the
  // queue. Appending later must not replace that actual source merely because
  // there is no queue cursor to resolve.
  if (currentId == null && snapshot.currentItem) {
    return { ...next, currentItem: snapshot.currentItem };
  }

  // A held queue is ready for an explicit Play, but has no selected/current
  // item and therefore no playback generation of its own.
  if (currentId == null && !snapshot.currentItem && snapshot.state === 'idle') {
    return { ...next, state: 'ready' };
  }
  return next;
}

/** Clear the queue. The current item keeps playing (it leaves the queue). */
export function clear(snapshot) {
  return {
    ...snapshot,
    queue: { items: [], currentIndex: -1, upNextCount: 0 },
    // currentItem intentionally preserved: clearing upcoming items does not
    // stop playback (C3.4).
  };
}

/**
 * Remove an item. Removing the CURRENT item promotes the item that followed
 * it (the caller decides whether to load/play it); removing the last
 * remaining current item clears currentItem.
 */
export function remove(snapshot, queueItemId) {
  const { items } = snapshot.queue;
  const idx = items.findIndex((i) => i.queueItemId === queueItemId);
  if (idx === -1) return snapshot;
  const next = items.filter((_, i) => i !== idx);
  const currentId = currentIdOf(snapshot);
  const order = existingExecutionOrder(snapshot);
  const filteredOrder = order?.filter((id) => id !== queueItemId);
  if (queueItemId !== currentId) {
    return withQueue(snapshot, next, currentId, filteredOrder ?? undefined);
  }
  // Removed the current item: the successor (same index in the new array)
  // becomes current; nothing left → no current.
  const plannedSuccessor = filteredOrder?.length
    ? next.find((item) => item.queueItemId === filteredOrder[0])
    : null;
  const successor = plannedSuccessor ?? (next.length > 0 ? next[Math.min(idx, next.length - 1)] : null);
  const result = withQueue(snapshot, next, successor?.queueItemId ?? null, filteredOrder ?? undefined);
  // Position belongs to the removed item, not its successor.
  return { ...result, position: 0 };
}

/** Jump to a specific item. */
export function jump(snapshot, queueItemId) {
  const { items } = snapshot.queue;
  const idx = items.findIndex((i) => i.queueItemId === queueItemId);
  if (idx === -1) return snapshot;
  return withQueue(snapshot, items, queueItemId, rebuiltExecutionOrder(snapshot, items, queueItemId));
}

/** Consume exactly one remaining adopted visit, including repeated IDs. */
export function consumeExecutionVisit(snapshot, queueItemId) {
  const order = existingExecutionOrder(snapshot);
  if (!order || order.length < 2 || order[1] !== queueItemId) return jump(snapshot, queueItemId);
  return withQueue(snapshot, snapshot.queue.items, queueItemId, order.slice(1));
}

/**
 * Reorder: {from, to} moves one item; {items} replaces the ordering by id
 * list — ids missing from the list keep their relative order at the END
 * (never silently dropped, §4.4 "replace ordering"). The current item is
 * identity-stable across both paths.
 */
export function reorder(snapshot, input) {
  const { items } = snapshot.queue;
  const currentId = currentIdOf(snapshot);

  if (Array.isArray(input?.items)) {
    const byId = new Map(items.map((i) => [i.queueItemId, i]));
    const listed = input.items.map((id) => byId.get(id)).filter(Boolean);
    const listedIds = new Set(input.items);
    const unlisted = items.filter((i) => !listedIds.has(i.queueItemId));
    const next = [...listed, ...unlisted];
    return withQueue(snapshot, next, currentId, rebuiltExecutionOrder(snapshot, next, currentId));
  }

  const next = [...items];
  const fromIdx = next.findIndex((i) => i.queueItemId === input.from);
  const toIdx = next.findIndex((i) => i.queueItemId === input.to);
  if (fromIdx === -1 || toIdx === -1) return snapshot;
  const [moved] = next.splice(fromIdx, 1);
  next.splice(toIdx, 0, moved);
  return withQueue(snapshot, next, currentId, rebuiltExecutionOrder(snapshot, next, currentId));
}

/**
 * Demote a spent Up Next item to regular priority once playback moves past
 * it — the band is consumable, not a permanent attribute.
 */
export function demote(snapshot, queueItemId) {
  const { items } = snapshot.queue;
  const idx = items.findIndex((i) => i.queueItemId === queueItemId);
  if (idx === -1 || items[idx].priority !== 'upNext') return snapshot;
  const next = [...items];
  next[idx] = { ...next[idx], priority: 'queue' };
  return withQueue(snapshot, next, currentIdOf(snapshot), existingExecutionOrder(snapshot) ?? undefined);
}
