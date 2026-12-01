import path from 'node:path';
import { readDirectoryAsync } from '../utils/FileIO.mjs';

export class FileModuleManifestDiscovery {
  async find(rootDir) {
    const manifests = [];
    const walk = async (dir) => {
      const entries = await readDirectoryAsync(dir, { withFileTypes: true });
      for (const entry of entries) {
        const fullPath = path.join(dir, entry.name);
        if (entry.isDirectory()) await walk(fullPath);
        else if (entry.name === 'manifest.mjs') manifests.push(fullPath);
      }
    };
    await walk(rootDir);
    return manifests;
  }

  load(modulePath) {
    return import(modulePath);
  }
}
