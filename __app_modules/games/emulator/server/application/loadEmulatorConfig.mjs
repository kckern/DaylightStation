import { deepMerge } from "./lib/deepMerge.mjs";
import { mergePresentation } from "./mergePresentation.mjs";
import { sidecarPath, normalizeSidecar } from "./gameSidecar.mjs";

const NOOP_LOGGER = { warn() {}, info() {}, debug() {}, error() {} };

// EmulatorJS core → native framebuffer resolution. The dot-matrix grid + the
// integer-locked screen box must scale to the ACTUAL game resolution, not GB's
// 160×144, or the LCD cells drift off a GBA title's pixels.
const CORE_NATIVE = {
  gb: { width: 160, height: 144 },
  gbc: { width: 160, height: 144 },
  gambatte: { width: 160, height: 144 },
  gba: { width: 240, height: 160 },
  mgba: { width: 240, height: 160 },
  // Mega Drive/Genesis: 320x224 is the standard active display (Sonic 1 included).
  // The key is the EJS_core value lowercased, so `segaMD` from a manifest lands
  // on `segamd`; the libretro core name is accepted too.
  segamd: { width: 320, height: 224 },
  genesis: { width: 320, height: 224 },
  genesis_plus_gx: { width: 320, height: 224 },
  // NES: 256x240 is the whole frame fceumm outputs (overscan included).
  nes: { width: 256, height: 240 },
  fceumm: { width: 256, height: 240 },
  // SNES: 256x224 is the standard (non-hi-res, NTSC) display.
  snes: { width: 256, height: 224 },
  snes9x: { width: 256, height: 224 },
};
const DEFAULT_NATIVE = { width: 160, height: 144 };

/** A system's or core's native picture size ({ width, height }); the Game Boy's when unknown. */
export function nativeSize(key) {
  return CORE_NATIVE[typeof key === 'string' ? key.toLowerCase() : key] || DEFAULT_NATIVE;
}

function resolveNative({ gameNative, systemNative, core }) {
  if (gameNative && Number.isFinite(gameNative.width) && Number.isFinite(gameNative.height)) {
    return { width: gameNative.width, height: gameNative.height };
  }
  if (systemNative && Number.isFinite(systemNative.width) && Number.isFinite(systemNative.height)) {
    return { width: systemNative.width, height: systemNative.height };
  }
  const key = typeof core === 'string' ? core.toLowerCase() : core;
  return CORE_NATIVE[key] || DEFAULT_NATIVE;
}

/**
 * Warn about any overlay or hotspot region that lands on the game picture.
 *
 * These coordinates are measured off bezel art by hand, and the screen rect
 * moves whenever a cutout is re-measured — so a region that was safely in the
 * margin can quietly end up over the picture. That happened to the Genesis
 * coins chip: widening its cutout to the console's true 4:3 display aspect grew
 * the screen downward into the bottom band the chip already occupied, and the
 * only symptom was a stat sitting on the game.
 *
 * Refusing the region would cost a working console over a cosmetic fault, so
 * this reports and moves on. The warning names the system and the region.
 */
function warnOnRegionsOverScreen(systemId, presentation, logger) {
  // `screen` is where the picture is DRAWN, which may run wider than the hole:
  // the chrome paints over it, so a console whose bezel art wants the picture to
  // reach under its notches declares a rect that deliberately overhangs. What a
  // chip must stay clear of is the VISIBLE hole, so a system may declare
  // `aperture` for that separately. Most do not need to, and fall back to
  // `screen` — for them the two are the same rectangle.
  const screen = presentation?.aperture || presentation?.screen;
  if (!screen || !Number.isFinite(screen.x) || !Number.isFinite(screen.width)) return;
  const sx = screen.x;
  const sy = screen.y;
  const sr = sx + screen.width;
  const sb = sy + screen.height;
  // Only what actually appears on the frame. An overlay always renders a
  // positioned box; a hotspot renders a target ONLY when it carries an action or
  // a `do:` block — HotspotLayer skips the rest, which exist purely as notes for
  // tuning. Several of those sit a hair over a screen edge already, and warning
  // about them would make this a permanent false alarm that buries the real one.
  const groups = [
    ['overlay', presentation.overlays],
    ['hotspot', (presentation.hotspots || []).filter((h) => h?.action || h?.do)],
  ];
  for (const [kind, list] of groups) {
    for (const item of Array.isArray(list) ? list : []) {
      const r = item?.region;
      if (!r || !Number.isFinite(r.x) || !Number.isFinite(r.width)) continue;
      // The aperture is a bounding box, but the real hole is a shape: bezel art
      // often pushes a notch of solid chrome into it. A target ON such a notch
      // is inside the box and still on art, so it says so explicitly rather than
      // the guard guessing at the outline.
      if (item.overlaps_aperture) continue;
      const overlaps = r.x < sr && r.x + r.width > sx && r.y < sb && r.y + r.height > sy;
      if (!overlaps) continue;
      logger.warn?.('emulator.config.region_over_screen', {
        system: systemId, kind, id: item.id ?? null, region: r, screen,
      });
    }
  }
}

