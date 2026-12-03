// peek/intentControls.js
// One place for what each screen control is to the intent store
// (peek/intent.js): where a report keeps its value (`read`), when that value
// is the one asked for (`matches`, the control's tolerance) and the words for
// its gap (`words`, naming the screen: "Office is still paused").
//
//   store.open(deviceId, control, { ...CONTROL_SPECS[control], value, send })
//
// Plus Ser (`serialize`): per screen and control, one send in flight; of the
// presses made meanwhile only the newest is sent once it settles, and one
// older than INTENT_SER_DROP_MS is dropped (the intent then reads "Too slow to
// send; try again"). Used for play/pause, volume and toggles.
//
// Wired so far: seek, playState, stop, music (the music behind a slideshow, its
// play/pause), musicTrack (its Next song), volume, shuffle, repeat, the
// session toggles (toggle:stopAfterCurrent, toggle:addOnly), sleep,
// endOfQueue, item (Next, Previous, a queue jump, the countdown's Play now)
// and countdown (its Cancel), queue (Move up / down, Remove, Clear), tracks
// (audio / subtitles), quality, and a note's Put it back (`putBack:<noteId>`,
// see `controlSpec`). Later controls add their entries here in the same shape.
// A screen's notes end an open intent as Changed elsewhere ("Changed by
// <who>"): which controls each note kind changed is NOTE_CONTROLS.
import { INTENT_SER_DROP_MS, INTENT_SEND_DROPPED, seekMatches } from "./intent.js";
import { formatTime } from "../shell/formatTime.js";
import { ADD_ONLY_COPY } from "../controller/addOnlyCopy.js";
import { reorder as reorderQueue, remove as removeFromQueue, clear as clearQueue } from "../session/queueOps.js";
import { SUBTITLES_OFF } from '@shared-contracts/media/playerFeatures.mjs';
import { normalizePlaybackQuality } from '@shared-contracts/media/playbackQuality.mjs';
import { getDeviceId } from "../../../../../frontend/src/lib/deviceIdentity.js";

/** States a screen passes through on its way to playing. */
const PLAYING_STATES = new Set(['playing', 'buffering', 'loading', 'stalled']);
const STOPPED_STATES = new Set(['stopped', 'idle']);
/** Volume's tolerance (Tol): a report within this of the asked level meets it. */
export const VOLUME_TOLERANCE = 2;

/** A reported state as play/pause sees it: the in-between states count as playing. */
export function playStateOf(state) {
  return PLAYING_STATES.has(state) ? 'playing' : state;
}

/** Equal, with buffering / loading / stalled counting as playing. */
export function playStateMatches(actual, target) {
  return actual != null && playStateOf(actual) === target;
}

const playWords = (what = (screen) => screen) => ({
  pending: ({ value, screen }) => (value === 'paused' ? `Pausing ${what(screen)}…` : `Resuming ${what(screen)}…`),
  contradicted: ({ value, actual, screen }) => {
    const now = playStateOf(actual);
    if (value === 'playing') return now === 'paused' ? `${what(screen)} is still paused` : `${what(screen)} didn't resume`;
    return now === 'playing' ? `${what(screen)} is still playing` : `${what(screen)} didn't pause`;
  },
});

const equal = (actual, target) => actual !== undefined && actual === target;
const boolOf = (v) => (typeof v === 'boolean' ? v : undefined);
const onOff = (on) => (on ? 'on' : 'off');

/** A boolean session toggle published in `snapshot.controls[key]`, named `label`. */
const sessionToggle = (key, label) => Object.freeze({
  read: (snap) => boolOf(snap?.controls?.[key]),
  matches: equal,
  words: Object.freeze({
    pending: ({ value, screen }) => `Turning ${label} ${onOff(value)} for ${screen}…`,
    contradicted: ({ screen }) => `${screen} didn't change ${label}`,
  }),
});

