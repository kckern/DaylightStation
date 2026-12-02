/**
 * PlayCommand Value Object
 * @module domains/playback-hub/value-objects/PlayCommand
 *
 * Describes one playback intent: { action, queue?, volume?, durationMin?,
 * shuffle?, start? }. `shuffle` (boolean) and `start` (a content id such as
 * `plex:582033`) belong to one cast: the backend shuffles, the hub never
 * reshuffles a cast that carried `shuffle`. Absent stays null (not sent).
 * The hub adapter is responsible for marshaling into the wire format; this VO
 * just enforces shape correctness so impossible commands never reach the gateway.
 */

import { ValidationError } from '#domains/core/errors/index.mjs';
import { QueueRef } from "./QueueRef.mjs";

const ACTIONS = Object.freeze(['play', 'stop', 'pause', 'next', 'prev', 'volume']);

/**
 * PlayCommand value object.
 */
export class PlayCommand {
  /** @type {string} */ #action;
  /** @type {QueueRef|null} */ #queue;
  /** @type {number|null} */ #volume;
  /** @type {number|null} */ #durationMin;
  /** @type {boolean|null} */ #shuffle;
  /** @type {string|null} */ #start;

  /**
   * @param {{
   *   action: 'play'|'stop'|'pause'|'next'|'prev'|'volume',
   *   queue?: QueueRef|null,
   *   volume?: number|null,
   *   durationMin?: number|null,
   *   shuffle?: boolean|null,
   *   start?: string|null
   * }} args
   */
  constructor({ action, queue = null, volume = null, durationMin = null, shuffle = null, start = null } = {}) {
    if (!ACTIONS.includes(action)) {
      throw new ValidationError(
        `PlayCommand.action must be one of ${ACTIONS.join('|')}`,
        { code: 'INVALID_PLAY_COMMAND', field: 'action', value: action }
      );
    }
    if (action === 'play' && !(queue instanceof QueueRef)) {
      throw new ValidationError('play action requires a QueueRef', {
        code: 'INVALID_PLAY_COMMAND',
        field: 'queue',
        value: queue
      });
    }
    if (action === 'volume' && (typeof volume !== 'number' || !Number.isFinite(volume))) {
      throw new ValidationError('volume action requires numeric volume', {
        code: 'INVALID_PLAY_COMMAND',
        field: 'volume',
        value: volume
      });
    }
    if (queue !== null && !(queue instanceof QueueRef)) {
      throw new ValidationError('queue must be a QueueRef or null', {
        code: 'INVALID_PLAY_COMMAND',
        field: 'queue',
        value: queue
      });
    }
    if (volume !== null) {
      if (typeof volume !== 'number' || !Number.isFinite(volume) || volume < 0 || volume > 100) {
        throw new ValidationError('volume must be a number 0-100', {
          code: 'INVALID_PLAY_COMMAND',
          field: 'volume',
          value: volume
        });
      }
    }
    if (durationMin !== null) {
      if (typeof durationMin !== 'number' || !Number.isInteger(durationMin) || durationMin < 1) {
        throw new ValidationError('durationMin must be null or positive integer', {
          code: 'INVALID_PLAY_COMMAND',
          field: 'durationMin',
          value: durationMin
        });
      }
    }
    if (shuffle !== null && shuffle !== undefined && typeof shuffle !== 'boolean') {
      throw new ValidationError('shuffle must be a boolean when present', {
        code: 'INVALID_PLAY_COMMAND',
        field: 'shuffle',
        value: shuffle
      });
    }
    if (start !== null && start !== undefined && (typeof start !== 'string' || start.trim().length === 0)) {
      throw new ValidationError('start must be a non-empty content id when present', {
        code: 'INVALID_PLAY_COMMAND',
        field: 'start',
        value: start
      });
    }
    this.#action = action;
    this.#shuffle = typeof shuffle === 'boolean' ? shuffle : null;
    this.#start = typeof start === 'string' ? start.trim() : null;
    this.#queue = queue;
    this.#volume = volume;
    this.#durationMin = durationMin;
    Object.freeze(this);
  }

  /** @returns {string} */
  get action() {
    return this.#action;
  }

  /** @returns {QueueRef|null} */
  get queue() {
    return this.#queue;
  }

  /** @returns {number|null} */
  get volume() {
    return this.#volume;
  }

  /** @returns {number|null} */
  get durationMin() {
    return this.#durationMin;
  }

  /** @returns {boolean|null} null when the cast left shuffling to the hub's config */
  get shuffle() {
    return this.#shuffle;
  }

  /** @returns {string|null} content id to play first, or null */
  get start() {
    return this.#start;
  }

  /** Allowed action enum (read-only copy). */
  static get ACTIONS() {
    return [...ACTIONS];
  }
}

export default PlayCommand;
