/**
 * The Admin's one open settings draft, as a YAML file
 * (`<market baseDir>/state/settings-draft.yml`). Synchronous on purpose:
 * EconomySettingsService reads the draft back right after writing it, and
 * the market store's state writes go through its async lock.
 */
import path from 'node:path';
import { loadYaml, saveYamlToPathAtomic, fileExists, ensureDir } from '#system/utils/FileIO.mjs';

export class YamlSettingsDraftStore {
  #file;

  constructor({ baseDir }) {
    if (!baseDir) throw new Error('YamlSettingsDraftStore needs baseDir');
    this.#file = path.join(baseDir, 'state', 'settings-draft.yml');
  }

  read() {
    if (!fileExists(this.#file)) return null;
    let v;
    try { v = loadYaml(this.#file); } catch { return null; } // an unreadable draft is no draft
    return v && typeof v === 'object' && v.draft ? v.draft : null;
  }

  write(draft) {
    ensureDir(path.dirname(this.#file));
    saveYamlToPathAtomic(this.#file, { draft }, { noRefs: true, lineWidth: 160 });
  }

  clear() {
    if (fileExists(this.#file)) saveYamlToPathAtomic(this.#file, {}, { noRefs: true });
  }
}
