// __backend/src/1_adapters/content/media/files/FileAdapter.mjs
import path from 'path';
import crypto from 'crypto';
import { parseFile } from 'music-metadata';
import { resolveFileAudioSource } from './FileAudioRendition.mjs';
import { ListableItem } from "../../../../../../__capabilities/content-catalog/server/items.mjs";
import { PlayableItem } from "../../../../../../__capabilities/content-catalog/server/items.mjs";
import { ItemSelectionService } from "../../../../../../__capabilities/content-catalog/server/domain/services/ItemSelectionService.mjs";
import { wholeMediaTimeline } from "../../../../../../__capabilities/content-catalog/server/items.mjs";
import { InfrastructureError } from '#system/utils/errors/index.mjs';
import {
  fileExists,
  dirExists,
  listEntries,
  getStats,
  loadYamlSafe,
  readDirectoryAsync,
  getFileStatsAsync,
} from '#system/utils/FileIO.mjs';

const MEDIA_PREFIXES = ['', 'audio', 'video', 'img'];

// Paths (relative to mediaBasePath, trailing slash = directory subtree)
// excluded from search by default. Fitness recordings are private household
// footage — they must not surface in general/family search results. They stay
// reachable via direct browse/getList and via an explicit source-scoped
// search override (`files.includeExcluded=true`).
// `fitness/` holds the workout sessions' snapshots (~280k images of the
// household) and the fitness games' sprites: private, and nothing anyone
// searches for — walking it was most of every search's cost.
const DEFAULT_SEARCH_EXCLUDED_PATHS = ['video/fitness/', 'fitness/'];

// Search reads a name index of the media tree instead of walking it per
// search. One walk is shared by every search (typing "bluey" used to start a
// fresh 450k-entry walk per keystroke, none of them ever cancelled), and the
// index is reused for this long; an older one is still served while a new one
// is built behind it. Names added on disk show up within this window.
const SEARCH_INDEX_TTL_MS = 10 * 60 * 1000;

// The very first index (the boot build, see prepareSearch) takes seconds on the
// real tree. A search that arrives before it is done waits this long for it,
// then matches the names walked so far rather than miss its own budget.
const SEARCH_INDEX_COLD_WAIT_MS = 1500;

const MIME_TYPES = {
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.wav': 'audio/wav',
  '.flac': 'audio/flac',
  '.ogg': 'audio/ogg',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mkv': 'video/x-matroska',
  '.avi': 'video/x-msvideo',
  '.mov': 'video/quicktime',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  // Document/notation types — served raw to the frontend (engraved scores, lesson PDFs).
  '.musicxml': 'application/vnd.recordare.musicxml+xml',
  '.mxl': 'application/vnd.recordare.musicxml',
  '.pdf': 'application/pdf'
};

const AUDIO_EXTS = ['.mp3', '.m4a', '.wav', '.flac', '.ogg'];
const VIDEO_EXTS = ['.mp4', '.webm', '.mkv', '.avi', '.mov'];
const IMAGE_EXTS = ['.jpg', '.jpeg', '.png', '.gif', '.svg', '.webp'];
// Engraved-notation sources (MusicXML) and other documents (PDF). Listed and
// streamed by the same generic file machinery as A/V — they just carry a
// non-playable mediaType so the frontend picks the right viewer.
const NOTATION_EXTS = ['.musicxml', '.mxl'];
const DOC_EXTS = ['.pdf'];
// Image extensions honored as a same-basename sidecar poster for a notation/document
// file (e.g. fur-elise.jpg next to fur-elise.musicxml). Order = preference: a
// curated raster scan wins over a generated `.svg` poster (the sheet music admin
// writes those), and either one is hidden from listings as a sidecar. Sidecars
// apply to documents too: a `.svg` beside a `.pdf` is now that PDF's thumbnail
// rather than a tile of its own.
const SIDECAR_IMAGE_EXTS = ['.jpg', '.jpeg', '.png', '.webp', '.svg'];

const VALID_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];
const MAX_COVER_SIZE = 10 * 1024 * 1024; // 10MB

/**
 * Media adapter for raw media files.
 * Implements IContentSource for accessing media files on the local filesystem.
 * Supports watch state integration via MediaProgressMemory for resume position tracking.
 */
import { IContentSource } from "../../../../../../__capabilities/content-catalog/server/application/ports/IContentSource.mjs";

export class FileAdapter extends IContentSource {
  /** Probed durations kept in memory (one entry per file). */
  static PROBE_CACHE_MAX = 2000;

  /**
   * @param {Object} config
   * @param {string} config.mediaBasePath - Base path for media files
   * @param {Object} [config.mediaProgressMemory] - MediaProgressMemory instance for watch state
   * @param {Object} [config.configService] - ConfigService for loading metadata configs
   * @param {string} [config.dataPath] - Path to data directory (for config lookup)
   * @param {string} [config.householdId] - Household ID for config lookup
   * @param {string} [config.cacheBasePath] - Path to cache directory (thumbnails)
   */
  constructor(config) {
    super();
    if (!config.mediaBasePath) {
      throw new InfrastructureError('FileAdapter requires mediaBasePath', {
        code: 'MISSING_DEPENDENCY',
        dependency: 'mediaBasePath'
      });
    }
    this.mediaBasePath = config.mediaBasePath;
    this.mediaProgressMemory = config.mediaProgressMemory || null;
    this.configService = config.configService || null;
    this.dataPath = config.dataPath || null;
    this.householdId = config.householdId || null;
    this.cacheBasePath = config.cacheBasePath || (this.dataPath ? path.join(this.dataPath, 'system', 'cache') : null);
    // Search exclusion list (config-driven, defaults to private fitness footage)
    this.searchExcludePaths = Array.isArray(config.searchExcludePaths)
      ? config.searchExcludePaths
      : DEFAULT_SEARCH_EXCLUDED_PATHS;

    // Cache for roots config
    this._rootsCache = null;
  }

