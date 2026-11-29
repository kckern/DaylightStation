import path from 'node:path';
import { readTextFromPath, writeFile } from '#system/utils/FileIO.mjs';
import { IEmulatorVerifiedPlayersRepository } from '../application/ports/IEmulatorVerifiedPlayersRepository.mjs';

/**
 * Verified players as JSON at `<emulation>/_state/players.json`.
 * A missing or unreadable file reads as "nobody verified".
 */
export class FilesystemEmulatorVerifiedPlayersRepository extends IEmulatorVerifiedPlayersRepository {
  #file;

  constructor({ emulationDir } = {}) {
    super();
    if (!emulationDir) throw new Error('FilesystemEmulatorVerifiedPlayersRepository requires emulationDir');
    this.#file = path.join(emulationDir, '_state', 'players.json');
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

export default FilesystemEmulatorVerifiedPlayersRepository;
