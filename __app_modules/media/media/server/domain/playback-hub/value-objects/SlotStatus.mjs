/**
 * SlotStatus Value Object
 * @module domains/playback-hub/value-objects/SlotStatus
 *
 * Transient runtime snapshot of a slot's state — published by the
 * HubStatusBroadcaster. Fields follow the wire-shape documented in
 * `ops:docs/superpowers/specs/2026-05-27-playback-hub-admin-design.md` (snapshot section):
 *
 *   { position, color, bt_connected, paused, now_playing,
 *     volume, playlist_pos, playlist_count, armed_source }
 *
 * Optional plain-language status from the hub (null when an older hub omits
 * it): `status` is one of "Playing" / "Connected – idle" / "Speaker off or
 * out of range" / "Not paired" (or "Bluetooth not answering"), `status_code`
 * its machine key (playing|idle|absent|unpaired|unknown), `status_detail` one
 * line of why / what the hub is doing about it.
 *
 * `now_playing` is null when nothing is playing; otherwise has the shape
 *   { queue: { source, id }, title? }
 *
 * Optional remote-control fields (null when absent or not usable; a bad value
 * is dropped, never thrown, so one odd field cannot hide the whole slot):
 *   playing      boolean  the slot's player is running (true while a file
 *                         loads, when an older hub still says now_playing null)
 *   title        string   the player's current title
 *   label        string   what a person calls the speaker
 *   positionSec  number   playback seconds into the current track (>= 0)
 *   durationSec  number   the current track's length in seconds (> 0)
 *   trackId      string   the current track's Plex id (the hub does not
 *                         report it; set by whoever read the queue)
 *
 * Transport mappers live in the playback-hub adapters; this value object only
 * validates the semantic status snapshot.
 */

import { ValidationError } from '#domains/core/errors/index.mjs';

const REQUIRED_KEYS = Object.freeze([
  'position', 'color', 'bt_connected', 'paused', 'now_playing',
  'volume', 'playlist_pos', 'playlist_count', 'armed_source'
]);

/** @returns {boolean} */
function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/** Validate `now_playing` shape; throw on malformation. */
function validateNowPlaying(np) {
  if (np === null) return;
  if (!isPlainObject(np)) {
    throw new ValidationError('SlotStatus.now_playing must be an object or null', {
      code: 'INVALID_SLOT_STATUS',
      field: 'now_playing',
      value: np
    });
  }
  if (!isPlainObject(np.queue)) {
    throw new ValidationError('SlotStatus.now_playing.queue must be an object', {
      code: 'INVALID_SLOT_STATUS',
      field: 'now_playing.queue',
      value: np.queue
    });
  }
  if (typeof np.queue.source !== 'string' || np.queue.source.length === 0) {
    throw new ValidationError('SlotStatus.now_playing.queue.source must be a non-empty string', {
      code: 'INVALID_SLOT_STATUS',
      field: 'now_playing.queue.source',
      value: np.queue.source
    });
  }
  if (typeof np.queue.id !== 'string' || np.queue.id.length === 0) {
    throw new ValidationError('SlotStatus.now_playing.queue.id must be a non-empty string', {
      code: 'INVALID_SLOT_STATUS',
      field: 'now_playing.queue.id',
      value: np.queue.id
    });
  }
}

const finiteAtLeast = (v, min) => (typeof v === 'number' && Number.isFinite(v) && v >= min ? v : null);
const nonEmptyString = (v) => (typeof v === 'string' && v.trim().length > 0 ? v : null);

/** Optional fields: sanitized, never thrown on. */
const OPTIONAL = Object.freeze({
  playing: (v) => (typeof v === 'boolean' ? v : null),
  title: nonEmptyString,
  label: nonEmptyString,
  positionSec: (v) => finiteAtLeast(v, 0),
  durationSec: (v) => { const n = finiteAtLeast(v, 0); return n !== null && n > 0 ? n : null; },
  trackId: (v) => (typeof v === 'number' && Number.isInteger(v) && v > 0 ? String(v) : nonEmptyString(v)),
});

/**
 * SlotStatus value object.
 */
export class SlotStatus {
  /** @type {number} */ #position;
  /** @type {string} */ #color;
  /** @type {boolean} */ #bt_connected;
  /** @type {boolean} */ #paused;
  /** @type {object|null} */ #now_playing;
  /** @type {number} */ #volume;
  /** @type {number} */ #playlist_pos;
  /** @type {number} */ #playlist_count;
  /** @type {string|null} */ #armed_source;
  /** @type {string|null} */ #status;
  /** @type {string|null} */ #status_code;
  /** @type {string|null} */ #status_detail;
  /** @type {Record<string, *>} */ #optional = {};

