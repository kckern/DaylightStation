/**
 * YtDlpAdapter - yt-dlp implementation for video downloads
 *
 * Implements IVideoSourceGateway for downloading videos from YouTube, Vimeo, etc.
 * Uses yt-dlp CLI tool with retry logic and codec verification.
 *
 * Features:
 * - Downloads single latest video from channels/playlists
 * - HEVC/AVC codec preference with fallback
 * - Timeout handling for long downloads
 * - Codec verification with ffprobe
 *
 * @module adapters/media/YtDlpAdapter
 */

import child_process from 'child_process';
import { execFile } from 'node:child_process';
import { promisify } from 'util';
import path from 'path';
import { deleteFile, ensureDir, fileExists, getFileStats, readDirectory } from '#system/utils/FileIO.mjs';
import { IVideoSourceGateway } from "../application/ports/IVideoSourceGateway.mjs";

const exec = promisify(child_process.exec);
// yt-dlp's exit status when --max-downloads stops it after a successful download.
const YTDLP_MAX_DOWNLOADS_EXIT = 101;
const execFileAsync = promisify(execFile);

/**
 * Pick the best directly-playable format from a yt-dlp -J info object.
 *
 * Preference order:
 *   1. info.url (yt-dlp already merged / single direct URL)
 *   2. best progressive/combined format (vcodec!='none' && acodec!='none'),
 *      preferring higher height
 *   3. last format that has a url
 *
 * @param {Object} info - parsed yt-dlp -J info object
 * @returns {{url: string, protocol?: string}|null}
 */
export function pickPlayableFormat(info) {
  if (!info || typeof info !== 'object') return null;

  if (typeof info.url === 'string' && info.url) {
    return { url: info.url, protocol: info.protocol };
  }

  const formats = Array.isArray(info.formats) ? info.formats : [];

  const combined = formats
    .filter((f) => f && f.url && f.vcodec && f.vcodec !== 'none' && f.acodec && f.acodec !== 'none')
    .sort((a, b) => (b.height || 0) - (a.height || 0));
  if (combined.length) {
    return { url: combined[0].url, protocol: combined[0].protocol || info.protocol };
  }

  for (let i = formats.length - 1; i >= 0; i--) {
    if (formats[i] && formats[i].url) {
      return { url: formats[i].url, protocol: formats[i].protocol || info.protocol };
    }
  }

  return null;
}

/**
 * Build the argv array for a `yt-dlp -J` probe of a single URL.
 *
 * Security: the `url` and every `opts.args` element are returned as discrete
 * argv elements. They are NEVER interpolated into a shell command string, so
 * `$(...)`/backtick/`;` content in the URL can never be shell-evaluated.
 * The URL is always the LAST element so it is passed positionally to yt-dlp.
 *
 * @param {string} url - URL to probe (untrusted external input)
 * @param {Object} [opts] - optional profile-derived options
 * @param {string[]} [opts.args] - extra yt-dlp CLI arg elements to append
 * @returns {string[]} argv array (excluding the `yt-dlp` binary itself)
 */
export function buildProbeArgs(url, opts = {}) {
  const extraArgs = Array.isArray(opts.args) ? opts.args : [];
  return [
    '--js-runtimes', 'node',
    '-J',
    '--no-warnings',
    '--no-playlist',
    ...extraArgs,
    url
  ];
}

/**
 * The argv for a metadata-only run: the JSON of one video, no format selection
 * checked and nothing downloaded, so a live, premiere or age-gated video still
 * describes. `--` ends the options, so the URL (untrusted) is always a
 * positional, and never a flag.
 * @param {string} url
 * @returns {string[]}
 */
export function buildDescribeArgs(url) {
  return [
    '--js-runtimes', 'node',
    '--dump-single-json',
    '--skip-download',
    '--no-check-formats',
    '--no-warnings',
    '--no-playlist',
    '--',
    url,
  ];
}

/**
 * The argv for reading a playlist FLAT: its entries (id, title, length) with no video resolved, the
 * first `limit` only. `--` ends the options, so the URL (untrusted) is always a positional.
 */
