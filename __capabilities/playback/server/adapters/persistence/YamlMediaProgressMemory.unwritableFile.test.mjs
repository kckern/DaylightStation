// @vitest-environment node
// 2026-11-27 18:36-19:09 PST: 128 workout progress writes failed with
// EACCES on household/media/memory/plex/14_fitness.yml — the file was briefly
// not the app's (a root-owned sync write), though its folder still was. An
// in-place write needs the FILE's permission; a staged write + rename needs
// only the folder's, so progress keeps saving whoever last wrote the file.
import { describe, test, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, chmodSync, readFileSync, readdirSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { YamlMediaProgressMemory } from './YamlMediaProgressMemory.mjs';
import { MediaProgress } from '../../../../content-catalog/server/domain/entities/MediaProgress.mjs';

describe('YamlMediaProgressMemory with a progress file it cannot open for writing', () => {
  let dir;
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  test('a save still lands, and leaves no staging file behind', async () => {
    dir = mkdtempSync(join(tmpdir(), 'progress-unwritable-'));
    mkdirSync(join(dir, 'plex'));
    const file = join(dir, 'plex', '14_fitness.yml');
    writeFileSync(file, 'plex:1:\n  playhead: 10\n  duration: 600\n');
    chmodSync(file, 0o444); // what the app sees when the file is not its own
    const memory = new YamlMediaProgressMemory({ basePath: dir });
    await memory.saveProgress(new MediaProgress({ contentId: 'plex:2', playhead: 42, duration: 600 }), 'plex/14_fitness');
    const text = readFileSync(file, 'utf8');
    expect(text).toContain('plex:2');
    expect(text).toContain('plex:1'); // the existing record is kept
    expect(readdirSync(join(dir, 'plex'))).toEqual(['14_fitness.yml']);
  });
});