  /**
   * Absolute path this adapter would read for a local id, or null.
   *
   * Half of the path<->id mapping that lets ContentAlternatesService notice
   * when another source addresses the same bytes under a different id (and
   * therefore different capabilities).
   *
   * @param {string} localId
   * @returns {string|null}
   */
  resolveFilePath(localId) {
    if (!localId) return null;
    return this.resolvePath(localId)?.path ?? null;
  }

  /**
   * The local id this adapter would use for an absolute path, or null when the
   * path lies outside the media root.
   *
   * Strips the media prefix `resolvePath` probes ('audio', 'video', 'img'), so
   * the id round-trips to the short form list rows actually contain
   * (`art/fhe/esther.jpg`, not `img/art/fhe/esther.jpg`).
   *
   * @param {string} filePath - absolute path
   * @returns {string|null}
   */
  localIdForFilePath(filePath) {
    if (!filePath) return null;
    const base = path.resolve(this.mediaBasePath);
    const target = path.resolve(filePath);
    // `startsWith` alone would accept a sibling dir sharing the prefix
    // (…/media-private next to …/media), so require the separator.
    if (target !== base && !target.startsWith(base + path.sep)) return null;

    const relative = path.relative(base, target);
    if (!relative || relative.startsWith('..')) return null;

    const [head, ...rest] = relative.split(path.sep);
    if (rest.length && MEDIA_PREFIXES.includes(head)) return rest.join('/');
    return relative.split(path.sep).join('/');
  }

  /**
   * Get watch state for a specific media key
   * @param {string} mediaKey - Media key (file path)
   * @returns {Object|null} Media progress { percent, seconds, playhead, mediaDuration }
   * @private
   */
  _getMediaProgress(mediaKey) {
    if (!this.mediaProgressMemory) return null;
    // Try both with and without source prefix
    const state = this.mediaProgressMemory.findProgress(mediaKey) ||
                  this.mediaProgressMemory.findProgress(`files:${mediaKey}`) ||
                  this.mediaProgressMemory.findProgress(`media:${mediaKey}`);
    return state || null;
  }

  /**
   * Parse ID3 tags from audio file
   * @param {string} filePath - Full path to the audio file
   * @returns {Promise<Object>} Parsed metadata { artist, album, year, track, genre }
   * @private
   */
  async _parseAudioMetadata(filePath) {
    try {
      const metadata = await (this._parseFile || parseFile)(filePath, { duration: true });
      const common = metadata?.common || {};
      return {
        title: common.title,
        artist: common.artist,
        album: common.album,
        year: common.year,
        track: common.track?.no,
        genre: Array.isArray(common.genre) ? common.genre.join(', ') : common.genre,
        duration: metadata?.format?.duration ? Math.round(metadata.format.duration) : null
      };
    } catch (err) {
      // File doesn't have ID3 tags or can't be parsed
      return {};
    }
  }

  /** Timeline origins: a file is served whole, so its native time is content time. */
  describePlayback(item) { return wholeMediaTimeline(item); }

  async audioSource(item) {
    if (item?.mediaType !== 'video') return null;
    return resolveFileAudioSource(this.mediaBasePath, item.metadata?.filePath);
  }

  async audioRendition(item) {
    if (!await this.audioSource(item)) return null;
    return { mediaUrl: `${item.mediaUrl}?stream=audio`, format: 'mp3' };
  }

  /**
   * Probe a media file for duration using music-metadata. Cached per path and
   * modification time (a replaced file re-probes), least recently used first
   * out past PROBE_CACHE_MAX entries.
   * @param {string} filePath - Full path to the media file
   * @param {number|null} [mtimeMs] - The file's modification time, when known
   * @returns {Promise<number|null>} Duration in seconds, or null
   * @private
   */
  async _probeFileDuration(filePath, mtimeMs = null) {
    if (!this._durationCache) this._durationCache = new Map();
    const cached = this._durationCache.get(filePath);
    if (cached && cached.mtimeMs === mtimeMs) {
      this._durationCache.delete(filePath);
      this._durationCache.set(filePath, cached);
      return cached.duration;
    }
    let duration = null;
    try {
      const metadata = await (this._parseFile || parseFile)(filePath, { duration: true });
      duration = metadata?.format?.duration ? Math.round(metadata.format.duration) : null;
    } catch (err) {
      duration = null;
    }
    this._durationCache.delete(filePath);
    this._durationCache.set(filePath, { mtimeMs, duration });
    while (this._durationCache.size > FileAdapter.PROBE_CACHE_MAX) {
      this._durationCache.delete(this._durationCache.keys().next().value);
    }
    return duration;
  }

  /**
   * Load metadata from a folder's metadata.yml file
   * @param {string} metadataPath - Path to metadata file (without extension)
   * @returns {Object|null} Metadata object or null if not found
   * @private
   */
  _loadFolderMetadata(metadataPath) {
    return loadYamlSafe(metadataPath);
  }

  /**
   * Extract cover art from media file
   * @param {string} mediaKey - e.g., "sfx/intro"
   * @returns {Promise<{buffer: Buffer, mimeType: string} | null>}
   */
  async getCoverArt(mediaKey) {
    const resolved = this.resolvePath(mediaKey);
    if (!resolved) return null;

    try {
      const metadata = await (this._parseFile || parseFile)(resolved.path);
      const picture = metadata?.common?.picture;

      if (picture?.length) {
        const mimeType = picture[0].format;
        const data = picture[0].data;

        // Validate MIME type
        if (!VALID_IMAGE_TYPES.includes(mimeType)) {
          return null;
        }

        // Validate size limit
        if (data.length > MAX_COVER_SIZE) {
          return null;
        }

        return {
          buffer: Buffer.from(data),
          mimeType
        };
      }
    } catch (err) {
      console.warn(`Failed to parse cover art for ${mediaKey}:`, err.message);
    }

    return null;
  }

