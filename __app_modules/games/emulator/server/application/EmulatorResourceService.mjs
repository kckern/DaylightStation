import { isEmulatorAssetRepository } from "./ports/IEmulatorAssetRepository.mjs";
import { isEmulatorSaveRepository } from "./ports/IEmulatorSaveRepository.mjs";
import { normalizeHandheldConfig, safePresentationPath } from "./handheldManifest.mjs";
import { viewport as handheldViewport } from "./handheldViewport.mjs";

const NOOP_LOGGER = { warn() {}, info() {}, debug() {}, error() {} };

/** Emulator asset lookup and save-state persistence operations. */
export class EmulatorResourceService {
  #assets;
  #saves;
  #loadConfig;
  #resolveGameRules;
  #readHandheldConfig;
  #logger;

  constructor({
    assetRepository, saveRepository, loadConfig, resolveGameRules,
    readHandheldConfig = () => null, logger = NOOP_LOGGER,
  }) {
    if (!isEmulatorAssetRepository(assetRepository)) {
      throw new Error('EmulatorResourceService requires assetRepository');
    }
    if (!isEmulatorSaveRepository(saveRepository)) {
      throw new Error('EmulatorResourceService requires saveRepository');
    }
    if (typeof loadConfig !== 'function') {
      throw new Error('EmulatorResourceService requires loadConfig');
    }
    if (typeof resolveGameRules !== 'function') {
      throw new Error('EmulatorResourceService requires resolveGameRules');
    }
    this.#assets = assetRepository;
    this.#saves = saveRepository;
    this.#loadConfig = loadConfig;
    this.#resolveGameRules = resolveGameRules;
    this.#readHandheldConfig = readHandheldConfig;
    this.#logger = logger;
  }

