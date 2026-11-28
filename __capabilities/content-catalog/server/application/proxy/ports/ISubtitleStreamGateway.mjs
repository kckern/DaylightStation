/** Gateway for the raw text of one subtitle stream of a media item. */
export class ISubtitleStreamGateway {
  /**
   * @param {{ ratingKey: string, streamId: string }} _request
   * @returns {Promise<{ kind: 'found', bytes: Uint8Array, codec: string, external: boolean, language: string|null }
   *   | { kind: 'not_found'|'unsupported'|'transient'|'unconfigured', reason?: string }>}
   */
  async read(_request) { throw new Error('ISubtitleStreamGateway.read not implemented'); }
}

export default ISubtitleStreamGateway;