/**
 * Sleep as the intent store sees it: `{ mode: 'minutes', minutes }`,
 * `{ mode: 'atEnd' }`, or null (no timer). A published minutes timer without
 * `minutes` is read from its seconds left.
 */
export function sleepOf(timer) {
  if (timer === null) return null;
  if (!timer || typeof timer !== 'object') return undefined;
  if (timer.mode === 'atEnd') return { mode: 'atEnd' };
  if (timer.mode !== 'minutes') return undefined;
  const minutes = Number.isFinite(timer.minutes) ? timer.minutes
    : Number.isFinite(timer.remainingSeconds) ? Math.round(timer.remainingSeconds / 60) : null;
  // Neither: nothing to compare, so it neither closes nor contradicts.
  return minutes == null ? undefined : { mode: 'minutes', minutes };
}

/** Sleep's tolerance: the same mode, and for minutes within one minute. */
export function sleepMatches(actual, target) {
  if (target === null) return actual === null;
  if (!actual || !target || actual.mode !== target.mode) return false;
  if (target.mode !== 'minutes') return true;
  return Number.isFinite(actual.minutes) && Math.abs(actual.minutes - target.minutes) <= 1;
}

// ── The item (Next, Previous, a queue jump, the countdown's Play now) ──────

/**
 * The current item as the item intent compares it, null when nothing is
 * current. A screen publishes `currentItem` without its queueItemId
 * (playerSessionBridge's normalizePlayableItem), so it is read from the
 * current queue row when that row holds the same content.
 */
export function itemOf(snap) {
  if (!snap) return undefined;
  const item = snap.currentItem;
  if (!item) return null;
  const own = typeof item.queueItemId === 'string' && item.queueItemId ? item.queueItemId : null;
  const row = Array.isArray(snap.queue?.items) ? snap.queue.items[snap.queue.currentIndex] : null;
  const fromRow = row && row.contentId === item.contentId && typeof row.queueItemId === 'string' && row.queueItemId
    ? row.queueItemId : null;
  return {
    queueItemId: own ?? fromRow,
    contentId: item.contentId ?? null,
    title: item.title ?? item.contentId ?? null,
  };
}

/**
 * The item's tolerance: the queue item asked for; when the asked one is not
 * known (a shuffled Next, the end of the list), any item but the one it
 * stepped from. A duration or picture arriving for the old item is neither.
 */
export function itemMatches(actual, target) {
  if (!actual || !target) return false;
  if (target.queueItemId != null) return actual.queueItemId === target.queueItemId;
  if (target.contentId != null && actual.contentId !== target.contentId) return false;
  if (target.fromQueueItemId != null) return actual.queueItemId !== target.fromQueueItemId;
  return target.fromContentId != null && actual.contentId !== target.fromContentId;
}

const itemsOf = (snap) => (Array.isArray(snap?.queue?.items) ? snap.queue.items : []);

/**
 * The item intent's value for a queue entry (or a `{ queueItemId, contentId,
 * title }` like a countdown's next), stepping from `from` (default: what the
 * screen reports now).
 */
export function itemTarget(entry, snap, from = itemOf(snap)) {
  return {
    queueItemId: entry?.queueItemId ?? null,
    contentId: entry?.contentId ?? null,
    title: entry?.title ?? entry?.contentId ?? null,
    fromQueueItemId: from?.queueItemId ?? null,
    fromContentId: from?.contentId ?? null,
  };
}

/**
 * The item a Next (`dir` 1) or a Previous (-1) from `fromQueueItemId` asks
 * for, the way the screen advances (session/advancement.js): its plan when it
 * published one, an Up Next item, else the next in the list, wrapping only
 * under repeat all; Previous never wraps. A shuffled Next without a plan
 * cannot be known: the target is then null and the intent means "not the old
 * one".
 */