  /**
   * @param {{
   *   position: number, color: string,
   *   bt_connected: boolean, paused: boolean,
   *   now_playing: {queue:{source:string,id:string}, title?:string}|null,
   *   volume: number, playlist_pos: number, playlist_count: number,
   *   armed_source: string|null
   * }} args
   */
  constructor(args) {
    if (!isPlainObject(args)) {
      throw new ValidationError('SlotStatus requires an object', {
        code: 'INVALID_SLOT_STATUS',
        value: args
      });
    }
    for (const k of REQUIRED_KEYS) {
      if (!Object.prototype.hasOwnProperty.call(args, k)) {
        throw new ValidationError(`SlotStatus.${k} is required`, {
          code: 'INVALID_SLOT_STATUS',
          field: k
        });
      }
    }
    if (typeof args.position !== 'number' || !Number.isInteger(args.position) || args.position < 1) {
      throw new ValidationError('SlotStatus.position must be a positive integer', {
        code: 'INVALID_SLOT_STATUS', field: 'position', value: args.position
      });
    }
    if (typeof args.color !== 'string' || args.color.length === 0) {
      throw new ValidationError('SlotStatus.color must be a non-empty string', {
        code: 'INVALID_SLOT_STATUS', field: 'color', value: args.color
      });
    }
    if (typeof args.bt_connected !== 'boolean') {
      throw new ValidationError('SlotStatus.bt_connected must be a boolean', {
        code: 'INVALID_SLOT_STATUS', field: 'bt_connected', value: args.bt_connected
      });
    }
    if (typeof args.paused !== 'boolean') {
      throw new ValidationError('SlotStatus.paused must be a boolean', {
        code: 'INVALID_SLOT_STATUS', field: 'paused', value: args.paused
      });
    }
    // volume / playlist_pos / playlist_count are null while the slot's mpv
    // isn't running (idle slot, BT disconnected, etc). Otherwise they must
    // be finite numbers.
    if (args.volume !== null && (typeof args.volume !== 'number' || !Number.isFinite(args.volume))) {
      throw new ValidationError('SlotStatus.volume must be a finite number or null', {
        code: 'INVALID_SLOT_STATUS', field: 'volume', value: args.volume
      });
    }
    if (args.playlist_pos !== null && (typeof args.playlist_pos !== 'number' || !Number.isFinite(args.playlist_pos))) {
      throw new ValidationError('SlotStatus.playlist_pos must be a finite number or null', {
        code: 'INVALID_SLOT_STATUS', field: 'playlist_pos', value: args.playlist_pos
      });
    }
    if (args.playlist_count !== null && (typeof args.playlist_count !== 'number' || !Number.isFinite(args.playlist_count))) {
      throw new ValidationError('SlotStatus.playlist_count must be a finite number or null', {
        code: 'INVALID_SLOT_STATUS', field: 'playlist_count', value: args.playlist_count
      });
    }
    if (args.armed_source !== null && typeof args.armed_source !== 'string') {
      throw new ValidationError('SlotStatus.armed_source must be a string or null', {
        code: 'INVALID_SLOT_STATUS', field: 'armed_source', value: args.armed_source
      });
    }
    validateNowPlaying(args.now_playing);
    for (const k of ['status', 'status_code', 'status_detail']) {
      const v = args[k];
      if (v !== undefined && v !== null && typeof v !== 'string') {
        throw new ValidationError(`SlotStatus.${k} must be a string or null`, {
          code: 'INVALID_SLOT_STATUS', field: k, value: v
        });
      }
    }
    this.#status = args.status ?? null;
    this.#status_code = args.status_code ?? null;
    this.#status_detail = args.status_detail ?? null;
    for (const [k, clean] of Object.entries(OPTIONAL)) this.#optional[k] = clean(args[k]);

    this.#position = args.position;
    this.#color = args.color;
    this.#bt_connected = args.bt_connected;
    this.#paused = args.paused;
    this.#volume = args.volume;
    this.#playlist_pos = args.playlist_pos;
    this.#playlist_count = args.playlist_count;
    this.#armed_source = args.armed_source;

    if (args.now_playing === null) {
      this.#now_playing = null;
    } else {
      // Deep-freeze the now_playing payload so it's value-immutable.
      const npQueue = Object.freeze({
        source: args.now_playing.queue.source,
        id: args.now_playing.queue.id
      });
      const npOut = { queue: npQueue };
      if (Object.prototype.hasOwnProperty.call(args.now_playing, 'title')) {
        npOut.title = args.now_playing.title;
      }
      this.#now_playing = Object.freeze(npOut);
    }

    Object.freeze(this);
  }

  /** @returns {number} */
  get position() { return this.#position; }
  /** @returns {string} */
  get color() { return this.#color; }
  /** @returns {boolean} */
  get bt_connected() { return this.#bt_connected; }
  /** @returns {boolean} */
  get paused() { return this.#paused; }
  /** @returns {object|null} */
  get now_playing() { return this.#now_playing; }
  /** @returns {number} */
  get volume() { return this.#volume; }
  /** @returns {number} */
  get playlist_pos() { return this.#playlist_pos; }
  /** @returns {number} */
  get playlist_count() { return this.#playlist_count; }
  /** @returns {string|null} */
  get armed_source() { return this.#armed_source; }
  /** @returns {string|null} one-word status, e.g. "Speaker off or out of range" */
  get status() { return this.#status; }
  /** @returns {string|null} playing|idle|absent|unpaired|unknown */
  get status_code() { return this.#status_code; }
  /** @returns {string|null} */
  get status_detail() { return this.#status_detail; }
  /** @returns {boolean|null} the slot's player is running */
  get playing() { return this.#optional.playing; }
  /** @returns {string|null} */
  get title() { return this.#optional.title; }
  /** @returns {string|null} what a person calls the speaker */
  get label() { return this.#optional.label; }
  /** @returns {number|null} seconds into the current track */
  get positionSec() { return this.#optional.positionSec; }
  /** @returns {number|null} the current track's length in seconds */
  get durationSec() { return this.#optional.durationSec; }
  /** @returns {string|null} the current track's Plex id */
  get trackId() { return this.#optional.trackId; }

}

export default SlotStatus;
