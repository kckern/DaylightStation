import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TalkAudioRendition } from './TalkAudioRendition.mjs';

const setup = () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'tar-'));
  fs.mkdirSync(path.join(base, 'video/readalong/talks/ldsgc/c'), { recursive: true });
  fs.writeFileSync(path.join(base, 'video/readalong/talks/ldsgc/c/12.mp4'), 'mp4');
  return base;
};

describe('TalkAudioRendition', () => {
  it('makes the m4a once, then serves the cached file', async () => {
    const base = setup();
    const run = vi.fn(async (args) => { fs.writeFileSync(args[args.length - 1], 'm4a'); });
    const logger = { info: vi.fn(), warn: vi.fn() };
    const r = new TalkAudioRendition({ mediaBasePath: base, run, logger });
    const [a, b] = await Promise.all([r.pathFor('ldsgc/c/12'), r.pathFor('ldsgc/c/12')]);
    expect(a).toBe(path.join(base, '_derived/talk-audio/ldsgc/c/12.m4a'));
    expect(b).toBe(a);
    expect(fs.readFileSync(a, 'utf8')).toBe('m4a');
    expect(run).toHaveBeenCalledTimes(1);
    const args = run.mock.calls[0][0];
    expect(args).toEqual(expect.arrayContaining(['-map', '0:a:0', '-vn', '-c:a', 'copy', '-movflags', '+faststart']));
    expect(args).toContain(path.join(base, 'video/readalong/talks/ldsgc/c/12.mp4'));
    expect(args[args.length - 1]).not.toBe(a); // written to a temp name, renamed into place
    expect(logger.info).toHaveBeenCalledWith('text.rendition.made', expect.objectContaining({ id: 'ldsgc/c/12', bytes: 3 }));
    await r.pathFor('ldsgc/c/12');
    expect(run).toHaveBeenCalledTimes(1);
    expect(fs.readdirSync(path.join(base, '_derived/talk-audio/ldsgc/c'))).toEqual(['12.m4a']);
  });

  it('remakes the m4a when the mp4 is newer than it', async () => {
    const base = setup();
    const run = vi.fn(async (args) => { fs.writeFileSync(args[args.length - 1], 'm4a'); });
    const r = new TalkAudioRendition({ mediaBasePath: base, run, logger: {} });
    const out = await r.pathFor('ldsgc/c/12');
    const old = new Date(Date.now() - 60_000);
    fs.utimesSync(out, old, old);
    await r.pathFor('ldsgc/c/12');
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('null for a talk with no video; throws and logs when ffmpeg fails, leaving no partial file', async () => {
    const base = setup();
    const logger = { info: vi.fn(), warn: vi.fn() };
    const r = new TalkAudioRendition({
      mediaBasePath: base,
      run: async (args) => { fs.writeFileSync(args[args.length - 1], 'part'); throw new Error('ffmpeg 1'); },
      logger,
    });
    expect(await r.pathFor('ldsgc/c/99')).toBeNull();
    await expect(r.pathFor('ldsgc/c/12')).rejects.toThrow('ffmpeg 1');
    expect(logger.warn).toHaveBeenCalledWith('text.rendition.failed', expect.objectContaining({ id: 'ldsgc/c/12', error: 'ffmpeg 1' }));
    expect(fs.readdirSync(path.join(base, '_derived/talk-audio/ldsgc/c'))).toEqual([]);
  });

  it('a failed build is not remembered: the next request tries again', async () => {
    const base = setup();
    let fail = true;
    const run = vi.fn(async (args) => {
      if (fail) throw new Error('busy');
      fs.writeFileSync(args[args.length - 1], 'm4a');
    });
    const r = new TalkAudioRendition({ mediaBasePath: base, run, logger: {} });
    await expect(r.pathFor('ldsgc/c/12')).rejects.toThrow('busy');
    fail = false;
    expect(await r.pathFor('ldsgc/c/12')).toBe(path.join(base, '_derived/talk-audio/ldsgc/c/12.m4a'));
  });

  it('refuses ids that leave the folder', async () => {
    const r = new TalkAudioRendition({ mediaBasePath: setup(), run: vi.fn(), logger: {} });
    for (const bad of ['../x', 'ldsgc/../../x', '/etc/passwd', 'ldsgc//12', 'a/b.c', '', 'ldsgc/c/12\0']) {
      await expect(r.pathFor(bad)).rejects.toThrow(TypeError);
    }
  });
});
