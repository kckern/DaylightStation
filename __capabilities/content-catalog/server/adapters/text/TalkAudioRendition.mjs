/**
 * A talk's sound alone (spec 7.6, B6; plan P9): the mp4's first audio track
 * stream-copied (no re-encode) into an .m4a, so its timeline is the mp4's and
 * resume positions, anchors and timings are shared between the two.
 *
 *   source  <mediaBasePath>/video/readalong/talks/<localId>.mp4
 *   cached  <mediaBasePath>/_derived/talk-audio/<localId>.m4a
 *
 * Made once, on the first request, into a temp name beside the final file and
 * renamed into place, so a reader never sees a partial file. Concurrent first
 * requests for one talk share one build. A cached file older than its mp4 is
 * made again. A failed build leaves no file behind and is retried by the next
 * request.
 *
 * The talk id is user input: every segment must be [A-Za-z0-9_-]+, and both
 * paths are checked to stay inside their folders.
 *
 * Layer: ADAPTER (reads the media tree, runs ffmpeg).
 */
import { execFile } from 'node:child_process';
import path from 'node:path';
import {
  ensureDirAsync, getFileStatsAsync, renameFileAsync, removeFileAsync,
} from '#system/utils/FileIO.mjs';

const SEGMENT = /^[A-Za-z0-9_-]+$/;
const FFMPEG_TIMEOUT_MS = 120_000;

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
  if (!full.startsWith(resolvedRoot + path.sep)) throw new TypeError('talk id leaves its folder');
  return full;
}

async function statOrNull(file) {
  try {
    return await getFileStatsAsync(file);
  } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return null;
    throw error;
  }
}

export class TalkAudioRendition {
  #mediaBasePath;
  #run;
  #logger;
  #inFlight = new Map();

  constructor({ mediaBasePath, run = defaultRun, logger = {} } = {}) {
    if (!mediaBasePath) throw new Error('TalkAudioRendition requires mediaBasePath');
    this.#mediaBasePath = mediaBasePath;
    this.#run = run;
    this.#logger = logger || {};
  }

  /**
   * The cached .m4a for a talk, made first when missing or stale.
   * @param {string} localId - e.g. "ldsgc/ldsgc202510/12"
   * @returns {Promise<string|null>} absolute path, or null when the talk has no mp4
   * @throws {TypeError} for an id that is not plain segments; Error when ffmpeg fails
   */
  async pathFor(localId) {
    const segments = typeof localId === 'string' ? localId.split('/') : [];
    if (!segments.length || !segments.every(s => SEGMENT.test(s))) {
      throw new TypeError('talk id must be plain path segments');
    }
    const relative = segments.join('/');
    const src = contained(path.join(this.#mediaBasePath, 'video', 'readalong', 'talks'), `${relative}.mp4`);
    const final = contained(path.join(this.#mediaBasePath, '_derived', 'talk-audio'), `${relative}.m4a`);

    const srcStat = await statOrNull(src);
    if (!srcStat?.isFile()) return null;
    const outStat = await statOrNull(final);
    if (outStat?.isFile() && outStat.mtimeMs >= srcStat.mtimeMs) return final;

    let build = this.#inFlight.get(final);
    if (!build) {
      build = this.#build(relative, src, final).finally(() => this.#inFlight.delete(final));
      this.#inFlight.set(final, build);
    }
    return build;
  }

  async #build(id, src, final) {
    const started = Date.now();
    const tmp = `${final}.${process.pid}.tmp`;
    try {
      await ensureDirAsync(path.dirname(final));
      await this.#run(renditionArgs(src, tmp));
      await renameFileAsync(tmp, final);
      const { size } = await getFileStatsAsync(final);
      this.#logger.info?.('text.rendition.made', { id, ms: Date.now() - started, bytes: size });
      return final;
    } catch (error) {
      await removeFileAsync(tmp, { force: true }).catch(() => {});
      this.#logger.warn?.('text.rendition.failed', { id, ms: Date.now() - started, error: error?.message || String(error) });
      throw error;
    }
  }
}

export default TalkAudioRendition;
