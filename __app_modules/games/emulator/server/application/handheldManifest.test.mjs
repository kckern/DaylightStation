// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';
import { normalizeHandheldConfig, safePresentationPath } from './handheldManifest.mjs';
import { viewport } from './handheldViewport.mjs';
import { pictureViewport } from './handheldPicture.mjs';
import { nativeSize } from './loadEmulatorConfig.mjs';
import { EmulatorResourceService } from './EmulatorResourceService.mjs';

const RAW = {
  runners: {
    retroarch: {
      apps: [
        { package: 'com.retroarch.aarch64', abi: 'arm64-v8a', version: '1.22.2', file: 'RetroArch_aarch64.apk' },
        { package: 'com.retroarch.ra32', abi: 'armeabi-v7a', version: '1.22.2', file: 'RetroArch_ra32.apk' },
      ],
      settings: { video_driver: 'gl', config_save_on_exit: 'false' },
    },
  },
};

function logger() {
  return { warn: vi.fn(), info: vi.fn(), debug: vi.fn(), error: vi.fn() };
}

describe('normalizeHandheldConfig', () => {
  it('shapes runners, apps and settings', () => {
    expect(normalizeHandheldConfig(RAW)).toEqual([{
      id: 'retroarch',
      apps: [
        { package: 'com.retroarch.aarch64', abi: 'arm64-v8a', version: '1.22.2', file: 'RetroArch_aarch64.apk' },
        { package: 'com.retroarch.ra32', abi: 'armeabi-v7a', version: '1.22.2', file: 'RetroArch_ra32.apk' },
      ],
      settings: { video_driver: 'gl', config_save_on_exit: 'false' },
      presentation: null,
    }]);
  });

  it('is empty with no config or no runners', () => {
    expect(normalizeHandheldConfig(null)).toEqual([]);
    expect(normalizeHandheldConfig({})).toEqual([]);
  });

  it('coerces setting values to strings and drops bad keys and values with a warn', () => {
    const log = logger();
    const runners = normalizeHandheldConfig({
      runners: {
        retroarch: {
          settings: {
            video_driver: 'gl', audio_latency: 64, config_save_on_exit: false,
            'Bad-Key': 'x', ['a'.repeat(65)]: 'x', nested: { a: 1 }, empty: null,
            injected: 'gl"\nmenu_driver = "xmb',
          },
        },
      },
    }, { logger: log });
    expect(runners[0].settings).toEqual({ video_driver: 'gl', audio_latency: '64', config_save_on_exit: 'false' });
    const dropped = log.warn.mock.calls.filter(([event]) => event === 'emulator.handheld.setting_dropped');
    expect(dropped.map(([, d]) => d.key).sort()).toEqual(['Bad-Key', 'a'.repeat(65), 'empty', 'injected', 'nested'].sort());
  });

  it('drops unsafe runner ids and malformed apps with a warn', () => {
    const log = logger();
    const runners = normalizeHandheldConfig({
      runners: {
        '../etc': { apps: [] },
        retroarch: {
          version: 1,
          apps: [
            { package: 'com.retroarch.aarch64', abi: 'arm64-v8a', version: 1.22, file: '../secret.apk' },
            { package: 'not a package', abi: 'arm64-v8a', version: '1', file: 'a.apk' },
            { package: 'com.retroarch.ra32', abi: 'armeabi-v7a', version: 1.22, file: 'RetroArch_ra32.apk' },
          ],
        },
      },
    }, { logger: log });
    expect(runners.map((r) => r.id)).toEqual(['retroarch']);
    expect(runners[0].apps).toEqual([
      { package: 'com.retroarch.ra32', abi: 'armeabi-v7a', version: '1.22', file: 'RetroArch_ra32.apk' },
    ]);
    expect(log.warn).toHaveBeenCalledWith('emulator.handheld.runner_invalid', { runner: '../etc' });
    expect(log.warn.mock.calls.filter(([e]) => e === 'emulator.handheld.app_invalid')).toHaveLength(2);
  });
});

