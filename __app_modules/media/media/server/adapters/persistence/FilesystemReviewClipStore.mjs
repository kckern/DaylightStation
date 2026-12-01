import path from 'path';
import {
  createWriteStream, fileExists, readDirectoryAsync, getFileStatsAsync, ensureDirAsync,
  readBytesPrefixAsync, renameFileAsync, writeTextFileStrictAsync, removeFileAsync, setFileTimes,
} from '#system/utils/FileIO.mjs';
import { pipeline } from 'stream/promises';
import { Transform } from 'stream';
import { parseClipFileName } from '../../domain/content-filter/reviewClips.mjs';
import { peaksFileName } from '../../domain/content-filter/clipPeaks.mjs';
import { IReviewClipStore } from '../../application/content-filter/ports/IReviewClipStore.mjs';

/**
 * Review clips on the media volume: `<mediaDir>/content-filter/clips/<ratingKey>/<name>.mp4`.
 * Written through a partial file and renamed, so a reader never sees half a clip.
 */
export class FilesystemReviewClipStore extends IReviewClipStore {
  #root;

  constructor({ mediaDir }) {
    super();
    if (!mediaDir) throw new Error('FilesystemReviewClipStore requires mediaDir');
    this.#root = path.join(mediaDir, 'content-filter', 'clips');
  }

  #dir(rk) {
    const key = String(rk ?? '');
    if (!/^\d+$/.test(key)) throw new Error(`bad rating key: ${rk}`);
    return path.join(this.#root, key);
  }

  #file(rk, name) {
    if (!parseClipFileName(name)) throw new Error(`bad clip name: ${name}`);
    return path.join(this.#dir(rk), name);
  }

  #peaksFile(rk, name) {
    this.#file(rk, name); // validates the name
    return path.join(this.#dir(rk), peaksFileName(name));
  }

  async list(rk) {
    const dir = this.#dir(rk);
    let names;
    try { names = await readDirectoryAsync(dir); } catch { return []; }
    const out = [];
    const have = new Set(names);
    for (const name of names) {
      if (!parseClipFileName(name)) continue;
      try { const st = await getFileStatsAsync(path.join(dir, name)); out.push({ name, bytes: st.size, at: st.mtimeMs, peaks: have.has(peaksFileName(name)) }); } catch { /* removed meanwhile */ }
    }
    return out;
  }

  async all() {
    let keys;
    try { keys = await readDirectoryAsync(this.#root); } catch { return []; }
    const out = [];
    for (const rk of keys.filter((k) => /^\d+$/.test(k))) for (const c of await this.list(rk)) out.push({ ratingKey: rk, ...c });
    return out;
  }

  async write(rk, name, stream, { maxBytes = Infinity } = {}) {
    const file = this.#file(rk, name);
    await ensureDirAsync(path.dirname(file));
    const partial = `${file}.${process.pid}.${Date.now()}.partial`;
    let bytes = 0;
    const count = new Transform({
      transform(chunk, _enc, cb) {
        bytes += chunk.length;
        if (bytes > maxBytes) cb(Object.assign(new Error('clip too large'), { status: 413 }));
        else cb(null, chunk);
      },
    });
    try {
      await pipeline(stream, count, createWriteStream(partial));
      // An MP4 starts with a box whose type is `ftyp`.
      const head = await readBytesPrefixAsync(partial, 8);
      if (head.toString('latin1', 4, 8) !== 'ftyp') throw Object.assign(new Error('not an MP4'), { status: 400 });
      await renameFileAsync(partial, file);
      return { bytes };
    } catch (e) {
      await removeFileAsync(partial, { force: true });
      throw e;
    }
  }

  pathOf(rk, name) {
    const file = this.#file(rk, name);
    return fileExists(file) ? file : null;
  }

  async writePeaks(rk, name, text) {
    const file = this.#peaksFile(rk, name);
    await ensureDirAsync(path.dirname(file));
    const partial = `${file}.${process.pid}.${Date.now()}.partial`;
    try {
      await writeTextFileStrictAsync(partial, text);
      await renameFileAsync(partial, file);
    } catch (e) {
      await removeFileAsync(partial, { force: true });
      throw e;
    }
  }

  peaksPathOf(rk, name) {
    const file = this.#peaksFile(rk, name);
    return fileExists(file) ? file : null;
  }

  async remove(rk, name) {
    const file = this.#file(rk, name);
    await removeFileAsync(file, { force: true });
    await removeFileAsync(this.#peaksFile(rk, name), { force: true });
  }

  async touch(rk, name) {
    const t = new Date();
    try { setFileTimes(this.#file(rk, name), t, t); } catch { /* gone: fine */ }
  }
}