export function buildPlaylistArgs(url, limit = 50) {
  const n = Math.max(1, Math.min(200, Math.floor(Number(limit)) || 50));
  return ['--js-runtimes', 'node', '--flat-playlist', '-J', '--no-warnings', '--playlist-end', String(n), '--', url];
}

/**
 * The playlist yt-dlp's flat read (`-J --flat-playlist`) answers, as { title, channel, count, items }.
 * Entries yt-dlp could not name (a private or deleted video shows as `[Private video]`) are dropped;
 * a missing length stays null; `count` is the playlist's real size, which may exceed the entries read.
 */
export function parsePlaylistInfo(info) {
  const entries = Array.isArray(info?.entries) ? info.entries : [];
  const unavailable = (e) => /^\[(?:private|deleted|unavailable)[^\]]*\]$/i.test(String(e?.title ?? '')) || e?.availability === 'private';
  const items = entries
    .filter((e) => e && typeof e.id === 'string' && e.id && !unavailable(e))
    .map((e) => ({ id: e.id, title: e.title ?? null, duration: Number.isFinite(Number(e.duration)) && Number(e.duration) > 0 ? Number(e.duration) : null }));
  return {
    title: info?.title ?? null,
    channel: info?.channel || info?.uploader || null,
    count: Number(info?.playlist_count) || items.length,
    items,
  };
}

/**
 * One line of the progress template `downloadOne` asks yt-dlp for:
 *   `share-progress|<downloaded bytes>|<total bytes>|<estimated total>|<file name>`
 * Fields yt-dlp does not know print as `NA`. null for any other line.
 */
export const SINGLE_PROGRESS_PREFIX = 'share-progress';
/** Longest video a single fetch takes (3 h); longer ones are streamed. */
export const SINGLE_MAX_DURATION_S = 3 * 3600;
/** Largest stream a single fetch takes; larger ones are streamed. */
export const SINGLE_MAX_FILESIZE = '6G';
/** No new bytes (or output) for this long and the single fetch is given up. */
export const SINGLE_STALL_MS = 90_000;
export function parseSingleProgressLine(line) {
  const text = String(line || '').trim();
  if (!text.startsWith(`${SINGLE_PROGRESS_PREFIX}|`)) return null;
  const [, done, total, estimate, ...fileParts] = text.split('|');
  const num = (v) => {
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? n : null;
  };
  return {
    downloadedBytes: num(done) ?? 0,
    totalBytes: num(total) ?? num(estimate),
    file: fileParts.join('|') || null,
  };
}

/**
 * Overall progress of a single-video download that may fetch two streams
 * (video, then audio) and merge them. yt-dlp reports each stream from zero, so
 * the first file maps onto [0, firstShare] and the next onto [firstShare, 1].
 * Never moves backwards; 1 is reported only by the caller once the file is done.
 */
export class SingleDownloadProgress {
  #files = [];
  #best = 0;
  #firstShare;

