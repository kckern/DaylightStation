import { afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import yaml from 'js-yaml';
import { FilesystemContentFilterRepository } from "../../../../../__app_modules/media/media/server/adapters/persistence/FilesystemContentFilterRepository.mjs";
import { IContentFilterRepository } from "../../../../../__app_modules/media/media/server/application/content-filter/ports/IContentFilterRepository.mjs";

describe('FilesystemContentFilterRepository', () => {
  let tmpRoot;

  afterEach(() => {
    if (tmpRoot) rmSync(tmpRoot, { recursive: true, force: true });
    tmpRoot = null;
  });

  function createRepository() {
    tmpRoot = mkdtempSync(path.join(tmpdir(), 'content-filter-repository-'));
    const householdDir = path.join(tmpRoot, 'household');
    const mediaDir = path.join(tmpRoot, 'media');
    mkdirSync(path.join(householdDir, 'content-filter', 'profiles'), { recursive: true });
    mkdirSync(path.join(householdDir, 'content-filter', 'overrides'), { recursive: true });
    mkdirSync(path.join(mediaDir, 'content-filter', 'edl'), { recursive: true });
    const logger = { warn: vi.fn() };
    return {
      householdDir,
      mediaDir,
      logger,
      repository: new FilesystemContentFilterRepository({ householdDir, mediaDir, logger }),
    };
  }

  it('extends the application repository port and reads from both roots', async () => {
    const { householdDir, mediaDir, repository } = createRepository();
    writeFileSync(
      path.join(mediaDir, 'content-filter', 'edl', '349222.edl.yml'),
      yaml.dump({ cues: [{ id: 'c1' }] }),
    );
    writeFileSync(
      path.join(householdDir, 'content-filter', 'profiles', 'family.yml'),
      yaml.dump({ name: 'family' }),
    );
    writeFileSync(
      path.join(householdDir, 'content-filter', 'overrides', '349222.yml'),
      yaml.dump({ source: 'manual' }),
    );

    expect(repository).toBeInstanceOf(IContentFilterRepository);
    await expect(repository.getEdl('349222')).resolves.toEqual({ cues: [{ id: 'c1' }] });
    await expect(repository.getProfile('family')).resolves.toEqual({ name: 'family' });
    await expect(repository.getOverride('349222')).resolves.toEqual({ source: 'manual' });
  });

  it('returns null for missing files and logs malformed YAML', async () => {
    const { mediaDir, logger, repository } = createRepository();
    await expect(repository.getEdl('missing')).resolves.toBeNull();
    writeFileSync(
      path.join(mediaDir, 'content-filter', 'edl', 'broken.edl.yml'),
      'cues: [unterminated',
    );

    await expect(repository.getEdl('broken')).resolves.toBeNull();
    expect(logger.warn).toHaveBeenCalledWith(
      'content-filter.read.error',
      expect.objectContaining({ error: expect.any(String) }),
    );
  });

  it('reads a refined EDL by the film\'s own EDL: VidAngel work and tag set, as before', async () => {
    const { mediaDir, repository } = createRepository();
    mkdirSync(path.join(mediaDir, 'content-filter', 'refined'), { recursive: true });
    writeFileSync(path.join(mediaDir, 'content-filter', 'refined', '12-345.edl.yml'), yaml.dump({ timebase: { clock: 'vidangel' }, cues: [] }));
    await expect(repository.getRefinedEdl({ source: 'vidangel', sourceRef: { workId: 12, tagSetId: 345 } })).resolves.toEqual({ timebase: { clock: 'vidangel' }, cues: [] });
    await expect(repository.getRefinedEdl({ sourceRef: { workId: 12, tagSetId: 345 } })).resolves.toEqual({ timebase: { clock: 'vidangel' }, cues: [] });
    await expect(repository.getRefinedEdl({ source: 'vidangel', sourceRef: { workId: 12, tagSetId: 999 } })).resolves.toBeNull();
  });

  it('reads and writes a VideoSkip film\'s refined EDL by its skip file', async () => {
    const { mediaDir, repository } = createRepository();
    const edl = { source: 'videoskip', sourceRef: { skipFileId: 362 } };
    await repository.saveRefinedEdl(edl, { timebase: { clock: 'videoskip' }, cues: [] });
    expect(existsSync(path.join(mediaDir, 'content-filter', 'refined', 'videoskip-362.edl.yml'))).toBe(true);
    await expect(repository.getRefinedEdl(edl)).resolves.toEqual({ timebase: { clock: 'videoskip' }, cues: [] });
  });

  it('has no refined EDL for unsafe or missing ids or another source, and refuses to write one', async () => {
    const { repository } = createRepository();
    await expect(repository.getRefinedEdl({ source: 'videoskip', sourceRef: { skipFileId: '../x' } })).resolves.toBeNull();
    await expect(repository.getRefinedEdl({ source: 'vidangel', sourceRef: { workId: '../x', tagSetId: 1 } })).resolves.toBeNull();
    await expect(repository.getRefinedEdl({})).resolves.toBeNull();
    await expect(repository.getRefinedEdl(null)).resolves.toBeNull();
    await expect(repository.saveRefinedEdl({ source: 'mcf' }, {})).rejects.toThrow(/no refined EDL/);
  });
});
