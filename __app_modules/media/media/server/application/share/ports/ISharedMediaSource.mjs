/**
 * ISharedMediaSource — where media shared from the phone can be played from: FETCHED (a video fetched to a file,
 * `fetch`) or DIRECT (a link that already names something the house plays, `resolve`: no fetch).
 *
 * The use case never knows which service a link belongs to: each source
 * adapter recognises its own links and fetches its own videos. Only the
 * adapter names its service, as `provider`, which the screen's scene uses to
 * pick a logo from config.
 *
 * A fetched video is handed back as an opaque media resource
 * (`{ size, mimeType, open({ start, end }) -> Readable }`), so where the file
 * lives (a fetch service, temp storage) stays the adapter's business.
 *
 * Reference: __docs/reference/core/share.md
 */
export class ISharedMediaSource {
  /**
   * The video a shared link names, or null when the link is not this source's.
   * @param {string} url - A URL found in shared text (untrusted)
   * @returns {{ provider: string, sourceId: string }|null}
   */
  // eslint-disable-next-line no-unused-vars
  recognize(url) { throw new Error('ISharedMediaSource.recognize must be implemented'); }
  /**
   * What an untitled video of this source is called ("YouTube video"), until its own title is known. The use case
   * and the content source never name a service themselves.
   * @returns {string}
   */
  get label() { return 'Video'; }
  /**
   * The hosts this source's thumbnails come from: the only hosts the share image relay will fetch for it.
   * @returns {string[]}
   */
  get imageHosts() { return []; }
  /**
   * Optional: the items of a playlist the link named (`recognize` returned a `playlistId`), read flat (no video is
   * fetched), or null when it cannot be read. Each item names its own video (`sourceId`) and the link that video
   * has on its service (`url`), so the use case never builds a service's URL.
   * Not defined here: the use case asks `typeof source.playlist === 'function'`, so only a source that reads
   * playlists has one.
   * @name ISharedMediaSource#playlist
   * @function
   * @param {string} playlistId
   * @param {{ limit?: number, timeoutMs?: number }} [options]
   * @returns {Promise<{ title: string|null, channel: string|null, thumbnail: string|null, count: number,
   *   items: Array<{ sourceId: string, url: string|null, title: string|null, durationSec: number|null, thumbnail: string|null }> }|null>}
   */

  /**
   * What makes a source FETCHED: fetch the video under `name` (the share job id), reporting real progress.
   * Not defined here, so a subclass that only resolves (below) is not mistaken for a fetched source: a source has
   * `fetch` or `resolve`, and `isSharedMediaSource` asks for one of them.
   * @name ISharedMediaSource#fetch
   * @function
   * @param {string} sourceId - As `recognize` returned it
   * @param {{ name: string, maxHeight?: number, onProgress?: (fraction: number) => void, onAttempt?: (attempt: { fetcher: string, n: number }) => void }} options
   * `durable`: the file is held somewhere that outlives the app's container (a deploy), so the share file
   * index may keep it on disk; false or absent keeps it for this process only.
   * @returns {Promise<{ kind: 'downloaded', title: string|null, duration: number|null, durable?: boolean, media: object }
   *   | { kind: 'failed', error: string, reason?: 'unavailable'|'too_large'|'stalled'|'cancelled'|'error' }>}
   */

  /**
   * Optional, and what makes a source DIRECT: what a shared link plays, with no fetch. A direct source has
   * `resolve` and no `fetch`; the use case creates the job already streaming its `contentId`.
   * @name ISharedMediaSource#resolve
   * @function
   * @param {string} sourceId - As `recognize` returned it
   * @param {{ signal?: AbortSignal }} [options] - `signal` belongs to this one call (the use case makes one per
   * resolve and aborts it only when its deadline passes first): never hand it to work shared with other callers, such
   * as a cached lookup another share is also waiting on, or aborting it would fail them too
   * @returns {Promise<{ contentId: string, load: 'play'|'queue', mediaKind: 'audio'|'video',
   *   title: string|null, channel: string|null, thumbnail: string|null, durationSec: number|null }
   *   | { declined: string, mediaKind?: 'audio'|'video' }>}  declined: why it is not playable here ('not-loaned',
   *   'not-audiobook', 'not-playable': the item exists but can never play here, e.g. a loan with no website
   *   identity, and asking again will not change it; 'unavailable': the source could not answer, so the share is
   *   tried again rather than judged); `mediaKind` when the source knows it (else the use case says 'audio')
   */

  /**
   * What the video is, without fetching it: for the share sheet's preview and the
   * job's title before the download ends. null when it cannot be found out in a
   * few seconds (never throws, never fails a share).
   * @param {string} sourceId - As `recognize` returned it
   * @returns {Promise<{ title: string|null, channel: string|null, thumbnail: string|null, durationSec: number|null }|null>}
   */
  // eslint-disable-next-line no-unused-vars
  async preview(sourceId) { return null; }

  /**
   * A still of the video known from its id alone (no lookup), used when every
   * preview lookup failed; null when the source has none.
   * @param {string} sourceId
   * @returns {string|null}
   */
  // eslint-disable-next-line no-unused-vars
  fallbackThumbnail(sourceId) { return null; }

  /**
   * A video this source already holds under `name` (fetched before a restart of
   * the app), or null.
   * @returns {Promise<{ provider: string, title: string|null, duration: number|null, media: object }|null>}
   */
  // eslint-disable-next-line no-unused-vars
  async stored(name) { return null; }

  /** Stop a fetch under `name` and drop what it holds. */
  // eslint-disable-next-line no-unused-vars
  async cancel(name) { /* nothing to cancel */ }

  /**
   * The content id that streams the same video when it cannot be fetched (the
   * last fallback), or null when the source has none.
   */
  // eslint-disable-next-line no-unused-vars
  streamContentId(sourceId) { return null; }

  /**
   * The video's own content id (`<provider>:<videoId>`): what a screen is told to play for a share, so the id
   * outlives the share job (a restart, a second share, a menu). The source's content source resolves it to the
   * fetched file when one is on disk, else to its stream. null keeps the legacy `share:<job>` id (a source not
   * yet moved over).
   * @param {string} sourceId - As `recognize` returned it
   * @returns {string|null}
   */
  // eslint-disable-next-line no-unused-vars
  contentIdFor(sourceId) { return null; }

  /**
   * A playlist's own content id (a container whose items are `contentIdFor` ids), optionally starting at one of
   * its videos (a link to a video inside the playlist plays the list from there). null keeps the legacy
   * `share:<playlist>` queue.
   * @param {string} playlistId - As `recognize` returned it
   * @param {{ from?: string|null }} [options] - the sourceId to start from
   * @returns {string|null}
   */
  // eslint-disable-next-line no-unused-vars
  listContentIdFor(playlistId, options) { return null; }
}

export function isSharedMediaSource(obj) {
  return !!obj && typeof obj.recognize === 'function'
    && (typeof obj.fetch === 'function' || typeof obj.resolve === 'function');
}

/** A source that turns a link into a content id with no fetch (`resolve`, no `fetch`). */
export const isDirectSource = (obj) => typeof obj?.resolve === 'function' && typeof obj?.fetch !== 'function';

export default ISharedMediaSource;
