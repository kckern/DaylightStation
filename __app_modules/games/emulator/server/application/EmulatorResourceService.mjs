import { isEmulatorAssetRepository } from "./ports/IEmulatorAssetRepository.mjs";
import { isEmulatorSaveRepository } from "./ports/IEmulatorSaveRepository.mjs";
import { normalizeHandheldConfig, safePresentationPath } from "./handheldManifest.mjs";
import { overlayLayout, measureOpening, pictureViewport } from "./handheldPicture.mjs";
import { nativeSize } from "./loadEmulatorConfig.mjs";

const NOOP_LOGGER = { warn() {}, info() {}, debug() {}, error() {} };

/** Emulator asset lookup and save-state persistence operations. */
export class EmulatorResourceService {
  #assets;
  #saves;
  #loadConfig;
  #resolveGameRules;
  #readHandheldConfig;
  #logger;
  /** Overlay openings measured from their art, by overlay path and the digests of its files. */
  #openings = new Map();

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
   * core's viewport for that screen (landscape: width is the longer side): the picture fitted
   * into the opening of the bezel overlay the core's override names, measured from the
   * overlay's art and laid out as RetroArch lays it out on that screen (handheldPicture.mjs).
   * The console manifest's `screen` (the web bezel's opening) stands in only when the overlay
   * cannot be measured. Null when the runner has no presentation.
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
    const screenW = Math.max(width, height), screenH = Math.min(width, height);
    const viewports = {};
    const systems = this.#loadConfig()?.systems ?? {};
    for (const [core, system] of Object.entries(cores)) {
      const bezel = await this.#bezel({ runner, dir, core, files, screenW, screenH });
      let opening = bezel?.opening;
      if (!opening) {
        const rect = systems[system]?.screen;
        if (!rect) {
          this.#logger.warn('emulator.handheld.presentation_no_screen', { runner, core, system });
          continue;
        }
        opening = { x: rect.x / 100, y: rect.y / 100, width: rect.width / 100, height: rect.height / 100 };
        this.#logger.info('emulator.handheld.presentation_manifest_opening', { runner, core, system });
      }
      const layout = bezel?.layout ?? { aspect: 16 / 9, separateX: false, separateY: false };
      const native = systems[system]?.native ?? nativeSize(system);
      viewports[core] = pictureViewport({ opening, layout, system, native, screenW, screenH });
    }
    return { files, viewports };
  }

  /**
   * A core's bezel: the layout of the overlay its override names (input_overlay =
   * "{root}/..."), and that overlay's opening measured from its art (cached by the digests of
   * the cfg and its images). Without input_overlay_auto_scale RetroArch stretches the overlay
   * to the screen, so its aspect is the screen's. Null when the override names no listed overlay.
   */
  async #bezel({ runner, dir, core, files, screenW, screenH }) {
    if (typeof this.#assets.readHandheldText !== 'function') return null;
    const sha = (rel) => files.find((f) => f.path === rel)?.sha256;
    const overrideRel = `config/${core}/${core}.cfg`;
    if (!sha(overrideRel)) return null;
    const read = (rel) => {
      try { return this.#assets.readHandheldText({ runner, file: `${dir}/${rel}`, nested: true }); } catch { return null; }
    };
    const override = read(overrideRel);
    const overlayRel = override?.match(/^\s*input_overlay\s*=\s*"\{root\}\/([^"]+)"\s*$/m)?.[1];
    if (!overlayRel || !safePresentationPath(overlayRel) || !sha(overlayRel)) return null;
    const text = read(overlayRel);
    if (!text) return null;
    const layout = overlayLayout(text);
    if (!/^\s*input_overlay_auto_scale\s*=\s*"?true"?\s*$/m.test(override)) {
      Object.assign(layout, { aspect: screenW / screenH, separateX: false, separateY: false });
    }
    const base = overlayRel.includes('/') ? overlayRel.slice(0, overlayRel.lastIndexOf('/') + 1) : '';
    const pieces = [...new Set(layout.pieces.map((p) => p.image))].map((image) => ({ image, rel: base + image }));
    if (pieces.some(({ rel }) => !safePresentationPath(rel) || !sha(rel))) return { layout, opening: null };
    const key = [overlayRel, sha(overlayRel), ...pieces.map(({ rel }) => sha(rel))].join('|');
    if (!this.#openings.has(key)) {
      let opening = null;
      if (typeof this.#assets.readHandheldImage === 'function') {
        const images = new Map();
        for (const { image, rel } of pieces) {
          const img = await this.#assets.readHandheldImage({ runner, file: `${dir}/${rel}`, nested: true }).catch(() => null);
          if (img) images.set(image, img);
        }
        opening = measureOpening(layout, images);
      }
      if (!opening) this.#logger.warn('emulator.handheld.overlay_opening_unmeasured', { runner, core, overlay: overlayRel });
      this.#openings.set(key, opening);
    }
    return { layout, opening: this.#openings.get(key) };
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
