/**
 * How late a scan may arrive and still act — per action (scan namespace).
 *
 * A scan normally reaches the backend within a second. The kitchen relay now
 * holds scans across a backend outage (a deploy, a crash) and replays them on
 * reconnect, each carrying `delayedMs`: how long it waited on the device. A
 * late scan is not always still wanted, and the answer depends on what it does:
 *
 * - RECORDS keep their meaning. A book scanned during a deploy is still the
 *   book the child read; a can of soup is still the soup; a printed sheet is
 *   still the sheet. These act for ten minutes — long enough to cover a deploy
 *   (about a minute of downtime, plus a slow boot) with plenty of margin, short
 *   enough that a scan held through a long outage does not surface into a
 *   different session an hour later.
 * - LIVE ACTIONS do not. "Play this", a screen command, or a bank redemption
 *   answer someone standing at a screen. Minutes later they have walked away,
 *   and a film starting by itself is a fault, not a delivery. They act for a
 *   few seconds of slack only.
 * - A scale composition card (`nutrition`) is tied to the live weight on the
 *   pan, so it gets the scale's own outage limit (two minutes, the firmware's
 *   `PENDING_EVENT_TTL_MS`).
 *
 * A stale scan is still logged and still lands in the relay's day log; it is
 * only the ACTION that is skipped. Anything not listed is treated as live.
 *
 * Reference: __docs/reference/barcode-scanning/README.md (Outage queue and replay).
 *
 * @module applications/scan/scanReplayPolicy
 */

const SECOND = 1000;
const MINUTE = 60 * SECOND;

export const REPLAY_MAX_AGE_MS = Object.freeze({
  book: 10 * MINUTE,
  worksheet: 10 * MINUTE,
  school: 10 * MINUTE,
  product: 10 * MINUTE,
  nutrition: 2 * MINUTE,
  economy: 1 * MINUTE,
  content: 30 * SECOND,
  command: 30 * SECOND,
});

/** Unlisted namespaces are presumed to be live actions. */
export const DEFAULT_REPLAY_MAX_AGE_MS = 30 * SECOND;

/** The longest any scan may wait and still act; dedupe windows must exceed it. */
export const LONGEST_REPLAY_AGE_MS = Math.max(...Object.values(REPLAY_MAX_AGE_MS));

/** @param {string} namespace */
export function maxReplayAgeMs(namespace) {
  return Object.hasOwn(REPLAY_MAX_AGE_MS, namespace) ? REPLAY_MAX_AGE_MS[namespace] : DEFAULT_REPLAY_MAX_AGE_MS;
}

/**
 * @param {string} namespace  the scan's resolved namespace
 * @param {number|null|undefined} delayedMs  how long it waited on the device
 * @returns {boolean} true when the scan waited too long to act
 */
export function isStaleReplay(namespace, delayedMs) {
  if (!Number.isFinite(delayedMs) || delayedMs <= 0) return false;
  return delayedMs > maxReplayAgeMs(namespace);
}

export default isStaleReplay;
