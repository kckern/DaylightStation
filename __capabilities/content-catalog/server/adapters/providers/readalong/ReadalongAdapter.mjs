// __backend/src/1_adapters/content/readalong/ReadalongAdapter.mjs
import path from 'path';
import { parseFile } from 'music-metadata';
import {
  buildContainedPath,
  loadYamlByPrefix,
  loadContainedYaml,
  findMediaFileByPrefix,
  fileExists,
  dirExists,
  listDirs,
  listEntries,
  listYamlFiles,
  readDirectoryAsync,
  fileExistsAsync,
  loadYamlFromPathAsync,
  fileSignature
} from '#system/utils/FileIO.mjs';
import { ItemSelectionService } from "../../../domain/services/ItemSelectionService.mjs";
import { PlayableItem } from "../../../items.mjs";
import { wholeMediaTimeline } from "../../../domain/services/wholeMediaTimeline.mjs";
import { textMetadata } from "../../../domain/text/textMetadata.mjs";
import { isNonTalkTitle } from "../../../domain/text/textIds.mjs";
import { scriptureBlocks, talkBlocks, stanzaBlocks } from "../../../domain/text/textBlocks.mjs";
import { bookTitle } from "../../../domain/text/scriptureBooks.mjs";
import { foldWords, nameMatches } from "../../../domain/text/nameMatch.mjs";
import { generateReference } from 'scripture-guide';

/**
 * True when an item path has an empty, `.` or `..` segment. The scripture resolver
 * copies id segments into the text and audio paths (a version, a recording), so such
 * an id could move a read; it answers no item, checked once before the resolver runs.
 */
function hasUnsafeSegment(itemPath) {
  return itemPath.split('/').some(seg => seg === '' || seg === '.' || seg === '..');
}

/** How long the scripture chapter index is reused before it is read again. */
const SCRIPTURE_INDEX_TTL_MS = 10 * 60 * 1000;

/** How long a collection's thumbnail url is reused before its cover is looked up again. */
const THUMBNAIL_TTL_MS = 10 * 60 * 1000;

/** A dated conference folder (`ldsgc202510`). */
const CONFERENCE_FOLDER = /^[a-z]+\d{6}$/;

/** File-number order ("2" before "12"); names that are not numbers after them, by name. */
function byFileNumber(a, b) {
  const na = /^\d+$/.test(a) ? Number(a) : NaN;
  const nb = /^\d+$/.test(b) ? Number(b) : NaN;
  if (!Number.isNaN(na) && !Number.isNaN(nb)) return na - nb;
  if (!Number.isNaN(na)) return -1;
  if (!Number.isNaN(nb)) return 1;
  return a.localeCompare(b);
}

/** Listed YAML file names (without extension) that are collection or conference files, not items. */
const NON_ITEM_FILES = new Set(['manifest', 'index']);

/**
 * A folder in the readalong tree that holds content. Hidden folders (`.claude`), tooling
 * (`_ingest`, `_backups`, `_deleteme`), dependencies and a `manifest` folder are not listed.
 */
function isContentFolder(name) {
  return !name.startsWith('.') && !name.startsWith('_') && name !== 'node_modules' && name !== 'manifest';
}

/** The item with `metadata.match` added. */
function withMatch(item, match) {
  item.metadata = { ...(item.metadata || {}), match };
  return item;
}

/**
 * A scripture search match as `metadata.match`. A reference that names a verse carries
 * the verse number and the index of its block (scriptureBlocks over the chapter's
 * verses, as the text route builds them).
 */
function scriptureMatch(match, item) {
  const kind = match.matchKind || 'reference';
  if (kind !== 'reference' || match.verseId == null) return { kind };
  const verses = Array.isArray(item?.content?.data) ? item.content.data : [];
  const entry = verses.find(v => Number(v?.verse_id) === Number(match.verseId));
  if (!entry) return { kind };
  const verse = String(entry.verse ?? '');
  const block = scriptureBlocks(verses).findIndex(b => b.t === 'verse' && b.n === verse);
  return { kind, verse, ...(block >= 0 ? { block } : {}) };
}

/**
 * The text fields (spec 4.1, B4) of a built readalong item. Talks never get here: a
 * readalong talk id answers the talk: item (spec B7), so no readalong item has a picture.
 */
function readalongTextMetadata(id, metadata, title) {
  return textMetadata(id, Array.isArray(metadata) ? {} : metadata, title);
}

/**
 * Adapter for follow-along readalong content (scripture, talks, poetry).
 * Uses the 'readalong:' prefix for compound IDs.
 *
 * ID format: readalong:{collection}/{path}
 * Examples: readalong:scripture/bom, readalong:talks/ldsgc
 */
export class ReadalongAdapter {
  /**
   * @param {Object} config
   * @param {string} config.dataPath - Path to data files (YAML metadata)
   * @param {string} config.mediaPath - Default path to media files
   * @param {Object<string, string>} [config.mediaPathMap] - Optional per-collection media base paths
   * @param {Object} [config.mediaProgressMemory] - Media progress memory instance
   * @param {(localId: string) => Promise<Object|null>} [config.resolveTalk] - A talk's one item
   *   (`talk:<localId>`, its mp4 stream) for a `readalong:talks/<localId>` id (spec B7). Without
   *   it a talk id answers no item, never a `/stream/readalong/talks/…` url that 404s.
   */
  constructor({ dataPath, mediaPath, mediaPathMap, mediaProgressMemory, storagePaths, resolveTalk }) {
    this.dataPath = dataPath;
    this.mediaPath = mediaPath;
    this.mediaPathMap = mediaPathMap || {};
    this.mediaProgressMemory = mediaProgressMemory || null;
    this.storagePaths = storagePaths || {};
    this.resolveTalk = typeof resolveTalk === 'function' ? resolveTalk : null;
    this.resolvers = {};
  }

  /** Timeline origins: a video chapter is one file streamed whole and played from 0 (ContentScroller), so its native time is content time; audio describes none. */
  describePlayback(item) { return wholeMediaTimeline(item); }

  get source() {
    return 'readalong';
  }

  get contentFormat() {
    return 'readalong';
  }

  get prefixes() {
    return [{ prefix: 'readalong' }];
  }

  canResolve(id) {
    return id.startsWith('readalong:');
  }

  /**
   * Get storage path for watch state persistence.
   * Returns manifest.storagePath if configured, otherwise 'readalong'.
   * @param {string} [id] - Item ID (compound or local) to determine collection
   * @returns {string}
   */
  getStoragePath(id) {
    if (id) {
      const localId = id.replace(/^readalong:/, '');
      const collection = localId.split('/')[0];
      if (this.storagePaths[collection]) return this.storagePaths[collection];
    }
    return 'readalong';
  }