  constructor({ firstShare = 0.9 } = {}) { this.#firstShare = firstShare; }

  /** @returns {number} fraction 0..0.99 */
  update({ downloadedBytes, totalBytes, file }) {
    if (file && !this.#files.includes(file)) this.#files.push(file);
    const index = file ? this.#files.indexOf(file) : Math.max(0, this.#files.length - 1);
    const within = totalBytes > 0 ? Math.min(1, downloadedBytes / totalBytes) : 0;
    const [lo, hi] = index === 0 ? [0, this.#firstShare] : [this.#firstShare, 1];
    const overall = Math.min(0.99, lo + within * (hi - lo));
    if (overall > this.#best) this.#best = overall;
    return this.#best;
  }

  get fraction() { return this.#best; }
}

/**
 * The argv for `downloadOne` (excluding the binary). The URL is the last,
 * discrete element and never passes through a shell (see buildProbeArgs).
 * Prefers AVC up to `maxHeight` with m4a audio, merged to mp4, so every screen
 * can direct-play the file.
 */
export function buildSingleDownloadArgs(url, { outputPath, maxHeight = 1080 } = {}) {
  if (!outputPath || !/\.mp4$/.test(outputPath)) throw new Error('buildSingleDownloadArgs requires an .mp4 outputPath');
  const h = Number(maxHeight) > 0 ? Math.round(Number(maxHeight)) : 1080;
  return [
    '--js-runtimes', 'node',
    '--no-playlist',
    '--no-warnings',
    '--newline',
    '--progress', // --print implies --quiet; keep the progress lines
    '--no-part',
    '--concurrent-fragments', '4',
    // A video too long or too large to fetch is skipped (exit 0, no file): the
    // share then streams it instead.
    '--match-filter', `duration <= ${SINGLE_MAX_DURATION_S}`,
    '--max-filesize', SINGLE_MAX_FILESIZE,
    '-f', `bv*[vcodec^=avc1][height<=${h}]+ba[ext=m4a]/b[ext=mp4][height<=${h}]/bv*[height<=${h}]+ba/b`,
    '--merge-output-format', 'mp4',
    '--remux-video', 'mp4',
    '--progress-template',
    `download:${SINGLE_PROGRESS_PREFIX}|%(progress.downloaded_bytes)s|%(progress.total_bytes)s|%(progress.total_bytes_estimate)s|%(progress.filename)s`,
    '--print', 'after_move:share-done|%(filepath)s|%(title)s|%(duration)s',
    '--no-simulate',
    // The streams land as <name>.f<id>.<ext> and merge into <name>.mp4.
    '-o', outputPath.replace(/\.mp4$/, '.%(ext)s'),
    url,
  ];
}

/**
 * yt-dlp adapter for video source downloads
 */
export class YtDlpAdapter extends IVideoSourceGateway {
  #logger;
  #downloadRoot;
  #spawn;

  /**
   * @param {Object} [deps] - Dependencies
   * @param {Object} [deps.logger] - Logger instance
   */
  constructor(deps = {}) {
    super();
    this.#logger = deps.logger || console;
    this.#spawn = deps.spawn || child_process.spawn;
    this.#downloadRoot = deps.downloadRoot ? path.resolve(deps.downloadRoot) : null;
  }

  #providerDirectory(provider) {
    if (!this.#downloadRoot) throw new Error('YtDlpAdapter downloadRoot is not configured');
    if (!/^[a-z0-9_-]+$/i.test(provider || '')) throw new Error('Invalid video provider id');
    return path.join(this.#downloadRoot, provider);
  }

  /**
   * Build URL from source configuration
   * @param {Object} source - Video source
   * @param {string} source.src - Platform (youtube, vimeo)
   * @param {string} source.type - Source type (channel, playlist)
   * @param {string} source.id - Platform-specific identifier
   * @returns {string} Full URL
   */
  #buildUrl(source) {
    const { platform: src, collectionType: type, locator: id } = source.sourceRef || source;

    if (src === 'youtube') {
      if (type === 'channel') {
        return `https://www.youtube.com/channel/${id}`;
      }
      if (type === 'playlist') {
        return `https://www.youtube.com/playlist?list=${id}`;
      }
      // A single video — what a curated page source resolves to.
      if (type === 'video') {
        return `https://www.youtube.com/watch?v=${id}`;
      }
    }

    if (src === 'vimeo') {
      return `https://vimeo.com/${id}`;
    }

    // Fallback: treat id as a direct URL
    return id;
  }

  /**
   * Build extractor arguments for language preference
   * @param {Object} source - Video source
   * @param {string} lang - Preferred language code
   * @returns {string} Extractor args string
   */
  #buildExtractorArgs(source, lang) {
    const platform = source.sourceRef?.platform || source.src;
    if (platform === 'youtube') {
      return `--extractor-args "youtube:lang=${lang}"`;
    }
    return '';
  }

  /**
   * Build format selection arguments
   * @param {number} maxHeight - Maximum video height
   * @param {'hevc'|'avc'|'any'} codec - Preferred codec
   * @returns {string} Format args string
   */
  #buildFormatArgs(maxHeight, codec) {
    if (codec === 'hevc') {
      return `-f 'bestvideo[vcodec^=hevc][height<=${maxHeight}]+bestaudio[ext=m4a]/bestvideo[vcodec^=avc][height<=${maxHeight}]+bestaudio[ext=m4a]/best[height<=${maxHeight}]'`;
    }
    if (codec === 'avc') {
      return `-f 'bestvideo[vcodec^=avc][height<=${maxHeight}]+bestaudio[ext=m4a]/best[height<=${maxHeight}]'`;
    }
    // 'any' - just best available
    return `-f 'best[height<=${maxHeight * 1.5}]'`;
  }

  /**
   * Execute yt-dlp command with timeout
   * @param {string} cmd - Command to execute
   * @param {number} timeoutMs - Timeout in milliseconds
   * @returns {Promise<{stdout: string, stderr: string}>}
   */
  #execWithTimeout(cmd, timeoutMs) {
    return new Promise((resolve, reject) => {
      const child = child_process.exec(`exec ${cmd}`, (error, stdout, stderr) => {
        if (error) return reject(error);
        return resolve({ stdout, stderr });
      });

      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        reject(new Error(`Process timeout after ${timeoutMs}ms`));
      }, timeoutMs);

      child.on('exit', () => clearTimeout(timer));
    });
  }

