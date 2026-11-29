/**
 * ShareFileIndex — the IShareFileIndex adapter: which fetched file holds which video, keyed
 * `<provider>:<sourceId>`, with the name the file was fetched under (its job id) and its height when known.
 *
 * Where it lives, and what is kept there:
 *   - In memory: every entry (a file the app's own fetcher put in container temp storage is still
 *     useful until the process ends).
 *   - On disk (`path`, a YAML file in the household data tree, e.g. `household/share/file-index.yml`;
 *     the composition chooses it): only DURABLE entries, files a store outside the container holds
 *     (the fetch service). A deploy recreates the container and wipes its temp folder, so a
 *     temp-folder entry would point at nothing after it: it is never written.
 * Written atomically (staged and renamed through the system FileIO), at most 200 entries, oldest out.
 * Entries are hints: the use case checks a file is still held when it is looked up (lazily, never at
 * boot) and forgets the ones that are gone.
 *
 *   record({ provider, sourceId, name, height, title, duration, durable })
 *   lookup(provider, sourceId) -> { name, height, title, duration, durable } | null
 *   forget(name)
 *   sweep({ maxAgeMs }) -> number   (the same age as the files themselves)
 *
 * Reference: __docs/reference/core/share.md (Shares play the video's own id)
 */
import { loadYamlFromPath, saveYamlToPathAtomic } from '#system/utils/FileIO.mjs';
import { IShareFileIndex } from '../../../../__app_modules/media/media/server/application/share/ports/IShareFileIndex.mjs';

const NAME = /^s[0-9a-f]{12}$/;
const KEY_PART = /^[A-Za-z0-9_-]{1,64}$/;
/** At most this many entries (memory and disk); the oldest goes first. */
export const SHARE_FILE_INDEX_MAX = 200;

const keyOf = (provider, sourceId) => (KEY_PART.test(String(provider ?? '')) && KEY_PART.test(String(sourceId ?? '')) ? `${provider}:${sourceId}` : null);
const positive = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : null);

export class ShareFileIndex extends IShareFileIndex {
  #path; #logger; #clock; #max; #entries = null;

  /**
   * @param {object} deps
   * @param {string|null} deps.path - the YAML file durable entries are kept in; null keeps everything in memory only
   */
  constructor({ path = null, logger = console, clock = Date.now, max = SHARE_FILE_INDEX_MAX } = {}) {
    super();
    this.#path = path || null;
    this.#logger = logger;
    this.#clock = clock;
    this.#max = max;
  }

  /** Read once, lazily: a missing or unreadable file is an empty index (it is only a cache of what is held). */
  #load() {
    if (this.#entries) return this.#entries;
    this.#entries = new Map();
    if (!this.#path) return this.#entries;
    const raw = loadYamlFromPath(this.#path);
    const listed = raw && typeof raw === 'object' && raw.entries && typeof raw.entries === 'object' ? raw.entries : {};
    // Oldest first, so the Map's order is the eviction order.
    const rows = Object.entries(listed)
      .filter(([key, entry]) => /^[^:]+:[^:]+$/.test(key) && entry && NAME.test(String(entry.name)))
      .sort(([, a], [, b]) => Number(a.at) - Number(b.at));
    for (const [key, entry] of rows) this.#entries.set(key, { ...entry, durable: true });
    while (this.#entries.size > this.#max) this.#entries.delete(this.#entries.keys().next().value);
    return this.#entries;
  }

  #save() {
    if (!this.#path) return;
    const durable = {};
    for (const [key, entry] of this.#entries) {
      if (!entry.durable) continue;
      const { durable: _d, ...kept } = entry;
      durable[key] = kept;
    }
    try {
      saveYamlToPathAtomic(this.#path, { entries: durable });
    } catch (error) {
      // The index is a hint: a failed write costs a second fetch of the same video, nothing more.
      this.#logger.warn?.('share.file-index.write-failed', { error: String(error.message).slice(0, 120) });
    }
  }

  record({ provider, sourceId, name, height = null, title = null, duration = null, durable = false }) {
    const key = keyOf(provider, sourceId);
    if (!key || !NAME.test(String(name))) return;
    const entries = this.#load();
    const before = entries.get(key);
    entries.delete(key);   // re-inserted last: the newest file of a video wins, and the oldest goes first
    entries.set(key, {
      name, height: positive(height), at: this.#clock(),
      title: typeof title === 'string' ? title.slice(0, 300) : null, duration: positive(duration),
      durable: durable === true,
    });
    while (entries.size > this.#max) entries.delete(entries.keys().next().value);
    // Only a change to what is on disk is written (a temp-folder entry replacing a durable one is too).
    if (durable === true || before?.durable) this.#save();
    this.#logger.debug?.('share.file-index.recorded', { provider, sourceId, name, durable: durable === true });
  }

  lookup(provider, sourceId) {
    const key = keyOf(provider, sourceId);
    const entry = key ? this.#load().get(key) : null;
    return entry ? { name: entry.name, height: entry.height ?? null, title: entry.title ?? null, duration: entry.duration ?? null, durable: entry.durable === true } : null;
  }

  forget(name) {
    const entries = this.#load();
    let changedDisk = false;
    for (const [key, entry] of entries) {
      if (entry.name !== name) continue;
      entries.delete(key);
      if (entry.durable) changedDisk = true;
    }
    if (changedDisk) this.#save();
  }

  /** Entries older than the files' own sweep age: their files are gone. @returns {number} */
  sweep({ maxAgeMs }) {
    const entries = this.#load();
    const now = this.#clock();
    let dropped = 0;
    let changedDisk = false;
    for (const [key, entry] of entries) {
      if (now - Number(entry.at) < maxAgeMs) continue;
      entries.delete(key);
      dropped += 1;
      if (entry.durable) changedDisk = true;
    }
    if (changedDisk) this.#save();
    return dropped;
  }
}

export default ShareFileIndex;