export function stepItemTarget(snap, fromQueueItemId, dir) {
  const items = itemsOf(snap);
  const fromIndex = fromQueueItemId != null
    ? items.findIndex((it) => it?.queueItemId === fromQueueItemId)
    : (snap?.queue?.currentIndex ?? -1);
  const fromEntry = fromIndex >= 0 ? items[fromIndex] : null;
  const from = {
    queueItemId: fromQueueItemId ?? fromEntry?.queueItemId ?? null,
    contentId: fromEntry?.contentId ?? snap?.currentItem?.contentId ?? null,
  };
  let next = null;
  if (fromIndex >= 0) {
    if (dir < 0) {
      next = items[fromIndex - 1] ?? null;
    } else {
      const order = snap?.queue?.executionOrder;
      const planAt = Array.isArray(order) ? order.indexOf(from.queueItemId) : -1;
      if (planAt >= 0) {
        next = items.find((it) => it?.queueItemId === order[planAt + 1]) ?? null;
      } else if (items[fromIndex + 1]?.priority === 'upNext') {
        next = items[fromIndex + 1];
      } else if (!snap?.config?.shuffle) {
        next = items[fromIndex + 1] ?? (snap?.config?.repeat === 'all' && items.length > 1 ? items[0] : null);
      }
    }
  }
  return itemTarget(next, snap, from);
}

/**
 * The queue row a surface marks as now playing: the item asked for while its
 * intent is open and known, else the screen's own current index.
 */
export function shownQueueIndex(snap, itemView) {
  const reported = snap?.queue?.currentIndex ?? -1;
  const asked = itemView?.showIntent ? itemView.value?.queueItemId : null;
  if (asked == null) return reported;
  const index = itemsOf(snap).findIndex((it) => it?.queueItemId === asked);
  return index >= 0 ? index : reported;
}

// ── The queue's order (Move up / Move down, Remove, Clear) ─────────────────

const EMPTY_QUEUE = Object.freeze({ items: Object.freeze([]), currentIndex: -1, upNextCount: 0 });

/**
 * The screen's queue as the queue intent compares it: `snapshot.queue`
 * (`{ items, currentIndex, upNextCount, executionOrder? }`), an empty one when
 * a screen publishes none.
 */
export function queueOf(snap) {
  if (!snap) return undefined;
  return Array.isArray(snap.queue?.items) ? snap.queue : EMPTY_QUEUE;
}

const idsOf = (queue) => (Array.isArray(queue?.items) ? queue.items.map((it) => it?.queueItemId ?? null) : null);

/**
 * The queue's tolerance: the same queue item ids in the same order. (The
 * screen's ack carries no queue revision, so the order is compared alone; the
 * store already ignores a report before the ack or stamped before `appliedAt`.)
 */
export function queueMatches(actual, target) {
  const a = idsOf(actual);
  const t = idsOf(target);
  return !!a && !!t && a.length === t.length && a.every((id, i) => id === t[i]);
}

/**
 * The queue a Move / Remove / Clear asks for, computed from `base` (the open
 * queue intent's value, else the reported queue) with the screen's own queue
 * operations (session/queueOps.js), so the shown order is the one the screen
 * will publish. `edit`: `{ kind: 'reorder', from, to }` or `{ kind: 'reorder',
 * items }`, `{ kind: 'remove', queueItemId }`, `{ kind: 'clear' }`.
 */
export function queueEditTarget(snap, base, edit) {
  const from = { ...(snap ?? {}), queue: { ...(base ?? queueOf(snap) ?? EMPTY_QUEUE) } };
  from.queue.items = [...(from.queue.items ?? [])];
  let next;
  if (edit?.kind === 'reorder') next = reorderQueue(from, edit);
  else if (edit?.kind === 'remove') next = removeFromQueue(from, edit.queueItemId);
  else if (edit?.kind === 'clear') next = clearQueue(from);
  else return from.queue;
  // `edited`: the row the person moved or removed, for the surface's intent ring.
  return { ...next.queue, edited: edit.kind === 'clear' ? null : (edit.queueItemId ?? edit.from ?? null) };
}

