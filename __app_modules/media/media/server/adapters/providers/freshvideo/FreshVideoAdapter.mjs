// __backend/src/1_adapters/content/freshvideo/FreshVideoAdapter.mjs
import path from 'path';
import { fileExists } from '#system/utils/FileIO.mjs';

const WATCHED_THRESHOLD = 90;

/**
 * Content adapter for fresh video sources (news, teded, etc.).
 *
 * Fixed strategy: always returns the latest unwatched video from a folder.
 * Falls back to the newest video if all are watched (never empty).
 *
 * Folder convention: media/video/news/{localId}/YYYYMMDD.mp4
 */
export class FreshVideoAdapter {
  #fileAdapter;
  #mediaProgressMemory;

  constructor({ fileAdapter, mediaProgressMemory }) {
    this.#fileAdapter = fileAdapter;
    this.#mediaProgressMemory = mediaProgressMemory || null;
  }

  get source() { return 'freshvideo'; }
  get prefixes() { return [{ prefix: 'freshvideo' }]; }
  getCapabilities() { return ['playable']; }

  /** Timeline origins: the item it picks is a files: video, described by the file adapter. */
  describePlayback(item, quality) {
    return this.#fileAdapter?.describePlayback?.(item, quality) ?? {};
  }

  /**
   * Resolve a freshvideo source to the latest unwatched video.
   * @param {string} id - e.g. "freshvideo:teded" or "teded"
   * @returns {Promise<Array>} Single-item array or empty if no videos exist
   */
  async resolvePlayables(id) {
    const localId = id.replace(/^freshvideo:/, '');
    const videoPath = `video/news/${localId}`;

    const listing = await this.#fileAdapter.getList(videoPath);
    // FileAdapter.getList returns PlayableItem (no itemType) for files
    // and ListableItem (itemType: 'container') for directories — skip containers
    const files = (listing || []).filter(item => item.itemType !== 'container');
    if (files.length === 0) return [];

    // Build items with date extracted from filename
    // FileAdapter.getList already returns full items via getItem(), so use directly
    const items = [];
    for (const file of files) {
      const localId = file.localId || file.id?.replace(/^(files|media):/, '');
      const filename = localId?.split('/').pop() || '';
      const dateMatch = filename.match(/^(\d{8})/);
      const date = dateMatch ? dateMatch[1] : '00000000';

      items.push({ ...file, date });
    }

    if (items.length === 0) return [];

    // Sort by date descending (newest first)
    items.sort((a, b) => b.date.localeCompare(a.date));

    // Enrich with watch state and pick latest unwatched
    if (this.#mediaProgressMemory) {
      for (const item of items) {
        const mediaKey = item.id || `files:${item.localId}`;
        const state = await this.#mediaProgressMemory.findProgress(mediaKey, 'files');
        item.percent = state?.percent || 0;
        item.watched = item.percent >= WATCHED_THRESHOLD;
      }

      const unwatched = items.find(item => !item.watched);
      if (unwatched) return [this.#applyShowThumbnail(unwatched, localId)];
    }

    // Fallback: newest video (never empty)
    return [this.#applyShowThumbnail(items[0], localId)];
  }

  /**
   * If the source folder has a show.jpg, use it as the thumbnail
   * (channel branding is better than a random video frame).
   */
  #applyShowThumbnail(item, localId) {
    const folderPath = path.join(this.#fileAdapter.mediaBasePath, 'video', 'news', localId);
    const showJpg = path.join(folderPath, 'show.jpg');
    if (fileExists(showJpg)) {
      item.thumbnail = `/api/v1/proxy/media/stream/${encodeURIComponent(`video/news/${localId}/show.jpg`)}`;
    }
    return item;
  }

  async getItem(id) {
    const results = await this.resolvePlayables(id);
    return results[0] || null;
  }

  async getList(id) {
    return this.getItem(id);
  }

  async resolveSiblings() {
    return { parent: null, items: [] };
  }

  async search() { return []; }
}
