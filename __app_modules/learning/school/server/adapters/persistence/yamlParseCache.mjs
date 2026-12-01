/**
 * yamlParseCache — School's YAML stores keep each file's parse until the file
 * changes on disk.
 *
 * WHY. A single learner's status-board re-read (the teacher day row and the
 * agenda preview after a School event) parsed the same small files over and
 * over: the learner's assignment file sixteen times, every card-ladder status
 * and day file, the whole language-study log, every learning-evidence day, the
 * book log and the program-day files. About 50 ms of every re-read was YAML
 * parsing of files that had not changed (CPU profile, 2026-11-30).
 *
 * HOW. Each read stats the file. The signature is mtime, size and inode, so
 * every write — an atomic rename (new inode) or an in-place rewrite (new
 * mtime) — by this process or any other is seen by the next read. A read is
 * never staler than the disk. Failures are not kept: a file that cannot be
 * read or parsed throws exactly as `readFileSync` + `yaml.load` would, every
 * time.
 *
 * WHAT CALLERS GET. The cached value is deep-frozen. `read*` hands out a deep
 * copy, which the caller may edit as freely as a fresh parse; `shared: true`
 * hands out the frozen value itself, for read-only callers that copy what they
 * keep (an edit throws rather than corrupting the cache).
 *
 * @module adapters/school/persistence/yamlParseCache
 */
import yaml from 'js-yaml';
import {
  fileSignature, getFileStatsAsync, readTextFromPath, readTextFromPathAsync, resolveYamlPath,
} from '#system/utils/FileIO.mjs';

const DEFAULT_MAX_ENTRIES = 4096;

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) deepFreeze(value[key]);
  }
  return value;
}

function signatureOf(stat) {
  return `${stat.mtimeMs}:${stat.size}:${stat.ino}`;
}

export class YamlParseCache {
  #entries = new Map(); // file -> { signature, text, value }, least recently used first
  #maxEntries;
  #parse;
  #stats = { hits: 0, misses: 0 };

  constructor({ maxEntries = DEFAULT_MAX_ENTRIES, parse = (text) => yaml.load(text) } = {}) {
    this.#maxEntries = Number.isInteger(maxEntries) && maxEntries > 0 ? maxEntries : DEFAULT_MAX_ENTRIES;
    this.#parse = parse;
  }

  /**
   * The file's text and parse. Throws what the read or the parse throws
   * (`ENOENT` for a missing file).
   * @param {string} file
   * @param {{shared?: boolean}} [opts]
   * @returns {{text: string, value: any}}
   */
  readEntrySync(file, { shared = false } = {}) {
    // Null when the file cannot be stat'ed: the read below then answers.
    const signature = fileSignature(file);
    const hit = this.#hit(file, signature);
    if (hit) return this.#out(hit, shared);
    return this.#out(this.#store(file, signature, readTextFromPath(file)), shared);
  }

  /** {@link readEntrySync}, with the stat and read off the event loop. */
  async readEntry(file, { shared = false } = {}) {
    let signature = null;
    try { signature = signatureOf(await getFileStatsAsync(file)); } catch { /* let the read answer */ }
    const hit = this.#hit(file, signature);
    if (hit) return this.#out(hit, shared);
    const text = await readTextFromPathAsync(file);
    return this.#out(this.#store(file, signature, text), shared);
  }

  /** The parse only. */
  readSync(file, opts) { return this.readEntrySync(file, opts).value; }

  /** The parse only, async. */
  async read(file, opts) { return (await this.readEntry(file, opts)).value; }

  /**
   * `loadYaml` (FileIO) through the cache: `basePath` without an extension
   * tries `.yml` then `.yaml`; null when neither exists.
   */
  loadSync(basePath, opts) {
    const file = resolveYamlPath(basePath);
    return file ? this.readSync(file, opts) : null;
  }

  /**
   * `loadYamlSafe` (FileIO) through the cache: null when absent or not valid
   * YAML; a file that exists but cannot be read still throws.
   */
  loadSafeSync(basePath, opts) {
    try {
      return this.loadSync(basePath, opts);
    } catch (error) {
      if (error?.name === 'YAMLException') return null;
      throw error;
    }
  }

  stats() { return { ...this.#stats, size: this.#entries.size }; }

  #hit(file, signature) {
    if (!signature) return null;
    const entry = this.#entries.get(file);
    if (!entry || entry.signature !== signature) return null;
    this.#stats.hits += 1;
    this.#entries.delete(file);
    this.#entries.set(file, entry);
    return entry;
  }

  #store(file, signature, text) {
    this.#stats.misses += 1;
    // A parse that throws is not kept (and drops any older entry).
    this.#entries.delete(file);
    const entry = { signature, text, value: deepFreeze(this.#parse(text)) };
    if (signature) {
      this.#entries.set(file, entry);
      while (this.#entries.size > this.#maxEntries) this.#entries.delete(this.#entries.keys().next().value);
    }
    return entry;
  }

  #out(entry, shared) {
    return { text: entry.text, value: shared ? entry.value : structuredClone(entry.value) };
  }
}

/** The one cache School's YAML stores share (files are absolute paths, so they cannot collide). */
export const schoolYamlParseCache = new YamlParseCache();

export default schoolYamlParseCache;
