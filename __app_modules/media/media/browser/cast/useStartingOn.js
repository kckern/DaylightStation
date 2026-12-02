// frontend/src/modules/Media/cast/useStartingOn.js
// PLAY.1a/AC5 (RQ-PLAY-07): while an item's start is still in flight on a
// screen, the item itself reads "Starting on <screen>…" — wherever it
// appears — so a second tap is plainly unnecessary (and the dispatch layer
// would not send it twice anyway).
import { useCallback, useContext } from 'react';
import { DispatchContext } from "./DispatchProvider.jsx";
import { FleetContext } from "../fleet/FleetProvider.jsx";
import { deviceName } from "../fleet/deviceDisplay.js";
import { outcomePhase } from "./dispatchReducer.js";

const STARTING_KINDS = new Set(['play', 'shuffle', 'playNow']);
const STARTING_PHASES = new Set(['running', 'sent']);

function isStartingRecord(record) {
  if (record.distance === 'here' || record.distance === 'direct') return false;
  if (record.operation === 'add' || (record.kind && !STARTING_KINDS.has(record.kind))) return false;
  return STARTING_PHASES.has(record.phase ?? outcomePhase(record));
}

/** Pure: the screen ids an item is currently starting on. */
export function startingTargets(records, contentId) {
  if (!contentId || !records) return [];
  const targets = [];
  for (const record of records.values()) {
    if ((record.item?.contentId ?? record.contentId) !== contentId) continue;
    if (!isStartingRecord(record)) continue;
    const id = record.targetId ?? record.deviceId;
    if (id && !targets.includes(id)) targets.push(id);
  }
  return targets;
}

/**
 * Pure: every start still in flight, one per screen (the newest wins), as
 * `{ targetId, contentId, title }` — what the start page's Playing now shows
 * for a screen that is starting and has not reported playing yet.
 */
export function startingEntries(records) {
  if (!records) return [];
  const byTarget = new Map();
  for (const record of records.values()) {
    if (!isStartingRecord(record)) continue;
    const targetId = record.targetId ?? record.deviceId;
    const contentId = record.item?.contentId ?? record.contentId ?? null;
    if (!targetId || !contentId) continue;
    byTarget.set(targetId, { targetId, contentId, title: record.item?.title ?? record.title ?? null });
  }
  return [...byTarget.values()];
}

export function useStartingOn() {
  const outcomes = useContext(DispatchContext)?.outcomes ?? null;
  const devices = useContext(FleetContext)?.devices ?? [];
  const startingOnFor = useCallback((contentId) => {
    const targets = startingTargets(outcomes, contentId);
    if (!targets.length) return null;
    const names = targets.map((id) => deviceName(devices.find((d) => d.id === id) ?? null, id));
    return `Starting on ${names.length > 1 ? `${names.length} screens` : names[0]}…`;
  }, [outcomes, devices]);
  // Addendum item 6: only the pressed control spins — the item's own ▶ / PLAY
  // while its start is in flight, nothing else on the page.
  const isStarting = useCallback((contentId) => startingTargets(outcomes, contentId).length > 0, [outcomes]);
  /** Every start in flight, each with the words its item reads ("Starting on Kitchen speaker…"). */
  const startingList = useCallback(() => startingEntries(outcomes).map((entry) => ({
    ...entry,
    line: `Starting on ${deviceName(devices.find((d) => d.id === entry.targetId) ?? null, entry.targetId)}…`,
  })), [outcomes, devices]);
  return { startingOnFor, isStarting, startingList };
}

export default useStartingOn;
