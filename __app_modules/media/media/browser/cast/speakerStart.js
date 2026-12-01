// A start sent to a playback-hub speaker (`speaker-<colour>`).
//
// The backend sends a speaker's load as the hub's play command and answers
// as soon as the hub takes it (HubSpeakerLoad.mjs): there is no screen to
// report the play, so no `playback` watchdog step follows. A speaker that is
// off can take 12–60 s to page, switch its light on and cache, so the Media
// app follows the speaker's own fleet snapshot (HubFleetBridge) instead:
//
//   sent, not yet playing          → "Starting on <name>…"
//   the snapshot reads playing     → confirmed (the handle shows its session)
//   60 s after the send, not playing → "Didn't connect" (never retried here;
//                                     Retry is the person's)
//   playing after that             → confirmed after all
//
// Spec: ops:docs/superpowers/specs/2026-12-01-cast-to-hub-speaker-design.md §3.
import { outcomePhase } from './dispatchReducer.js';
import { HUB_SPEAKER_ID_PREFIX } from '../../../../../shared/contracts/media/hubSpeaker.mjs';

export { HUB_SPEAKER_ID_PREFIX };
export const SPEAKER_CONNECT_TIMEOUT_MS = 60_000;
export const SPEAKER_DID_NOT_CONNECT = 'speaker-did-not-connect';
export const SPEAKER_REPORTED_PLAYING = 'speaker-reported-playing';

const START_KINDS = new Set(['play', 'shuffle', 'playNow']);

/** A playback-hub speaker: a `speaker-<colour>` id; a known device must be `type: speaker`. */
export function isHubSpeaker(deviceId, device = null) {
  if (typeof deviceId !== 'string' || !deviceId.startsWith(HUB_SPEAKER_ID_PREFIX)) return false;
  if (deviceId.length === HUB_SPEAKER_ID_PREFIX.length) return false;
  return device == null || device.type === 'speaker';
}

function isSpeakerStart(record) {
  if (!record || record.distance !== 'far') return false;
  if (record.operation === 'add' || !START_KINDS.has(record.kind)) return false;
  return isHubSpeaker(record.targetId ?? record.deviceId);
}

function readsPlaying(entry) {
  if (!entry || entry.offline || entry.isStale) return false;
  return entry.snapshot?.state === 'playing';
}

/** When a waiting speaker start reads "Didn't connect" (ms epoch), or null. */
export function speakerStartDueAt(record) {
  if (!isSpeakerStart(record) || (record.phase ?? outcomePhase(record)) !== 'sent') return null;
  // When the record entered `sent`, stored once by the reducer. Never
  // updatedAt: it moves on every step and would push the deadline back.
  const since = Date.parse(record.sentAt ?? '');
  return Number.isFinite(since) ? since + SPEAKER_CONNECT_TIMEOUT_MS : null;
}

/**
 * What a speaker start resolves to now: 'confirmed', 'timeout', or null (no change).
 * @param {Object} record  outcome record
 * @param {Object|null} entry  the speaker's fleet entry
 * @param {number} nowMs
 */
export function speakerStartResolution(record, entry, nowMs) {
  if (!isSpeakerStart(record)) return null;
  const phase = record.phase ?? outcomePhase(record);
  if (phase === 'sent') {
    // Any play reported after the hub took ours: the hub plays one thing per
    // speaker, and it reports the track, not the playlist that was sent.
    if (readsPlaying(entry)) return 'confirmed';
    const due = speakerStartDueAt(record);
    return due !== null && nowMs >= due ? 'timeout' : null;
  }
  if (phase === 'unconfirmed' && record.reason === SPEAKER_DID_NOT_CONNECT && readsPlaying(entry)) return 'confirmed';
  return null;
}
