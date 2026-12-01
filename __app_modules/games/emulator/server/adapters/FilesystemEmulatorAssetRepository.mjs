import path from 'node:path';
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { Jimp } from 'jimp';
import { createReadStream, getFileStats, readBinaryFromPath, readDirectory } from '#system/utils/FileIO.mjs';
import { IEmulatorAssetRepository } from "../application/ports/IEmulatorAssetRepository.mjs";
import {
  assertSafeSegment,
  containedPath,
  contentTypeFor,
  fileResource,
  missing,
} from "./emulatorFileSupport.mjs";

export const CORE_LOAD_CALL = 'await loadScript("emulator.min.js");';
const GUARD_MARKER = 'typeof window.EmulatorJS === "undefined"';

export function makeLoaderReentrant(source) {
  if (typeof source !== 'string') return source;
  if (source.includes(GUARD_MARKER) || !source.includes(CORE_LOAD_CALL)) return source;
  return source.replace(
    CORE_LOAD_CALL,
    `if (${GUARD_MARKER}) { ${CORE_LOAD_CALL} }`,
  );
}

function bufferedResource(buffer, mimeType) {
  return Object.freeze({
    size: buffer.length,
    mimeType,
    open(range) {
      const start = range?.start ?? 0;
      const end = range?.end ?? buffer.length - 1;
      return Readable.from(buffer.subarray(start, end + 1));
    },
  });
}

function findGame(config, system, gameId) {
  const game = (config?.games ?? []).find((candidate) =>
    candidate.id === gameId && candidate.system === system);
  if (!game) throw missing(`unknown game ${system}/${gameId}`);
  return game;
}

/** Filesystem adapter for EmulatorJS runtime assets, ROMs, and artwork. */
export class FilesystemEmulatorAssetRepository extends IEmulatorAssetRepository {
  #emulationDir;
  #engineDir;
  #handheldDir;
  #loadCatalog;
  // Handheld install files are large (an APK is ~180 MB), so each is hashed
  // once per (size, mtime) and the digest kept: path -> { size, mtimeMs, digest }.
  #handheldDigests = new Map();

  constructor({
    emulationDir,
    engineDir = path.join(emulationDir || '', '_engine'),
    handheldDir = path.join(emulationDir || '', '_handheld'),
    loadCatalog,
  } = {}) {
    super();
    if (!emulationDir) throw new Error('FilesystemEmulatorAssetRepository requires emulationDir');
    if (typeof loadCatalog !== 'function') throw new Error('FilesystemEmulatorAssetRepository requires loadCatalog');
    this.#emulationDir = emulationDir;
    this.#engineDir = engineDir;
    this.#handheldDir = handheldDir;
    this.#loadCatalog = loadCatalog;
  }

