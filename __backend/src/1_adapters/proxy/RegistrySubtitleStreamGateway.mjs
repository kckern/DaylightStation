import { ISubtitleStreamGateway } from "../../../../__capabilities/content-catalog/server/application/proxy/ports/ISubtitleStreamGateway.mjs";

/** Registry-backed subtitle stream reader: the Plex adapter owns every Plex detail. */
export class RegistrySubtitleStreamGateway extends ISubtitleStreamGateway {
  #registry;

  constructor({ registry } = {}) {
    super();
    if (!registry || typeof registry.get !== 'function') throw new Error('RegistrySubtitleStreamGateway requires registry');
    this.#registry = registry;
  }

  async read({ ratingKey, streamId }) {
    const adapter = this.#registry.get('plex');
    if (!adapter || typeof adapter.getSubtitleStream !== 'function') return { kind: 'unconfigured' };
    return adapter.getSubtitleStream(ratingKey, streamId);
  }
}

export default RegistrySubtitleStreamGateway;
