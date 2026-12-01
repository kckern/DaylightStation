// frontend/src/modules/Media/cast/castCopy.js
// Human-facing copy for the cast flow. Internal step names, device states,
// and raw ids stop here — everything this module returns is meant to be
// read by a person on a couch, not a developer in a log.

import { isHubSpeaker } from "./speakerStart.js";
import { speakerRefusalText } from "../../../../../shared/contracts/media/hubSpeaker.mjs";

export { speakerRefusalText };

// Wake-and-load steps (WakeAndLoadService.mjs STEPS) → what the user sees.
// Order: power → verify → volume → prepare → prewarm → load (→ playback).
// Wording fits the kind of screen (RELY.2a/AC3): a speaker is never a "TV".
const STEP_LABELS = {
  tv: {
    power: 'Turning on TV…',
    verify: 'Checking the TV…',
  },
  speaker: {
    power: 'Waking the speaker…',
    verify: 'Checking the speaker…',
  },
  screen: {
    power: 'Waking the screen…',
    verify: 'Checking the screen…',
  },
  phone: {
    power: 'Reaching the phone…',
    verify: 'Checking the phone…',
  },
};
const COMMON_STEPS = {
  volume: 'Setting volume…',
  prepare: 'Getting ready…',
  prewarm: 'Loading…',
  load: 'Starting playback…',
  playback: 'Starting playback…',
};

const SPEAKER_TYPES = new Set(['speaker', 'speaker-lane']);
const TV_TYPES = new Set(['shield-tv']);

/**
 * The kind of screen a device is, for wording only: 'tv' | 'speaker' | 'phone' | 'screen'.
 * Unknown devices are a generic screen — never assumed to be a TV.
 */
export function deviceKind(device) {
  const type = typeof device?.type === 'string' ? device.type : '';
  // The household phone app: plays sound on the phone (content_control phone-inbox).
  if (type === 'phone' || device?.content_control?.provider === 'phone-inbox') return 'phone';
  const icon = typeof device?.icon === 'string' ? device.icon.trim() : '';
  if (SPEAKER_TYPES.has(type) || icon === 'speaker' || icon === '🔊') return 'speaker';
  if (TV_TYPES.has(type) || /tv$/i.test(type) || icon === 'tv' || icon === '📺') return 'tv';
  return 'screen';
}

/** Friendly in-progress label for a wake step on a kind of screen. */
export function friendlyStepLabel(step, kind = 'tv') {
  return STEP_LABELS[kind]?.[step] ?? STEP_LABELS.screen[step] ?? COMMON_STEPS[step] ?? 'Working…';
}

/** "Turning on TV" (no ellipsis) — for failure sentences. */
export function friendlyStepPhrase(step, kind = 'tv') {
  const label = STEP_LABELS[kind]?.[step] ?? STEP_LABELS.screen[step] ?? COMMON_STEPS[step];
  return label ? label.replace(/…$/, '') : null;
}

/** What the screen is called in a sentence: "the TV", "the speaker", "the screen". */
export function deviceKindNoun(kind) {
  return kind === 'tv' ? 'TV' : kind === 'speaker' ? 'speaker' : kind === 'phone' ? 'phone' : 'screen';
}

function fmtRemaining(position, duration) {
  if (!(duration > 0)) return null;
  const left = Math.max(0, Math.floor(duration - (position ?? 0)));
  const m = Math.floor(left / 60);
  const s = String(left % 60).padStart(2, '0');
  return `${m}:${s}`;
}

const BUSY_STATES = new Set(['playing', 'paused', 'buffering', 'stalled']);

/**
 * One-line live status for a device tile, from a fleet entry.
 * Returns null when the device has never published state (degrade to
 * showing nothing rather than guessing).
 * @returns {{text: string, tone: 'active'|'idle'|'off'}|null}
 */
export function deviceStatusLine(entry) {
  if (!entry || !entry.snapshot) return null;
  if (entry.offline) return { text: 'Off', tone: 'off' };
  const snap = entry.snapshot;
  const item = snap.currentItem;
  const title = item?.title ?? null;
  if (snap.state === 'paused' && title) {
    return { text: `Paused: ${title}`, tone: 'active' };
  }
  if (BUSY_STATES.has(snap.state) && title) {
    const remaining = fmtRemaining(snap.position, item?.duration);
    return {
      text: `Playing: ${title}${remaining ? ` — ${remaining} left` : ''}`,
      tone: 'active',
    };
  }
  if (snap.state === 'off' || snap.state === 'standby') {
    return { text: 'Off', tone: 'off' };
  }
  return { text: 'Idle', tone: 'idle' };
}

/**
 * The picker row's status word, the same shape on every row: "Asleep",
 * "Playing: <title>", "Paused: <title>", or "Ready" (nothing on, or not yet
 * heard from: a send wakes it either way). Never a countdown, never blank.
 * @returns {{text: string, tone: 'active'|'idle'|'off'}}
 */
export function pickerStatus(entry, device = null) {
  if (entry?.offline || (!entry?.snapshot && device?.state === 'off')) return { text: 'Asleep', tone: 'off' };
  const snap = entry?.snapshot;
  const title = snap?.currentItem?.title ?? null;
  if (snap && title && snap.state === 'paused') return { text: `Paused: ${title}`, tone: 'active' };
  if (snap && title && BUSY_STATES.has(snap.state)) return { text: `Playing: ${title}`, tone: 'active' };
  if (snap && (snap.state === 'off' || snap.state === 'standby')) return { text: 'Asleep', tone: 'off' };
  return { text: 'Ready', tone: 'idle' };
}