  /**
   * Handheld setup: per runner, the install files that exist on disk (with
   * size and sha256) and the settings to write. Read per request, so an edited
   * handheld.yml or a replaced APK applies on the next fetch. An app whose file
   * is missing is left out: a handheld must never be offered a download that 404s.
   * @returns {Promise<{ runners: { id, apps: { package, abi, version, file, bytes, sha256 }[], settings }[] }>}
   */
  async getHandheldManifest() {
    const runners = normalizeHandheldConfig(this.#readHandheldConfig(), { logger: this.#logger });
    if (runners.length > 0 && typeof this.#assets.describeHandheldFile !== 'function') {
      this.#logger.warn('emulator.handheld.no_file_store', {});
      return { runners: runners.map((r) => ({ ...r, apps: [] })) };
    }
    const out = [];
    for (const runner of runners) {
      const apps = [];
      for (const app of runner.apps) {
        const info = await this.#assets.describeHandheldFile({ runner: runner.id, file: app.file });
        if (!info) {
          this.#logger.warn('emulator.handheld.app_missing', { runner: runner.id, package: app.package, abi: app.abi, file: app.file });
          continue;
        }
        apps.push({ ...app, bytes: info.bytes, sha256: info.sha256 });
      }
      out.push({ id: runner.id, apps, settings: runner.settings, hasPresentation: !!runner.presentation });
    }
    return { runners: out };
  }

  /**
   * A runner's presentation for one screen: every file of its presentation folder
   * (relative path, size, sha256) for the device to copy into its own folder, and each
   * core's viewport, computed from the console manifest's bezel opening for that screen
   * (landscape: width is the longer side). Null when the runner has no presentation.
   * @returns {Promise<{ files: { path, bytes, sha256 }[], viewports: Record<string, object> }|null>}
   */
  async getHandheldPresentation({ runner, width, height }) {
    const body = normalizeHandheldConfig(this.#readHandheldConfig(), { logger: this.#logger })
      .find((r) => r.id === runner);
    if (!body?.presentation) return null;
    if (typeof this.#assets.listHandheldTree !== 'function') return null;
    const { dir, cores } = body.presentation;
    const files = [];
    for (const rel of this.#assets.listHandheldTree({ runner, dir })) {
      if (!safePresentationPath(rel)) {
        this.#logger.warn('emulator.handheld.presentation_file_skipped', { runner, path: rel });
        continue;
      }
      const info = await this.#assets.describeHandheldFile({ runner, file: `${dir}/${rel}`, nested: true });
      if (info) files.push({ path: rel, bytes: info.bytes, sha256: info.sha256 });
    }
    const viewports = {};
    const systems = this.#loadConfig()?.systems ?? {};
    for (const [core, system] of Object.entries(cores)) {
      const rect = systems[system]?.screen;
      if (!rect) {
        this.#logger.warn('emulator.handheld.presentation_no_screen', { runner, core, system });
        continue;
      }
      const aspect = this.#bezelAspect({ runner, dir, core, listed: files });
      viewports[core] = handheldViewport(rect, Math.max(width, height), Math.min(width, height), aspect);
    }
    return { files, viewports };
  }

  /**
   * The aspect a core's bezel keeps when auto-scaled: overlay0_aspect_ratio of the overlay
   * its override names (input_overlay = "{root}/..."), when input_overlay_auto_scale is on.
   * Null when either is missing or unreadable, so the bezel is taken as stretched.
   */
  #bezelAspect({ runner, dir, core, listed }) {
    if (typeof this.#assets.readHandheldText !== 'function') return null;
    const has = (rel) => listed.some((f) => f.path === rel);
    const overrideRel = `config/${core}/${core}.cfg`;
    if (!has(overrideRel)) return null;
    const read = (rel) => {
      try { return this.#assets.readHandheldText({ runner, file: `${dir}/${rel}`, nested: true }); } catch { return null; }
    };
    const override = read(overrideRel);
    if (!override || !/^\s*input_overlay_auto_scale\s*=\s*"?true"?\s*$/m.test(override)) return null;
    const overlayRel = override.match(/^\s*input_overlay\s*=\s*"\{root\}\/([^"]+)"\s*$/m)?.[1];
    if (!overlayRel || !safePresentationPath(overlayRel) || !has(overlayRel)) return null;
    const value = Number(read(overlayRel)?.match(/^\s*overlay0_aspect_ratio\s*=\s*"?([0-9.]+)"?\s*$/m)?.[1]);
    return Number.isFinite(value) && value > 0.5 && value < 5 ? value : null;
  }

  /** One presentation file as a resource; ENOENT when absent or not a safe path. */
  getHandheldPresentationFile({ runner, path: rel }) {
    const body = normalizeHandheldConfig(this.#readHandheldConfig(), { logger: this.#logger })
      .find((r) => r.id === runner);
    const safe = safePresentationPath(rel);
    if (!body?.presentation || !safe || typeof this.#assets.getHandheldFileResource !== 'function') {
      const error = new Error('no such presentation file');
      error.code = 'ENOENT';
      throw error;
    }
    return this.#assets.getHandheldFileResource({ runner, file: `${body.presentation.dir}/${safe}`, nested: true });
  }

  /** A runner's install file as a range resource; ENOENT when absent. */
  getHandheldFileResource({ runner, file }) {
    if (typeof this.#assets.getHandheldFileResource !== 'function') {
      const error = new Error('no handheld file store');
      error.code = 'ENOENT';
      throw error;
    }
    return this.#assets.getHandheldFileResource({ runner, file });
  }

  getEngineResource(assetId) {
    try {
      return this.#assets.getEngineResource(assetId);
    } catch (error) {
      const isMissingLocale = error?.code === 'ENOENT'
        && /^localization\/[\w-]+\.json$/.test(assetId)
        && assetId !== 'localization/en.json';
      if (!isMissingLocale) throw error;
      try {
        return this.#assets.getEngineResource('localization/en.json');
      } catch {
        // Retain the original ENOENT so the HTTP adapter preserves its 404 even
        // when the fallback itself is unreadable for a non-absence reason.
        throw error;
      }
    }
  }

  getRomResource({ system, gameId }) {
    return this.#assets.getRomResource({ system, gameId });
  }

  /** The console's wordmark for its tab (system-scoped; see the repository). */
  getSystemLogoResource({ system }) {
    return this.#assets.getSystemLogoResource({ system });
  }

  getArtResource({ system, gameId, kind }) {
    return this.#assets.getArtResource({ system, gameId, kind });
  }

  // A game with a save owner is one person's: nobody else may write or erase
  // its save. The browser already refuses to launch it for anyone else; this
  // is the backstop, so a stale tab or a hand-made request cannot overwrite it.
  #assertWriter({ gameId, user }) {
    const owner = this.#resolveGameRules(this.#loadConfig(), gameId, null)?.saveOwner;
    if (owner && String(user ?? '').toLowerCase() !== String(owner).toLowerCase()) {
      const error = new Error(`save for ${gameId} belongs to ${owner}`);
      error.code = 'ESAVEOWNER';
      throw error;
    }
  }

  getSaveResource(key) { return this.#saves.getSaveResource(key); }
  storeSaveArtifact(key, artifact) { this.#assertWriter(key); return this.#saves.storeSaveArtifact(key, artifact); }
  deleteSave(key) { this.#assertWriter(key); return this.#saves.deleteSave(key); }
  getStateResource(key) { return this.#saves.getStateResource(key); }
  storeStateArtifact(key, artifact) { this.#assertWriter(key); return this.#saves.storeStateArtifact(key, artifact); }
  deleteState(key) { this.#assertWriter(key); return this.#saves.deleteState(key); }

  listSaveUsers({ system, gameId }) {
    const rules = this.#resolveGameRules(this.#loadConfig(), gameId, null) ?? {};
    if ((rules.saveMode ?? 'none') === 'none') return [];
    return this.#saves.listUsers(system, gameId);
  }
}

export default EmulatorResourceService;
