/**
 * CommandResult Value Object
 * @module domains/playback-hub/value-objects/CommandResult
 *
 * Outcome of a hub command — { applied: color[], skipped: [{color, reason,
 * message?, cause?}] }. `message` is the hub's plain sentence for the skip;
 * `cause` ('timeout' | 'network') says why an `unreachable` skip happened.
 * The reason enum is closed and stable; new reasons must be added here AND in
 * the design's vocabulary table.
 *
 * The carrier convention is intentional: a 409 contention from the hub is NOT
 * thrown as an error but reported as skipped[{reason:'contention'}]. Callers
 * can safely retry.
 */

import { ValidationError } from '#domains/core/errors/index.mjs';

const REASONS = Object.freeze([
  'not-found',
  'unreachable',
  'contention',
  'volume-out-of-bounds',
  'invalid-target',
  // The hub's own skip codes (playback hub README, "Play answers"), passed
  // through as the hub spells them.
  'unknown_target',
  'session_ended',
  'not_allowed',
  'not_playing',
  'failed',
  'bad_request',
  'unknown_action'
]);

/** Why an `unreachable` skip happened: the request timed out or never connected. */
const CAUSES = Object.freeze(['timeout', 'network']);

/**
 * CommandResult value object.
 */
export class CommandResult {
  /** @type {ReadonlyArray<string>} */ #applied;
  /** @type {ReadonlyArray<{color: string, reason: string}>} */ #skipped;

  /**
   * @param {{
   *   applied?: string[],
   *   skipped?: Array<{color: string, reason: string}>
   * }} args
   */
  constructor({ applied = [], skipped = [] } = {}) {
    if (!Array.isArray(applied)) {
      throw new ValidationError('CommandResult.applied must be an array', {
        code: 'INVALID_COMMAND_RESULT',
        field: 'applied',
        value: applied
      });
    }
    if (!Array.isArray(skipped)) {
      throw new ValidationError('CommandResult.skipped must be an array', {
        code: 'INVALID_COMMAND_RESULT',
        field: 'skipped',
        value: skipped
      });
    }
    for (const entry of skipped) {
      if (!entry || typeof entry !== 'object') {
        throw new ValidationError('CommandResult.skipped entries must be objects', {
          code: 'INVALID_COMMAND_RESULT',
          field: 'skipped',
          value: entry
        });
      }
      if (typeof entry.color !== 'string' || entry.color.length === 0) {
        throw new ValidationError('CommandResult.skipped[].color must be a non-empty string', {
          code: 'INVALID_COMMAND_RESULT',
          field: 'skipped.color',
          value: entry
        });
      }
      if (!REASONS.includes(entry.reason)) {
        throw new ValidationError(
          `CommandResult.skipped[].reason must be one of ${REASONS.join('|')}`,
          { code: 'INVALID_COMMAND_RESULT', field: 'skipped.reason', value: entry }
        );
      }
      if (entry.message !== undefined && entry.message !== null && typeof entry.message !== 'string') {
        throw new ValidationError('CommandResult.skipped[].message must be a string when present', {
          code: 'INVALID_COMMAND_RESULT', field: 'skipped.message', value: entry
        });
      }
      if (entry.cause !== undefined && entry.cause !== null && !CAUSES.includes(entry.cause)) {
        throw new ValidationError(`CommandResult.skipped[].cause must be one of ${CAUSES.join('|')}`, {
          code: 'INVALID_COMMAND_RESULT', field: 'skipped.cause', value: entry
        });
      }
    }
    this.#applied = Object.freeze([...applied]);
    this.#skipped = Object.freeze(skipped.map(s => {
      const out = { color: s.color, reason: s.reason };
      if (typeof s.message === 'string' && s.message.length > 0) out.message = s.message;
      if (CAUSES.includes(s.cause)) out.cause = s.cause;
      return Object.freeze(out);
    }));
    Object.freeze(this);
  }

  /** @returns {ReadonlyArray<string>} */
  get applied() {
    return this.#applied;
  }

  /** @returns {ReadonlyArray<{color: string, reason: string}>} */
  get skipped() {
    return this.#skipped;
  }

  /** True iff applied is non-empty AND nothing was skipped. */
  allApplied() {
    return this.#applied.length > 0 && this.#skipped.length === 0;
  }

  /** True iff applied is empty. */
  allSkipped() {
    return this.#applied.length === 0;
  }

  /** Closed reason enum (read-only copy). */
  static get REASONS() {
    return [...REASONS];
  }

  /** Closed `cause` enum for `unreachable` skips (read-only copy). */
  static get CAUSES() {
    return [...CAUSES];
  }
}

export default CommandResult;
