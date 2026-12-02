// __backend/src/1_adapters/content/singalong/SingalongAdapter.mjs
import path from 'path';
import { parseFile } from 'music-metadata';
import {
  loadYamlByPrefix,
  loadContainedYaml,
  findMediaFileByPrefix,
  fileExists,
  dirExists,
  listDirs,
  listYamlFiles,
  loadYamlFromPathAsync,
  fileSignature
} from '#system/utils/FileIO.mjs';
import { PlayableItem } from "../../../domain/capabilities/Playable.mjs";
import { textMetadata } from "../../../domain/text/textMetadata.mjs";
import { stanzaBlocks } from "../../../domain/text/textBlocks.mjs";
import { mapBounded } from "../../boundedMap.mjs";

/** Reads a media file's length in seconds (0 when it cannot be read). */
async function probeMediaSeconds(file) {
  try {
    const meta = await parseFile(file, { duration: true });
    return Math.round(meta?.format?.duration) || 0;
  } catch {
    return 0;
  }
}

// Friendly display titles for the on-disk collection folder keys.
const SINGALONG_COLLECTION_TITLES = {
  hymn: 'Hymns',
  primary: 'Primary Songs',
};

// Search matches titles in an in-memory index instead of building every song.
// It used to call getItem for each of the ~650 songs per search (a directory
// scan to find the YAML, the YAML, the manifest, a scan for the audio file and
// an MP3 header read for its length, per song): ~1 s alone, 8 s (its budget)
// beside the other sources, so "hymn" timed out. The index holds each song's
// collection, number and title; only the matches are built, and built songs
// are kept until the index is rebuilt. Reused this long; an older index is
// served while the next one builds. Songs added on disk show up within it.
const SEARCH_INDEX_TTL_MS = 10 * 60 * 1000;

