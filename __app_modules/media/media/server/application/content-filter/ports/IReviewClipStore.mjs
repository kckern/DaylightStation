/**
 * Where review clips are kept, per film (ContentFilterClips). A clip is one MP4 named by
 * domain/content-filter/reviewClips.mjs `clipFileName`.
 */
export class IReviewClipStore {
  /** @returns {Promise<{ name: string, bytes: number, at: number }[]>} one film's clips */
  async list(_ratingKey) { throw new Error('IReviewClipStore.list not implemented'); }
  /** @returns {Promise<{ ratingKey: string, name: string, bytes: number, at: number }[]>} every film's clips */
  async all() { throw new Error('IReviewClipStore.all not implemented'); }
  /** Store a clip from a readable stream; refuses one over `maxBytes` or not an MP4. @returns {Promise<{ bytes: number }>} */
  async write(_ratingKey, _name, _stream, _opts) { throw new Error('IReviewClipStore.write not implemented'); }
  /** @returns {string|null} the clip's file path, or null when it is not there */
  pathOf(_ratingKey, _name) { throw new Error('IReviewClipStore.pathOf not implemented'); }
  async remove(_ratingKey, _name) { throw new Error('IReviewClipStore.remove not implemented'); }
  /** Mark a clip used now (least recently used clips are evicted first). */
  async touch(_ratingKey, _name) { throw new Error('IReviewClipStore.touch not implemented'); }
}