  get source() {
    return 'files';
  }

  get prefixes() {
    return [
      { prefix: 'files' },
      { prefix: 'media' },
      { prefix: 'file' },
      { prefix: 'fs' }
    ];
  }

  /**
   * Resolve a media key to actual path with fallback prefixes
   * @param {string} mediaKey
   * @returns {{path: string, prefix: string}|null}
   */
  resolvePath(mediaKey) {
    mediaKey = mediaKey.replace(/^\//, '');

    // Normalize and validate path stays within mediaBasePath
    const normalizedKey = path.normalize(mediaKey).replace(/^(\.\.[/\\])+/, '');
    const resolvedBasePath = path.resolve(this.mediaBasePath);

    for (const prefix of MEDIA_PREFIXES) {
      const candidate = prefix
        ? path.join(this.mediaBasePath, prefix, normalizedKey)
        : path.join(this.mediaBasePath, normalizedKey);

      // Validate path containment
      const resolved = path.resolve(candidate);
      if (!resolved.startsWith(resolvedBasePath)) {
        continue; // Skip paths that escape base directory
      }

      if (fileExists(candidate) || dirExists(candidate)) {
        return { path: candidate, prefix };
      }
    }

    // Try adding extensions
    const exts = [...AUDIO_EXTS, ...VIDEO_EXTS];
    for (const ext of exts) {
      for (const prefix of MEDIA_PREFIXES) {
        const candidate = prefix
          ? path.join(this.mediaBasePath, prefix, normalizedKey + ext)
          : path.join(this.mediaBasePath, normalizedKey + ext);

        // Validate path containment
        const resolved = path.resolve(candidate);
        if (!resolved.startsWith(resolvedBasePath)) {
          continue; // Skip paths that escape base directory
        }

        if (fileExists(candidate)) {
          return { path: candidate, prefix };
        }
      }
    }

    return null;
  }

  /**
   * Get MIME type for extension
   * @param {string} ext - File extension including dot
   * @returns {string}
   */
  getMimeType(ext) {
    return MIME_TYPES[ext.toLowerCase()] || 'application/octet-stream';
  }

  /**
   * Get media type category for extension
   * @param {string} ext - File extension
   * @returns {'audio'|'video'|'image'|'notation'|'document'|'unknown'}
   */
  getMediaType(ext) {
    ext = ext.toLowerCase();
    if (AUDIO_EXTS.includes(ext)) return 'audio';
    if (VIDEO_EXTS.includes(ext)) return 'video';
    if (IMAGE_EXTS.includes(ext)) return 'image';
    if (NOTATION_EXTS.includes(ext)) return 'notation';
    if (DOC_EXTS.includes(ext)) return 'document';
    return 'unknown';
  }

  /**
   * Check if extension is a supported media type
   * @param {string} ext - File extension including dot
   * @returns {boolean}
   */
  isMediaFile(ext) {
    ext = ext.toLowerCase();
    return AUDIO_EXTS.includes(ext) || VIDEO_EXTS.includes(ext) || IMAGE_EXTS.includes(ext)
      || NOTATION_EXTS.includes(ext) || DOC_EXTS.includes(ext);
  }

  /**
   * Get configured roots from household config
   * @returns {Promise<Array<{path: string, label: string, mediaType: string}>>}
   */
  async getRoots() {
    if (this._rootsCache) return this._rootsCache;

    // Try ConfigService first (preferred)
    if (this.configService && this.householdId) {
      const config = this.configService.getHouseholdConfig?.(this.householdId, 'local-media');
      if (config?.roots) {
        this._rootsCache = config.roots;
        return this._rootsCache;
      }
    }


    this._rootsCache = [];
    return this._rootsCache;
  }

  /**
   * Get the full filesystem path for a local ID, with path traversal protection.
   * @param {string} localId - Path relative to media base (e.g., "video/clips/intro.mp4")
   * @returns {string|null}
   */
  getFullPath(localId) {
    const normalizedId = path.normalize(localId).replace(/^(\.\.[/\\])+/, '');
    const fullPath = path.join(this.mediaBasePath, normalizedId);
    const resolvedBasePath = path.resolve(this.mediaBasePath);
    const resolvedFullPath = path.resolve(fullPath);

    if (!resolvedFullPath.startsWith(resolvedBasePath)) {
      return null;
    }

    return fullPath;
  }

  /**
   * Clear caches (for reindexing)
   */
  clearCache() {
    this._rootsCache = null;
  }

  /**
   * Generate thumbnail cache hash
   * @param {string} filePath - Full path to the file
   * @param {number} mtime - File modification time in ms
   * @returns {string}
   * @private
   */
  _getThumbnailHash(filePath, mtime) {
    return crypto.createHash('md5').update(`${filePath}:${mtime}`).digest('hex');
  }

  /**
   * Get thumbnail path for a file
   * @param {string} localId - Path relative to media base
   * @returns {string|null}
   */
  getThumbnailPath(localId) {
    const fullPath = this.getFullPath(localId);
    if (!fullPath || !fileExists(fullPath)) return null;

    const stats = getStats(fullPath);
    if (!stats) return null;

    const hash = this._getThumbnailHash(fullPath, stats.mtimeMs);
    return path.join(this.cacheBasePath, 'thumbnails', `${hash}.jpg`);
  }

  /**
   * Check if thumbnail exists for a file
   * @param {string} localId - Path relative to media base
   * @returns {boolean}
   */
  hasThumbnail(localId) {
    const thumbPath = this.getThumbnailPath(localId);
    return thumbPath && fileExists(thumbPath);
  }

  /**
   * Find a same-basename image sidecar for a notation/document file and return its
   * localId (relative to mediaBasePath), or null. `fullPath` is the notation file's
   * resolved path; `localId` is its clean id — the sidecar shares the basename.
   * @param {string} fullPath
   * @param {string} localId
   * @returns {string|null}
   * @private
   */
  _sidecarImageLocalId(fullPath, localId) {
    const dir = path.dirname(fullPath);
    const base = path.basename(fullPath, path.extname(fullPath));
    const localDir = localId.includes('/') ? localId.slice(0, localId.lastIndexOf('/') + 1) : '';
    for (const imgExt of SIDECAR_IMAGE_EXTS) {
      if (fileExists(path.join(dir, base + imgExt))) return `${localDir}${base}${imgExt}`;
    }
    return null;
  }

  /**
   * @param {string} id - Compound ID like "media:path/to/file.mp3"
   * @returns {Promise<PlayableItem|ListableItem|null>}
   */
  async getItem(id) {
    // Strip source prefix if present (supports media: and local:)
    const localId = id.replace(/^(files|media|local):/, '');
    const resolved = this.resolvePath(localId);
    if (!resolved) return null;

    try {
      const stats = getStats(resolved.path);
      if (!stats) return null;

      if (stats.isDirectory()) {
        const entries = listEntries(resolved.path);
        const baseName = path.basename(localId);

        // Detect freshvideo paths (video/news/* or news/* resolved via video prefix)
        const isFreshVideo = localId.startsWith('video/news/') ||
          (resolved.prefix === 'video' && localId.startsWith('news/'));
        let title = baseName;
        let thumbnail = null;

        // Try to load metadata.yml from the directory for human-readable title/thumbnail
        const metadataPath = path.join(resolved.path, 'metadata');
        const folderMetadata = this._loadFolderMetadata(metadataPath);
        if (folderMetadata) {
          title = folderMetadata.title || folderMetadata.name || baseName;
        } else {
          // Format folder name sensically if no metadata file
          title = baseName.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
        }

        // Check for show.jpg thumbnail in folder
        const showJpgPath = path.join(resolved.path, 'show.jpg');
        if (fileExists(showJpgPath)) {
          thumbnail = `/api/v1/proxy/media/stream/${encodeURIComponent(localId + '/show.jpg')}`;
        }

        // Fallback: use first video file's thumbnail
        if (!thumbnail) {
          const firstVideo = entries.find(e => e.endsWith('.mp4'));
          if (firstVideo) {
            const childRelPath = path.relative(this.mediaBasePath, path.join(resolved.path, firstVideo));
            thumbnail = `/api/v1/local/thumbnail/${encodeURIComponent(childRelPath)}`;
          }
        }

        // Count only video files for childCount
        const videoCount = entries.filter(e => e.endsWith('.mp4')).length;

        // For freshvideo directories, find the next-up (freshest unwatched) video
        if (isFreshVideo && videoCount > 0) {
          const videoFiles = entries.filter(e => e.endsWith('.mp4'));
          const withDates = videoFiles.map(f => {
            const dateMatch = f.replace(/\.mp4$/i, '').match(/^(\d{8})/);
            return { filename: f, date: dateMatch ? dateMatch[1] : '00000000' };
          }).sort((a, b) => b.date.localeCompare(a.date));

          // Build the full media path for progress lookups
          const mediaLocalId = resolved.prefix
            ? path.join(resolved.prefix, localId)
            : localId;

          let nextUp = withDates[0]; // fallback: newest
          for (const v of withDates) {
            const videoKey = mediaLocalId + '/' + v.filename;
            const progress = this._getMediaProgress(videoKey);
            if (!progress || (progress.percent || 0) < 90) {
              nextUp = v;
              break;
            }
          }
          if (nextUp) {
            title = `${title}: ${nextUp.date}`;
          }
        }

        // Derive parentTitle from parent folder name
        const pathParts = localId.split('/');
        const parentTitle = pathParts.length > 1
          ? pathParts[pathParts.length - 2].replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase())
          : null;

        return new ListableItem({
          id: `files:${localId}`,
          source: 'files',
          localId,
          title,
          type: isFreshVideo ? 'channel' : 'directory',
          thumbnail,
          itemType: 'container',
          childCount: videoCount || entries.length,
          metadata: {
            type: isFreshVideo ? 'channel' : 'directory',
            childCount: videoCount || entries.length,
            parentTitle,
            librarySectionTitle: isFreshVideo ? 'Fresh Videos' : 'Media'
          }
        });
      }

      const ext = path.extname(resolved.path).toLowerCase();
      const mediaType = this.getMediaType(ext);

      // Load media progress for resume position (canonical format after P0 migration)
      const progress = this._getMediaProgress(localId);
      const resumePosition = progress?.playhead ?? null;
      // A video's length is its timeline end (describePlayback: zero origins),
      // so the file's own probed length (cached) wins. The progress memory's
      // duration is an estimate (seconds / (percent / 100), percent rounded to
      // 0.1) and only a fallback: an end past the real one would make the
      // natural end `early-eof` and loop recovery until the item is held.
      let duration = mediaType === 'video'
        ? (await this._probeFileDuration(resolved.path, stats.mtimeMs ?? null)) ?? progress?.duration ?? null
        : progress?.duration ?? null;

      // Parse ID3 tags for audio files
      let audioMetadata = {};
      if (mediaType === 'audio') {
        audioMetadata = await this._parseAudioMetadata(resolved.path);
        if (duration == null) duration = audioMetadata.duration ?? null;
      }

      // Probe file for duration if not available from progress memory or ID3
      if (duration == null && mediaType !== 'video') {
        duration = await this._probeFileDuration(resolved.path, stats.mtimeMs ?? null);
      }

      // Extract parent folder name for parentTitle (e.g., "audio/sfx/intro.mp3" -> "SFX")
      const pathParts = localId.split('/');
      let parentTitle = null;
      if (pathParts.length > 1) {
        const parentFolder = pathParts[pathParts.length - 2];
        // Format parent folder name nicely
        parentTitle = parentFolder
          .replace(/_/g, ' ')
          .replace(/\b\w/g, c => c.toUpperCase());
      }

      // Build thumbnail URL -- video uses ffmpeg-generated thumbnail, audio uses cover art
      // Use resolved path relative to mediaBasePath (includes prefix + extension)
      const relativeMediaPath = path.relative(this.mediaBasePath, resolved.path);
      // Video → ffmpeg frame thumbnail; audio → embedded cover art; image → the
      // file itself (an image needs no poster derived for it, it IS one);
      // notation/document/unknown have no inherent thumbnail (the frontend
      // labels them).
      //
      // Images used to fall through this chain to null, which made them the one
      // media type with no thumbnail and — because capability is derived from
      // thumbnail/imageUrl presence — the one media type reported as not
      // displayable. Rows rendered no artwork and `action: Display` previewed
      // an empty <img>, while a video file was happily marked displayable.
      let thumbnail = mediaType === 'video'
        ? `/api/v1/local/thumbnail/${encodeURIComponent(relativeMediaPath)}`
        : mediaType === 'audio'
          ? `/api/v1/local-content/cover/${encodeURIComponent(localId)}`
          : mediaType === 'image'
            ? `/api/v1/local/thumbnail/${encodeURIComponent(relativeMediaPath)}`
            : null;

      // Notation / document files have no inherent thumbnail — honor a same-basename
      // image sidecar (e.g. fur-elise.jpg next to fur-elise.musicxml) as the poster.
      if (!thumbnail && (mediaType === 'notation' || mediaType === 'document')) {
        const sidecarLocalId = this._sidecarImageLocalId(resolved.path, localId);
        if (sidecarLocalId) {
          thumbnail = `/api/v1/proxy/media/stream/${encodeURIComponent(sidecarLocalId)}`;
        }
      }

      // Use ID3 title if available, otherwise filename
      const title = audioMetadata.title || path.basename(localId, ext);

      return new PlayableItem({
        id: `files:${localId}`,
        source: 'files',
        localId,
        title,
        type: mediaType, // 'audio', 'video', or 'image'
        thumbnail,
        // Full-resolution source for viewers that render the image itself
        // (Displayer reads imageUrl, not mediaUrl). Without this an image file
        // resolved fine and streamed fine but previewed as an empty <img>.
        imageUrl: mediaType === 'image'
          ? `/api/v1/proxy/media/stream/${encodeURIComponent(localId)}`
          : null,
        mediaType,
        mediaUrl: `/api/v1/proxy/media/stream/${encodeURIComponent(localId)}`,
        duration,
        resumable: mediaType === 'video',
        resumePosition,
        metadata: {
          ...audioMetadata,
          type: mediaType,
          filePath: resolved.path,
          fileSize: stats.size,
          mimeType: MIME_TYPES[ext] || 'application/octet-stream',
          parentTitle,
          librarySectionTitle: 'Media',
          // Include watch state fields in metadata for compatibility
          percent: progress?.percent || null,
          playhead: resumePosition,
          watchTime: progress?.watchTime || null
        }
      });
    } catch (err) {
      // File was deleted or permission denied
      return null;
    }
  }