/**
 * Load + normalize per-system emulator manifests into the in-memory `cfg`
 * shape consumed by buildCatalog/resolveGameRules.
 *
 * Parsed configuration is supplied through a semantic repository so this
 * normalization stays pure and testable.
 *
 * @param {object}   opts
 * @param {string}   opts.emulationDir     Base media dir (provenance/logging only).
 * @param {IEmulatorConfigRepository} [opts.configRepository] Parsed config source port.
 * @param {function} opts.readManifests    legacy test seam for parsed manifests.
 * @param {function} [opts.readInputConfig] legacy test seam for input policy.
 * @param {function} [opts.readConsoles]   legacy test seam for ordered console tabs.
 * @param {object}   [opts.logger]         Logger with warn/info/debug/error.
 * @returns {{ systems: object, games: object[], defaults: object, users: object, input: object|null, consoles: object[] }}
 */
export function loadEmulatorConfig({
  emulationDir,
  configRepository,
  readManifests = configRepository?.readManifests?.bind(configRepository),
  readInputConfig = configRepository?.readInputConfig?.bind(configRepository),
  readConsoles = configRepository?.readConsolesConfig?.bind(configRepository),
  readSettings = configRepository?.readSettingsConfig?.bind(configRepository),
  readGameSidecar = configRepository?.readGameSidecar?.bind(configRepository),
  logger = NOOP_LOGGER,
}) {
  const systems = {};
  const games = [];

  const entries = (typeof readManifests === 'function' ? readManifests() : null) ?? [];

  for (const entry of entries) {
    const manifest = entry?.manifest;
    if (!manifest) continue;
    const systemId = entry.system || manifest.system;
    if (!systemId) {
      logger.warn('emulator.config.manifest_missing_system', { emulationDir });
      continue;
    }

    systems[systemId] = {
      core: manifest.core?.ejs_core || manifest.core?.name || systemId,
      label: manifest.label || systemId,
      // Shape of this console's box art, as width/height. The Game Boy's
      // cartridge labels are square; a Genesis box is a tall rectangle, and
      // cropping one to a square cuts the art in half. Absent ⇒ square, which
      // is what every pre-existing cover already is.
      coverAspect: Number.isFinite(Number(manifest.cover_aspect))
        ? Number(manifest.cover_aspect)
        : null,
      // Wordmark for the console tab. A filename, not a path, resolved inside
      // the system's own folder — declared here so no asset name is baked into
      // the code. Absent ⇒ the tab falls back to the label as type.
      logo: typeof manifest.logo === 'string' && manifest.logo ? manifest.logo : null,
      native: manifest.native && Number.isFinite(manifest.native.width) && Number.isFinite(manifest.native.height)
        ? { width: manifest.native.width, height: manifest.native.height }
        : null,
      // The bezel's screen opening (percent of the bezel). A handheld's RetroArch places
      // the picture in it (handheldViewport.mjs); null when the manifest has none.
      screen: ['x', 'y', 'width', 'height'].every((k) => Number.isFinite(manifest.presentation?.screen?.[k]))
        ? { x: manifest.presentation.screen.x, y: manifest.presentation.screen.y,
          width: manifest.presentation.screen.width, height: manifest.presentation.screen.height }
        : null,
    };

    const sysDefaults = manifest.defaults ?? {};
    const presentation = manifest.presentation ?? {};
    warnOnRegionsOverScreen(systemId, presentation, logger);

    for (const game of manifest.games ?? []) {
      if (!game?.id) {
        logger.warn('emulator.config.game_missing_id', { system: systemId, title: game?.title });
        continue;
      }

      // Memory map + bindings live in a sidecar next to the ROM, never inline.
      if (game.states || game.bindings) {
        logger.warn('emulator.config.inline_states_ignored', { system: systemId, game: game.id, move_to: sidecarPath(game) });
      }
      const mapFile = sidecarPath(game);
      const sidecar = mapFile && typeof readGameSidecar === 'function'
        ? normalizeSidecar(readGameSidecar(entry.dir || systemId, mapFile), { system: systemId, gameId: game.id, file: mapFile, logger })
        : { states: null, bindings: null, calibration: null };

      games.push({
        id: game.id,
        system: systemId,
        title: game.title,
        rom: game.rom,
        save: game.save,
        // Per-game save behavior: 'none' (no persistence) | 'state' (emulator
        // save-state snapshot as the resume point) | 'battery' (.srm battery save).
        // Drives the fingerprint-up-front launch flow; absent ⇒ 'none'.
        saveMode: game.save_mode ?? game.saveMode ?? 'none',
        // One person's game: the save belongs to this user alone. The launch
        // flow loads it after verifying them, and the save API refuses writes
        // from anyone else. Absent ⇒ shared (per-user saves, anyone may claim).
        saveOwner: game.save_owner ?? game.saveOwner ?? null,
        // Per-game EJS_core override (e.g. a GBA game living in the gb category so
        // it shares the bezel/shader, but boots with the mGBA core). Absent ⇒ use
        // the system's core. EmulatorJS treats this as a system id and resolves
        // it to the actual libretro core (e.g. 'gba' → mgba).
        core: game.core ?? null,
        boxart: game.cover,
        // The bezel is a SYSTEM-level asset (the DMG chrome shared by every GB/
        // GBC/GBA title in this category), so default it — games shouldn't each
        // need to declare it. A game may override; a system may name its bezel via
        // manifest.bezel. Falls back to the conventional `bezel.png`.
        bezel: game.bezel ?? manifest.bezel ?? 'bezel.png',
        watches: game.watches,
        hooks: game.hooks,
        // From the sidecar (see gameSidecar.mjs). null ⇒ no memory map: the
        // browser skips calibration and the state layer entirely.
        states: sidecar.states,
        bindings: sidecar.bindings,
        calibration: sidecar.calibration,
        // Deep-merge system defaults UNDER the game so the global-defaults pure
        // functions (resolveGameRules) stay correct with an empty cfg.defaults.
        governance: deepMerge(sysDefaults.governance ?? {}, game.governance ?? {}),
        shader: game.shader ?? presentation.shader ?? null,
        chrome: game.chrome ?? presentation.chrome ?? null,
        // Native framebuffer res for the LCD grid / integer screen box. Per-game
        // override → system manifest native → core default → 160×144.
        native: resolveNative({
          gameNative: game.native,
          systemNative: manifest.native,
          core: game.core ?? manifest.core?.ejs_core ?? manifest.core?.name ?? systemId,
        }),
        // Bezel control surface: system presentation (screen cutout, hotspots,
        // overlays, onscreen controls) merged under the game's own presentation
        // override (by id). The browser reads screen/onscreen_controls from here.
        presentation: mergePresentation(presentation, game.presentation),
      });
    }
  }

  const input = (typeof readInputConfig === 'function' ? readInputConfig() : null) ?? null;

  // Ordered console-tab list. Each entry is either a real console
  // bound to a `system`, or a blank placeholder (no/unknown system). Resolution
  // of real-vs-placeholder happens in buildCatalog (it knows `systems`). Absent
  // ⇒ empty, and buildCatalog falls back to one tab per discovered system.
  const consolesRaw = (typeof readConsoles === 'function' ? readConsoles() : null);
  const consoles = Array.isArray(consolesRaw)
    ? consolesRaw
    : (Array.isArray(consolesRaw?.consoles) ? consolesRaw.consoles : []);

  const rawSettings = (typeof readSettings === 'function' ? readSettings() : null) ?? {};
  const num = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);
  const settings = {
    autosaveSeconds: num(rawSettings.autosaveSeconds, 15),
    idleRelockMinutes: num(rawSettings.idleRelockMinutes, 10),
    adminGate: rawSettings.adminGate !== false,
    // Paid play (household market): a child's prepaid game time, confirmed at
    // the reader, replaces the admin gate in the browser arcade. Off unless set.
    paidPlay: rawSettings.paidPlay === true,
    // Declared fleet screens (devices.yml ids) with a fingerprint reader: a
    // scan there lets that screen read and write the scanned player's saves for
    // a while (EmulatorAccessPolicy). Absent = no screen writes anyone's saves.
    identityScreens: (Array.isArray(rawSettings.identityScreens) ? rawSettings.identityScreens : [])
      .filter((id) => typeof id === 'string' && id.trim()).map((id) => id.trim()),
  };
  // Turning the gate off opens every game to anyone with a controller. That can
  // be a household's choice — and it is also exactly what a test override left
  // in the live settings file looks like (2026-09-12), so it is never silent.
  if (!settings.adminGate) {
    logger.warn('emulator.config.admin_gate_disabled', { emulationDir });
  }

  return {
    systems,
    games,
    defaults: { governance: {}, shader: null, chrome: null },
    users: {},
    input,
    consoles,
    settings,
  };
}
