/**
 * A talk's sound alone (spec 7.6, B6; plan P9): the mp4's first audio track
 * stream-copied (no re-encode) into an .m4a, so its timeline is the mp4's and
 * resume positions, anchors and timings are shared between the two.
 *
 *   source  <mediaBasePath>/video/readalong/talks/<localId>.mp4
 *   cached  <mediaBasePath>/_derived/talk-audio/<localId>.m4a
 *
 * Made once, on the first request, into a temp name beside the final file and
 * renamed into place, so a reader never sees a partial file. Staleness is by
 * mtime: a cached file older than its mp4 is made again.
 *
 * - Requests for one talk that arrive while one is being answered share that
 *   whole answer (the checks and the build), so one talk never runs ffmpeg twice.
 * - At most `maxBuilds` (2) ffmpeg runs at once across talks; the rest wait.
 * - A failed build leaves no file and is remembered for that mp4 (by its mtime)
 *   for `retryAfterMs` (10 min): until the mp4 changes or the time passes, the
 *   talk answers RenditionFailedRecentlyError without running ffmpeg again.
 * - Temp files left by a killed process (older than the ffmpeg timeout) are
 *   removed the next time that talk is built.
 *
 * The copy keeps the mp4's codec, so the audio must be one the mp4 muxer takes
 * (AAC in practice); anything else fails and is remembered as above.
 *
 * The talk id is user input: every segment must be [A-Za-z0-9_-]+ (else
 * InvalidTalkIdError), and both paths are checked to stay inside their folders.
 *
 * Layer: ADAPTER (reads the media tree, runs ffmpeg).
 */
import { execFile } from 'node:child_process';
import path from 'node:path';
import {
  ensureDirAsync, getFileStatsAsync, readDirectoryAsync, renameFileAsync, removeFileAsync,
} from '#system/utils/FileIO.mjs';

const SEGMENT = /^[A-Za-z0-9_-]+$/;
const FFMPEG_TIMEOUT_MS = 120_000;
const RETRY_AFTER_MS = 10 * 60_000;
const MAX_BUILDS = 2;

/** A talk id that is not plain path segments (user input; answered 400). */
export class InvalidTalkIdError extends TypeError {
  constructor(message = 'talk id must be plain path segments') {
    super(message);
    this.name = 'InvalidTalkIdError';
    this.code = 'INVALID_TALK_ID';
  }
}

/**
 * The last build of this talk failed and its mp4 has not changed since (answered 503).
 * `retryAfterMs` is the time left before the failure is forgotten and ffmpeg runs again.
 */
export class RenditionFailedRecentlyError extends Error {
  constructor(id, cause, retryAfterMs) {
    super(`talk audio rendition failed recently: ${id}`);
    this.name = 'RenditionFailedRecentlyError';
    this.code = 'RENDITION_FAILED_RECENTLY';
    this.cause = cause;
    this.retryAfterMs = retryAfterMs;
  }
}

/** Run ffmpeg (from PATH, as FileAudioRendition does) with the given arguments. */
export function defaultRun(args) {
  return new Promise((resolve, reject) => {
    execFile('ffmpeg', args, { timeout: FFMPEG_TIMEOUT_MS, maxBuffer: 1 << 20 }, (error, _stdout, stderr) => {
      if (!error) return resolve();
      const detail = String(stderr || '').trim().split('\n').pop();
      reject(new Error(detail ? `${error.message}: ${detail}` : error.message));
    });
  });
}

/** The ffmpeg arguments that copy the first audio track of `src` into `out` (mp4 container). */
export function renditionArgs(src, out) {
  return [
    '-hide_banner', '-loglevel', 'error', '-nostdin', '-y',
    '-i', src,
    '-map', '0:a:0', '-vn', '-c:a', 'copy',
    '-movflags', '+faststart', '-f', 'mp4',
    out,
  ];
}

function contained(root, relative) {
  const resolvedRoot = path.resolve(root);
  const full = path.resolve(resolvedRoot, relative);
  if (!full.startsWith(resolvedRoot + path.sep)) throw new InvalidTalkIdError('talk id leaves its folder');
  return full;
}

export class TalkAudioRendition {
  #mediaBasePath;
  #run;
  #logger;
  #stat;
  #now;
  #retryAfterMs;
  #staleTmpMs;
  #maxBuilds;
  #running = 0;
  #waiting = [];
  #inFlight = new Map();
  #failed = new Map();

