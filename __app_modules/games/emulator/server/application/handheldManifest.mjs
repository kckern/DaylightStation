import { safeSegment } from '#system/utils/safePathSegment.mjs';

/**
 * Handheld setup (handheld.yml): which Android packages a handheld installs for
 * each emulator runner, and the settings it writes into that runner's own
 * config file. Runner-neutral: `retroarch` is one runner id among any.
 *
 * Pure shaping only. The file sizes and digests come from the asset repository
 * (EmulatorResourceService.getHandheldManifest), so nothing here touches disk.
 */

const NOOP_LOGGER = { warn() {}, info() {}, debug() {}, error() {} };

// The device writes `key = "value"` lines into the runner's config, so keys are
// plain identifiers and values may not carry a quote or a line break (either
// would let one setting write another line).
const SETTING_KEY = /^[a-z0-9_]{1,64}$/;
const UNSAFE_VALUE = /["\u0000-\u001f\u007f]/;
// Android application id: two or more dot-separated identifiers.
const PACKAGE_NAME = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/;

function isSafe(value, opts) {
  try { safeSegment(value, opts); return true; } catch { return false; }
}

// A presentation file's path below the runner's presentation folder. RetroArch names
// core folders with spaces ("Genesis Plus GX"), so a segment may hold one; never
// "..", a slash inside a segment, or a leading dot.
const PRESENTATION_SEGMENT = /^[A-Za-z0-9_+()-][A-Za-z0-9 _.+()-]{0,79}$/;
const CORE_NAME = /^[A-Za-z0-9][A-Za-z0-9 _.+-]{0,39}$/;

/** The relative path when every segment is safe; null otherwise. */
export function safePresentationPath(rel) {
  if (typeof rel !== 'string' || rel === '' || rel.length > 400) return null;
  const parts = rel.split('/');
  for (const p of parts) {
    if (!PRESENTATION_SEGMENT.test(p) || p.includes('..')) return null;
  }
  return parts.join('/');
}

function normalizePresentation(raw, runner, logger) {
  if (raw == null) return null;
  const dir = typeof raw?.dir === 'string' ? raw.dir.trim() : '';
  if (!isSafe(dir)) {
    logger.warn('emulator.handheld.presentation_invalid', { runner, reason: 'dir' });
    return null;
  }
  const cores = {};
  const rawCores = raw.cores && typeof raw.cores === 'object' && !Array.isArray(raw.cores) ? raw.cores : {};
  for (const [core, system] of Object.entries(rawCores)) {
    if (!CORE_NAME.test(core) || typeof system !== 'string' || !isSafe(system)) {
      logger.warn('emulator.handheld.presentation_core_dropped', { runner, core });
      continue;
    }
    cores[core] = system;
  }
  return { dir, cores };
}

const scalar = (v) => (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean');

function normalizeApp(app, runner, logger) {
  const pkg = typeof app?.package === 'string' ? app.package.trim() : '';
  const abi = typeof app?.abi === 'string' ? app.abi.trim() : '';
  const file = typeof app?.file === 'string' ? app.file.trim() : '';
  const version = app?.version == null ? '' : String(app.version).trim();
  if (!PACKAGE_NAME.test(pkg) || !isSafe(abi) || !version || !isSafe(file, { dot: true })) {
    logger.warn('emulator.handheld.app_invalid', {
      runner, package: app?.package ?? null, abi: app?.abi ?? null, file: app?.file ?? null,
    });
    return null;
  }
  return { package: pkg, abi, version, file };
}

function normalizeSettings(raw, runner, logger) {
  const settings = {};
  if (raw == null) return settings;
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    logger.warn('emulator.handheld.settings_invalid', { runner });
    return settings;
  }
  for (const [key, value] of Object.entries(raw)) {
    if (!SETTING_KEY.test(key)) {
      logger.warn('emulator.handheld.setting_dropped', { runner, key, reason: 'bad_key' });
      continue;
    }
    if (!scalar(value) || UNSAFE_VALUE.test(String(value))) {
      logger.warn('emulator.handheld.setting_dropped', { runner, key, reason: 'bad_value' });
      continue;
    }
    settings[key] = String(value);
  }
  return settings;
}

/**
 * @param {object|null} raw  parsed handheld.yml
 * @param {object} [opts]
 * @param {object} [opts.logger]
 * @returns {{ id: string, apps: { package, abi, version, file }[], settings: Record<string,string> }[]}
 */
export function normalizeHandheldConfig(raw, { logger = NOOP_LOGGER } = {}) {
  const runners = raw?.runners;
  if (runners == null) return [];
  if (typeof runners !== 'object' || Array.isArray(runners)) {
    logger.warn('emulator.handheld.runners_invalid', {});
    return [];
  }
  const out = [];
  for (const [id, body] of Object.entries(runners)) {
    if (!isSafe(id)) {
      logger.warn('emulator.handheld.runner_invalid', { runner: id });
      continue;
    }
    const apps = (Array.isArray(body?.apps) ? body.apps : [])
      .map((app) => normalizeApp(app, id, logger))
      .filter(Boolean);
    out.push({
      id, apps,
      settings: normalizeSettings(body?.settings, id, logger),
      presentation: normalizePresentation(body?.presentation, id, logger),
    });
  }
  return out;
}

export default normalizeHandheldConfig;