describe('EmulatorResourceService.getHandheldManifest', () => {
  function service({ raw = RAW, present = ['RetroArch_aarch64.apk'] } = {}) {
    const log = logger();
    const assetRepository = {
      getEngineResource: vi.fn(), getRomResource: vi.fn(), getArtResource: vi.fn(), getSystemLogoResource: vi.fn(),
      describeHandheldFile: vi.fn(async ({ file }) => (present.includes(file) ? { bytes: 12, sha256: 'ab'.repeat(32) } : null)),
      getHandheldFileResource: vi.fn(() => ({ size: 12 })),
    };
    const saveRepository = {
      getSaveResource: vi.fn(), storeSaveArtifact: vi.fn(), deleteSave: vi.fn(),
      getStateResource: vi.fn(), storeStateArtifact: vi.fn(), deleteState: vi.fn(), listUsers: vi.fn(),
    };
    const svc = new EmulatorResourceService({
      assetRepository, saveRepository, loadConfig: () => ({}), resolveGameRules: () => null,
      readHandheldConfig: () => raw, logger: log,
    });
    return { svc, log, assetRepository };
  }

  it('adds size and digest and leaves out an app whose file is missing', async () => {
    const { svc, log, assetRepository } = service();
    const manifest = await svc.getHandheldManifest();
    expect(manifest.runners).toHaveLength(1);
    expect(manifest.runners[0].apps).toEqual([{
      package: 'com.retroarch.aarch64', abi: 'arm64-v8a', version: '1.22.2', file: 'RetroArch_aarch64.apk',
      bytes: 12, sha256: 'ab'.repeat(32),
    }]);
    expect(assetRepository.describeHandheldFile).toHaveBeenCalledWith({ runner: 'retroarch', file: 'RetroArch_ra32.apk' });
    expect(log.warn).toHaveBeenCalledWith('emulator.handheld.app_missing', expect.objectContaining({
      runner: 'retroarch', package: 'com.retroarch.ra32', file: 'RetroArch_ra32.apk',
    }));
  });

  it('is empty with no handheld.yml', async () => {
    const { svc, assetRepository } = service({ raw: null });
    expect(await svc.getHandheldManifest()).toEqual({ runners: [] });
    expect(assetRepository.describeHandheldFile).not.toHaveBeenCalled();
  });

  it('passes file reads through to the asset repository', () => {
    const { svc, assetRepository } = service();
    expect(svc.getHandheldFileResource({ runner: 'retroarch', file: 'x.apk' })).toEqual({ size: 12 });
    expect(assetRepository.getHandheldFileResource).toHaveBeenCalledWith({ runner: 'retroarch', file: 'x.apk' });
  });
});

