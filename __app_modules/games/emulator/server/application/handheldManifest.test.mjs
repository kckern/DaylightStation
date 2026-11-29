// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';
import { normalizeHandheldConfig } from './handheldManifest.mjs';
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
