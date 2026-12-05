/**
 * VolumeBounds Value Object
 * @module domains/playback-hub/value-objects/VolumeBounds
 *
 * Volume policy: { default, min, max, explicit_max? } with invariant
 * 0 <= min <= default <= max <= explicit_max <= 100. Defaults: default=60,
 * min=0, max=100, explicit_max unset.
 *
 * `max` is the ceiling for ambient play. `explicit_max` is the ceiling for a
 * play that asked for its volume (explicit intent to listen, e.g. a phone
 * dial); unset, it is `max`. The playback hub applies the same rule
 * (`slot_ceiling` in playback-hub.sh).
 *
 * The value also remembers which bounds were explicitly supplied so an outer
 * persistence mapper can preserve sparse configuration without teaching the
 * domain about YAML.
 */

import { ValidationError } from '#domains/core/errors/index.mjs';
import { DomainInvariantError } from '#domains/core/errors/index.mjs';
import { DEFAULT_VOLUME_BOUNDS, isValidVolumeBounds, isValidVolumeLimit } from '../../../../../../../shared/contracts/media/volumeBounds.mjs';

const KEYS = Object.freeze(['default', 'min', 'max']);
const DEFAULTS = DEFAULT_VOLUME_BOUNDS;

/**
 * VolumeBounds value object.
 */
export class VolumeBounds {
  /** @type {number} */ #default;
  /** @type {number} */ #min;
  /** @type {number} */ #max;
  /** @type {number|null} */ #explicitMax;
  /** @type {ReadonlySet<string>} */ #userKeys;

  /**
   * @param {{default?: number, min?: number, max?: number}} [partial]
   */
  constructor(partial = {}) {
    if (partial === null || typeof partial !== 'object' || Array.isArray(partial)) {
      throw new ValidationError('VolumeBounds must be an object', {
        code: 'INVALID_VOLUME_BOUNDS',
        value: partial
      });
    }
    const userKeys = new Set();
    for (const k of KEYS) {
      if (Object.prototype.hasOwnProperty.call(partial, k) && partial[k] !== undefined && partial[k] !== null) {
        userKeys.add(k);
      }
    }
    const resolved = {};
    for (const k of KEYS) {
      const raw = partial[k];
      const v = raw === undefined || raw === null ? DEFAULTS[k] : raw;
      if (!isValidVolumeLimit(v)) {
        throw new ValidationError(`VolumeBounds.${k} must be a number 0-100`, {
          code: 'INVALID_VOLUME_BOUNDS',
          field: k,
          value: v
        });
      }
      resolved[k] = v;
    }
    if (!isValidVolumeBounds(resolved)) {
      throw new DomainInvariantError(
        `VolumeBounds invariant violated: min(${resolved.min}) <= default(${resolved.default}) <= max(${resolved.max})`,
        { code: 'VOLUME_BOUNDS_INVARIANT', details: resolved }
      );
    }
    this.#default = resolved.default;
    this.#min = resolved.min;
    this.#max = resolved.max;
    const rawExplicit = partial.explicit_max ?? partial.explicitMax;
    if (rawExplicit === undefined || rawExplicit === null) {
      this.#explicitMax = null;
    } else {
      if (!isValidVolumeLimit(rawExplicit) || rawExplicit < resolved.max) {
        throw new ValidationError(`VolumeBounds.explicit_max must be a number ${resolved.max}-100`, {
          code: 'INVALID_VOLUME_BOUNDS',
          field: 'explicit_max',
          value: rawExplicit
        });
      }
      this.#explicitMax = rawExplicit;
      userKeys.add('explicit_max');
    }
    this.#userKeys = Object.freeze(userKeys);
    Object.freeze(this);
  }

  /** @returns {number} */
  get default() {
    return this.#default;
  }

  /** @returns {number} */
  get min() {
    return this.#min;
  }

  /** @returns {number} */
  get max() {
    return this.#max;
  }

  /** @returns {number|null} the explicit-play ceiling, null when unset */
  get explicitMax() {
    return this.#explicitMax;
  }

  /**
   * The ceiling for a play: `explicit_max` when the play asked for its volume
   * and one is set, else `max`.
   * @param {{explicit?: boolean}} [opts]
   * @returns {number}
   */
  ceiling({ explicit = false } = {}) {
    return explicit && this.#explicitMax !== null ? this.#explicitMax : this.#max;
  }

  /**
   * Clamp a value into [min, ceiling].
   * @param {number} v
   * @param {{explicit?: boolean}} [opts] explicit: the play asked for this volume
   * @returns {number}
   */
  clamp(v, opts = {}) {
    const top = this.ceiling(opts);
    if (v < this.#min) return this.#min;
    if (v > top) return top;
    return v;
  }

  /** Whether a bound was explicitly supplied rather than defaulted. */
  hasExplicit(key) { return this.#userKeys.has(key); }

  /**
   * Value equality (all three resolved values).
   * @param {VolumeBounds} other
   * @returns {boolean}
   */
  equals(other) {
    return other instanceof VolumeBounds
      && other.default === this.#default
      && other.min === this.#min
      && other.max === this.#max
      && other.explicitMax === this.#explicitMax;
  }
}

export default VolumeBounds;