// ── Audio / subtitle tracks, playback quality, a note's Put it back ───────

/**
 * The selected tracks as the tracks intent compares them: `{ audio, subtitle }`
 * from `controls.tracks.selected` (subtitles off is `subtitle: null`), null
 * when the item has no tracks, undefined when there is nothing to compare
 * (no controls, or tracks published for another item).
 */
export function tracksOf(snap) {
  if (!snap?.controls) return undefined;
  const tracks = snap.controls.tracks;
  if (!tracks) return null;
  const contentId = snap.currentItem?.contentId;
  if (tracks.contentId && contentId && tracks.contentId !== contentId) return undefined;
  const selected = tracks.selected ?? {};
  return { audio: selected.audio ?? null, subtitle: selected.subtitle ?? null };
}

/** The tracks' tolerance: equal on each id the target names. */
export function tracksMatches(actual, target) {
  if (!actual || !target) return false;
  return Object.keys(target).every((key) => (actual[key] ?? null) === target[key]);
}

/**
 * The tracks intent's value after a press: the open ask (`asked`, else none)
 * with this press's ids over it, so a subtitle pick and then an audio pick
 * both show. Off is null, as the screen publishes it.
 */
export function tracksAsked(asked, { audio, subtitle } = {}) {
  const next = { ...(asked ?? {}) };
  if (audio !== undefined) next.audio = audio;
  if (subtitle !== undefined) next.subtitle = subtitle === SUBTITLES_OFF ? null : subtitle;
  return next;
}

/** `controls.tracks` as a surface draws it: the asked ids over the published selection while open. */
export function shownTracks(tracks, intent) {
  if (!tracks || !intent?.showIntent || !intent.value) return tracks ?? null;
  return { ...tracks, selected: { ...(tracks.selected ?? {}), ...intent.value } };
}

const TRACK_REFUSALS = Object.freeze({
  UNKNOWN_TRACK: (screen) => `That track isn't available on ${screen}`,
  NO_PLAYBACK: (screen) => `Nothing is playing on ${screen}`,
});

/**
 * The playing item's quality (`{ maxResolution?, maxVideoBitrate?, transcode?,
 * adaptive? }`): playerSessionBridge's normalizePlayableItem spreads these
 * onto `currentItem`, with `qualityOverrides` once a change replaced them.
 * Null with nothing playing; undefined when there is nothing to compare.
 */
export function qualityOf(snap) {
  if (!snap) return undefined;
  const item = snap.currentItem;
  if (!item) return null;
  try {
    return normalizePlaybackQuality(item.qualityOverrides ?? item);
  } catch {
    return undefined;
  }
}

/** Quality's tolerance: the same fields with the same values. */
export function qualityMatches(actual, target) {
  if (!actual || !target) return false;
  const a = Object.keys(actual);
  const t = Object.keys(target);
  return a.length === t.length && t.every((key) => actual[key] === target[key]);
}

const QUALITY_REFUSALS = Object.freeze({
  QUALITY_UNSUPPORTED: (screen) => `${screen} can't change the quality of this`,
  PLAYBACK_CHANGED: (screen) => `${screen} has moved on to something else`,
});

export const PUT_BACK_PREFIX = 'putBack:';

/**
 * Why a screen refused a Put it back, by the ack's code (the screen's own
 * error text is "Nothing to put back"): one source for the intent's words,
 * the Remote's outcome and the house row's (house/screenActions.js).
 */
export const PUT_BACK_REASONS = Object.freeze({
  PUT_BACK_UNAVAILABLE: 'Something newer is playing there, or it was too long ago',
});
const lowerFirst = (text) => text.charAt(0).toLowerCase() + text.slice(1);

/**
 * A note's Put it back, control `putBack:<noteId>`: `false` asked (the offer
 * gone), met once that note no longer offers it. A screen keeps the note
 * after putting it back and publishes its `putBack` as null
 * (screenSessionControls), or drops the note when it ages out; either is
 * "gone". Single-shot: no Ser.
 */
