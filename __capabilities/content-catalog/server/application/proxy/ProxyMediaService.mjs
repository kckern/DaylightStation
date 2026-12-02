const LOCAL_CONTENT_TYPES = new Set(['talk', 'scripture', 'hymn', 'primary', 'poem']);

/** Application operations for resolving proxy-served local media. */
export class ProxyMediaService {
  #repository;
  #talkAudio;

  /**
   * @param {object} deps
   * @param {object} deps.repository
   * @param {{pathFor(localId: string): Promise<string|null>}} [deps.talkAudio] - a talk's
   *   audio rendition (spec 7.6): the cached .m4a path, made on first request
   */
  constructor({ repository, talkAudio = null } = {}) {
    if (!repository
      || typeof repository.findContentMedia !== 'function'
      || typeof repository.findLocalContentMedia !== 'function'
      || typeof repository.findMediaTreeResource !== 'function') {
      throw new Error('ProxyMediaService requires repository');
    }
    this.#repository = repository;
    this.#talkAudio = talkAudio;
  }

  async getContentMedia(mediaRef, options) {
    return this.#repository.findContentMedia(mediaRef, options);
  }

  async getProviderAudio(source, mediaRef, signal) {
    return this.#repository.findProviderAudio(source, mediaRef, signal);
  }

  async getLocalContentMedia({ type, mediaRef }) {
    if (!LOCAL_CONTENT_TYPES.has(type)) return { kind: 'invalid_type', type };
    return this.#repository.findLocalContentMedia(type, mediaRef);
  }

  /**
   * The audio rendition of a local-content item: only talks have one.
   * @returns {Promise<string|null>} the cached file, or null when the talk has no video
   * @throws {TypeError} for an id that is not plain path segments; Error when it cannot be made
   */
  async getLocalContentAudio({ type, mediaRef }) {
    if (type !== 'talk') return null;
    if (!this.#talkAudio) throw new Error('Talk audio rendition not configured');
    return this.#talkAudio.pathFor(mediaRef);
  }

  async getMediaTreeResource(mediaRef) {
    if (!mediaRef) return { kind: 'missing_path' };
    return this.#repository.findMediaTreeResource(mediaRef);
  }
}

export default ProxyMediaService;
