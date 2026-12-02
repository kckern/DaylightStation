import { isSessionState, isRepeatMode } from './commands.mjs';
import { validatePlaybackOwnerSessionSnapshot } from './playback-owner.mjs';
import { validateSessionControls } from './sessionControls.mjs';
import { shareShapeErrors } from './shareRef.mjs';

const FORMATS = new Set([
  'video', 'dash_video', 'hls_video', 'audio', 'singalong', 'readalong',
  'readable_paged', 'readable_flow', 'app', 'image', 'composite',
  // An emulated game session surfaced on a device. Distinct from 'app': the
  // fleet view renders it like any other content on any other device, which is
  // the point — a device playing a game and a device playing a video are the
  // same concept.
  'game',
]);

const isStr   = (v) => typeof v === 'string' && v.length > 0;
const isNum   = (v) => typeof v === 'number' && Number.isFinite(v);
const isBool  = (v) => typeof v === 'boolean';
const isInt0  = (v) => isNum(v) && Number.isInteger(v) && v >= 0;
const inRange = (v, lo, hi) => isNum(v) && v >= lo && v <= hi;

function result(errors) {
  return { valid: errors.length === 0, errors };
}

export function validatePlayableItem(obj) {
  const e = [];
  if (!obj || typeof obj !== 'object') return result(['PlayableItem: not an object']);
  if (!isStr(obj.contentId)) e.push('PlayableItem.contentId: required string');
  if (!isStr(obj.format) || !FORMATS.has(obj.format)) e.push('PlayableItem.format: invalid');
  if (obj.title != null && !isStr(obj.title)) e.push('PlayableItem.title: must be string');
  if (obj.duration != null && !isNum(obj.duration)) e.push('PlayableItem.duration: must be number');
  // Optional: the share this item came from (its job, or its place in a shared playlist), and while
  // the intro holds the play request the job's state and progress (§9.2, shareRef.mjs).
  if (obj.share !== undefined) e.push(...shareShapeErrors(obj.share));
  return result(e);
}

export function validateQueueItem(obj) {
  const e = [];
  if (!obj || typeof obj !== 'object') return result(['QueueItem: not an object']);
  if (!isStr(obj.queueItemId)) e.push('QueueItem.queueItemId: required');
  if (!isStr(obj.contentId))   e.push('QueueItem.contentId: required');
  if (obj.priority && obj.priority !== 'upNext' && obj.priority !== 'queue') {
    e.push('QueueItem.priority: must be "upNext" or "queue"');
  }
  return result(e);
}

export function validateQueueSnapshot(obj) {
  const e = [];
  if (!obj || typeof obj !== 'object') return result(['QueueSnapshot: not an object']);
  if (!Array.isArray(obj.items)) e.push('QueueSnapshot.items: required array');
  else {
    obj.items.forEach((item, i) => {
      const r = validateQueueItem(item);
      if (!r.valid) e.push(`QueueSnapshot.items[${i}]: ${r.errors.join('; ')}`);
    });
  }
  if (!Number.isInteger(obj.currentIndex)) e.push('QueueSnapshot.currentIndex: required integer');
  if (!isInt0(obj.upNextCount)) e.push('QueueSnapshot.upNextCount: required non-negative int');
  return result(e);
}

/**
 * Controls a session target can refuse outright (`snapshot.config.locked`). A
 * remote hides or disables a locked control instead of offering one that only
 * answers 422 UNSUPPORTED. Absent or empty means nothing is locked.
 *   shuffle, repeat  the toggles
 *   queueEdit        add / play next / remove / reorder / clear (jump stays)
 *   rate             playback speed
 *   subtitles        subtitle choice
 *   input            the D-pad (POST /device/:id/input)
 */
export const LOCKABLE_CONTROLS = Object.freeze(['shuffle', 'repeat', 'queueEdit', 'rate', 'subtitles', 'input']);

export const AUDIENCE_ACTIVITIES = Object.freeze(['workout', 'story', 'lesson', 'game', 'video', 'music']);
export const AUDIENCE_ROLES = Object.freeze(['rider', 'learner', 'player', 'viewer']);

/** `snapshot.audience` — who is using the device (tech doc §9.2). */
export const FILTER_LEVELS = Object.freeze(['none', 'machine', 'parent']);

/** `snapshot.filter` — is the screen filtering the film it plays. */
export function validateFilterState(obj) {
  const e = [];
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return result(['filter: not an object']);
  if (!isStr(obj.contentId)) e.push('filter.contentId: required string');
  if (typeof obj.on !== 'boolean') e.push('filter.on: boolean');
  if (!FILTER_LEVELS.includes(obj.level)) e.push('filter.level: invalid');
  if (obj.profile != null && typeof obj.profile !== 'string') e.push('filter.profile: string or null');
  if (obj.part != null && typeof obj.part !== 'string') e.push('filter.part: string or null');
  return result(e);
}