  /**
   * @param {string} id - Compound ID like "media:path/to/dir"
   * @returns {Promise<ListableItem[]>}
   */
  async getList(id) {
    // Strip source prefix if present (supports media:, local:, file:, fs:)
    const localId = id.replace(/^(files|media|local|file|fs):/, '');

    // Empty ID returns configured roots (for local media browsing)
    if (!localId) {
      const roots = await this.getRoots();
      return roots.map(root => new ListableItem({
        id: `files:${root.path}`,
        source: 'files',
        localId: root.path,
        title: root.label,
        itemType: 'container',
        metadata: {
          mediaType: root.mediaType,
          path: root.path
        }
      }));
    }

    const resolved = this.resolvePath(localId);
    if (!resolved) return [];

    try {
      const stats = getStats(resolved.path);
      if (!stats || !stats.isDirectory()) return [];

      const entries = listEntries(resolved.path);
      const items = [];

      // Basenames of notation/document files in this directory — a same-basename
      // image is treated as that file's sidecar poster, not a standalone tile.
      const sidecarOwners = new Set();
      for (const entry of entries) {
        const ext = path.extname(entry).toLowerCase();
        if (NOTATION_EXTS.includes(ext) || DOC_EXTS.includes(ext)) {
          sidecarOwners.add(path.basename(entry, path.extname(entry)));
        }
      }

      for (const entry of entries) {
        if (entry.startsWith('.')) continue;

        const entryExt = path.extname(entry).toLowerCase();
        // Skip an image that is a sidecar poster for a sibling notation/document file
        // (it surfaces as that file's thumbnail, not as its own tile).
        if (SIDECAR_IMAGE_EXTS.includes(entryExt) && sidecarOwners.has(path.basename(entry, path.extname(entry)))) {
          continue;
        }

        const entryPath = path.join(resolved.path, entry);
        try {
          const entryStats = getStats(entryPath);
          if (!entryStats) continue;

          // Build clean localId for the child entry
          const childLocalId = localId ? `${localId}/${entry}` : entry;

          // Use getItem for rich metadata (thumbnails, ID3 tags, formatted titles, etc.)
          const item = await this.getItem(childLocalId);
          if (item) {
            items.push(item);
          }
        } catch (entryErr) {
          // Skip entries that can't be accessed
          continue;
        }
      }

      return items;
    } catch (err) {
      // Directory was deleted or permission denied
      return [];
    }
  }

