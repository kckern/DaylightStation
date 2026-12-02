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
 *   still the sheet; a SchoolCalc result record (`sch:r1:`, class
 *   `school-record`) is still the result. These act for ten minutes — long enough to cover a deploy
 *   (about a minute of downtime, plus a slow boot) with plenty of margin, short
 *   enough that a scan held through a long outage does not surface into a
 *   different session an hour later.
 * - LIVE ACTIONS do not. "Play this", a screen command, a bank redemption, or
 *   a school console token (`sch:` other than `sch:r1:` — select a unit, play
 *   or pause the lesson media, next subject, print a document) answer someone
 *   standing at a screen. Minutes later they have walked away,
 *   and a film starting by itself is a fault, not a delivery. They act for a
 *   few seconds of slack only.
 * - A scale composition card (`nutrition`) is tied to the live weight on the
 *   pan, so it gets the scale's own outage limit (two minutes, the firmware's
 *   `PENDING_EVENT_TTL_MS`).
 *
 * The key is the scan's REPLAY CLASS: its namespace, except that `school` is
 * split by prefix (see `replayClassOf`).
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
  'school-record': 10 * MINUTE,
  school: 30 * SECOND,
  product: 10 * MINUTE,
  nutrition: 2 * MINUTE,
  economy: 1 * MINUTE,
  content: 30 * SECOND,
  command: 30 * SECOND,
});

/**
 * The policy key for a scan. A `school` scan is a live console action unless
 * it is a SchoolCalc result record (`sch:r1:`), which is a record.
 * @param {string} namespace
 * @param {string} [raw] the scan's code
 */
export function replayClassOf(namespace, raw) {
  if (namespace === 'school' && typeof raw === 'string' && raw.startsWith('sch:r1:')) return 'school-record';
  return namespace;
}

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