/** Lowercase, "&" as "and", apostrophes dropped, other punctuation a space (as RelevanceScoringService folds). */
function foldText(text) {
  return String(text ?? '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/['‘’ʼ]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

/** A song's first line: the first line of its first stanza. */
function firstLine(verses) {
  const first = Array.isArray(verses) ? verses[0] : null;
  return String((Array.isArray(first) ? first[0] : first) ?? '');
}

/** The song with `metadata.match` saying it matched by name (title, first line or number). */
function withNameMatch(item) {
  item.metadata = { ...(item.metadata || {}), match: { kind: 'name' } };
  return item;
}

/**
 * Adapter for participatory sing-along content (hymns, primary songs).
 * Uses the 'singalong:' prefix for compound IDs.
 *
 * ID format: singalong:{collection}/{number}
 * Examples: singalong:hymn/123, singalong:primary/1
 */
export class SingalongAdapter {
  /**
   * @param {Object} config
   * @param {string} config.dataPath - Path to data files (YAML metadata)
   * @param {string} config.mediaPath - Path to media files
   * @param {Object} [config.mediaProgressMemory] - Media progress memory instance
   */
  constructor({ dataPath, mediaPath, mediaProgressMemory, storagePaths, probeDuration }) {
    this.dataPath = dataPath;
    this.mediaPath = mediaPath;
    this.mediaProgressMemory = mediaProgressMemory || null;
    this.storagePaths = storagePaths || {};
    this.probeDuration = typeof probeDuration === 'function' ? probeDuration : probeMediaSeconds;
    /** `<collection>/<number>` → seconds, read by songDurations. */
    this._songDurations = new Map();
  }

  get source() {
    return 'singalong';
  }

  get contentFormat() {
    return 'singalong';
  }

  get prefixes() {
    return [{ prefix: 'singalong' }];
  }

  canResolve(id) {
    return id.startsWith('singalong:');
  }

  /**
   * Get item by local ID (without prefix)
   * @param {string} localId - e.g., "hymn/2" or "primary/custom-song"
   * @returns {Promise<Object|null>}
   */
  async getItem(id) {
    // Strip source prefix if present (router passes compound ID)
    const localId = id.replace(/^singalong:/, '');
    const [collection, ...rest] = localId.split('/');
    const itemId = rest.join('/');
    const collectionPath = path.join(this.dataPath, collection);

    // Load collection manifest if exists
    const manifest = this._loadManifest(collection);

    // Load item metadata
    let metadata;
    if (/^\d+$/.test(itemId)) {
      // Numeric ID - use prefix matching
      metadata = loadYamlByPrefix(collectionPath, itemId);
    } else {
      // Non-numeric - direct path lookup
      metadata = loadContainedYaml(collectionPath, itemId);
    }

    if (!metadata) return null;

    // Find media file - search preferred subdirectories if configured
    const mediaFile = this._findPreferredMedia(
      collection, manifest, metadata.number || itemId
    );

    // Get duration from YAML metadata, or read from media file
    let duration = metadata.duration || 0;
    if (!duration && mediaFile) {
      try {
        const meta = await parseFile(mediaFile, { duration: true });
        duration = parseInt(meta?.format?.duration) || 0;
      } catch {
        // Ignore metadata parsing errors
      }
    }

    // Build response with category defaults + manifest overrides
    const style = { ...this._getDefaultStyle(), ...manifest?.style };
    const contentType = manifest?.contentType || 'stanzas';

    return new PlayableItem({
      id: `singalong:${localId}`,
      source: 'singalong',
      title: metadata.title || `${collection} ${itemId}`,
      subtitle: metadata.subtitle || `${collection} #${metadata.number || itemId}`,
      thumbnail: this._collectionThumbnail(collection),
      mediaUrl: `/api/v1/stream/singalong/${localId}`,
      mediaType: 'audio',
      duration,
      content: {
        type: contentType,
        data: metadata.verses || []
      },
      style,
      type: collection,
      storagePath: this.getStoragePath(`singalong:${collection}`),
      metadata: {
        contentFormat: 'singalong',
        collection,
        category: 'singalong',
        ...metadata,
        // Canonical number: derive from the route's numeric itemId so the
        // frontend has a stable field regardless of the YAML key name
        // (hymn_num, song_number, etc.).  Placed after spread so it can't
        // be overwritten by collection-specific YAML fields.
        number: /^\d+$/.test(itemId) ? parseInt(itemId) : (metadata.number ?? null),
        // textKind for a hymn (spec 4.1, B4); Primary and sacred songs carry none.
        ...textMetadata(`singalong:${localId}`, metadata, metadata.title)
      }
    });
  }

  /**
   * Load collection manifest
   * @param {string} collection - Collection name
   * @returns {Object|null}
   * @private
   */
  _loadManifest(collection) {
    try {
      return loadContainedYaml(path.join(this.dataPath, collection), 'manifest');
    } catch {
      return null;
    }
  }

  /**
   * Find media file using manifest-driven subdirectory preference.
   *
   * When the manifest defines `mediaPreference.subdirs`, the adapter iterates
   * each entry in order, calling `findMediaFileByPrefix()` on:
   *   - `{mediaPath}/{collection}/{subdir}` for non-empty entries
   *   - `{mediaPath}/{collection}` for empty-string entries (collection root)
   *
   * Returns the first match, or null if none found.
   * Falls back to searching only the collection root when no preference is set.
   *
   * @param {string} collection - Collection name (e.g., 'hymn', 'primary')
   * @param {Object|null} manifest - Loaded manifest (may be null)
   * @param {string|number} prefix - Numeric prefix to match media files
   * @returns {string|null} Full path to media file, or null
   * @private
   */
  _findPreferredMedia(collection, manifest, prefix) {
    const collectionMediaDir = path.join(this.mediaPath, collection);
    const subdirs = manifest?.mediaPreference?.subdirs;

    if (!subdirs || !Array.isArray(subdirs) || subdirs.length === 0) {
      // No preference configured - search collection root only
      return findMediaFileByPrefix(collectionMediaDir, prefix);
    }

    // Search each configured subdirectory in order
    for (const subdir of subdirs) {
      const searchDir = subdir
        ? path.join(collectionMediaDir, subdir)
        : collectionMediaDir;
      const found = findMediaFileByPrefix(searchDir, prefix);
      if (found) return found;
    }

    return null;
  }

  /**
   * Resolve collection icon path on disk.
   * Checks manifest `icon` field first, then convention `icon.svg`.
   * @param {string} collection - Collection name (e.g., 'hymn')
   * @returns {string|null} Absolute file path or null
   */
  resolveCollectionIcon(collection) {
    const collectionPath = path.join(this.dataPath, collection);
    const manifest = this._loadManifest(collection);
    if (manifest?.icon) {
      const explicit = path.join(collectionPath, manifest.icon);
      if (fileExists(explicit)) return explicit;
    }
    const convention = path.join(collectionPath, 'icon.svg');
    if (fileExists(convention)) return convention;
    return null;
  }

  /**
   * Build a thumbnail URL for a collection if an icon exists.
   * @param {string} collection - Collection name
   * @returns {string|null}
   * @private
   */
  _collectionThumbnail(collection) {
    const icon = this.resolveCollectionIcon(collection);
    return icon ? `/api/v1/local-content/collection-icon/singalong/${collection}` : null;
  }

  /**
   * Get default style for singalong content
   * @returns {Object}
   * @private
   */
  _getDefaultStyle() {
    return {
      fontFamily: 'serif',
      fontSize: '1.4rem',
      textAlign: 'center'
    };
  }

  /**
   * List collections or items in a collection
   * @param {string} localId - Empty for collections, or collection name for items.
   *   Accepts compound IDs too (routers pass "singalong:" / "singalong:hymn").
   * @returns {Promise<Object>}
   */
  async getList(localId) {
    // Strip source prefix if present (list router passes compound IDs, so a
    // root browse arrives as "singalong:" — without stripping it we'd look
    // for a collection literally named "singalong:" and return nothing)
    localId = (localId || '').replace(/^singalong:/, '');
    if (!localId) {
      // List all collections
      const collections = listDirs(this.dataPath);
      return {
        id: 'singalong:',
        source: 'singalong',
        category: 'singalong',
        itemType: 'container',
        items: collections.map(name => ({
          id: `singalong:${name}`,
          source: 'singalong',
          // Folder keys are lowercase ("hymn", "primary") — present them as
          // pluralized Title Case ("Hymns", "Primary Songs" via the map).
          title: SINGALONG_COLLECTION_TITLES[name]
            ?? (name.charAt(0).toUpperCase() + name.slice(1)),
          thumbnail: this._collectionThumbnail(name),
          itemType: 'container'
        }))
      };
    }

    const [collection, ...rest] = localId.split('/');
    const subPath = rest.join('/');

    if (!subPath) {
      // List items in collection
      const collectionPath = path.join(this.dataPath, collection);
      const files = listYamlFiles(collectionPath);

      const items = [];
      for (const file of files) {
        const match = file.match(/^0*(\d+)/);
        if (match) {
          const item = await this.getItem(`${collection}/${match[1]}`);
          if (item) items.push(item);
        }
      }

      return {
        id: `singalong:${collection}`,
        source: 'singalong',
        category: 'singalong',
        collection,
        itemType: 'container',
        items
      };
    }

    // Subfolder listing - return the item
    return this.getItem(localId);
  }

  /**
   * Resolve playable items from a local ID
   * @param {string} localId - Item or collection ID
   * @returns {Promise<Array>}
   */
  async resolvePlayables(localId) {
    const item = await this.getItem(localId);
    if (item) return [item];

    const list = await this.getList(localId);
    return list?.items || [];
  }

  /**
   * Get storage path for watch state persistence
   * @returns {string}
   */
  getStoragePath(id) {
    if (id) {
      const localId = id.replace(/^singalong:/, '');
      const collection = localId.split('/')[0];
      if (this.storagePaths[collection]) return this.storagePaths[collection];
    }
    return 'singalong';
  }

  /**
   * Search capabilities for ContentQueryService
   */
  getSearchCapabilities() {
    return {
      canonical: ['text'],
      specific: ['collection']
    };
  }

  /**
   * Search singalong content by text (spec 10.4). Every collection (hymns, Primary
   * songs, sacred) unless the query narrows it with `singalong.collection` (the phone
   * sends `hymn`: the owner left Primary and sacred songs out of the phone's search;
   * the `primary:` / `hymn:` prefix aliases send theirs) or `collection`. A song matches by title,
   * by its first line, or by number when the whole query is the number ("5", "hymn 5");
   * a number is never matched inside a longer one. Titles and lines are compared folded
   * ("&" as "and", apostrophes dropped). Every result carries `metadata.match = {kind:
   * 'name'}`. Empty text lists the collection, as before.
   * @param {Object} query - Search query
   * @param {string} query.text - Text to search for
   * @param {string} [query['singalong.collection']] - Limit to one collection
   * @param {string} [query.collection] - Limit to one collection (older form)
   * @param {number} [query.take] - Limit results
   * @returns {Promise<{items: Array, total: number}>}
   */
  async search(query) {
    const { text, take = 50 } = query;
    const numberQuery = /^(hymn\s+)?(\d+)$/i.exec(String(text || '').trim());
    // "hymn 5" names the hymn collection; a bare "5" is number 5 wherever it is.
    const collection = query['singalong.collection'] || query.collection || (numberQuery?.[1] ? 'hymn' : null);
    const folded = foldText(text);
    const wanted = numberQuery ? String(Number(numberQuery[2])) : null;
    const items = [];

    const index = await this._searchIndex();
    for (const entry of index.entries) {
      if (collection && entry.collection !== collection) continue;
      const matched = !folded
        || (wanted != null ? String(Number(entry.number)) === wanted
          : (entry.titleFolded.includes(folded) || entry.firstLineFolded.includes(folded)));
      if (!matched) continue;

      const item = await this._indexedItem(index, entry);
      if (!item) continue;
      items.push(withNameMatch(item));
      if (items.length >= take) break;
    }

    return { items, total: items.length };
  }

  /**
   * Build the search index ahead of the first search (called once at boot).
   * @returns {Promise<{entries: number}>}
   */
  async prepareSearch() {
    const index = await this._searchIndex();
    return { entries: index.entries.length };
  }

  /**
   * A collection's songs for browsing (the text: source, spec 8.2): id, number and
   * title from the search index, in number order. No song is built.
   * @param {string} collection - e.g. "hymn"
   * @returns {Promise<Array<{id: string, number: number, title: string}>>}
   */
  async songEntries(collection) {
    const index = await this._searchIndex();
    return index.entries
      .filter(entry => entry.collection === collection)
      .map(entry => ({ id: `singalong:${collection}/${Number(entry.number)}`, number: Number(entry.number), title: entry.title }))
      .sort((a, b) => a.number - b.number);
  }

  /**
   * Reads the length of every song of a collection from its audio, four at a time and
   * yielding between songs, and keeps it (the text: source's boot warm-up; never on a
   * request). A song whose audio is not found, or whose length could not be read, is
   * left unread, so a later call reads it.
   * @param {string} collection - e.g. "hymn"
   * @param {{limit?: number}} [options]
   * @returns {Promise<Map<string, number>>} `<collection>/<number>` → seconds, for the songs read
   */
  async songDurations(collection, { limit = 4 } = {}) {
    const manifest = this._loadManifest(collection);
    const songs = await this.songEntries(collection);
    const read = new Map();
    await mapBounded(songs, async (song) => {
      const key = `${collection}/${song.number}`;
      if (this._songDurations.has(key)) {
        read.set(key, this._songDurations.get(key));
        return;
      }
      const file = this._findPreferredMedia(collection, manifest, song.number);
      if (!file) return;
      const seconds = await this.probeDuration(file);
      // A probe that read nothing is not kept: the next warm-up reads it again.
      if (!(seconds > 0)) return;
      this._songDurations.set(key, seconds);
      read.set(key, seconds);
    }, { limit });
    return read;
  }

  /**
   * A collection's songs as loaders for the words-in-the-text index (TextSearchIndex,
   * spec 10.5), in number order, by canonical id (`singalong:hymn/<n>`). `load()` reads
   * the song's YAML asynchronously and answers its stanza blocks.
   * @param {string} collection - e.g. "hymn"
   * @returns {Promise<Array<{id: string, kind: string, load: () => Promise<Array>}>>}
   */
  async textDocuments(collection) {
    const index = await this._searchIndex();
    const kind = collection === 'hymn' ? 'hymn' : collection;
    return index.entries
      .filter(entry => entry.collection === collection && entry.file)
      .sort((a, b) => Number(a.number) - Number(b.number))
      .map(entry => ({
        id: `singalong:${collection}/${Number(entry.number)}`,
        kind,
        load: async () => {
          const data = await loadYamlFromPathAsync(path.join(this.dataPath, collection, entry.file));
          return stanzaBlocks(data?.verses);
        },
      }));
  }

  /**
   * The collection folder's signature (changes when a song is added, removed or
   * renamed), or '' when it is not there.
   * @param {string} collection
   * @returns {string}
   */
  textSourcesSignature(collection) {
    const clean = String(collection || '');
    if (!clean || clean.startsWith('.') || clean.includes('/')) return '';
    return fileSignature(path.join(this.dataPath, clean)) || '';
  }

  /**
   * Whether a collection folder (hymn, primary) is in the data tree.
   * @param {string} collection
   * @returns {boolean}
   */
  hasCollection(collection) {
    const clean = String(collection || '');
    if (!clean || clean.startsWith('.') || clean.includes('/')) return false;
    return dirExists(path.join(this.dataPath, clean));
  }

  /**
   * A song's length as songDurations read it, or null. Reads nothing.
   * @param {string} collection
   * @param {number|string} number
   * @returns {number|null}
   */
  songDuration(collection, number) {
    return this._songDurations.get(`${collection}/${Number(number)}`) ?? null;
  }

  /**
   * The search index (see SEARCH_INDEX_TTL_MS). One build at a time, shared by
   * every caller; a stale index is served while its replacement builds.
   * @returns {Promise<{entries: Array<{collection: string, number: string, title: string, titleLower: string}>, items: Map}>}
   * @private
   */
  _searchIndex() {
    const state = this._searchIndexState ?? {};
    if (state.index && Date.now() - state.builtAt < SEARCH_INDEX_TTL_MS) {
      return Promise.resolve(state.index);
    }
    if (!state.building) {
      const building = this._buildSearchIndex().then((index) => {
        this._searchIndexState = { index, builtAt: Date.now(), building: null };
        return index;
      }, (error) => {
        this._searchIndexState = { ...this._searchIndexState, building: null };
        throw error;
      });
      this._searchIndexState = { ...state, building };
      return state.index ? Promise.resolve(state.index) : building;
    }
    return state.index ? Promise.resolve(state.index) : state.building;
  }

  /** @private */
  async _buildSearchIndex() {
    const entries = [];
    for (const coll of listDirs(this.dataPath)) {
      const collectionPath = path.join(this.dataPath, coll);
      if (!dirExists(collectionPath)) continue;
      const songs = [];
      for (const file of listYamlFiles(collectionPath, { stripExtension: false })) {
        const match = file.match(/^0*(\d+)/);
        if (!match) continue;
        songs.push({ file, number: match[1] });
      }
      const metadata = await Promise.all(songs.map(({ file }) =>
        loadYamlFromPathAsync(path.join(collectionPath, file))
      ));
      songs.forEach(({ number }, i) => {
        const title = metadata[i]?.title || `${coll} ${number}`;
        entries.push({
          collection: coll,
          number,
          file: songs[i].file,
          title: String(title),
          titleLower: String(title).toLowerCase(),
          titleFolded: foldText(title),
          firstLineFolded: foldText(firstLine(metadata[i]?.verses)),
        });
      });
    }
    return { entries, items: new Map() };
  }

  /**
   * A matched song, built once per index.
   * @private
   */
  async _indexedItem(index, entry) {
    const key = `${entry.collection}/${entry.number}`;
    if (!index.items.has(key)) {
      index.items.set(key, this.getItem(key).catch(() => null));
    }
    return index.items.get(key);
  }

  // ---------------------------------------------------------------------------
  // Sibling resolution (ISiblingsCapable)
  // ---------------------------------------------------------------------------

  /**
   * Resolve siblings for singalong items.
   * Singalong items belong to collections (hymn, primary).
   * Siblings are all items in the same collection.
   *
   * @param {string} compoundId - e.g., "singalong:hymn/123", "hymn/123"
   * @returns {Promise<{parent: Object|null, items: Array}|null>}
   */
  async resolveSiblings(compoundId) {
    const localId = compoundId.replace(/^singalong:/, '');
    if (!localId) return null;

    // Extract collection from ID path: "hymn/123" → "hymn"
    const [collection] = localId.split('/');
    if (!collection) return null;

    const listResult = await this.getList(collection);
    const items = Array.isArray(listResult)
      ? listResult
      : (listResult?.items || listResult?.children || []);

    const titleized = collection.charAt(0).toUpperCase() + collection.slice(1);
    const parent = {
      id: `singalong:${collection}`,
      title: `${titleized}s`,
      source: 'singalong',
      thumbnail: items[0]?.thumbnail || null,
      parentId: null,
      libraryId: null
    };

    return { parent, items };
  }
}

export default SingalongAdapter;