  /**
   * @param {string} id
   * @param {Object} [options]
   * @param {boolean} [options.freshvideo] - Apply freshvideo selection strategy
   * @returns {Promise<PlayableItem[]>}
   */
  async resolvePlayables(id, options = {}) {
    // Detect freshvideo paths — check both explicit video/news/ prefix
    // and paths that resolve under the video/ MEDIA_PREFIX with a news/ localId
    // (e.g., "media:news/aljazeera" resolves to media/video/news/aljazeera/)
    const localId = id.replace(/^(files|media|local|file|fs):/, '');
    const resolved = this.resolvePath(localId);
    const isFreshVideo = options.freshvideo
      || localId.startsWith('video/news/')
      || (resolved?.prefix === 'video' && localId.startsWith('news/'));

    // Try as single item first (handles single files like sfx/intro)
    const item = await this.getItem(id);
    if (item && item.isPlayable && item.isPlayable()) {
      return [item];
    }

    // Then try as directory
    const list = await this.getList(id);
    const playables = [];

    for (const listItem of list) {
      if (listItem.isPlayable?.()) {
        playables.push(listItem);
      } else if (listItem.itemType === 'container') {
        const localId = listItem.getLocalId();
        const children = await this.resolvePlayables(localId, options);
        playables.push(...children);
      }
    }

    // Apply freshvideo strategy if detected
    if (isFreshVideo && playables.length > 0) {
      return this._applyFreshVideoStrategy(playables);
    }

    return playables;
  }