export function putBackSpec(noteId) {
  return Object.freeze({
    read: (snap) => {
      if (!snap?.controls) return undefined;
      const notes = Array.isArray(snap.controls.notes) ? snap.controls.notes : [];
      return notes.some((note) => note?.id === noteId && !!note.putBack);
    },
    matches: equal,
    words: Object.freeze({
      pending: ({ screen }) => `Putting it back on ${screen}…`,
      contradicted: ({ screen, code }) => (PUT_BACK_REASONS[code]
        ? `Can't put it back on ${screen}: ${lowerFirst(PUT_BACK_REASONS[code])}`
        : `${screen} didn't put it back`),
    }),
  });
}

/**
 * Which controls each kind of screen note changed (Changed elsewhere). A
 * screen writes a note (`snapshot.controls.notes`, screenSessionControls.js)
 * only for a remote command that paused, stopped, replaced or moved its
 * playback; the note names who (`origin`, `label`) and when (`at`, the
 * screen's clock) but not the control, so each kind maps to the controls it
 * can only have changed. A queue move or remove, a volume, a toggle or a
 * seek from another sender writes no note, so those controls never read
 * "Changed by": their intents end as the report says ("didn't take that
 * change") or close if the report matches. A "Shown briefly" note changes
 * nothing for good (the programme returns itself) and maps to nothing.
 */
export const NOTE_CONTROLS = Object.freeze({
  paused: Object.freeze(['playState']),
  stopped: Object.freeze(['playState', 'item', 'queue']),
  moved: Object.freeze(['playState', 'item', 'queue']),
  replaced: Object.freeze(['playState', 'stop', 'item', 'queue']),
});

const LABEL_WHO = /^\S+ by (.+)$/;

/**
 * Who the note says changed it: the name in its label ("Paused by Living
 * Room TV": the screen's own cleaned-up name, never a raw id), else the
 * origin's name. Null when neither says (the store words it "someone else").
 */
export function noteWho(note) {
  const fromLabel = typeof note?.label === 'string' ? LABEL_WHO.exec(note.label.trim())?.[1] : null;
  if (fromLabel) return fromLabel;
  const name = typeof note?.origin?.name === 'string' ? note.origin.name.trim() : '';
  return name || null;
}

/**
 * This device's origin ids as a screen's notes can record them: the command
 * origin this browser sends, and the `X-Daylight-Device` header id
 * (`getDeviceId`), which the backend puts in the note's origin ahead of the
 * body's (on a rendered fleet screen that is `fleet:<name>`). The intent
 * store's `selfIds`: this device's own notes never read "Changed by".
 */
export function selfOriginIds(...ids) {
  let header = null;
  try { header = getDeviceId(); } catch { /* no identity */ }
  return [...new Set([...ids, header].filter((id) => typeof id === 'string' && id.length > 0))];
}

/**
 * A snapshot's notes as the intent store's Changed elsewhere reads them
 * (createIntentStore `elsewhere`): `{ key, controls, origin, at }`, newest
 * first. `key` changes when a note groups a further press (count, at), so a
 * repeat by the same sender counts as new.
 */
export function elsewhereNotes(snap) {
  const notes = Array.isArray(snap?.controls?.notes) ? snap.controls.notes : [];
  const out = [];
  for (const note of notes) {
    const controls = NOTE_CONTROLS[note?.kind];
    if (!controls || typeof note.id !== 'string') continue;
    out.push({
      key: `${note.id}|${note.count ?? 1}|${note.at ?? ''}`,
      controls,
      origin: { ...(note.origin && typeof note.origin === 'object' ? note.origin : {}), name: noteWho(note) },
      at: note.at ?? null,
    });
  }
  return out;
}

/**
 * A seek's target, kept within the current item. A ±10 s passes the drawn
 * position (the held target counted on while the target plays, else its
 * clock) plus the step, so a screen's Remote and another browser step alike.
 */