  // `nested`: a presentation file below the runner folder, its path already checked
  // segment by segment (handheldManifest.safePresentationPath); still contained here.
  #handheldPath({ runner, file, nested = false }) {
    assertSafeSegment(runner);
    if (!nested) assertSafeSegment(file, { dot: true });
    else if (typeof file !== 'string' || file.split('/').some((s) => s === '' || s === '.' || s === '..')) throw missing('unsafe path');
    return containedPath(containedPath(this.#handheldDir, runner), file);
  }

  /** Every file below `_handheld/<runner>/<dir>`, as paths relative to it, sorted; [] when absent. */
  listHandheldTree({ runner, dir }) {
    assertSafeSegment(runner);
    assertSafeSegment(dir);
    const root = containedPath(containedPath(this.#handheldDir, runner), dir);
    const out = [];
    const walk = (abs, rel) => {
      let entries;
      try { entries = readDirectory(abs, { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        if (e.name.startsWith('.')) continue;
        const childRel = rel ? `${rel}/${e.name}` : e.name;
        if (e.isDirectory()) walk(path.join(abs, e.name), childRel);
        else if (e.isFile()) out.push(childRel);
      }
    };
    walk(root, '');
    return out.sort();
  }

  /** A small handheld text file (a RetroArch .cfg) as UTF-8; null when absent or over 256 KB. */
  readHandheldText({ runner, file, nested = false }) {
    const filePath = this.#handheldPath({ runner, file, nested });
    let stat;
    try { stat = getFileStats(filePath); } catch { return null; }
    if (!stat.isFile() || stat.size > 256 * 1024) return null;
    return readBinaryFromPath(filePath).toString('utf8');
  }

  /**
   * A handheld image (a bezel overlay's PNG) decoded to RGBA: { width, height, data }; null when
   * absent, over 16 MB, or not an image the decoder reads.
   */
  async readHandheldImage({ runner, file, nested = false }) {
    const filePath = this.#handheldPath({ runner, file, nested });
    let stat;
    try { stat = getFileStats(filePath); } catch { return null; }
    if (!stat.isFile() || stat.size > 16 * 1024 * 1024) return null;
    try {
      const { bitmap } = await Jimp.read(readBinaryFromPath(filePath));
      return { width: bitmap.width, height: bitmap.height, data: bitmap.data };
    } catch {
      return null;
    }
  }

  /** A runner's install file (`_handheld/<runner>/<file>`) as a range resource. */
  getHandheldFileResource({ runner, file, nested = false }) {
    const filePath = this.#handheldPath({ runner, file, nested });
    if (!getFileStats(filePath).isFile()) throw missing(`not a file: ${runner}/${file}`);
    return fileResource(filePath);
  }

  /**
   * Size and sha256 of a handheld install file, or null when it is absent.
   * The digest is cached by path and recomputed only when size or mtime moves.
   */
  async describeHandheldFile({ runner, file, nested = false }) {
    const filePath = this.#handheldPath({ runner, file, nested });
    let stat;
    try {
      stat = getFileStats(filePath);
    } catch (error) {
      if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return null;
      throw error;
    }
    if (!stat.isFile()) return null;
    const cached = this.#handheldDigests.get(filePath);
    if (cached && cached.size === stat.size && cached.mtimeMs === stat.mtimeMs) {
      return { bytes: stat.size, sha256: await cached.digest };
    }
    // The promise itself is cached so concurrent first requests share one read.
    const digest = (async () => {
      const hash = createHash('sha256');
      for await (const chunk of createReadStream(filePath)) hash.update(chunk);
      return hash.digest('hex');
    })();
    const entry = { size: stat.size, mtimeMs: stat.mtimeMs, digest };
    this.#handheldDigests.set(filePath, entry);
    try {
      return { bytes: stat.size, sha256: await digest };
    } catch (error) {
      if (this.#handheldDigests.get(filePath) === entry) this.#handheldDigests.delete(filePath);
      if (error?.code === 'ENOENT') return null;
      throw error;
    }
  }

  async getResourceDigest(resource) {
    const hash = createHash('sha256');
    for await (const chunk of resource.open()) hash.update(chunk);
    return hash.digest('hex');
  }

  getEngineResource(assetId) {
    const filePath = containedPath(this.#engineDir, assetId);
    if (path.basename(assetId) !== 'loader.js') return fileResource(filePath);

    // The loader is a small vendor bootstrap that needs one compatibility patch
    // before delivery; other engine assets remain streaming resources.
    getFileStats(filePath);
    const source = readBinaryFromPath(filePath).toString('utf8');
    const buffer = Buffer.from(makeLoaderReentrant(source), 'utf8');
    return bufferedResource(buffer, contentTypeFor(filePath));
  }

  getRomResource({ system, gameId }) {
    assertSafeSegment(system);
    assertSafeSegment(gameId);
    const game = findGame(this.#loadCatalog(), system, gameId);
    if (!game.rom) throw missing(`no rom for ${system}/${gameId}`);
    const systemDir = containedPath(this.#emulationDir, system);
    return fileResource(containedPath(systemDir, game.rom));
  }

  /**
   * The console's wordmark, for its tab.
   *
   * System-scoped, not game-scoped: it belongs to the console, not to anything
   * on it — which is also why a console with no games can still have one. The
   * filename comes from the manifest, so nothing here knows what the file is
   * called.
   */
  getSystemLogoResource({ system }) {
    assertSafeSegment(system);
    const declared = this.#loadCatalog()?.systems?.[system]?.logo;
    if (!declared) throw missing(`no logo for ${system}`);
    const systemDir = containedPath(this.#emulationDir, system);
    return fileResource(containedPath(systemDir, declared));
  }

  getArtResource({ system, gameId, kind }) {
    assertSafeSegment(system);
    assertSafeSegment(gameId);
    if (kind !== 'cover' && kind !== 'bezel') throw new Error('unsafe path segment');
    const game = findGame(this.#loadCatalog(), system, gameId);
    const relativePath = kind === 'cover' ? game.boxart : game.bezel;
    if (!relativePath) throw missing(`no ${kind} for ${system}/${gameId}`);
    const systemDir = containedPath(this.#emulationDir, system);
    return fileResource(containedPath(systemDir, relativePath));
  }
}

export default FilesystemEmulatorAssetRepository;
