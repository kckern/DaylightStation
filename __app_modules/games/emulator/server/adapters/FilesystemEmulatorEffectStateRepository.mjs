import path from 'node:path';
import { readTextFromPath, writeFile } from '#system/utils/FileIO.mjs';
import { IEmulatorEffectStateRepository } from '../application/ports/IEmulatorEffectStateRepository.mjs';

/**
 * Entered household effects as JSON at `<emulation>/_state/effects.json`.
 * A missing or unreadable file reads as "nothing entered".
 */
export class FilesystemEmulatorEffectStateRepository extends IEmulatorEffectStateRepository {
  #file;

  constructor({ emulationDir } = {}) {
    super();
    if (!emulationDir) throw new Error('FilesystemEmulatorEffectStateRepository requires emulationDir');
    this.#file = path.join(emulationDir, '_state', 'effects.json');
  }

  read() {
    let text;
    try { text = readTextFromPath(this.#file); } catch (error) {
      if (error?.code === 'ENOENT') return {};
      throw error;
    }
    try {
      const parsed = JSON.parse(text);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return {};
    }
  }

  write(state) {
    writeFile(this.#file, `${JSON.stringify(state ?? {}, null, 2)}\n`);
  }
}

export default FilesystemEmulatorEffectStateRepository;