  /**
   * Get item by local ID (without prefix)
   * For scripture volume selectors (e.g., "scripture/nt"), uses ItemSelectionService
   * to return the next chapter based on watch history.
   * @param {string} localId - e.g., "scripture/alma-32" or "talks/ldsgc202410/smith"
   * @returns {Promise<Object|null>}
   */
  async getItem(id) {
    // Strip source prefix if present (router passes compound ID)
    const localId = id.replace(/^readalong:/, '');
    // The whole id, collection included: "readalong:../decoy/secret" read outside the tree.
    if (!localId || hasUnsafeSegment(localId)) return null;
    const [collection, ...rest] = localId.split('/');
    let itemPath = rest.join('/');
    // One talk id (spec B7): a readalong talk is the talk: item and its mp4 stream.
    if (collection === 'talks' && itemPath) {
      return this.resolveTalk ? ((await this.resolveTalk(itemPath)) ?? null) : null;
    }
    const collectionPath = path.join(this.dataPath, collection);
    const mediaCollectionPath = path.join(this._getMediaBasePath(collection), collection);

    // Load collection manifest
    const manifest = this._loadManifest(collection);

    // Track resolved paths for text and audio (may differ for scripture)
    let textPath = itemPath;
    let audioPath = itemPath;
    let resolvedMeta = null;

    // Apply resolver if specified
    if (manifest?.resolver && itemPath) {
      const resolver = await this._loadResolver(manifest.resolver);
      if (resolver) {
        // Check if this is a volume-level request that should use selection
        const resolved = resolver.resolve(itemPath, collectionPath, {
          mediaPath: mediaCollectionPath,
          defaults: manifest?.defaults || {},
          audioDefaults: manifest?.audioDefaults || {},
          allowVolumeAsContainer: true
        });

        // If resolver indicates this is a container (volume selector), use selection
        if (resolved?.isContainer && resolved.volume) {
          const selectedItem = await this._selectNextItem(resolved, manifest);
          if (selectedItem) {
            return selectedItem;
          }
          // Fall through to default behavior if selection fails
        }

        // Re-resolve without container mode for normal item resolution
        const itemResolved = resolver.resolve(itemPath, collectionPath, {
          mediaPath: mediaCollectionPath,
          defaults: manifest?.defaults || {},
          audioDefaults: manifest?.audioDefaults || {}
        });

        if (itemResolved) {
          if (typeof itemResolved === 'string') {
            // Legacy resolver returns string
            textPath = itemResolved;
            audioPath = itemResolved;
          } else {
            // New resolver returns object with separate paths
            textPath = itemResolved.textPath;
            audioPath = itemResolved.audioPath;
            resolvedMeta = {
              volume: itemResolved.volume,
              textVersion: itemResolved.textVersion,
              audioRecording: itemResolved.audioRecording,
              verseId: itemResolved.verseId
            };
          }
        }
      }
    }

    // Load item metadata using text path
    // For scripture (resolver provides verseId), use prefix-based lookup so files
    // like "1-genesis-1.yml" are found by prefix "1". For all other readalong
    // content (poetry, talks), use exact path matching.
    let metadata;
    if (resolvedMeta?.verseId) {
      const parentDir = buildContainedPath(path.resolve(collectionPath), path.dirname(textPath));
      if (!parentDir) return null;
      metadata = loadYamlByPrefix(parentDir, resolvedMeta.verseId);
    } else {
      metadata = loadContainedYaml(collectionPath, textPath);
    }
    if (!metadata) return null;

    // Determine content type
    const contentType = manifest?.contentType || 'paragraphs';
    // Handle both object with verses key and array at root level
    const contentData = Array.isArray(metadata)
      ? metadata
      : (metadata.verses || metadata.content || metadata.paragraphs || []);

    // Find media files using audio path
    const mediaFile = this._findMediaFile(collection, audioPath, metadata);

    // Probe media file for duration if not in YAML metadata (cached)
    // mediaFile is an absolute path from findMediaFileByPrefix
    let duration = metadata.duration || 0;
    if (!duration && mediaFile) {
      if (!this._durationCache) this._durationCache = new Map();
      if (this._durationCache.has(mediaFile)) {
        duration = this._durationCache.get(mediaFile);
      } else {
        try {
          const probedMeta = await parseFile(mediaFile, { duration: true });
          duration = probedMeta?.format?.duration ? Math.round(probedMeta.format.duration) : 0;
        } catch (err) { /* leave as 0 */ }
        this._durationCache.set(mediaFile, duration);
      }
    }

    // Resolve ambient if enabled (skip for recordings that already contain music)
    const hasMusic = manifest?.musicRecordings?.includes(resolvedMeta?.audioRecording);
    const ambientUrl = (manifest?.ambient && !hasMusic) ? this._resolveAmbientUrl() : null;

    // Build style
    const style = { ...this._getDefaultStyle(), ...manifest?.style };

    // Build canonical ID using text path
    const canonicalId = `readalong:${collection}/${textPath}`;

    // Extract title - handle both object and array metadata
    const titleSource = Array.isArray(metadata) ? metadata[0] : metadata;
    const { title, subtitle } = this._extractTitles(manifest, titleSource, resolvedMeta, textPath);

    // Build parent/library metadata for admin UI display
    const volumeTitle = resolvedMeta?.volume && manifest?.volumeTitles?.[resolvedMeta.volume]
      ? manifest.volumeTitles[resolvedMeta.volume]
      : null;
    const collectionTitle = collection.charAt(0).toUpperCase() + collection.slice(1);

    return new PlayableItem({
      id: canonicalId,
      source: 'readalong',
      title,
      subtitle,
      thumbnail: this._collectionThumbnail(collection, resolvedMeta?.volume),
      mediaUrl: `/api/v1/stream/readalong/${collection}/${audioPath}`,
      mediaType: metadata.videoFile ? 'video' : 'audio',
      videoUrl: metadata.videoFile ? `/api/v1/stream/readalong/${collection}/${textPath}/video` : null,
      ambientUrl,
      duration,
      content: {
        type: contentType,
        data: contentData
      },
      style,
      type: collection,
      resumable: true,
      storagePath: this.getStoragePath(`readalong:${collection}`),
      metadata: {
        contentFormat: 'readalong',
        type: 'chapter',
        collection,
        category: 'readalong',
        parentTitle: volumeTitle,
        librarySectionTitle: collectionTitle,
        ...(resolvedMeta && { resolved: resolvedMeta }),
        ...(Array.isArray(metadata) ? {} : metadata),
        ...readalongTextMetadata(canonicalId, metadata, title)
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
    if (!this._manifestCache) this._manifestCache = new Map();
    if (this._manifestCache.has(collection)) return this._manifestCache.get(collection);
    let manifest = null;
    try {
      manifest = loadContainedYaml(path.join(this.dataPath, collection), 'manifest');
    } catch {
      manifest = null;
    }
    // Manifests are static config (resolver name, defaults, styles) — read once
    // per process. The same file was previously re-read for every child during a
    // watchlist resolve. A redeploy/restart picks up manifest edits.
    this._manifestCache.set(collection, manifest);
    return manifest;
  }

  /**
   * Load a resolver by name
   * @param {string} name - Resolver name (e.g., 'scripture')
   * @returns {Promise<Object|null>}
   * @private
   */
  async _loadResolver(name) {
    if (!this.resolvers[name]) {
      try {
        const module = await import(`./resolvers/${name}.mjs`);
        this.resolvers[name] = module.default || module[`${name.charAt(0).toUpperCase() + name.slice(1)}Resolver`];
      } catch {
        return null;
      }
    }
    return this.resolvers[name];
  }

  /**
   * Find media file for an item
   * @param {string} collection - Collection name
   * @param {string} itemPath - Item path
   * @param {Object} metadata - Item metadata
   * @returns {string|null}
   * @private
   */
  _findMediaFile(collection, itemPath, metadata) {
    const prefix = metadata.number || itemPath;
    const basePath = path.join(this._getMediaBasePath(collection), collection);
    // Support nested paths (e.g., "dc/rex/37746") by extending the search directory
    const dir = path.dirname(prefix);
    const searchPath = dir !== '.' ? path.join(basePath, dir) : basePath;
    const searchPrefix = path.basename(prefix);
    return findMediaFileByPrefix(searchPath, searchPrefix);
  }

  /**
   * Find video file for an item
   * @param {string} collection - Collection name
   * @param {string} itemPath - Item path
   * @returns {string|null}
   * @private
   */
  _findVideoFile(collection, itemPath) {
    const searchPath = path.join(this._getMediaBasePath(collection), collection);
    return findMediaFileByPrefix(searchPath, itemPath);
  }

  /**
   * Resolve media base path for a collection.
   * @param {string} collection
   * @returns {string}
   * @private
   */
  _getMediaBasePath(collection) {
    return this.mediaPathMap?.[collection] || this.mediaPath;
  }

  /**
   * Select an ambient track using ItemSelectionService discovery strategy.
   * @returns {string} Ambient stream URL
   * @private
   */
  _resolveAmbientUrl() {
    const tracks = Array.from({ length: 115 }, (_, i) => ({ id: i + 1 }));
    const [selected] = ItemSelectionService.applyPick(
      ItemSelectionService.applySort(tracks, 'random', Math.random),
      'first'
    );
    const trackNum = String(selected.id).padStart(3, '0');
    return `/api/v1/stream/ambient/${trackNum}`;
  }

  /**
   * Resolve version rotation context for a scripture item.
   * Used by ListAdapter for version-aware watch state enrichment.
   * @param {string} localId - Adapter-local ID (e.g., 'scripture/41361')
   * @param {Object} context
   * @param {Object} context.versions - Per-volume version preference map (e.g., { ot: ['esv-music', 'kjv-maxmclean'] })
   * @returns {Promise<{ versionState: string, selectedVersion: string, contentIdOverride: string, percent: number }|null>}
   */
  async resolveVersionContext(localId, { versions, namespace } = {}) {
    if (!versions || !this.mediaProgressMemory) return null;

    const resolver = await this._loadResolver('scripture');
    if (!resolver) return null;

    // Parse localId: 'scripture/41361' → collection='scripture', itemPath='41361'
    const parts = localId.split('/');
    const collection = parts[0];
    if (collection !== 'scripture') return null;
    const bareVerseId = parts[parts.length - 1]; // handles both 'scripture/41361' and 'scripture/ot/esv/41361'

    const volume = resolver.getVolumeFromVerseId(bareVerseId);
    if (!volume || !versions[volume]) return null;

    const versionPrefs = versions[volume];
    const watchedVersions = [];

    for (const version of versionPrefs) {
      const key = resolver.buildVersionedStorageKey(bareVerseId, volume, version);
      const state = await this.mediaProgressMemory.findProgress(key, namespace || 'scriptures');
      if (state && (state.percent || 0) >= resolver.WATCHED_THRESHOLD) {
        watchedVersions.push(version);
      }
    }

    const selection = resolver.selectVersion(versionPrefs, watchedVersions);

    return {
      versionState: selection.watchState,
      selectedVersion: selection.version,
      contentIdOverride: selection.version
        ? `readalong:scripture/${selection.version}/${bareVerseId}`
        : null,
      percent: selection.watchState === 'complete' ? 100 : 0
    };
  }

  /**
   * Resolve collection icon path on disk.
   * Checks manifest `icon` field first, then convention `icon.svg`.
   * @param {string} collection - Collection name (e.g., 'scripture')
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
   * Resolve a cover image by walking up from a subpath in the media directory.
   * At each level, checks well-known names then falls back to any image file.
   * Stops at the collection root.
   *
   * @param {string} collection - Collection name (e.g., 'scripture')
   * @param {string} [subPath] - Subpath within collection (e.g., 'nt/kjvf')
   * @returns {string|null} Absolute file path or null
   */
  resolveCoverImage(collection, subPath) {
    const basePath = path.join(this._getMediaBasePath(collection), collection);
    const segments = subPath ? subPath.split('/').filter(Boolean) : [];
    const IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp']);
    const WELL_KNOWN = ['cover', 'poster', 'show', 'album', 'volume'];

    // Walk up from deepest path to collection root
    for (let i = segments.length; i >= 0; i--) {
      const dir = i > 0
        ? path.join(basePath, ...segments.slice(0, i))
        : basePath;
      if (!dirExists(dir)) continue;

      // Check well-known names first (cover.jpg, poster.png, etc.)
      for (const name of WELL_KNOWN) {
        for (const ext of IMAGE_EXTS) {
          const candidate = path.join(dir, `${name}${ext}`);
          if (fileExists(candidate)) return candidate;
        }
      }

      // Fallback: any image file in the directory
      const entries = listEntries(dir);
      const imageFile = entries.find(e => {
        const ext = path.extname(e).toLowerCase();
        return IMAGE_EXTS.has(ext);
      });
      if (imageFile) return path.join(dir, imageFile);
    }
    return null;
  }

  /**
   * Build a thumbnail URL for a collection item.
   * Prefers cover.jpg (walked up from subPath), falls back to collection icon.
   *
   * @param {string} collection - Collection name
   * @param {string} [subPath] - Subpath for cover.jpg walk-up (e.g., 'nt')
   * @returns {string|null}
   * @private
   */
  _collectionThumbnail(collection, subPath) {
    // Looked up once per collection and volume for THUMBNAIL_TTL_MS: the cover walk is
    // up to forty file checks on the media mount, and every chapter of a book asked it.
    if (!this._thumbnailCache) this._thumbnailCache = new Map();
    const key = `${collection}|${subPath || ''}`;
    const hit = this._thumbnailCache.get(key);
    if (hit && Date.now() - hit.at < THUMBNAIL_TTL_MS) return hit.url;
    const url = this._lookupCollectionThumbnail(collection, subPath);
    this._thumbnailCache.set(key, { url, at: Date.now() });
    return url;
  }

  /** @private */
  _lookupCollectionThumbnail(collection, subPath) {
    // Prefer cover.jpg from media directory
    const cover = this.resolveCoverImage(collection, subPath);
    if (cover) {
      const coverSub = subPath || '';
      return `/api/v1/local-content/collection-cover/readalong/${collection}${coverSub ? '/' + coverSub : ''}`;
    }
    // Fall back to icon.svg from data directory
    const icon = this.resolveCollectionIcon(collection);
    return icon ? `/api/v1/local-content/collection-icon/readalong/${collection}` : null;
  }

  /**
   * Get default style for readalong content
   * @returns {Object}
   * @private
   */
  _getDefaultStyle() {
    return {
      fontFamily: 'sans-serif',
      fontSize: '1.2rem',
      textAlign: 'left'
    };
  }

  /**
   * Extract title and subtitle for an item.
   * When manifest specifies titleGenerator: 'scripture-reference', uses
   * generateReference() to build "Book Chapter" from the verse ID.
   * @param {Object|null} manifest - Collection manifest
   * @param {Object} titleSource - First metadata entry
   * @param {Object|null} resolvedMeta - Resolution metadata with verseId
   * @param {string} fallback - Fallback title (textPath)
   * @returns {{ title: string, subtitle: string|null }}
   * @private
   */
  _extractTitles(manifest, titleSource, resolvedMeta, fallback) {
    let title = null;
    let subtitle = null;

    // Use manifest-configured title generator
    if (manifest?.titleGenerator === 'scripture-reference' && resolvedMeta?.verseId) {
      try {
        const ref = generateReference(parseInt(resolvedMeta.verseId, 10));
        // Strip verse number: "Luke 4:1" → "Luke 4"
        title = ref?.replace(/:\d+$/, '') || null;
        // Use heading as subtitle
        subtitle = titleSource?.headings?.heading || null;
      } catch {
        // Fall through to default
      }
    }

    if (!title) {
      title = titleSource?.title
        || titleSource?.headings?.heading
        || titleSource?.headings?.title
        || fallback;
      subtitle = titleSource?.speaker
        || titleSource?.author
        || titleSource?.headings?.section_title
        || null;
    }

    return { title, subtitle };
  }

  /**
   * List collections, items in a collection, or subfolder contents
   * @param {string} localId - Empty for collections, collection name for items, or path for subfolders
   * @returns {Promise<Object>}
   */
  async getList(localId) {
    // The list router passes the compound id ("readalong:poetry", and "readalong:" for
    // the root); without stripping it a collection named "readalong:poetry" listed nothing.
    localId = (localId || '').replace(/^readalong:/, '').replace(/\/+$/, '');
    if (localId && hasUnsafeSegment(localId)) {
      return { id: `readalong:${localId}`, source: 'readalong', category: 'readalong', itemType: 'container', items: [] };
    }
    if (!localId) {
      // List all collections
      const collections = listDirs(this.dataPath).filter(isContentFolder);
      return {
        id: 'readalong:',
        source: 'readalong',
        category: 'readalong',
        itemType: 'container',
        items: collections.map(name => ({
          id: `readalong:${name}`,
          source: 'readalong',
          title: name,
          thumbnail: this._collectionThumbnail(name),
          itemType: 'container'
        }))
      };
    }

    const [collection, ...rest] = localId.split('/');
    const subPath = rest.join('/');
    const collectionPath = path.join(this.dataPath, collection);

    if (!subPath) {
      // List items in collection (may have subfolders)
      const dirs = listDirs(collectionPath);
      const files = listYamlFiles(collectionPath);

      const items = [];

      // Add subfolders as containers
      for (const dir of dirs) {
        if (isContentFolder(dir)) {
          items.push({
            id: `readalong:${collection}/${dir}`,
            source: 'readalong',
            title: dir,
            thumbnail: this._collectionThumbnail(collection, dir),
            itemType: 'container'
          });
        }
      }

      // Add files as items (skip the manifest)
      for (const file of files) {
        const name = file.replace(/\.ya?ml$/, '');
        if (!NON_ITEM_FILES.has(name)) {
          const item = await this.getItem(`${collection}/${name}`);
          if (item) items.push(item);
        }
      }

      return {
        id: `readalong:${collection}`,
        source: 'readalong',
        category: 'readalong',
        collection,
        itemType: 'container',
        items
      };
    }

    // Subfolder listing
    const subfolderPath = path.join(collectionPath, subPath);
    const subDirs = listDirs(subfolderPath).filter(isContentFolder);
    const files = listYamlFiles(subfolderPath);
    const items = [];

    // Add nested subfolders as containers
    for (const dir of subDirs) {
      items.push({
        id: `readalong:${collection}/${subPath}/${dir}`,
        source: 'readalong',
        title: dir,
        itemType: 'container'
      });
    }

    // A conference: its talks only, in file-number order. Non-talks (a sustaining, a
    // session introduction) and talks whose video is missing are left out: they would
    // reach an audio-only queue as a picture with an mp4 that does not exist.
    if (collection === 'talks') {
      for (const entry of await this.talkEntries(subPath)) {
        const item = await this.getItem(`talks/${entry.localId}`);
        if (item) items.push(item);
      }
      return {
        id: `readalong:${localId}`,
        source: 'readalong',
        category: 'readalong',
        collection,
        itemType: 'container',
        items
      };
    }

    // Add files as items (a conference's index.yaml is not a talk)
    for (const file of files) {
      const name = file.replace(/\.ya?ml$/, '');
      if (NON_ITEM_FILES.has(name)) continue;
      const item = await this.getItem(`${collection}/${subPath}/${name}`);
      if (item) items.push(item);
    }

    return {
      id: `readalong:${localId}`,
      source: 'readalong',
      category: 'readalong',
      collection,
      itemType: 'container',
      items
    };
  }

  // ---------------------------------------------------------------------------
  // Text browsing (the text: source, TextCollectionAdapter; spec 8.2)
  // ---------------------------------------------------------------------------

  /**
   * The scripture chapter index of every volume in its default text version
   * (manifest `defaults[vol].text`), in verse-id order, and the volume titles.
   * Built once and reused for SCRIPTURE_INDEX_TTL_MS; an index with no chapters is not kept.
   * @returns {Promise<{chapters: Array<{volume, textVersion, verseId, book, chapter, localId}>, volumeTitles: Object}>}
   */
  async scriptureIndex() {
    const cached = this._scriptureIndex;
    if (cached && Date.now() - cached.builtAt < SCRIPTURE_INDEX_TTL_MS) return cached.index;
    const manifest = this._loadManifest('scripture') || {};
    const resolver = await this._loadResolver(manifest.resolver || 'scripture');
    const chapters = typeof resolver?.buildChapterIndex === 'function'
      ? resolver.buildChapterIndex(path.join(this.dataPath, 'scripture'), undefined, manifest.defaults || {})
      : [];
    const index = { chapters, volumeTitles: { ...(manifest.volumeTitles || {}) } };
    // An index with no chapters is a tree not there (a mount away), never kept.
    this._scriptureIndex = chapters.length ? { index, builtAt: Date.now() } : null;
    return index;
  }

  /**
   * A conference's talks as browse entries, in file-number order, read from each talk's
   * own YAML (the conference index.yaml is not read: its text is mojibake, and one
   * conference's index is broken). Non-talks (isNonTalkTitle) and talks whose video is
   * missing are left out. `session` only when the talk's YAML names one (plan P2).
   * @param {string} folder - the conference under talks/, e.g. "ldsgc/ldsgc202510"
   * @returns {Promise<Array<{localId: string, number: number|null, title: string, speaker?: string, session?: string}>>}
   */
  async talkEntries(folder) {
    const clean = String(folder || '').replace(/^\/+|\/+$/g, '');
    if (!clean || hasUnsafeSegment(clean)) return [];
    // hasUnsafeSegment refused `.`, `..` and empty segments, so the joins stay inside.
    const folderPath = path.join(this.dataPath, 'talks', clean);
    const videoBase = path.join(this._getMediaBasePath('talks'), 'talks');
    let files;
    try {
      files = (await readDirectoryAsync(folderPath)).filter(f => /\.ya?ml$/.test(f) && !f.startsWith('.'));
    } catch {
      return [];
    }
    const named = files.map(file => ({ file, name: file.replace(/\.ya?ml$/, '') }))
      .filter(({ name }) => !NON_ITEM_FILES.has(name))
      .sort((a, b) => byFileNumber(a.name, b.name));
    // One talk at a time, each read asynchronously (the video check can be a network
    // mount; the YAML holds the whole talk), so the loop is never held for a conference.
    const entries = [];
    for (const { file, name } of named) {
      const localId = `${clean}/${name}`;
      let hasVideo = false;
      try { hasVideo = await fileExistsAsync(path.join(videoBase, `${localId}.mp4`)); } catch { hasVideo = false; }
      if (!hasVideo) continue;
      const meta = await loadYamlFromPathAsync(path.join(folderPath, file));
      if (!meta || Array.isArray(meta)) continue;
      const title = meta.title ? String(meta.title) : name;
      if (isNonTalkTitle(title)) continue;
      entries.push({
        localId,
        number: /^\d+$/.test(name) ? Number(name) : null,
        title,
        ...(meta.speaker ? { speaker: String(meta.speaker) } : {}),
        ...(meta.session ? { session: String(meta.session) } : {}),
      });
    }
    return entries;
  }

  /**
   * Whether any conference of a talk series has a video (an mp4) on the media mount.
   * False with the mount away; read asynchronously, stopping at the first video.
   * @param {string} series - e.g. "ldsgc"
   * @returns {Promise<boolean>}
   */
  async talkVideosPresent(series) {
    const clean = String(series || '');
    if (!clean || hasUnsafeSegment(clean) || clean.includes('/')) return false;
    const seriesVideo = path.join(this._getMediaBasePath('talks'), 'talks', clean);
    let folders;
    try { folders = await readDirectoryAsync(seriesVideo); } catch { return false; }
    for (const folder of folders) {
      if (folder.startsWith('.')) continue;
      let files;
      try { files = await readDirectoryAsync(path.join(seriesVideo, folder)); } catch { continue; }
      if (files.some(f => f.endsWith('.mp4'))) return true;
    }
    return false;
  }

  // ---------------------------------------------------------------------------
  // Text documents (the words-in-the-text index, TextSearchIndex; spec 10.5)
  // ---------------------------------------------------------------------------

  /**
   * Every readalong text the search index holds, as loaders: the chapters of each
   * volume's default text version (scriptureIndex, one per first verse), each talk of
   * every conference (talkEntries: non-talks and talks without their video left out)
   * and every poem. `load()` reads the one file asynchronously and answers its text
   * blocks, built as the text route builds them. Nothing is read until a loader runs.
   * @returns {Promise<Array<{id: string, kind: 'scripture'|'talk'|'poem', load: () => Promise<Array>}>>}
   */
  async textDocuments() {
    const docs = [];
    const index = await this.scriptureIndex();
    const plain = (slug) => /^[a-z0-9-]+$/.test(slug);
    const byId = new Map();
    for (const ch of index?.chapters || []) {
      const kept = byId.get(ch.localId);
      // The KJV files Song of Solomon twice (`song-of-solomon`, `solomon_s_song`): one chapter per id.
      if (!kept || (!plain(kept.book) && plain(ch.book))) byId.set(ch.localId, ch);
    }
    for (const ch of byId.values()) {
      if (!ch.versionDir || !ch.file) continue;
      docs.push({
        id: `readalong:${ch.localId}`,
        kind: 'scripture',
        load: async () => {
          // The chapter index lists file names without their extension.
          const base = path.join(ch.versionDir, ch.file);
          const data = /\.ya?ml$/.test(ch.file)
            ? await loadYamlFromPathAsync(base)
            : (await loadYamlFromPathAsync(`${base}.yml`)) ?? (await loadYamlFromPathAsync(`${base}.yaml`));
          return scriptureBlocks(Array.isArray(data) ? data : data?.verses);
        },
      });
    }

    for (const name of this.talkSeries()) {
      for (const conf of this.talkConferences(name)) {
        for (const entry of await this.talkEntries(`${name}/${conf}`)) {
          docs.push({
            id: `talk:${entry.localId}`,
            kind: 'talk',
            load: async () => {
              const meta = await this._loadTextYaml('talks', entry.localId);
              return talkBlocks(meta?.content);
            },
          });
        }
      }
    }

    for (const { collection } of this.poemCollections()) {
      for (const id of this.poemIds(collection)) {
        const localId = id.replace(/^readalong:poetry\//, '');
        docs.push({
          id,
          kind: 'poem',
          load: async () => {
            const meta = await this._loadTextYaml('poetry', localId);
            return stanzaBlocks(meta?.verses);
          },
        });
      }
    }
    return docs;
  }

  /**
   * What the text documents come from, as one string that changes when the index should
   * be built again: the scripture manifest (a new default version), each default
   * scripture version folder, each talk series and conference folder, whether each
   * series' talk videos are there (a media mount away hides every talk), the poetry
   * folder and its collections. Folder signatures change when a file is added, removed
   * or renamed; an in-place edit of a file changes nothing here and is picked up at the
   * next rebuild or restart. A changed scripture manifest is read again (and the chapter
   * index with it), so the rebuild sees the new defaults.
   * A handful of stats and one video check per series; the search index calls it at
   * most once a minute.
   * @returns {Promise<string>}
   */
  async textSourcesSignature() {
    const manifestPath = path.join(this.dataPath, 'scripture', 'manifest.yml');
    const manifestSig = fileSignature(manifestPath) || fileSignature(path.join(this.dataPath, 'scripture', 'manifest.yaml')) || '';
    if (this._scriptureManifestSig !== undefined && this._scriptureManifestSig !== manifestSig) {
      this._manifestCache?.delete('scripture');
      this._scriptureIndex = null;
    }
    this._scriptureManifestSig = manifestSig;

    const parts = [`manifest=${manifestSig}`];
    const dirs = [];
    const manifest = this._loadManifest('scripture') || {};
    for (const [vol, def] of Object.entries(manifest.defaults || {}).sort()) {
      if (def?.text) dirs.push(path.join(this.dataPath, 'scripture', vol, String(def.text)));
    }
    const talksPath = path.join(this.dataPath, 'talks');
    if (dirExists(talksPath)) {
      dirs.push(talksPath);
      for (const name of this.talkSeries()) {
        dirs.push(path.join(talksPath, name));
        for (const conf of this.talkConferences(name)) dirs.push(path.join(talksPath, name, conf));
        let videos = false;
        try { videos = await this.talkVideosPresent(name); } catch { videos = false; }
        parts.push(`videos:${name}=${videos}`);
      }
    }
    const poetryPath = path.join(this.dataPath, 'poetry');
    if (dirExists(poetryPath)) {
      dirs.push(poetryPath);
      for (const c of listDirs(poetryPath).filter(isContentFolder).sort()) dirs.push(path.join(poetryPath, c));
    }
    return [...parts, ...dirs.map(d => `${d}=${fileSignature(d) || ''}`)].join('|');
  }

  /**
   * Reads every scripture chapter heading of the default versions into the resolver's
   * heading cache (boot warm-up, bounded and yielding; see ScriptureResolver.warmHeadings).
   * @returns {Promise<number>} chapters read
   */
  async warmHeadingCache() {
    const dataPath = path.join(this.dataPath, 'scripture');
    if (!dirExists(dataPath)) return 0;
    const manifest = this._loadManifest('scripture') || {};
    const resolver = await this._loadResolver(manifest.resolver || 'scripture');
    if (typeof resolver?.warmHeadings !== 'function') return 0;
    return resolver.warmHeadings(dataPath, { defaults: manifest.defaults || {} });
  }

  /** A talk or poem YAML (`.yaml`, else `.yml`) read asynchronously, or null. */
  async _loadTextYaml(collection, localId) {
    if (!localId || hasUnsafeSegment(localId)) return null;
    const base = path.join(this.dataPath, collection, localId);
    const data = (await loadYamlFromPathAsync(`${base}.yaml`)) ?? (await loadYamlFromPathAsync(`${base}.yml`));
    return data && !Array.isArray(data) ? data : null;
  }

  /**
   * Whether a collection folder (scripture, talks, poetry) is in the data tree.
   * @param {string} name
   * @returns {boolean}
   */
  hasCollection(name) {
    const clean = String(name || '');
    if (!clean || hasUnsafeSegment(clean) || clean.includes('/')) return false;
    return dirExists(path.join(this.dataPath, clean));
  }

  /**
   * The talk series folders (e.g. "ldsgc"), by name.
   * @returns {string[]}
   */
  talkSeries() {
    const talksPath = path.join(this.dataPath, 'talks');
    return dirExists(talksPath) ? listDirs(talksPath).filter(isContentFolder).sort() : [];
  }

  /**
   * The dated conference folders of a talk series, newest first.
   * @param {string} series - e.g. "ldsgc"
   * @returns {string[]}
   */
  talkConferences(series) {
    const clean = String(series || '');
    if (!clean || hasUnsafeSegment(clean) || clean.includes('/')) return [];
    const seriesPath = path.join(this.dataPath, 'talks', clean);
    if (!dirExists(seriesPath)) return [];
    return listDirs(seriesPath)
      .filter(name => CONFERENCE_FOLDER.test(name))
      .sort((a, b) => b.slice(-6).localeCompare(a.slice(-6)) || a.localeCompare(b));
  }

  /**
   * The poem collections and how many poems each holds.
   * @returns {Array<{collection: string, count: number}>}
   */
  poemCollections() {
    const poetryPath = path.join(this.dataPath, 'poetry');
    if (!dirExists(poetryPath)) return [];
    return listDirs(poetryPath).filter(isContentFolder).sort()
      .map(collection => ({ collection, count: this.poemIds(collection).length }));
  }

  /**
   * A poem collection's poem ids, in file order.
   * @param {string} collection - e.g. "remedy"
   * @returns {string[]}
   */
  poemIds(collection) {
    const clean = String(collection || '');
    if (!clean || hasUnsafeSegment(clean) || clean.includes('/')) return [];
    const collectionPath = path.join(this.dataPath, 'poetry', clean);
    if (!dirExists(collectionPath)) return [];
    return listYamlFiles(collectionPath).map(f => f.replace(/\.ya?ml$/, ''))
      .filter(name => !NON_ITEM_FILES.has(name))
      .sort(byFileNumber)
      .map(name => `readalong:poetry/${clean}/${name}`);
  }

  /**
   * Search capabilities for content query service.
   * @returns {Object}
   */
  getSearchCapabilities() {
    return { canonical: ['text'], specific: [] };
  }

  /**
   * Search readalong content: scripture (reference, book name, chapter heading) and
   * poems (title or author). Every result says how it matched in `metadata.match`
   * (spec 10.5): `{kind: 'reference', verse?, block?}`, `{kind: 'book'}`,
   * `{kind: 'heading'}` or, for a poem, `{kind: 'name'}`. A reference that names a
   * verse answers the chapter with the verse number and the index of that verse's
   * block in the text route's blocks (scriptureBlocks), so phone and route agree.
   *
   * Only each volume's default text version is searched unless the query asks for one
   * (`version` / `readalong.version`), so a verse is never returned in five translations.
   * @param {Object} query
   * @param {string} query.text - Search text
   * @param {number} [query.take=20] - Max results
   * @param {string} [query.version] - Text version to prefer where a volume has it
   * @returns {Promise<{items: Array, total: number}>}
   */
  async search(query = {}) {
    const { text, take = 20 } = query;
    if (!text) return { items: [], total: 0 };

    const [scripture, poems] = await Promise.all([
      this._searchScripture(query, take),
      this._searchPoems(String(text), take),
    ]);
    const items = [...scripture, ...poems].slice(0, take);
    return { items, total: items.length };
  }

  /** Scripture chapters for a search, each with `metadata.match`. */
  async _searchScripture(query, take) {
    const scriptureDataPath = path.join(this.dataPath, 'scripture');
    if (!dirExists(scriptureDataPath)) return [];
    const manifest = this._loadManifest('scripture');
    const resolver = await this._loadResolver('scripture');
    if (!resolver?.search) return [];
    const preferredVersion = query.version || query['readalong.version'] || null;
    // A bare book name ("alma", "nephi") is one row per book (spec 10.2), the text:
    // book container, never its chapters one by one; chapters whose heading holds the
    // text follow ("faith": Articles of Faith, then the chapters about faith).
    let bookRows = [];
    if (typeof resolver.searchBooks === 'function') {
      const books = resolver.searchBooks(query.text, scriptureDataPath, {
        version: preferredVersion, defaults: manifest?.defaults || {},
      });
      bookRows = books.slice(0, take).map(b => this._bookSearchItem(b, manifest));
    }
    if (bookRows.length >= take) return bookRows;
    const matches = resolver.search(query.text, scriptureDataPath, {
      ...(bookRows.length ? { headingsOnly: true } : {}),
      version: preferredVersion,
      defaults: manifest?.defaults || {},
      audioDefaults: manifest?.audioDefaults || {},
      mediaPath: path.join(this._getMediaBasePath('scripture'), 'scripture'),
      take: take - bookRows.length
    });

    // Resolve each match to a full PlayableItem, all at once: each one
    // reads its chapter and looks for its audio, and on a cold data mount
    // twenty of those in a row passed the 6 s search timeout (2026-11-27).
    const resolved = await Promise.all(matches.slice(0, take).map(async (match) => {
      try {
        const item = await this.getItem(match.localId);
        return item ? withMatch(item, scriptureMatch(match, item)) : null;
      } catch { return null; /* skip failed items */ }
    }));
    return [...bookRows, ...resolved.filter(Boolean)].slice(0, take);
  }

  /**
   * A book search row: the text: source's book container (`text:scripture/<vol>/<book>`),
   * titled with the book, its chapter count and volume title in metadata.
   */
  _bookSearchItem(book, manifest) {
    const volumeTitle = manifest?.volumeTitles?.[book.volume] || null;
    return {
      id: `text:scripture/${book.volume}/${book.book}`,
      source: 'text',
      title: bookTitle(book.firstVerseId, book.book),
      itemType: 'container',
      type: 'book',
      childCount: book.chapters,
      thumbnail: this._collectionThumbnail('scripture', book.volume),
      metadata: {
        type: 'book',
        textKind: 'scripture',
        chapters: book.chapters,
        ...(volumeTitle ? { volumeTitle, parentTitle: volumeTitle } : {}),
        match: { kind: 'book' },
      },
    };
  }

  /**
   * Poems whose title or author holds every word of the query (the last word may be
   * typed in part). Title matches lead, then author matches, each in file order.
   */
  async _searchPoems(text, take) {
    const tokens = foldWords(text);
    if (!tokens.length) return [];
    const hits = [];
    for (const poem of this._poemNames()) {
      const inTitle = nameMatches(poem.titleWords, tokens);
      if (inTitle || nameMatches(poem.allWords, tokens)) hits.push({ poem, rank: inTitle ? 0 : 1 });
    }
    hits.sort((a, b) => a.rank - b.rank);
    const items = await Promise.all(hits.slice(0, take).map(async ({ poem }) => {
      try {
        const item = await this.getItem(poem.localId);
        return item ? withMatch(item, { kind: 'name' }) : null;
      } catch { return null; }
    }));
    return items.filter(Boolean);
  }

  /**
   * Every poem's title and author, read once and kept until the poetry folder or one of
   * its collection folders changes (one stat each per search; adding or renaming a
   * poem changes its folder's signature, as with the scripture heading cache).
   * @returns {Array<{localId: string, titleWords: string[], allWords: string[]}>}
   */
  _poemNames() {
    const poetryPath = path.join(this.dataPath, 'poetry');
    if (!dirExists(poetryPath)) return [];
    const collections = listDirs(poetryPath).filter(isContentFolder).sort();
    const signature = [poetryPath, ...collections.map(c => path.join(poetryPath, c))]
      .map(p => fileSignature(p) || '').join('|');
    if (this._poemNameCache?.signature === signature) return this._poemNameCache.poems;
    const poems = [];
    for (const collection of collections) {
      for (const id of this.poemIds(collection)) {
        const localId = id.replace(/^readalong:/, '');
        let data = null;
        try { data = loadContainedYaml(path.join(this.dataPath, 'poetry'), localId.slice('poetry/'.length)); } catch { data = null; }
        if (!data || Array.isArray(data)) continue;
        const titleWords = foldWords(data.title);
        poems.push({ localId, titleWords, allWords: [...titleWords, ...foldWords(data.author)] });
      }
    }
    this._poemNameCache = { signature, poems };
    return poems;
  }

  /**
   * Read the scripture search cache (chapter list and headings) ahead of the
   * first search (called once at boot), with the version search uses by
   * default.
   * @returns {Promise<{entries: number}>}
   */
  async prepareSearch() {
    const scriptureDataPath = path.join(this.dataPath, 'scripture');
    if (!dirExists(scriptureDataPath)) return { entries: 0 };
    const manifest = this._loadManifest('scripture');
    const resolver = await this._loadResolver('scripture');
    if (!resolver?.prepareSearch) return { entries: 0 };
    const { chapters } = await resolver.prepareSearch(scriptureDataPath, {
      version: 'nirv',
      defaults: manifest?.defaults || {},
    });
    return { entries: chapters };
  }

  /**
   * Resolve playable items from a local ID.
   * For volumes with a manifest resolver, returns items based on bookmark tracking.
   * @param {string} localId - Item or collection/folder ID
   * @returns {Promise<Array>}
   */
  async resolvePlayables(localId) {
    // Strip source prefix if present
    const cleanId = localId.replace(/^readalong:/, '');
    if (cleanId && hasUnsafeSegment(cleanId)) return [];
    const [collection, ...rest] = cleanId.split('/');
    const itemPath = rest.join('/');

    // Check if this is a volume-level request with a resolver
    if (itemPath) {
      const manifest = this._loadManifest(collection);
      if (manifest?.resolver) {
        const resolver = await this._loadResolver(manifest.resolver);
        if (resolver) {
          const collectionPath = path.join(this.dataPath, collection);
          const mediaCollectionPath = path.join(this._getMediaBasePath(collection), collection);

          // Check if this resolves to a container (volume-only)
          const resolved = resolver.resolve(itemPath, collectionPath, {
            mediaPath: mediaCollectionPath,
            defaults: manifest?.defaults || {},
            audioDefaults: manifest?.audioDefaults || {},
            allowVolumeAsContainer: true
          });

          if (resolved?.isContainer && resolved.volume) {
            // Volume-level request - return items based on bookmark
            return this._resolveContainerPlayables(resolved, manifest);
          }
        }
      }
    }

    // A talks folder (a conference) is its talks, in order: never one talk picked from
    // it (getItem answers the talk: item, which for a folder picks one, perhaps a
    // sustaining). getList leaves out non-talks and talks without their video.
    if (collection === 'talks' && itemPath && dirExists(path.join(this.dataPath, 'talks', itemPath))) {
      const list = await this.getList(cleanId);
      return list?.items?.filter(i => i.mediaUrl) || [];
    }

    // Standard item resolution (use cleanId — getItem strips prefix but getList does not)
    const item = await this.getItem(cleanId);
    if (item && item.mediaUrl) return [item];

    const list = await this.getList(cleanId);
    return list?.items?.filter(i => i.mediaUrl) || [];
  }

  /**
   * Resolve playable items for a container volume using watch history.
   * Reads from the configured storage path to find next item to play.
   * @param {Object} resolved - Resolved volume info from resolver
   * @param {Object} manifest - Collection manifest with defaults
   * @returns {Promise<Array>}
   * @private
   */
  async _resolveContainerPlayables(resolved, manifest) {
    const { volume, textVersion, audioRecording } = resolved;
    const resolver = await this._loadResolver('scripture');
    const volumeRanges = resolver?.VOLUME_RANGES || {};
    const range = volumeRanges[volume];

    if (!range) return [];

    // List all chapter files in the data directory (source of truth for available chapters)
    const chapterDir = path.join(this.dataPath, 'scripture', volume, textVersion);
    const chapterFiles = listYamlFiles(chapterDir);
    const allChapterIds = chapterFiles
      .map(f => parseInt(f, 10))
      .filter(id => !isNaN(id) && id >= range.start && id <= range.end)
      .sort((a, b) => a - b);

    if (allChapterIds.length === 0) return [];

    let targetChapterId = allChapterIds[0];
    let inProgressChapter = null;

    if (this.mediaProgressMemory) {
      try {
        const chapterProgress = await this._collectProgress(volume, textVersion, range);
        const watchedMap = new Map(chapterProgress.map(cp => [cp.verseId, cp.percent]));

        // Find in-progress chapter (< 90% watched) — prioritize resuming
        for (const cp of chapterProgress) {
          if (cp.percent < 90) {
            inProgressChapter = cp.verseId;
            break;
          }
        }

        if (!inProgressChapter) {
          // Find first chapter with no progress at all
          const firstUnread = allChapterIds.find(id => !watchedMap.has(id));
          if (firstUnread) {
            targetChapterId = firstUnread;
          } else {
            // All chapters have progress — wrap to first chapter
            targetChapterId = allChapterIds[0];
          }
        }
      } catch {
        // No history, start from beginning
      }
    }

    // Use in-progress chapter if found, otherwise next chapter
    if (inProgressChapter) targetChapterId = inProgressChapter;

    // Build single item for the target chapter
    const simplePath = `${textVersion}/${targetChapterId}`;
    const audioPath = `${volume}/${audioRecording || textVersion}/${targetChapterId}`;

    return [{
      id: `readalong:scripture/${simplePath}`,
      source: 'readalong',
      category: 'readalong',
      collection: 'scripture',
      verseId: String(targetChapterId),
      volume,
      textVersion,
      audioRecording: audioRecording || textVersion,
      mediaUrl: `/api/v1/stream/readalong/scripture/${audioPath}`,
      itemIndex: targetChapterId - range.start,
      // Include watch state for ItemSelectionService
      percent: inProgressChapter ? (await this._getItemPercent(volume, textVersion, targetChapterId)) : 0
    }];
  }

  /**
   * Get watch percent for a specific item.
   * Checks legacy (plex:) and readalong/narrated key formats.
   * @private
   */
  async _getItemPercent(volume, textVersion, verseId) {
    if (!this.mediaProgressMemory) return 0;
    try {
      // Check scriptures.yml with both key formats
      const legacyKey = `plex:${volume}/${textVersion}/${verseId}`;
      const readalongKey = `readalong:scripture/${volume}/${textVersion}/${verseId}`;
      const narratedKey = `narrated:scripture/${volume}/${textVersion}/${verseId}`;

      const legacyProgress = await this.mediaProgressMemory.findProgress(legacyKey, 'scriptures');
      if (legacyProgress?.percent) return legacyProgress.percent;

      const readalongProgress = await this.mediaProgressMemory.findProgress(readalongKey, 'scriptures');
      if (readalongProgress?.percent) return readalongProgress.percent;

      const narratedProgress = await this.mediaProgressMemory.findProgress(narratedKey, 'scriptures');
      if (narratedProgress?.percent) return narratedProgress.percent;

      // Fallback: check readalong.yml for old entries written there
      const fallbackReadalong = await this.mediaProgressMemory.findProgress(readalongKey, 'readalong');
      if (fallbackReadalong?.percent) return fallbackReadalong.percent;

      // Fallback: check narrated.yml for old entries written there
      const fallbackNarrated = await this.mediaProgressMemory.findProgress(narratedKey, 'narrated');
      return fallbackNarrated?.percent || 0;
    } catch {
      return 0;
    }
  }

  /**
   * Collect progress from all known storage locations.
   * Checks primary storage with plex:, readalong:, and narrated: key formats,
   * then falls back to readalong.yml and narrated.yml if no matches found.
   * @param {string} volume - Volume name
   * @param {string} textVersion - Text version
   * @param {Object} range - { start, end } ID range for the volume
   * @returns {Promise<Array<{ verseId: number, percent: number }>>} Sorted progress entries
   * @private
   */
  async _collectProgress(volume, textVersion, range) {
    const legacyPrefix = `plex:${volume}/${textVersion}/`;
    const readalongPrefix = `readalong:scripture/${volume}/${textVersion}/`;
    const narratedPrefix = `narrated:scripture/${volume}/${textVersion}/`;

    // Primary: read from scriptures.yml
    const allProgress = await this.mediaProgressMemory.listProgress('scriptures');

    // Extract verse IDs from both key formats
    const seen = new Map(); // verseId → highest percent
    for (const p of allProgress) {
      let verseId = null;
      if (p.contentId?.startsWith(legacyPrefix)) {
        verseId = parseInt(p.contentId.split('/').pop(), 10);
      } else if (p.contentId?.startsWith(readalongPrefix)) {
        verseId = parseInt(p.contentId.split('/').pop(), 10);
      } else if (p.contentId?.startsWith(narratedPrefix)) {
        verseId = parseInt(p.contentId.split('/').pop(), 10);
      }
      if (verseId && verseId >= range.start && verseId <= range.end) {
        const existing = seen.get(verseId);
        const percent = p.percent || 0;
        if (!existing || percent > existing) {
          seen.set(verseId, percent);
        }
      }
    }

    // Fallback: if no matches in scriptures.yml, check readalong.yml
    if (seen.size === 0) {
      const fallbackProgress = await this.mediaProgressMemory.listProgress('readalong');
      for (const p of fallbackProgress) {
        if (p.contentId?.startsWith(readalongPrefix)) {
          const verseId = parseInt(p.contentId.split('/').pop(), 10);
          if (verseId && verseId >= range.start && verseId <= range.end) {
            const existing = seen.get(verseId);
            const percent = p.percent || 0;
            if (!existing || percent > existing) {
              seen.set(verseId, percent);
            }
          }
        }
      }
    }

    // Fallback: if still empty, check narrated.yml
    if (seen.size === 0) {
      const fallbackProgress = await this.mediaProgressMemory.listProgress('narrated');
      for (const p of fallbackProgress) {
        if (p.contentId?.startsWith(narratedPrefix)) {
          const verseId = parseInt(p.contentId.split('/').pop(), 10);
          if (verseId && verseId >= range.start && verseId <= range.end) {
            const existing = seen.get(verseId);
            const percent = p.percent || 0;
            if (!existing || percent > existing) {
              seen.set(verseId, percent);
            }
          }
        }
      }
    }

    return Array.from(seen.entries())
      .map(([verseId, percent]) => ({ verseId, percent }))
      .sort((a, b) => a.verseId - b.verseId);
  }

  /**
   * Select next item from a volume using ItemSelectionService.
   * Called by getItem() for volume-level requests.
   * @param {Object} resolved - Resolved volume info from resolver
   * @param {Object} manifest - Collection manifest with defaults
   * @returns {Promise<Object|null>} Full item for the selected entry, or null
   * @private
   */
  async _selectNextItem(resolved, manifest) {
    // Get candidate items for selection
    const candidates = await this._resolveContainerPlayables(resolved, manifest);
    if (candidates.length === 0) return null;

    // Apply ItemSelectionService with sequential strategy
    const context = {
      containerType: 'sequential',
      now: new Date()
    };
    const overrides = {
      strategy: 'sequential',
      allowFallback: true
    };

    try {
      const selected = ItemSelectionService.select(candidates, context, overrides);
      if (selected.length === 0) return null;

      // Load full item content for the selected item
      const selectedItem = selected[0];

      // Recursively call getItem with the specific verse ID
      // Use a flag to prevent infinite recursion
      const fullItem = await this._loadFullItem(selectedItem.id, manifest);
      if (fullItem) {
        // Add selection metadata
        fullItem._selection = {
          strategy: 'sequential',
          volume: resolved.volume,
          fromCandidates: candidates.length
        };
      }
      return fullItem;
    } catch {
      // Selection failed, return null to fall back to default behavior
      return null;
    }
  }

  /**
   * Load full item content without triggering selection logic
   * @param {string} id - Item ID
   * @param {Object} manifest - Collection manifest
   * @returns {Promise<Object|null>}
   * @private
   */
  async _loadFullItem(id, manifest) {
    const localId = id.replace(/^readalong:/, '');
    if (!localId || hasUnsafeSegment(localId)) return null;
    const [collection, ...rest] = localId.split('/');
    const itemPath = rest.join('/');
    const collectionPath = path.join(this.dataPath, collection);
    const mediaCollectionPath = path.join(this._getMediaBasePath(collection), collection);

    let textPath = itemPath;
    let audioPath = itemPath;
    let resolvedMeta = null;

    // Apply resolver without container mode
    if (manifest?.resolver) {
      const resolver = await this._loadResolver(manifest.resolver);
      if (resolver) {
        const resolved = resolver.resolve(itemPath, collectionPath, {
          mediaPath: mediaCollectionPath,
          defaults: manifest?.defaults || {},
          audioDefaults: manifest?.audioDefaults || {}
        });
        if (resolved && typeof resolved !== 'string') {
          textPath = resolved.textPath;
          audioPath = resolved.audioPath;
          resolvedMeta = {
            volume: resolved.volume,
            textVersion: resolved.textVersion,
            audioRecording: resolved.audioRecording,
            verseId: resolved.verseId
          };
        } else if (typeof resolved === 'string') {
          textPath = resolved;
          audioPath = resolved;
        }
      }
    }

    // Load item metadata (prefix-based for scripture, exact for others)
    let metadata;
    if (resolvedMeta?.verseId) {
      const parentDir = buildContainedPath(path.resolve(collectionPath), path.dirname(textPath));
      if (!parentDir) return null;
      metadata = loadYamlByPrefix(parentDir, resolvedMeta.verseId);
    } else {
      metadata = loadContainedYaml(collectionPath, textPath);
    }
    if (!metadata) return null;

    const contentType = manifest?.contentType || 'paragraphs';
    const contentData = Array.isArray(metadata)
      ? metadata
      : (metadata.verses || metadata.content || metadata.paragraphs || []);

    const hasMusic = manifest?.musicRecordings?.includes(resolvedMeta?.audioRecording);
    const ambientUrl = (manifest?.ambient && !hasMusic) ? this._resolveAmbientUrl() : null;
    const style = { ...this._getDefaultStyle(), ...manifest?.style };
    const canonicalId = `readalong:${collection}/${textPath}`;

    const titleSource = Array.isArray(metadata) ? metadata[0] : metadata;
    const { title, subtitle } = this._extractTitles(manifest, titleSource, resolvedMeta, textPath);

    // Build parent/library metadata for admin UI display
    const volumeTitle = resolvedMeta?.volume && manifest?.volumeTitles?.[resolvedMeta.volume]
      ? manifest.volumeTitles[resolvedMeta.volume]
      : null;
    const collectionTitle = collection.charAt(0).toUpperCase() + collection.slice(1);

    return {
      id: canonicalId,
      source: 'readalong',
      category: 'readalong',
      collection,
      title,
      subtitle,
      thumbnail: this._collectionThumbnail(collection, resolvedMeta?.volume),
      mediaUrl: `/api/v1/stream/readalong/${collection}/${audioPath}`,
      videoUrl: metadata.videoFile ? `/api/v1/stream/readalong/${collection}/${textPath}/video` : null,
      ambientUrl,
      duration: metadata.duration || 0,
      content: {
        type: contentType,
        data: contentData
      },
      style,
      metadata: {
        contentFormat: 'readalong',
        type: 'chapter',
        collection,
        category: 'readalong',
        parentTitle: volumeTitle,
        librarySectionTitle: collectionTitle,
        ...(resolvedMeta && { resolved: resolvedMeta }),
        ...(Array.isArray(metadata) ? {} : metadata),
        ...readalongTextMetadata(canonicalId, metadata, title)
      }
    };
  }

  /**
   * Get container type for selection strategy inference
   * @param {string} localId - Item or collection/folder ID
   * @returns {string} Container type (sequential, watchlist, etc.)
   */
  getContainerType(localId) {
    const cleanId = localId.replace(/^readalong:/, '');
    const [collection] = cleanId.split('/');
    const manifest = this._loadManifest(collection);
    return manifest?.containerType || 'watchlist';
  }

  // ---------------------------------------------------------------------------
  // Sibling resolution (ISiblingsCapable)
  // ---------------------------------------------------------------------------

  /**
   * Resolve siblings for readalong items.
   * Uses path-based parent resolution within collections.
   * e.g., "readalong:talks/ldsgc/ldsgc202510/12" → parent is "talks/ldsgc/ldsgc202510"
   *
   * @param {string} compoundId - e.g., "readalong:scripture/bom-alma-32"
   * @returns {Promise<{parent: Object|null, items: Array}|null>}
   */
  async resolveSiblings(compoundId) {
    const localId = compoundId.replace(/^readalong:/, '');
    if (!localId) return null;

    // Path-based parent: strip last segment
    if (localId.includes('/')) {
      const parts = localId.split('/');
      const parentPath = parts.slice(0, -1).join('/');
      const parentName = parts[parts.length - 2] || parentPath;

      const listResult = await this.getList(parentPath);
      const items = Array.isArray(listResult)
        ? listResult
        : (listResult?.items || listResult?.children || []);

      const parent = {
        id: `readalong:${parentPath}`,
        title: parentName,
        source: 'readalong',
        thumbnail: items[0]?.thumbnail || null,
        parentId: null,
        libraryId: null
      };

      return { parent, items };
    }

    // Single-segment ID (collection root like "scripture") — list the collection
    const listResult = await this.getList(localId);
    const items = Array.isArray(listResult)
      ? listResult
      : (listResult?.items || listResult?.children || []);

    const titleized = localId.charAt(0).toUpperCase() + localId.slice(1);
    const parent = {
      id: `readalong:${localId}`,
      title: titleized,
      source: 'readalong',
      thumbnail: items[0]?.thumbnail || null,
      parentId: null,
      libraryId: null
    };

    return { parent, items };
  }
}

export default ReadalongAdapter;
