/**
 * The loop-library manifest source over one MIDI library directory: the brick
 * folders (`chords/`, `basslines/`, ...) and the conversion ledger at
 * `_workspace/_ledger.jsonl`. The studio datastore serves `<media>/midi` through
 * it; the producer catalog and prefab CLIs point it at a library they are given.
 */
import path from 'path';
import { listFiles, readFile, getStats } from "#system/utils/FileIO.mjs";
import { ILoopManifestSource } from '../application/ports/ILoopManifestSource.mjs';

export class DirectoryLoopManifestSource extends ILoopManifestSource {
  #midiDir;

  /** @param {string} midiDir - the library root holding the brick folders */
  constructor(midiDir) {
    super();
    if (!midiDir) throw new Error('DirectoryLoopManifestSource: midiDir required');
    this.#midiDir = midiDir;
  }

  readLedger() {
    return readFile(path.join(this.#midiDir, '_workspace', '_ledger.jsonl'));
  }

  listBrickDocuments(types) {
    return types.flatMap((type) => {
      const directory = path.join(this.#midiDir, type);
      return listFiles(directory)
        .filter((file) => file.endsWith('.musicxml'))
        .map((file) => ({ type, relativePath: `${type}/${file}`, xml: readFile(path.join(directory, file)) }))
        .filter((entry) => entry.xml != null);
    });
  }

  signature(types) {
    return types.map((type) => {
      const stats = getStats(path.join(this.#midiDir, type));
      return `${type}:${stats ? stats.mtimeMs : 0}`;
    }).join('|');
  }
}

export default DirectoryLoopManifestSource;