  /**
   * Find most recently downloaded .mp4 file in directory
   * @param {string} dir - Directory to search
   * @returns {string|null} File path or null if not found
   */
  #findDownloadedFile(dir) {
    if (!fileExists(dir)) return null;

    const files = readDirectory(dir)
      .filter(f => f.endsWith('.mp4'))
      .map(f => ({
        name: f,
        path: path.join(dir, f),
        mtime: getFileStats(path.join(dir, f)).mtimeMs
      }))
      .sort((a, b) => b.mtime - a.mtime);

    return files.length > 0 ? files[0].path : null;
  }

  /**
   * Verify video has valid codec using ffprobe
   * @param {string} filePath - Path to video file
   * @returns {Promise<boolean>}
   */
  async #verifyCodec(filePath) {
    try {
      const { stdout } = await exec(
        `ffprobe -v quiet -select_streams v:0 -show_entries stream=codec_name -of csv=p=0 "${filePath}"`
      );
      return stdout.trim().length > 0;
    } catch (e) {
      this.#logger.warn?.('ytdlp.ffprobeError', { path: filePath, error: e.message });
      return false;
    }
  }

  /**
   * Extract upload date from filename (YYYYMMDD.mp4)
   * @param {string} filePath - Path to video file
   * @returns {string|null} Upload date or null
   */
  #extractUploadDate(filePath) {
    const filename = path.basename(filePath);
    const match = filename.match(/^(\d{8})\.mp4$/);
    return match ? match[1] : null;
  }

  /**
   * Clean up invalid/partial files from directory
   * @param {string} dirPath - Directory to clean
   */
  #cleanupInvalidFiles(dirPath) {
    const validPattern = /^\d{8}\.mp4$/;

    if (!fileExists(dirPath)) return;

    for (const file of readDirectory(dirPath)) {
      const filePath = path.join(dirPath, file);
      try {
        if (getFileStats(filePath).isFile() && !validPattern.test(file)) {
          deleteFile(filePath);
          this.#logger.debug?.('ytdlp.removedInvalid', { path: filePath });
        }
      } catch (_) {}
    }
  }

  /**
   * Extract channel avatar URL from YouTube channel page HTML
   * @param {string} channelUrl - YouTube channel URL
   * @returns {Promise<string|null>} Avatar URL or null
   */
  async #fetchChannelAvatar(channelUrl) {
    if (!channelUrl) return null;

    try {
      // Use grep to extract just the avatar URL, avoiding huge buffer
      const cmd = `curl -sL "${channelUrl}" | grep -o '"avatar":{"thumbnails":\\[{"url":"[^"]*"' | head -1 | sed 's/.*"url":"\\([^"]*\\)".*/\\1/'`;
      const { stdout } = await this.#execWithTimeout(cmd, 30000);

      const avatarUrl = stdout.trim();
      if (avatarUrl && avatarUrl.startsWith('http')) {
        return avatarUrl;
      }
    } catch (e) {
      this.#logger.debug?.('ytdlp.avatarFetchError', { channelUrl, error: e.message });
    }

    return null;
  }

  /**
   * Fetch channel/playlist metadata (title, description, thumbnail)
   * @param {Object} source - Source configuration
   * @returns {Promise<{title?: string, description?: string, thumbnailUrl?: string, uploader?: string} | null>}
   */
  async fetchChannelMetadata(source) {
    const url = this.#buildUrl(source);

    // Use yt-dlp to get first video metadata (which contains playlist/channel info)
    // Note: Don't use --flat-playlist as it omits channel_url/uploader_url needed for avatar
    const cmd = [
      'yt-dlp',
      '--js-runtimes node',
      '--dump-json',
      '--playlist-items 1',  // Get just the first item to extract playlist metadata
      `"${url}"`
    ].join(' ');

    try {
      const { stdout } = await this.#execWithTimeout(cmd, 60000);
      // Parse just the first line (first video contains playlist metadata)
      const firstLine = stdout.trim().split('\n')[0];
      const data = JSON.parse(firstLine);

      // Extract playlist/channel metadata from video entry
      const title = data.playlist_title || data.channel || data.uploader || data.title || source.provider;

      // Try to get the actual channel avatar (not video thumbnail)
      // Prefer uploader_url (@handle format) as it's more reliable for avatar extraction
      let thumbnailUrl = null;
      const channelUrl = data.uploader_url || data.channel_url;
      if (channelUrl) {
        this.#logger.debug?.('ytdlp.fetchingAvatar', { provider: source.provider, channelUrl });
        thumbnailUrl = await this.#fetchChannelAvatar(channelUrl);
      }

      // Fallback to video thumbnail if channel avatar not found
      if (!thumbnailUrl && data.thumbnails?.length) {
        const sortedThumbs = [...data.thumbnails].sort((a, b) => (b.height || 0) - (a.height || 0));
        thumbnailUrl = sortedThumbs[0]?.url;
        this.#logger.debug?.('ytdlp.usingVideoThumbnail', { provider: source.provider });
      }

      return {
        title,
        description: data.description || null,
        thumbnailUrl,
        uploader: data.uploader || data.channel || data.playlist_uploader || null
      };
    } catch (e) {
      this.#logger.warn?.('ytdlp.metadataError', {
        provider: source.provider,
        error: e.message
      });
      return null;
    }
  }

  /**
   * Probe a URL with `yt-dlp -J` (JSON dump, NO download) and return the best
   * directly-playable format. Used by the stream content source for vendor-blind
   * resolution.
   *
   * Security: the URL is UNTRUSTED external input (the `stream:<url>` feature),
   * so this invokes yt-dlp via execFile with an argv array — NO shell. The URL
   * and every `opts.args` element are discrete argv elements (see
   * buildProbeArgs), so they can never be shell-parsed/expanded.
   *
   * @param {string} url - URL to probe (untrusted external input)
   * @param {Object} [opts] - optional profile-derived options
   * @param {string[]} [opts.args] - extra yt-dlp CLI arg elements to append
   * @param {number} [opts.timeoutMs=60000] - probe timeout
   * @returns {Promise<{title: string|null, duration: number|null, thumbnail: string|null, url: string, protocol: string|null}>}
   * @throws if yt-dlp fails, output is unparseable, or no playable format is found
   */
  async probe(url, opts = {}) {
    const { timeoutMs = 60000 } = opts;
    const argv = buildProbeArgs(url, opts);

    const { stdout } = await execFileAsync('yt-dlp', argv, {
      timeout: timeoutMs,
      maxBuffer: 1024 * 1024 * 32
    });
    const info = JSON.parse(stdout.trim());
    const chosen = pickPlayableFormat(info);
    if (!chosen) {
      throw new Error('yt-dlp probe found no playable format');
    }

    return {
      title: info.title ?? null,
      duration: info.duration ?? null,
      thumbnail: info.thumbnail ?? null,
      url: chosen.url,
      protocol: chosen.protocol || info.protocol || null
    };
  }

  /**
   * A playlist, flat: { title, channel, count, items: [{ id, title, duration }] }. No video is resolved
   * or downloaded; killed at the budget or by the signal.
   */
  async describePlaylist(url, { limit = 50, timeoutMs = 8000, signal } = {}) {
    const { stdout } = await execFileAsync('yt-dlp', buildPlaylistArgs(url, limit), {
      timeout: timeoutMs, maxBuffer: 1024 * 1024 * 16, killSignal: 'SIGKILL', ...(signal ? { signal } : {}),
    });
    return parsePlaylistInfo(JSON.parse(stdout.trim()));
  }

  /**
   * What a video is (title, channel, thumbnail, length), without needing a
   * playable format and without downloading. Argv array, no shell.
   * @param {string} url - untrusted
   * @param {{ timeoutMs?: number, signal?: AbortSignal }} [opts] - the child is killed at either
   * @returns {Promise<{title: string|null, channel: string|null, thumbnail: string|null, duration: number|null}>}
   */
  async describe(url, { timeoutMs = 10000, signal } = {}) {
    const { stdout } = await execFileAsync('yt-dlp', buildDescribeArgs(url), {
      timeout: timeoutMs,
      maxBuffer: 1024 * 1024 * 32,
      // SIGKILL, not the default SIGTERM: yt-dlp may be waiting on its node runtime, and a
      // TERM it handles would leave that child running past the budget.
      killSignal: 'SIGKILL',
      ...(signal ? { signal } : {}),
    });
    const info = JSON.parse(stdout.trim());
    return {
      title: info.title ?? null,
      channel: info.channel || info.uploader || null,
      thumbnail: info.thumbnail ?? null,
      duration: info.duration ?? null,
    };
  }

  /**
   * Download a thumbnail image
   * @param {string} url - Thumbnail URL
   * @param {string} provider - Semantic provider identifier
   * @returns {Promise<boolean>} Success status
   */
  async downloadThumbnail(url, provider) {
    if (!url) return false;
    const outputPath = path.join(this.#providerDirectory(provider), 'show.jpg');
    ensureDir(path.dirname(outputPath));

    try {
      // Use curl or wget to download the image
      const cmd = `curl -sL -o "${outputPath}" "${url}"`;
      await this.#execWithTimeout(cmd, 30000);

      // Verify file was created
      return fileExists(outputPath);
    } catch (e) {
      this.#logger.warn?.('ytdlp.thumbnailError', {
        url,
        outputPath,
        error: e.message
      });
      return false;
    }
  }

  /**
   * Download the latest video from a source
   * @param {Object} source - Source configuration
   * @param {string} source.provider - Content provider identifier
   * @param {string} source.src - Platform (youtube, vimeo)
   * @param {string} source.type - Source type (channel, playlist)
   * @param {string} source.id - Platform-specific identifier
   * @param {Object} options - Download options
   * @param {number} [options.maxHeight=720] - Maximum video height
   * @param {string} [options.preferredLang='en'] - Preferred audio language
   * @param {number} [options.timeoutMs=300000] - Download timeout
   * @param {string} [options.fileDate] - YYYYMMDD to name the file by instead of
   *   the video's upload date (curated page sources date by the page)
   * @returns {Promise<{kind: 'downloaded'|'failed', assetId?: string, uploadDate?: string, error?: string}>}
   */
  async downloadLatest(source, options) {
    const {
      maxHeight = 720,
      preferredLang = 'en',
      timeoutMs = 300000,
      fileDate = null
    } = options;

    const outputDir = this.#providerDirectory(source.provider);
    const url = this.#buildUrl(source);
    const extractorArgs = this.#buildExtractorArgs(source, preferredLang);
    const outputTemplate = /^\d{8}$/.test(fileDate || '')
      ? `${outputDir}/${fileDate}.%(ext)s`
      : `${outputDir}/%(upload_date)s.%(ext)s`;
    // A single video needs no playlist limits; with them yt-dlp exits 101
    // ("max downloads reached") after a successful download.
    const isSingleVideo = (source.sourceRef || source).collectionType === 'video';

    // Ensure output directory exists
    ensureDir(outputDir);

    // Codec preference order: HEVC -> AVC -> any
    let lastFailure = null;
    const codecAttempts = ['hevc', 'avc', 'any'];

    for (const codec of codecAttempts) {
      const formatArgs = this.#buildFormatArgs(maxHeight, codec);

      // Build yt-dlp command
      // Critical: --js-runtimes node enables JS-based extraction (fixes 403s)
      const cmd = [
        'yt-dlp',
        '--js-runtimes node',
        extractorArgs,
        formatArgs,
        '--remux-video mp4',
        isSingleVideo ? null : '--max-downloads 1',
        isSingleVideo ? null : '--playlist-end 1',
        `-o "${outputTemplate}"`,
        `"${url}"`
      ].filter(Boolean).join(' ');

      this.#logger.info?.('ytdlp.downloadAttempt', {
        provider: source.provider,
        codec,
        url
      });

      try {
        await this.#execWithTimeout(cmd, timeoutMs).catch((error) => {
          // Exit 101 = "--max-downloads reached": the one download asked for
          // succeeded. Treating it as a failure retried every codec and logged
          // downloadFailed for every source while the file had landed.
          if (error?.code === YTDLP_MAX_DOWNLOADS_EXIT) return;
          throw error;
        });

        // Small delay for filesystem sync
        await new Promise(r => setTimeout(r, 1000));

        // Find downloaded file
        const filePath = this.#findDownloadedFile(outputDir);
        if (!filePath) {
          lastFailure = 'no file found';
          this.#logger.warn?.('ytdlp.noFileFound', { provider: source.provider, codec });
          continue;
        }

        // Verify codec
        const validCodec = await this.#verifyCodec(filePath);
        if (!validCodec) {
          lastFailure = 'invalid codec';
          this.#logger.warn?.('ytdlp.invalidCodec', { provider: source.provider, filePath });
          deleteFile(filePath);
          continue;
        }

        const uploadDate = this.#extractUploadDate(filePath);

        this.#logger.info?.('ytdlp.downloadSuccess', {
          provider: source.provider,
          filePath,
          uploadDate
        });

        return {
          kind: 'downloaded',
          assetId: `${source.provider}:${uploadDate || 'latest'}`,
          uploadDate
        };

      } catch (e) {
        lastFailure = e.message;
        this.#logger.warn?.('ytdlp.downloadError', {
          provider: source.provider,
          codec,
          error: e.message
        });

        // Clean up partial files before retry
        this.#cleanupInvalidFiles(outputDir);
      }
    }

    // All attempts failed
    this.#cleanupInvalidFiles(outputDir);

    this.#logger.error?.('ytdlp.downloadFailed', {
      provider: source.provider,
      url,
      attempts: codecAttempts.length,
      // What the last attempt died of; the per-attempt warnings carry the rest.
      reason: lastFailure ?? 'unknown',
    });

    return {
      kind: 'failed',
      error: `Failed to download after ${codecAttempts.length} attempts`
    };
  }
  /**
   * Download ONE video to an exact path, reporting real progress. For the
   * share router: a link shared from the phone, played once and swept later.
   *
   * @param {string} url - A canonical watch URL built from a validated id (never shared text)
   * @param {Object} options
   * @param {string} options.outputPath - Where the mp4 goes (`%(ext)s` is not used)
   * @param {number} [options.maxHeight=1080]
   * @param {(fraction: number) => void} [options.onProgress] - 0..0.99 as bytes arrive
   * @param {number} [options.timeoutMs=900000]
   * @param {AbortSignal} [options.signal]
   * @returns {Promise<{kind: 'downloaded', filePath: string, title: string|null, duration: number|null}|{kind: 'failed', error: string}>}
   */
  downloadOne(url, options = {}) {
    const { outputPath, maxHeight = 1080, onProgress = null, timeoutMs = 900000, stallMs = SINGLE_STALL_MS, signal = null } = options;
    const argv = buildSingleDownloadArgs(url, { outputPath, maxHeight });
    ensureDir(path.dirname(outputPath));
    const progress = new SingleDownloadProgress();
    const startedAt = Date.now();
    this.#logger.info?.('ytdlp.single.start', { outputPath: path.basename(outputPath), maxHeight });
    return new Promise((resolve) => {
      let settled = false;
      let done = null;
      let stderrTail = '';
      const finish = (result) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        clearInterval(stall);
        signal?.removeEventListener?.('abort', onAbort);
        if (result.kind === 'failed') {
          for (const p of [outputPath, `${outputPath}.part`]) { try { if (fileExists(p)) deleteFile(p); } catch { /* swept later */ } }
          this.#logger.warn?.('ytdlp.single.failed', { error: result.error, ms: Date.now() - startedAt });
        } else {
          this.#logger.info?.('ytdlp.single.done', { ms: Date.now() - startedAt, duration: result.duration });
        }
        resolve(result);
      };
      const child = this.#spawn('yt-dlp', argv, { stdio: ['ignore', 'pipe', 'pipe'] });
      const timer = setTimeout(() => { child.kill('SIGKILL'); finish({ kind: 'failed', error: `timeout after ${timeoutMs}ms` }); }, timeoutMs);
      const onAbort = () => { child.kill('SIGKILL'); finish({ kind: 'failed', error: 'cancelled', reason: 'cancelled' }); };
      let lastMove = Date.now();
      const stall = setInterval(() => {
        if (Date.now() - lastMove < stallMs) return;
        child.kill('SIGKILL');
        finish({ kind: 'failed', error: `no progress for ${Math.round(stallMs / 1000)}s`, reason: 'stalled' });
      }, Math.min(5000, stallMs));
      signal?.addEventListener?.('abort', onAbort, { once: true });
      let buffer = '';
      child.stdout.on('data', (chunk) => {
        buffer += chunk.toString();
        let nl;
        while ((nl = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, nl);
          buffer = buffer.slice(nl + 1);
          lastMove = Date.now();
          const tick = parseSingleProgressLine(line);
          if (tick) { onProgress?.(progress.update(tick)); continue; }
          if (line.startsWith('share-done|')) {
            const [, filePath, title, duration] = line.trim().split('|');
            const d = Number(duration);
            done = { filePath: filePath || outputPath, title: title && title !== 'NA' ? title : null, duration: Number.isFinite(d) ? d : null };
          }
        }
      });
      child.stderr.on('data', (chunk) => { lastMove = Date.now(); stderrTail = (stderrTail + chunk.toString()).slice(-600); });
      child.on('error', (error) => finish({ kind: 'failed', error: error.message }));
      child.on('close', (code) => {
        if (code === 0 && fileExists(outputPath)) {
          finish({ kind: 'downloaded', filePath: outputPath, title: done?.title ?? null, duration: done?.duration ?? null });
          return;
        }
        // Exit 0 with no file: the length or size filter skipped it.
        if (code === 0) {
          finish({ kind: 'failed', error: 'too large or too long to fetch', reason: 'too_large' });
          return;
        }
        const reason = (stderrTail.match(/ERROR:[^\n]*/) || [])[0] || `yt-dlp exited ${code}`;
        finish({ kind: 'failed', error: reason.slice(0, 300), reason: /unavailable|private video|removed|members-only|sign in/i.test(reason) ? 'unavailable' : 'error' });
      });
    });
  }
}