  /**
   * Apply freshvideo selection strategy to items.
   * Extracts date from YYYYMMDD filenames, enriches with watch state,
   * then selects latest unwatched video.
   * @param {PlayableItem[]} items
   * @returns {Promise<PlayableItem[]>}
   * @private
   */
  async _applyFreshVideoStrategy(items) {
    // Enrich items with date from filename
    const enrichedItems = await Promise.all(items.map(async (item) => {
      const filename = item.localId?.split('/').pop() || '';
      const dateMatch = filename.match(/^(\d{8})/);
      const date = dateMatch ? dateMatch[1] : '00000000';

      // Get watch state if available
      let percent = 0;
      let watched = false;
      if (this.mediaProgressMemory) {
        const mediaKey = item.localId || item.id?.replace(/^(files|media):/, '');
        const state = await this.mediaProgressMemory.findProgress(mediaKey, 'media');
        percent = state?.percent || 0;
        watched = percent >= 90;
      }

      return {
        ...item,
        date,
        sourcePriority: 0, // Single source, no priority needed
        percent,
        watched
      };
    }));

    // Apply freshvideo strategy
    const context = {
      containerType: 'freshvideo',
      now: new Date()
    };

    return ItemSelectionService.select(enrichedItems, context);
  }

  /**
   * @param {string} id
   * @returns {Promise<string>}
   */
  async getStoragePath(id) {
    return 'files';
  }

  /**
   * Search media files by filename.
   * @param {Object} query
   * @param {string} query.text - Search text (min 2 chars)
   * @param {string} [query.mediaType] - Filter by media type (audio, video, image)
   * @param {number} [query.take=50] - Max results
   * @param {boolean|string} [query.includeExcluded] - Include paths on the
   *   search exclusion list (private footage). Also accepted as the
   *   adapter-scoped key `files.includeExcluded` for explicit source=files
   *   queries.
   * @returns {Promise<{items: Array, total: number}>}
   */
  async search(query = {}) {
    const { text, mediaType, take = 50 } = query;
    if (!text || text.length < 2) return { items: [], total: 0 };

    const rawIncludeExcluded = query['files.includeExcluded'] ?? query.includeExcluded;
    const includeExcluded = rawIncludeExcluded === true ||
      ['true', '1', 'yes'].includes(String(rawIncludeExcluded).toLowerCase());
    const excludePaths = includeExcluded ? [] : this.searchExcludePaths;

    const searchLower = text.toLowerCase();
    const results = [];
    const seenIds = new Set();

    if (!includeExcluded) {
      // The everyday path: match names in the shared index (no disk walk).
      const { entries, partial } = await this._searchIndexWithin(SEARCH_INDEX_COLD_WAIT_MS);
      let scanned = 0;
      for (const entry of entries) {
        if (results.length >= take) break;
        // Breathe between batches: the match loop is synchronous otherwise.
        if (++scanned % 5000 === 0) await new Promise((resolve) => setImmediate(resolve));
        if (entry.isDirectory) {
          if (!entry.nameLower.includes(searchLower)) continue;
        } else {
          if (mediaType && entry.mediaType !== mediaType) continue;
          if (!entry.baseLower.includes(searchLower) && !entry.nameLower.includes(searchLower)) continue;
        }
        const item = await this.getItem(entry.rel);
        if (!item) continue;
        if (item.id && seenIds.has(item.id)) continue;
        if (item.id) seenIds.add(item.id);
        results.push(item);
      }
      return partial
        ? { items: results, total: results.length, partial: true }
        : { items: results, total: results.length };
    }

    // Asked for the excluded footage too (rare, explicit): walk the tree.
    for (const prefix of MEDIA_PREFIXES) {
      if (results.length >= take) break;

      const searchPath = prefix
        ? path.join(this.mediaBasePath, prefix)
        : this.mediaBasePath;

      if (!dirExists(searchPath)) continue;

      const found = await this._searchDirectory(searchPath, searchLower, mediaType, take - results.length, 0, prefix, excludePaths);
      // Dedupe by id: the '' prefix scan covers the whole media root, so
      // without this, files under audio/video/img would be emitted twice
      // (once by '' and once by their own prefix scan).
      for (const item of found) {
        if (item?.id && seenIds.has(item.id)) continue;
        if (item?.id) seenIds.add(item.id);
        results.push(item);
      }
    }

    return { items: results, total: results.length };
  }