export function validateAudience(obj) {
  const e = [];
  if (!obj || typeof obj !== 'object') return result(['audience: not an object']);
  if (!AUDIENCE_ACTIVITIES.includes(obj.activity)) e.push('audience.activity: invalid');
  if (!Array.isArray(obj.people)) e.push('audience.people: required array');
  else obj.people.forEach((p, i) => {
    if (!p || typeof p !== 'object' || !isStr(p.id)) e.push(`audience.people[${i}].id: required`);
    else {
      if (p.name != null && typeof p.name !== 'string') e.push(`audience.people[${i}].name: string`);
      if (!AUDIENCE_ROLES.includes(p.role)) e.push(`audience.people[${i}].role: invalid`);
      if (p.guest != null && typeof p.guest !== 'boolean') e.push(`audience.people[${i}].guest: boolean`);
    }
  });
  return result(e);
}

export function validateSessionSnapshot(obj) {
  const e = [];
  if (!obj || typeof obj !== 'object') return result(['SessionSnapshot: not an object']);
  if (!isStr(obj.sessionId))  e.push('SessionSnapshot.sessionId: required');
  if (!isSessionState(obj.state)) e.push('SessionSnapshot.state: invalid');
  if (obj.currentItem !== null) {
    const r = validatePlayableItem(obj.currentItem);
    if (!r.valid) e.push(`SessionSnapshot.currentItem: ${r.errors.join('; ')}`);
  }
  if (!isNum(obj.position) || obj.position < 0) e.push('SessionSnapshot.position: required non-negative number');
  const qr = validateQueueSnapshot(obj.queue);
  if (!qr.valid) e.push(`SessionSnapshot.queue: ${qr.errors.join('; ')}`);
  const c = obj.config;
  if (!c || typeof c !== 'object') e.push('SessionSnapshot.config: required object');
  else {
    if (!isBool(c.shuffle))          e.push('config.shuffle: required boolean');
    if (!isRepeatMode(c.repeat))     e.push('config.repeat: required enum');
    if (c.shader !== null && !isStr(c.shader)) e.push('config.shader: string or null');
    if (!inRange(c.volume, 0, 100))  e.push('config.volume: 0..100');
    if (c.playbackRate != null && !isNum(c.playbackRate)) e.push('config.playbackRate: number');
    if (c.locked !== undefined) {
      if (!Array.isArray(c.locked)) e.push('config.locked: array of control names');
      else c.locked.forEach((name, i) => {
        if (!LOCKABLE_CONTROLS.includes(name)) e.push(`config.locked[${i}]: one of ${LOCKABLE_CONTROLS.join(', ')}`);
      });
    }
  }
  if (!obj.meta || !isStr(obj.meta.ownerId) || !isStr(obj.meta.updatedAt)) {
    e.push('SessionSnapshot.meta: required { ownerId, updatedAt }');
  }
  // Optional screen session controls (§9.14) — validated only when present so
  // older publishers and browser sessions stay valid.
  if (obj.controls !== undefined) {
    const cr = validateSessionControls(obj.controls);
    if (!cr.valid) e.push(...cr.errors.map((error) => `SessionSnapshot.${error}`));
  }
  // Optional audience — who is using the device. Validated only when present.
  if (obj.audience != null) {
    const ar = validateAudience(obj.audience);
    if (!ar.valid) e.push(...ar.errors.map((error) => `SessionSnapshot.${error}`));
  }
  if (obj.filter != null) {
    const fr = validateFilterState(obj.filter);
    if (!fr.valid) e.push(...fr.errors.map((error) => `SessionSnapshot.${error}`));
  }
  const ownerResult = validatePlaybackOwnerSessionSnapshot(obj);
  if (!ownerResult.valid) e.push(...ownerResult.errors.map((error) => `SessionSnapshot.${error}`));
  return result(e);
}

export function createEmptyQueueSnapshot() {
  return { items: [], currentIndex: -1, upNextCount: 0 };
}

export function createIdleSessionSnapshot({ sessionId, ownerId, now = new Date() } = {}) {
  return {
    sessionId,
    state: 'idle',
    currentItem: null,
    position: 0,
    queue: createEmptyQueueSnapshot(),
    config: { shuffle: false, repeat: 'off', shader: null, volume: 50, playbackRate: 1.0 },
    meta: { ownerId, updatedAt: now.toISOString() },
  };
}
