/**
 * ReadHomeAssistantEntity use case.
 *
 * Reads one entity's current state through `haGateway.getState(entityId)`.
 *
 * Used by the `GET /ha/state/:entityId` API endpoint, which the playback hub
 * calls to learn whether a speaker's power light was already on before a cast
 * (so it switches the light off afterwards only when the cast turned it on).
 *
 *   - `entityId` must look like `domain.object_id` (InvalidInputError otherwise),
 *     so nothing path-like reaches the gateway's URL.
 *   - An unknown entity answers `state: null`; the gateway's errors propagate.
 *
 * Returns `{ entityId, state }`, `state` being HA's state string (e.g. 'on').
 *
 * @module home-control/application/ReadHomeAssistantEntity
 */

import { InvalidInputError } from '#apps/common/errors/SemanticErrors.mjs';

const ENTITY_ID = /^[a-z_]+\.[a-z0-9_]+$/;

export class ReadHomeAssistantEntity {
  #haGateway;

  /**
   * @param {{ haGateway: { getState: (entityId: string) => Promise<{ state: string } | null> } }} deps
   */
  constructor({ haGateway } = {}) {
    if (typeof haGateway?.getState !== 'function') {
      throw new Error('ReadHomeAssistantEntity requires haGateway.getState');
    }
    this.#haGateway = haGateway;
  }

  /**
   * @param {{ entityId: string }} input
   * @returns {Promise<{ entityId: string, state: string | null }>}
   * @throws {InvalidInputError} when `entityId` is not `domain.object_id`.
   */
  async execute({ entityId } = {}) {
    if (typeof entityId !== 'string' || !ENTITY_ID.test(entityId)) {
      throw new InvalidInputError('entityId must look like domain.object_id', {
        code: 'HA_STATE_BAD_ENTITY_ID',
        field: 'entityId',
      });
    }
    const deviceState = await this.#haGateway.getState(entityId);
    return { entityId, state: deviceState?.state ?? null };
  }
}

export default ReadHomeAssistantEntity;