export function seekTarget(snap, seconds) {
  const duration = snap?.currentItem?.duration;
  const upper = Number.isFinite(duration) && duration > 0 ? duration : Infinity;
  return Math.min(upper, Math.max(0, Number(seconds) || 0));
}

export const CONTROL_SPECS = Object.freeze({
  /** A seek (or a ±10 s step): seconds, met within ±3 s or past it by the play since (seekMatches). */
  seek: Object.freeze({
    read: (snap) => (Number.isFinite(snap?.position) ? snap.position : undefined),
    matches: seekMatches,
    ctx: (snap) => ({
      playing: snap?.state === 'playing',
      rate: Number.isFinite(snap?.config?.playbackRate) && snap.config.playbackRate > 0 ? snap.config.playbackRate : 1,
    }),
    words: Object.freeze({
      pending: ({ value }) => `Seeking to ${formatTime(value)}…`,
      contradicted: ({ value, screen }) => `${screen} didn't move to ${formatTime(value)}`,
    }),
  }),
  /** Play / pause: `'playing' | 'paused'`. */
  playState: Object.freeze({
    read: (snap) => snap?.state ?? undefined,
    matches: playStateMatches,
    words: Object.freeze(playWords()),
  }),
  /** Stop: `true`, met when nothing is current or the screen says stopped / idle. */
  stop: Object.freeze({
    read: (snap) => (snap ? (!snap.currentItem || STOPPED_STATES.has(snap.state)) : undefined),
    matches: (actual, target) => actual === target,
    words: Object.freeze({
      pending: ({ screen }) => `Stopping ${screen}…`,
      contradicted: ({ screen }) => `${screen} didn't stop`,
    }),
  }),
  /** Volume, 0–100: met within ±2 of the asked level (`snapshot.config.volume`). */
  volume: Object.freeze({
    read: (snap) => (Number.isFinite(snap?.config?.volume) ? snap.config.volume : undefined),
    matches: (actual, target) => Number.isFinite(actual) && Math.abs(actual - target) <= VOLUME_TOLERANCE,
    words: Object.freeze({
      pending: ({ value, screen }) => `Setting ${screen}'s volume to ${value}%…`,
      contradicted: ({ screen }) => `${screen}'s volume didn't change`,
    }),
  }),
  /** The music behind a slideshow, play / pause (`snapshot.controls.musicBehind.state`). */
  music: Object.freeze({
    read: (snap) => snap?.controls?.musicBehind?.state ?? undefined,
    matches: playStateMatches,
    words: Object.freeze(playWords((screen) => `the music on ${screen}`)),
  }),
  /** Shuffle, `true | false` (`snapshot.config.shuffle`); equal. */
  shuffle: Object.freeze({
    read: (snap) => boolOf(snap?.config?.shuffle),
    matches: equal,
    words: Object.freeze({
      pending: ({ value, screen }) => `Turning shuffle ${onOff(value)} for ${screen}…`,
      contradicted: ({ screen }) => `${screen} didn't change shuffle`,
    }),
  }),
  /** Repeat, `'off' | 'all' | 'one'` (`snapshot.config.repeat`); equal. The cycle steps from `valueOr`. */
  repeat: Object.freeze({
    read: (snap) => (typeof snap?.config?.repeat === 'string' ? snap.config.repeat : undefined),
    matches: equal,
    words: Object.freeze({
      pending: ({ value, screen }) => (value === 'off' ? `Turning repeat off for ${screen}…` : `Setting ${screen} to repeat ${value}…`),
      contradicted: ({ screen }) => `${screen} didn't change repeat`,
    }),
  }),
  /** Stop after this one (`snapshot.controls.stopAfterCurrent`); equal. */
  'toggle:stopAfterCurrent': sessionToggle('stopAfterCurrent', 'Stop after this one'),
  /** Add only, in a person's words "Queue what others send" (`snapshot.controls.addOnly`); equal. */
  'toggle:addOnly': sessionToggle('addOnly', ADD_ONLY_COPY.label),
  /** The sleep timer (`snapshot.controls.sleepTimer`, see `sleepOf`); mode equal, minutes ±1. */
  sleep: Object.freeze({
    read: (snap) => (snap?.controls ? sleepOf(snap.controls.sleepTimer ?? null) : undefined),
    matches: sleepMatches,
    words: Object.freeze({
      pending: ({ value, screen }) => (value == null ? `Turning off ${screen}'s sleep timer…`
        : value.mode === 'atEnd' ? `Setting ${screen} to sleep at the end of this item…`
          : `Setting ${screen} to sleep in ${value.minutes} minutes…`),
      contradicted: ({ screen }) => `${screen}'s sleep timer didn't change`,
    }),
  }),
  /** What happens when the queue ends (`snapshot.controls.endOfQueue`); equal. */
  endOfQueue: Object.freeze({
    read: (snap) => (typeof snap?.controls?.endOfQueue === 'string' ? snap.controls.endOfQueue : undefined),
    matches: equal,
    words: Object.freeze({
      pending: ({ screen }) => `Setting what ${screen} does when the queue ends…`,
      contradicted: ({ screen }) => `${screen} didn't change what happens when the queue ends`,
    }),
  }),
  /**
   * The item playing: `{ queueItemId|null, contentId, title, fromQueueItemId,
   * fromContentId }` (itemTarget / stepItemTarget; tolerance itemMatches).
   * Next and Previous step from `valueOr('item', …)`. When the item changes
   * the controller resets the old item's seek, tracks and quality intents.
   */
  item: Object.freeze({
    read: itemOf,
    matches: itemMatches,
    words: Object.freeze({
      pending: ({ value, screen }) => (value?.title ? `Starting ${value.title}…` : `Starting the next item on ${screen}…`),
      contradicted: ({ value, actual, screen }) => (actual?.title ? `${screen} stayed on ${actual.title}`
        : `${screen} didn't start ${value?.title ?? 'the next item'}`),
    }),
  }),
  /** The next-episode countdown's Cancel: `false` (gone), met once `controls.countdown` is null. */
  countdown: Object.freeze({
    read: (snap) => (snap?.controls ? !!snap.controls.countdown : undefined),
    matches: equal,
    words: Object.freeze({
      pending: ({ screen }) => `Cancelling the countdown on ${screen}…`,
      contradicted: ({ screen }) => `${screen} didn't cancel the countdown`,
    }),
  }),
  /**
   * The music behind's Next song: `{ fromTrack }`, met by any other track
   * title (which song comes next is the playlist's to pick).
   */
  musicTrack: Object.freeze({
    read: (snap) => {
      if (!snap?.controls) return undefined;
      return snap.controls.musicBehind?.trackTitle ?? null;
    },
    matches: (actual, target) => actual != null && actual !== target?.fromTrack,
    words: Object.freeze({
      pending: ({ screen }) => `Skipping to the next song on ${screen}…`,
      contradicted: ({ value, screen }) => `${screen} stayed on ${value?.fromTrack ?? 'the same song'}`,
    }),
  }),
  /**
   * The queue's order after a Move, Remove or Clear: the asked queue
   * (`queueEditTarget`), met by a report with the same ids in the same order
   * (`queueMatches`). Each edit steps from `valueOr('queue', …)` and each is
   * sent (no Ser drop: every move counts).
   */
  queue: Object.freeze({
    read: queueOf,
    matches: queueMatches,
    words: Object.freeze({
      pending: ({ screen }) => `Changing ${screen}'s queue…`,
      contradicted: ({ screen }) => `${screen} didn't take that change`,
    }),
  }),
  /**
   * The audio and subtitle tracks: the ids asked for, `{ audio?, subtitle? }`
   * (`tracksAsked`; subtitles off is null), met when `controls.tracks.selected`
   * has each of them (`tracksMatches`). Reset when the item changes. A
   * refusal says why (the ack's code, e.g. UNKNOWN_TRACK).
   */
  tracks: Object.freeze({
    read: tracksOf,
    matches: tracksMatches,
    words: Object.freeze({
      pending: ({ value, screen }) => {
        const audio = value?.audio !== undefined;
        const subtitle = value?.subtitle !== undefined;
        if (audio && subtitle) return `Changing ${screen}'s audio and subtitles…`;
        return audio ? `Changing ${screen}'s audio…` : `Changing ${screen}'s subtitles…`;
      },
      contradicted: ({ screen, code }) => TRACK_REFUSALS[code]?.(screen) ?? `${screen} didn't take that change`,
    }),
  }),
  /**
   * Playback quality: the normalized quality asked for, met when the current
   * item reports the same (`qualityOf`, `qualityMatches`). Reset when the
   * item changes.
   */
  quality: Object.freeze({
    read: qualityOf,
    matches: qualityMatches,
    words: Object.freeze({
      pending: ({ screen }) => `Changing ${screen}'s playback quality…`,
      contradicted: ({ screen, code }) => QUALITY_REFUSALS[code]?.(screen) ?? `${screen}'s playback quality didn't change`,
    }),
  }),
});