  /**
   * The search name index (see SEARCH_INDEX_TTL_MS): every directory and media
   * file under the search roots, default exclusions left out, in walk order.
   * One build at a time, shared by every caller; a stale index is served
   * while its replacement builds.
   * @returns {Promise<Array<{rel: string, nameLower: string, baseLower: string, isDirectory: boolean, mediaType: string|null}>>}
   * @private
   */
  _searchIndex() {
    const state = this._searchIndexState ?? {};
    const fresh = state.entries && Date.now() - state.builtAt < SEARCH_INDEX_TTL_MS;
    if (fresh) return Promise.resolve(state.entries);
    if (!state.building) {
      const pending = [];
      const building = this._buildSearchIndex(pending).then((entries) => {
        this._searchIndexState = { entries, builtAt: Date.now(), building: null, pending: null };
        return entries;
      }, (error) => {
        this._searchIndexState = { ...this._searchIndexState, building: null, pending: null };
        throw error;
      });
      this._searchIndexState = { ...state, building, pending };
      return state.entries ? Promise.resolve(state.entries) : building;
    }
    return state.entries ? Promise.resolve(state.entries) : state.building;
  }

  /**
   * The index for one search: the built one (fresh or stale), or — while the
   * first build is still running past `waitMs` — the names walked so far.
   * @param {number} waitMs
   * @returns {Promise<{entries: Array, partial: boolean}>}
   * @private
   */
  async _searchIndexWithin(waitMs) {
    const ready = this._searchIndex();
    let timer;
    const late = new Promise((resolve) => { timer = setTimeout(resolve, waitMs, null); });
    try {
      const entries = await Promise.race([ready, late]);
      if (entries) return { entries, partial: false };
    } finally {
      clearTimeout(timer);
    }
    ready.catch(() => {});
    return { entries: (this._searchIndexState?.pending ?? []).slice(), partial: true };
  }

  /**
   * Build the search index ahead of the first search (called once at boot,
   * not awaited by it).
   * @returns {Promise<{entries: number}>}
   */
  async prepareSearch() {
    const entries = await this._searchIndex();
    return { entries: entries.length };
  }

  /**
   * @param {Array} [entries] - Filled in place as the walk goes (read by a
   *   search that cannot wait for the first build).
   * @private
   */
  async _buildSearchIndex(entries = []) {
    const budget = { ops: 0 };
    for (const prefix of MEDIA_PREFIXES) {
      const searchPath = prefix ? path.join(this.mediaBasePath, prefix) : this.mediaBasePath;
      if (!dirExists(searchPath)) continue;
      await this._indexDirectory(searchPath, 0, prefix, this.searchExcludePaths, entries, budget);
    }
    return entries;
  }

  /**
   * One level of the index walk: the same rules as _searchDirectory (depth 5,
   * `.`/`_` skipped, prefix dirs skipped at the root, symlinks followed, media
   * files only), recording names instead of matching them.
   * @private
   */
  async _indexDirectory(dirPath, depth, prefix, excludePaths, entries, budget) {
    if (depth > 5) return;
    let dirents;
    try {
      dirents = await readDirectoryAsync(dirPath, { withFileTypes: true });
    } catch {
      return;
    }
    for (const dirent of dirents) {
      const entry = dirent.name;
      if (++budget.ops % 500 === 0) await new Promise((resolve) => setImmediate(resolve));
      if (entry.startsWith('.') || entry.startsWith('_')) continue;
      if (prefix === '' && depth === 0 && MEDIA_PREFIXES.includes(entry)) continue;
      const entryPath = path.join(dirPath, entry);
      let isDirectory = dirent.isDirectory();
      if (dirent.isSymbolicLink()) {
        try { isDirectory = (await getFileStatsAsync(entryPath)).isDirectory(); } catch { continue; }
      } else if (!isDirectory && !dirent.isFile()) continue;
      const rel = path.relative(this.mediaBasePath, entryPath);
      if (this._isSearchExcluded(rel, isDirectory, excludePaths)) continue;
      const nameLower = entry.toLowerCase();
      if (isDirectory) {
        entries.push({ rel, nameLower, baseLower: nameLower, isDirectory: true, mediaType: null });
        await this._indexDirectory(entryPath, depth + 1, prefix, excludePaths, entries, budget);
      } else {
        const ext = path.extname(entry).toLowerCase();
        const mediaType = this.getMediaType(ext);
        if (mediaType === 'unknown') continue;
        entries.push({ rel, nameLower, baseLower: path.basename(entry, ext).toLowerCase(), isDirectory: false, mediaType });
      }
    }
  }

  /**
   * Check whether a media-root-relative path is excluded from search.
   * Exclusion entries ending in '/' match the whole subtree.
   * @param {string} relativePath - Path relative to mediaBasePath
   * @param {boolean} isDirectory
   * @param {string[]} excludePaths
   * @returns {boolean}
   * @private
   */
  _isSearchExcluded(relativePath, isDirectory, excludePaths) {
    if (!excludePaths || excludePaths.length === 0) return false;
    const normalized = relativePath.split(path.sep).join('/');
    const candidate = isDirectory ? `${normalized}/` : normalized;
    return excludePaths.some(exclude => {
      const prefix = exclude.endsWith('/') ? exclude : `${exclude}/`;
      return candidate === exclude || candidate.startsWith(prefix);
    });
  }

