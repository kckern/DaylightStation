/**
 * Text anchors in the household tree, one YAML per item and recording (plan P6):
 * `history/text-anchors/<source>/<local path>/<recording>.yml` holding
 * `{ anchors: [{block, positionMs, rev}], updatedAt }`.
 *
 * Every path segment is checked (`[A-Za-z0-9_.-]`, never `.` or `..`) so an id can
 * never address a file outside the folder. "No file yet" reads as []; anything else
 * that goes wrong on read (damaged YAML, a cloud placeholder, EACCES) THROWS, so the
 * caller can log it. Writes are atomic (staged file, then rename).
 *
 * Layer: ADAPTER (content-catalog adapters/persistence).
 */
import { readYamlFromPath, saveYamlToPathAtomic } from '#system/utils/FileIO.mjs';
import { ITextAnchorStore } from '../../application/ports/ITextAnchorStore.mjs';

const SAFE_SEGMENT = /^[A-Za-z0-9_.-]{1,80}$/;

function safeSegments(value, what) {
  const parts = String(value ?? '').split('/');
  for (const p of parts) {
    if (!SAFE_SEGMENT.test(p) || p === '.' || p === '..') throw new TypeError(`${what} is not a safe path`);
  }
  return parts;
}

function cleanAnchor(a) {
  if (!a || typeof a !== 'object') return null;
  if (!Number.isInteger(a.block) || a.block < 0) return null;
  if (!Number.isFinite(a.positionMs) || a.positionMs < 0) return null;
  if (typeof a.rev !== 'string' || !a.rev) return null;
  return { block: a.block, positionMs: a.positionMs, rev: a.rev };
}

export class YamlTextAnchorStore extends ITextAnchorStore {
  #resolve;

  /**
   * @param {{resolvePath:(relativePath:string)=>string}} deps the household path resolver
   *   (DataService.household.resolvePath, which adds `.yml`)
   */
  constructor({ resolvePath } = {}) {
    super();
    if (typeof resolvePath !== 'function') throw new TypeError('YamlTextAnchorStore requires resolvePath');
    this.#resolve = resolvePath;
  }

  #file(textId, recording) {
    const s = String(textId ?? '');
    const colon = s.indexOf(':');
    if (colon <= 0) throw new TypeError('text id has no source');
    const source = safeSegments(s.slice(0, colon), 'text source');
    if (source.length !== 1) throw new TypeError('text source is not a single segment');
    const local = safeSegments(s.slice(colon + 1), 'text id');
    const rec = safeSegments(recording, 'recording');
    if (rec.length !== 1) throw new TypeError('recording is not a single segment');
    return this.#resolve(['history', 'text-anchors', ...source, ...local, ...rec].join('/'));
  }

  load(textId, recording) {
    const file = this.#file(textId, recording);
    let data;
    try {
      data = readYamlFromPath(file);
    } catch (err) {
      if (err?.code === 'ENOENT') return [];
      throw err;
    }
    if (data === null || data === undefined || typeof data !== 'object' || Array.isArray(data)) {
      const err = new Error('anchor file is empty or not a mapping');
      err.damaged = true;
      throw err;
    }
    return (Array.isArray(data.anchors) ? data.anchors : []).map(cleanAnchor).filter(Boolean);
  }

  save(textId, recording, anchors) {
    const file = this.#file(textId, recording);
    const clean = (Array.isArray(anchors) ? anchors : []).map(cleanAnchor).filter(Boolean);
    saveYamlToPathAtomic(file, { anchors: clean, updatedAt: new Date().toISOString() }, { quotingType: '"' });
  }
}

export default YamlTextAnchorStore;