/** The spec for a control name, including the per-note `putBack:<noteId>`. */
export function controlSpec(control) {
  if (typeof control === 'string' && control.startsWith(PUT_BACK_PREFIX)) {
    return putBackSpec(control.slice(PUT_BACK_PREFIX.length));
  }
  return CONTROL_SPECS[control];
}

function droppedError() {
  const error = new Error('intent-send-dropped');
  error.code = INTENT_SEND_DROPPED;
  return error;
}

/**
 * Ser. `serialize(deviceId, control, fn)` runs `fn` (the send) at once when
 * nothing is in flight for that screen and control, and returns its promise.
 * Otherwise the press waits; a newer press replaces it (the replaced one
 * resolves `{ ok: true, superseded: true }`, its intent already superseded).
 */
export function createSerializer({ nowFn = () => Date.now(), dropAfterMs = INTENT_SER_DROP_MS } = {}) {
  const lanes = new Map();

  function serialize(deviceId, control, fn) {
    const key = `${deviceId}\u0000${control}`;
    let lane = lanes.get(key);
    if (!lane) {
      lane = { busy: false, queued: null };
      lanes.set(key, lane);
    }
    const next = () => {
      const job = lane.queued;
      lane.queued = null;
      lane.busy = false;
      if (!job) return;
      if (nowFn() - job.at > dropAfterMs) { job.reject(droppedError()); return; }
      start(job.fn).then(job.resolve, job.reject);
    };
    const start = (send) => {
      lane.busy = true;
      let pending;
      try { pending = Promise.resolve(send()); } catch (error) { pending = Promise.reject(error); }
      pending.then(next, next);
      return pending;
    };
    if (!lane.busy) return start(fn);
    lane.queued?.resolve({ ok: true, superseded: true });
    return new Promise((resolve, reject) => { lane.queued = { fn, at: nowFn(), resolve, reject }; });
  }

  /**
   * Drop the press waiting in a lane (it resolves as superseded, never sent);
   * the one in flight is left to settle. A Stop calls this for play/pause, so
   * a Resume queued behind a Pause cannot go out after the Stop.
   */
  serialize.cancel = (deviceId, control) => {
    const lane = lanes.get(`${deviceId}\u0000${control}`);
    const job = lane?.queued;
    if (!job) return;
    lane.queued = null;
    job.resolve({ ok: true, superseded: true });
  };

  return serialize;
}

/** The shared Ser for callers without their own (one lane per screen and control; `serialize.cancel`). */
export const serialize = createSerializer();

export default CONTROL_SPECS;