const PICKER_WAKE_STEPS = new Set(['power', 'verify']);

/**
 * Addendum item 2 (2026-11-26): a Play on… row's whole state — Asleep, Waking
 * up… / Starting… with a busy spinner while a start is in flight there,
 * ✓ Playing this, or the plain status. A row that a tap could not improve is
 * disabled and says why in its own status line.
 * @param {{ entry: Object|null, device: Object|null, starting: Object|null, sourceContentId: string|null }} p
 *   `starting` is the in-flight outcome record for this screen, if any.
 * @returns {{ text: string, tone: 'active'|'idle'|'off'|'busy', busy: boolean, playingThis: boolean, disabled: boolean }}
 */
export function pickerRowState({ entry = null, device = null, starting = null, sourceContentId = null } = {}) {
  const plain = pickerStatus(entry, device);
  if (starting) {
    const last = starting.steps?.[starting.steps.length - 1]?.step ?? null;
    const waking = PICKER_WAKE_STEPS.has(last) || (!last && plain.tone === 'off');
    const title = starting.item?.title ?? starting.title ?? null;
    return {
      text: waking ? 'Waking up…' : (title ? `Starting ${title}…` : 'Starting…'),
      tone: 'busy', busy: true, playingThis: false, disabled: true,
    };
  }
  // A phone is only reachable while its app listens (open, or playing); closed, a play would
  // sit unheard and be withdrawn. Say how to make it listen, and don't offer the tap.
  if (deviceKind(device) === 'phone' && (!entry || entry.offline || entry.isStale)) {
    return { text: 'Open the app on the phone to play here', tone: 'off', busy: false, playingThis: false, disabled: true };
  }
  const snap = entry?.offline ? null : entry?.snapshot;
  const current = snap?.currentItem?.contentId ?? null;
  if (sourceContentId && current === sourceContentId && BUSY_STATES.has(snap.state)) {
    return {
      text: snap.state === 'paused' ? 'Paused on this' : 'Playing this',
      tone: 'active', busy: false, playingThis: true, disabled: true,
    };
  }
  return { ...plain, busy: false, playingThis: false, disabled: false };
}

/**
 * Is this device mid-something a cast would steamroll?
 * Only answers when a snapshot exists — no snapshot means "unknown",
 * and unknown must not warn (returns null).
 * @returns {{phrase: string}|null} e.g. { phrase: 'playing Bluey' }
 */
export function describeBusy(entry) {
  const snap = entry?.snapshot;
  if (!snap || entry.offline) return null;
  const title = snap.currentItem?.title ?? null;
  if (!title || !BUSY_STATES.has(snap.state)) return null;
  return { phrase: snap.state === 'paused' ? `paused on ${title}` : `playing ${title}` };
}

/**
 * RELY.5a: a held video is waiting for its FILE only when the hold came from a
 * refused source (`source-unavailable`, or its gave-up at the wait cap). A hold
 * after the stall ladder or an unplayable stream ("media-error-unplayable",
 * "early-eof", …) is on a file the backend called readable: nobody is
 * repairing anything, so it must not say so.
 */
export function heldForFileRepair(reason) {
  return !reason || /^source-unavailable/.test(String(reason));
}

/** Why a press never reached the screen: "The TV did not turn on". */
export function notSentReason(d, kind) {
  const noun = deviceKindNoun(kind);
  if (d?.failedStep === 'power' || d?.failedStep === 'verify') return `The ${noun} did not turn on`;
  if (d?.failedStep === 'input') return `The ${noun}'s remote input is not ready`;
  return `The ${noun} isn't connected`;
}

/**
 * Addendum item 3: the reason a start on a screen failed, in words, or null.
 * not-sent → what kept it from reaching the screen; failed → the step it
 * stopped at; unconfirmed → the screen never reported it playing.
 */
/**
 * Why a play to a playback-hub speaker was refused, in words: the backend's
 * (the hub's own message, or the plain text for its code), and never a bare
 * reason code. Null for anything that is not a hub speaker.
 */
export function speakerRefusal(d) {
  if (!isHubSpeaker(d?.targetId ?? d?.deviceId)) return null;
  const error = typeof d?.error === 'string' && d.error && d.error !== 'unknown' ? d.error : null;
  if (error && !speakerRefusalText(error)) return error;
  return speakerRefusalText(error ?? d?.refusal) ?? speakerRefusalText(d?.refusal) ?? null;
}

export function failureReason(d, phase, kind) {
  if (phase === 'failed' || phase === 'not-sent') {
    const refusal = speakerRefusal(d);
    if (refusal) return refusal;
  }
  if (phase === 'not-sent') return notSentReason(d, kind);
  if (phase === 'unconfirmed') return 'it never reported playing';
  const phrase = friendlyStepPhrase(d?.failedStep, kind);
  if (phrase) return `Stopped while ${phrase.charAt(0).toLowerCase()}${phrase.slice(1)}`;
  return typeof d?.error === 'string' && d.error && d.error !== 'unknown' ? d.error : null;
}

export default { pickerRowState, notSentReason, failureReason, friendlyStepLabel, friendlyStepPhrase, deviceKind, deviceKindNoun, deviceStatusLine, pickerStatus, describeBusy };
