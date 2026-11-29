/**
 * IShareFileIndex — which fetched file holds which video, so the file outlives the share job that fetched it.
 *
 * A file is fetched under its job's name (`s<12 hex>`), which means nothing after a restart. The index answers
 * "is there a fetched file for this video (provider, sourceId), under which name, and how tall", so the video's
 * own content id (`youtube:<id>`) can resolve to the file again, and a second share of the same video takes the
 * file instead of fetching it twice. Entries are hints: the use case checks the file is still held before it
 * names it (a fetcher sweeps, a cancel deletes), lazily on lookup, never all at boot.
 *
 * Reference: __docs/reference/core/share.md (The fetched file outlives the job)
 */
export class IShareFileIndex {
  /**
   * The file `name` holds this video. `durable`: the file outlives the app's container (a deploy), so the
   * entry may be kept on disk; a non-durable entry is kept for this process only.
   * @param {{ provider: string, sourceId: string, name: string, height?: number|null, title?: string|null, duration?: number|null, durable?: boolean }} entry
   */
  // eslint-disable-next-line no-unused-vars
  record(entry) { throw new Error('IShareFileIndex.record must be implemented'); }

  /**
   * @param {string} provider
   * @param {string} sourceId
   * @returns {{ name: string, height: number|null, title: string|null, duration: number|null }|null}
   */
  // eslint-disable-next-line no-unused-vars
  lookup(provider, sourceId) { throw new Error('IShareFileIndex.lookup must be implemented'); }

  /** Drop every entry for the file `name` (it is gone). */
  // eslint-disable-next-line no-unused-vars
  forget(name) { throw new Error('IShareFileIndex.forget must be implemented'); }
}

export function isShareFileIndex(obj) {
  return !!obj && typeof obj.record === 'function' && typeof obj.lookup === 'function' && typeof obj.forget === 'function';
}

export default IShareFileIndex;