  /**
   * Recursively search a directory for matching files
   * @param {string} dirPath - Absolute directory path
   * @param {string} searchText - Lowercase search text
   * @param {string} [mediaType] - Filter by media type
   * @param {number} limit - Max results
   * @param {number} depth - Current recursion depth
   * @param {string} prefix - Media prefix being searched
   * @param {string[]} [excludePaths] - Media-root-relative paths to skip
   * @returns {Promise<Array>}
   * @private
   */
  async _searchDirectory(dirPath, searchText, mediaType, limit, depth, prefix, excludePaths = [], budget = { ops: 0 }) {
    // Limit depth to prevent runaway recursion
    if (depth > 5 || limit <= 0) return [];

    const results = [];
    // One non-blocking readdir per directory, with entry types: the walk used
    // to be readdirSync + statSync per ENTRY — on this media root ~600k
    // syscalls back to back, which held the event loop for seconds, so every
    // OTHER search source timed out with it (2026-11: "files", "abs" and
    // "singalong" missed their budgets on every all-sources search, and the
    // search box said "Still searching" for 8 s after Plex had answered).
    // Only a symlink still needs a stat, to learn what it points at.
    let dirents;
    try {
      dirents = await readDirectoryAsync(dirPath, { withFileTypes: true });
    } catch {
      return results;
    }

    for (const dirent of dirents) {
      const entry = dirent.name;
      // Breathe between batches of names too: a directory of thousands of
      // entries is one readdir, then a long synchronous filter loop.
      if (++budget.ops % 500 === 0) {
        await new Promise((resolve) => setImmediate(resolve));
      }
      if (results.length >= limit) break;
      if (entry.startsWith('.') || entry.startsWith('_')) continue;

      // When scanning the root ('' prefix), skip the dedicated prefix dirs —
      // they get their own scan pass (avoids duplicate results).
      if (prefix === '' && depth === 0 && MEDIA_PREFIXES.includes(entry)) continue;

      const entryPath = path.join(dirPath, entry);
      let isDirectory = dirent.isDirectory();
      if (dirent.isSymbolicLink()) {
        try { isDirectory = (await getFileStatsAsync(entryPath)).isDirectory(); } catch { continue; }
      } else if (!isDirectory && !dirent.isFile()) continue;

      // Build localId relative to mediaBasePath
      const relativePath = path.relative(this.mediaBasePath, entryPath);
      const entryLower = entry.toLowerCase();

      // Skip excluded paths (private footage, e.g. video/fitness/**)
      if (this._isSearchExcluded(relativePath, isDirectory, excludePaths)) continue;

      if (isDirectory) {
        // Check if directory name matches
        if (entryLower.includes(searchText)) {
          const item = await this.getItem(relativePath);
          if (item) results.push(item);
        }

        // Recurse into subdirectories (budget shared so the yield cadence
        // holds across the whole walk, not per-directory)
        if (results.length < limit) {
          const subResults = await this._searchDirectory(
            entryPath, searchText, mediaType, limit - results.length, depth + 1, prefix, excludePaths, budget
          );
          results.push(...subResults);
        }
      } else {
        const ext = path.extname(entry).toLowerCase();
        const fileMediaType = this.getMediaType(ext);

        // Skip if mediaType filter doesn't match
        if (mediaType && fileMediaType !== mediaType) continue;

        // Skip non-media files
        if (fileMediaType === 'unknown') continue;

        const baseName = path.basename(entry, ext).toLowerCase();
        if (baseName.includes(searchText) || entryLower.includes(searchText)) {
          const item = await this.getItem(relativePath);
          if (item) results.push(item);
        }
      }
    }

    return results;
  }

  /**
   * Get search capabilities for ContentQueryService
   * @returns {{canonical: string[], specific: string[]}}
   */
  getSearchCapabilities() {
    return {
      canonical: ['text', 'mediaType'],
      specific: []
    };
  }

  // ---------------------------------------------------------------------------
  // Sibling resolution (ISiblingsCapable)
  // ---------------------------------------------------------------------------

  /**
   * Resolve siblings for file-based items using path-based parent resolution.
   * Handles freshvideo (video/news/*) and general directory navigation.
   * Returns null only if path has no parent (root-level item).
   *
   * @param {string} compoundId - e.g., "files:video/news/channel/episode.mp4" or "video/news"
   * @returns {Promise<{parent: Object, items: Array}|null>}
   */
  async resolveSiblings(compoundId) {
    // Strip source prefix if present
    const localId = compoundId.replace(/^(files|media|local|file|fs):/, '');

    if (!localId || !localId.includes('/')) {
      return null; // Root-level item, no parent to resolve
    }

    const parts = localId.split('/');
    const parentPath = parts.slice(0, -1).join('/');
    const parentName = parts[parts.length - 2] || parentPath;

    // Get parent item for richer metadata (title, thumbnail)
    const parentItem = await this.getItem(parentPath);
    const parent = parentItem ? {
      id: parentItem.id || `files:${parentPath}`,
      title: parentItem.title || parentName,
      source: 'files',
      thumbnail: parentItem.thumbnail || null,
      parentId: null,
      libraryId: null
    } : {
      id: `files:${parentPath}`,
      title: parentName,
      source: 'files',
      thumbnail: null,
      parentId: null,
      libraryId: null
    };

    const items = await this.getList(`files:${parentPath}`);
    const listItems = Array.isArray(items) ? items : (items?.children || []);
    listItems.sort((a, b) => (a.title || '').localeCompare(b.title || ''));

    return { parent, items: listItems };
  }
}

export default FileAdapter;
