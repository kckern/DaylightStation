import { describe, it, expect, vi } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import yaml from 'js-yaml';
import { runRefine } from '../../../__app_modules/media/media/cli/contentfilter/refineCommand.mjs';

// Final review 2026-11-30: a film whose cue source has no refined EDL ran the whole refine (hours of
// transcription) and only failed at the save. It is refused before any work.
describe('refine refuses a film with no refined EDL up front', () => {
  it.each([
    ['another source', { source: 'mcf', cues: [] }],
    ['a VideoSkip EDL with no skip file id', { source: 'videoskip', sourceRef: {}, cues: [] }],
  ])('%s', async (_n, edl) => {
    const root = mkdtempSync(path.join(tmpdir(), 'cf-refine-unnamed-'));
    const mediaFilterDir = path.join(root, 'media'); const dataFilterDir = path.join(root, 'data');
    mkdirSync(path.join(mediaFilterDir, 'edl'), { recursive: true });
    writeFileSync(path.join(mediaFilterDir, 'edl', '5.edl.yml'), yaml.dump(edl));
    const loadPlexConfig = vi.fn(() => ({ token: 't', host: 'h' }));
    const getJson = vi.fn(async () => ({}));
    await expect(runRefine({ rk: '5', flags: {}, args: [], dataFilterDir, mediaFilterDir, loadPlexConfig, getJson }))
      .rejects.toThrow(/needs a source id/);
    expect(loadPlexConfig).not.toHaveBeenCalled();
    expect(getJson).not.toHaveBeenCalled();
  });
});