  /**
   * @param {object} deps
   * @param {string} deps.mediaBasePath
   * @param {(args: string[]) => Promise<void>} [deps.run] - runs ffmpeg; the last arg is the output
   * @param {object} [deps.logger]
   * @param {number} [deps.maxBuilds=2] - ffmpeg runs at once across talks
   * @param {number} [deps.retryAfterMs=600000] - how long a failure is remembered for an unchanged mp4
   * @param {number} [deps.staleTmpMs=120000] - a temp file older than this is a leftover
   * @param {() => number} [deps.now]
   * @param {(file: string) => Promise<import('node:fs').Stats>} [deps.stat]
   */
  constructor({
    mediaBasePath, run = defaultRun, logger = {}, maxBuilds = MAX_BUILDS,
    retryAfterMs = RETRY_AFTER_MS, staleTmpMs = FFMPEG_TIMEOUT_MS,
    now = Date.now, stat = getFileStatsAsync,
  } = {}) {
    if (!mediaBasePath) throw new Error('TalkAudioRendition requires mediaBasePath');
    this.#mediaBasePath = mediaBasePath;
    this.#run = run;
    this.#logger = logger || {};
    this.#maxBuilds = Math.max(1, maxBuilds);
    this.#retryAfterMs = retryAfterMs;
    this.#staleTmpMs = staleTmpMs;
    this.#now = now;
    this.#stat = stat;
  }

  /**
   * The cached .m4a for a talk, made first when missing or stale.
   * @param {string} localId - e.g. "ldsgc/ldsgc202510/12"
   * @returns {Promise<string|null>} absolute path, or null when the talk has no mp4
   * @throws {InvalidTalkIdError} for an id that is not plain segments
   * @throws {RenditionFailedRecentlyError} when the last build failed and the mp4 is unchanged
   * @throws {Error} when ffmpeg fails, or a stat other than ENOENT fails
   */
  pathFor(localId) {
    let relative, src, final;
    try {
      const segments = typeof localId === 'string' ? localId.split('/') : [];
      if (!segments.length || !segments.every(s => SEGMENT.test(s))) throw new InvalidTalkIdError();
      relative = segments.join('/');
      src = contained(path.join(this.#mediaBasePath, 'video', 'readalong', 'talks'), `${relative}.mp4`);
      final = contained(path.join(this.#mediaBasePath, '_derived', 'talk-audio'), `${relative}.m4a`);
    } catch (error) {
      return Promise.reject(error);
    }
    // Shared before any await: a request arriving while another for this talk is
    // being answered (checks included) gets the same answer, so no double build.
    let answer = this.#inFlight.get(final);
    if (!answer) {
      answer = this.#answer(relative, src, final).finally(() => this.#inFlight.delete(final));
      this.#inFlight.set(final, answer);
    }
    return answer;
  }

  async #statOrNull(file) {
    try {
      return await this.#stat(file);
    } catch (error) {
      if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return null;
      throw error;
    }
  }

  async #answer(id, src, final) {
    const srcStat = await this.#statOrNull(src);
    if (!srcStat?.isFile()) return null;
    const outStat = await this.#statOrNull(final);
    if (outStat?.isFile() && outStat.mtimeMs >= srcStat.mtimeMs) return final;

    const failed = this.#failed.get(final);
    if (failed) {
      const left = this.#retryAfterMs - (this.#now() - failed.at);
      if (failed.srcMtimeMs === srcStat.mtimeMs && left > 0) {
        throw new RenditionFailedRecentlyError(id, failed.error, left);
      }
      this.#failed.delete(final);
    }

    await this.#acquire();
    try {
      return await this.#build(id, src, final);
    } catch (error) {
      this.#failed.set(final, { srcMtimeMs: srcStat.mtimeMs, at: this.#now(), error });
      throw error;
    } finally {
      this.#release();
    }
  }

  #acquire() {
    if (this.#running < this.#maxBuilds) {
      this.#running += 1;
      return Promise.resolve();
    }
    return new Promise(resolve => this.#waiting.push(resolve));
  }

  #release() {
    const next = this.#waiting.shift();
    if (next) next(); // the slot passes straight to the next waiter
    else this.#running -= 1;
  }

  /** Remove `<final>.*.tmp` leftovers older than the ffmpeg timeout (a killed build). */
  async #sweepLeftovers(final, ownTmp) {
    const dir = path.dirname(final);
    const prefix = `${path.basename(final)}.`;
    let names;
    try { names = await readDirectoryAsync(dir); } catch { return; }
    for (const name of names) {
      if (!name.startsWith(prefix) || !name.endsWith('.tmp')) continue;
      const file = path.join(dir, name);
      if (file === ownTmp) continue;
      try {
        const st = await this.#stat(file);
        if (this.#now() - st.mtimeMs > this.#staleTmpMs) await removeFileAsync(file, { force: true });
      } catch { /* gone already, or unreadable: leave it */ }
    }
  }

  async #build(id, src, final) {
    const started = this.#now();
    const tmp = `${final}.${process.pid}.tmp`;
    try {
      await ensureDirAsync(path.dirname(final));
      await this.#sweepLeftovers(final, tmp);
      await this.#run(renditionArgs(src, tmp));
      await renameFileAsync(tmp, final);
      const { size } = await this.#stat(final);
      this.#logger.info?.('text.rendition.made', { id, ms: this.#now() - started, bytes: size });
      return final;
    } catch (error) {
      await removeFileAsync(tmp, { force: true }).catch(() => {});
      this.#logger.warn?.('text.rendition.failed', { id, ms: this.#now() - started, error: error?.message || String(error) });
      throw error;
    }
  }
}

export default TalkAudioRendition;