describe('handheld presentation', () => {
  const PRES = {
    runners: { retroarch: { presentation: { dir: 'presentation', cores: { Snes9x: 'snes', 'Genesis Plus GX': 'genesis', 'bad/core': 'x', Mesen: '../nes' } } } },
  };

  it('keeps the presentation dir and the core-to-system map, dropping unsafe entries', () => {
    const log = logger();
    const [r] = normalizeHandheldConfig(PRES, { logger: log });
    expect(r.presentation).toEqual({ dir: 'presentation', cores: { Snes9x: 'snes', 'Genesis Plus GX': 'genesis' } });
    expect(log.warn).toHaveBeenCalledWith('emulator.handheld.presentation_core_dropped', { runner: 'retroarch', core: 'bad/core' });
    expect(log.warn).toHaveBeenCalledWith('emulator.handheld.presentation_core_dropped', { runner: 'retroarch', core: 'Mesen' });
    expect(normalizeHandheldConfig({ runners: { retroarch: { presentation: { dir: '../x' } } } }, { logger: log })[0].presentation).toBeNull();
  });

  it('accepts a presentation path with spaces in a segment and nothing that escapes', () => {
    expect(safePresentationPath('config/Genesis Plus GX/Genesis Plus GX.cfg')).toBe('config/Genesis Plus GX/Genesis Plus GX.cfg');
    for (const bad of ['../x', 'a/../b', '/abs', 'a//b', '.hidden', 'a/.hidden', '', 'a\\b', 'a\nb']) {
      expect(safePresentationPath(bad)).toBeNull();
    }
  });

  it('computes each core viewport for the screen, landscape, and lists files with digests', async () => {
    const assetRepository = {
      getEngineResource: vi.fn(), getRomResource: vi.fn(), getArtResource: vi.fn(), getSystemLogoResource: vi.fn(),
      listHandheldTree: vi.fn(() => ['config/Snes9x/Snes9x.cfg', 'overlays/../x', 'shaders_glsl/crt/crt-pi-curved.glslp']),
      describeHandheldFile: vi.fn(async () => ({ bytes: 3, sha256: 'cd'.repeat(32) })),
    };
    const saveRepository = {
      getSaveResource: vi.fn(), storeSaveArtifact: vi.fn(), deleteSave: vi.fn(),
      getStateResource: vi.fn(), storeStateArtifact: vi.fn(), deleteState: vi.fn(), listUsers: vi.fn(),
    };
    const rect = { x: 21.51, y: 12.963, width: 56.979, height: 71.111 };
    const svc = new EmulatorResourceService({
      assetRepository, saveRepository, resolveGameRules: () => null, logger: logger(),
      loadConfig: () => ({ systems: { snes: { screen: rect }, genesis: { screen: null } } }),
      readHandheldConfig: () => PRES,
    });
    // Asked in portrait (1080x2340): computed for landscape.
    const p = await svc.getHandheldPresentation({ runner: 'retroarch', width: 1080, height: 2340 });
    expect(p.files.map((f) => f.path)).toEqual(['config/Snes9x/Snes9x.cfg', 'shaders_glsl/crt/crt-pi-curved.glslp']);
    expect(assetRepository.describeHandheldFile).toHaveBeenCalledWith({ runner: 'retroarch', file: 'presentation/config/Snes9x/Snes9x.cfg', nested: true });
    // No overlay to measure: the manifest's opening on a 16:9 bezel stands in.
    const opening = { x: 0.2151, y: 0.12963, width: 0.56979, height: 0.71111 };
    expect(p.viewports).toEqual({ Snes9x: pictureViewport({
      opening, layout: { aspect: 16 / 9, separateX: false, separateY: false },
      system: 'snes', native: nativeSize('snes'), screenW: 2340, screenH: 1080,
    }) });
    expect(await svc.getHandheldPresentation({ runner: 'other', width: 1, height: 1 })).toBeNull();
  });

  it('measures the opening from the overlay art the override names, once, and lays it out per screen', async () => {
    // A 32x18 bezel (16:9) with a see-through 16x12 opening at (8,3).
    const W = 32, H = 18;
    const data = Buffer.alloc(W * H * 4, 255);
    for (let y = 3; y < 15; y++) for (let x = 8; x < 24; x++) data[(y * W + x) * 4 + 3] = 0;
    const files = {
      'presentation/config/Gambatte/Gambatte.cfg': 'input_overlay = "{root}/overlays/gb/gb.cfg"\ninput_overlay_auto_scale = "true"\n',
      'presentation/overlays/gb/gb.cfg': 'overlays = 1\noverlay0_overlay = bezel.png\noverlay0_full_screen = true\n',
      'presentation/overlays/gb/bezel.png': 'png',
      // Its override has no auto-scale: RetroArch stretches the overlay to the screen.
      'presentation/config/mGBA/mGBA.cfg': 'input_overlay = "{root}/overlays/gb/gb.cfg"\n',
    };
    const assetRepository = {
      getEngineResource: vi.fn(), getRomResource: vi.fn(), getArtResource: vi.fn(), getSystemLogoResource: vi.fn(),
      listHandheldTree: vi.fn(() => Object.keys(files).map((k) => k.replace('presentation/', ''))),
      describeHandheldFile: vi.fn(async ({ file }) => ({ bytes: 3, sha256: file.length.toString(16).padStart(64, '0') })),
      readHandheldText: vi.fn(({ file }) => files[file] ?? null),
      readHandheldImage: vi.fn(async () => ({ width: W, height: H, data })),
    };
    const saveRepository = {
      getSaveResource: vi.fn(), storeSaveArtifact: vi.fn(), deleteSave: vi.fn(),
      getStateResource: vi.fn(), storeStateArtifact: vi.fn(), deleteState: vi.fn(), listUsers: vi.fn(),
    };
    const svc = new EmulatorResourceService({
      assetRepository, saveRepository, resolveGameRules: () => null, logger: logger(),
      loadConfig: () => ({ systems: { gb: { screen: { x: 1, y: 1, width: 1, height: 1 } }, gba: {} } }),
      readHandheldConfig: () => ({ runners: { retroarch: { apps: [], presentation: { dir: 'presentation', cores: { Gambatte: 'gb', mGBA: 'gba' } } } } }),
    });
    const opening = { x: 0.25, y: 3 / 18, width: 0.5, height: 12 / 18 };
    const p = await svc.getHandheldPresentation({ runner: 'retroarch', width: 1920, height: 1200 });
    expect(p.viewports.Gambatte).toEqual(pictureViewport({
      opening, layout: { aspect: 16 / 9, separateX: false, separateY: false },
      system: 'gb', native: nativeSize('gb'), screenW: 1920, screenH: 1200,
    }));
    // The 16:9 bezel letterboxed on the tablet: 960x720 opening at y 180 holds 5x the Game Boy.
    expect(p.viewports.Gambatte).toEqual({ custom_viewport_x: 0, custom_viewport_y: 0, custom_viewport_width: 800, custom_viewport_height: 720 });
    expect(p.viewports.mGBA).toEqual(pictureViewport({
      opening, layout: { aspect: 1.6, separateX: false, separateY: false },
      system: 'gba', native: nativeSize('gba'), screenW: 1920, screenH: 1200,
    }));
    await svc.getHandheldPresentation({ runner: 'retroarch', width: 2340, height: 1080 });
    expect(assetRepository.readHandheldImage).toHaveBeenCalledTimes(1);
    expect(assetRepository.readHandheldImage).toHaveBeenCalledWith({ runner: 'retroarch', file: 'presentation/overlays/gb/bezel.png', nested: true });
  });

  it('matches the game tablet: SNES at 1920x1200', () => {
    expect(viewport({ x: 21.51, y: 12.963, width: 56.979, height: 71.111 }, 1920, 1200))
      .toEqual({ custom_viewport_x: 0, custom_viewport_y: -18, custom_viewport_width: 1094, custom_viewport_height: 853 });
  });
});
