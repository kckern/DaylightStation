/**
 * ShareFileIndex — the IShareFileIndex adapter: one small JSON file beside the share temp files
 * (`<share dir>/index.json`, never under the synced media mount), mapping `<provider>:<sourceId>` to the
 * fetched file's name (the job id it was fetched under) and its height when known.
 *
 * It survives an app PROCESS restart (the temp folder stays); a container that is recreated starts with an
 * empty folder and an empty index, and a shared video then plays from its stream until it is shared again.
 * Entries are hints: the use case checks the file is still held before it names it.
 *
 *   record({ provider, sourceId, name, height, title, duration })
 *   lookup(provider, sourceId) -> { name, height, title, duration } | null
 *   forget(name)
 *   sweep({ maxAgeMs }) -> number   (the same age as the files themselves)
 *
 * Reference: __docs/reference/core/share.md (The fetched file outlives the job)
 */
import { readFile, writeFileAtomic } from '#system/utils/FileIO.mjs';
import { IShareFileIndex } from '../../../../__app_modules/media/media/server/application/share/ports/IShareFileIndex.mjs';

const NAME = /^s[0-9a-f]{12}$/;
const KEY_PART = /^[A-Za-z0-9_-]{1,64}$/;
/** More than a day of shares; the sweep keeps it far below this. */
const MAX_ENTRIES = 500;

const keyOf = (provider, sourceId) => (KEY_PART.test(String(provider ?? '')) && KEY_PART.test(String(sourceId ?? '')) ? `${provider}:${sourceId}` : null);
const positive = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : null);

export class ShareFileIndex extends IShareFileIndex {
  #path; #logger; #clock; #entries = null;

  /**
   * @param {object} deps
   * @param {string} deps.path - the index file (in the share temp folder)
   */
  constructor({ path, logger = console, clock = Date.now }) {
    super();
    if (!path) throw new Error('ShareFileIndex requires path');
    this.#path = path;
    this.#logger = logger;
    this.#clock = clock;
  }

  /** Read once, lazily: a missing or unreadable file is an empty index (it is only a cache of what is on disk). */
  #load() {
    if (this.#entries) return this.#entries;
    this.#entries = new Map();
    try {
      const raw = JSON.parse(readFile(this.#path) || '{}');
      for (const [key, entry] of Object.entries(raw?.entries ?? {})) {
        if (entry && NAME.test(String(entry.name))) this.#entries.set(key, entry);
      }
    } catch (error) {
      this.#logger.warn?.('share.file-index.unreadable', { error: String(error.message).slice(0, 120) });
    }
    return this.#entries;
  }

  #save() {
    try {
      writeFileAtomic(this.#path, JSON.stringify({ entries: Object.fromEntries(this.#entries) }));
    } catch (error) {
      // The index is a hint: a failed write costs a second fetch of the same video, nothing more.
      this.#logger.warn?.('share.file-index.write-failed', { error: String(error.message).slice(0, 120) });
    }
  }

  record({ provider, sourceId, name, height = null, title = null, duration = null }) {
    const key = keyOf(provider, sourceId);
    if (!key || !NAME.test(String(name))) return;
    const entries = this.#load();
    entries.delete(key);   // re-inserted last: the newest file of a video wins, and the oldest goes first
    entries.set(key, {
      name, height: positive(height), at: this.#clock(),
      title: typeof title === 'string' ? title.slice(0, 300) : null, duration: positive(duration),
    });
    while (entries.size > MAX_ENTRIES) entries.delete(entries.keys().next().value);
    this.#save();
    this.#logger.debug?.('share.file-index.recorded', { provider, sourceId, name });
  }

  lookup(provider, sourceId) {
    const key = keyOf(provider, sourceId);
    const entry = key ? this.#load().get(key) : null;
    return entry ? { name: entry.name, height: entry.height ?? null, title: entry.title ?? null, duration: entry.duration ?? null } : null;
  }

  forget(name) {
    const entries = this.#load();
    let changed = false;
    for (const [key, entry] of entries) {
      if (entry.name === name) { entries.delete(key); changed = true; }
    }
    if (changed) this.#save();
  }

  /** Entries older than the files' own sweep age: their files are gone. @returns {number} */
  sweep({ maxAgeMs }) {
    const entries = this.#load();
    const now = this.#clock();
    let dropped = 0;
    for (const [key, entry] of entries) {
      if (!(now - Number(entry.at) < maxAgeMs)) { entries.delete(key); dropped += 1; }
    }
    if (dropped) this.#save();
    return dropped;
  }
}

export default ShareFileIndex;
