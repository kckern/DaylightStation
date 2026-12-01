import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TalkAudioRendition, InvalidTalkIdError, RenditionFailedRecentlyError } from './TalkAudioRendition.mjs';

const setup = (talks = ['12']) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'tar-'));
  fs.mkdirSync(path.join(base, 'video/readalong/talks/ldsgc/c'), { recursive: true });
  for (const n of talks) fs.writeFileSync(path.join(base, `video/readalong/talks/ldsgc/c/${n}.mp4`), 'mp4');
  return base;
};
const writeOut = async (args) => { fs.writeFileSync(args[args.length - 1], 'm4a'); };
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
const settle = () => new Promise(r => setTimeout(r, 20));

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

  it('a failure is remembered for an unchanged mp4: no new ffmpeg run until the mp4 changes or 10 minutes pass', async () => {
    const base = setup();
    let t = 1_000_000;
    let fail = true;
    const run = vi.fn(async (args) => {
      if (fail) throw new Error('busy');
      fs.writeFileSync(args[args.length - 1], 'm4a');
    });
    const r = new TalkAudioRendition({ mediaBasePath: base, run, logger: {}, now: () => t });
    await expect(r.pathFor('ldsgc/c/12')).rejects.toThrow('busy');
    await expect(r.pathFor('ldsgc/c/12')).rejects.toBeInstanceOf(RenditionFailedRecentlyError);
    expect(run).toHaveBeenCalledTimes(1);
    t += 4 * 60_000;
    const recent = await r.pathFor('ldsgc/c/12').then(() => null, e => e);
    expect(recent.code).toBe('RENDITION_FAILED_RECENTLY');
    expect(recent.retryAfterMs).toBe(6 * 60_000);
    t -= 4 * 60_000;

    t += 10 * 60_000; // the time has passed: tried again (and fails again)
    await expect(r.pathFor('ldsgc/c/12')).rejects.toThrow('busy');
    expect(run).toHaveBeenCalledTimes(2);
    await expect(r.pathFor('ldsgc/c/12')).rejects.toBeInstanceOf(RenditionFailedRecentlyError);

    fail = false; // a replaced mp4 is tried at once
    const later = new Date(Date.now() + 5_000);
    fs.utimesSync(path.join(base, 'video/readalong/talks/ldsgc/c/12.mp4'), later, later);
    expect(await r.pathFor('ldsgc/c/12')).toBe(path.join(base, '_derived/talk-audio/ldsgc/c/12.m4a'));
    expect(run).toHaveBeenCalledTimes(3);
  });

  it('runs at most two ffmpeg builds at once across talks; a third waits for a slot', async () => {
    const base = setup(['1', '2', '3']);
    const gates = [];
    const run = vi.fn(async (args) => {
      const d = deferred();
      gates.push(d);
      await d.promise;
      fs.writeFileSync(args[args.length - 1], 'm4a');
    });
    const r = new TalkAudioRendition({ mediaBasePath: base, run, logger: {} });
    const all = Promise.all(['1', '2', '3'].map(n => r.pathFor(`ldsgc/c/${n}`)));
    await settle();
    expect(run).toHaveBeenCalledTimes(2);
    gates[0].resolve();
    await settle();
    expect(run).toHaveBeenCalledTimes(3);
    gates[1].resolve();
    gates[2].resolve();
    expect(await all).toHaveLength(3);
  });

  it('a failed build gives its slot back: with one slot, a second talk builds after the first fails', async () => {
    const base = setup(['1', '2']);
    const run = vi.fn(async (args) => {
      if (args.includes(path.join(base, 'video/readalong/talks/ldsgc/c/1.mp4'))) throw new Error('ffmpeg 1');
      fs.writeFileSync(args[args.length - 1], 'm4a');
    });
    const r = new TalkAudioRendition({ mediaBasePath: base, run, logger: {}, maxBuilds: 1 });
    await expect(r.pathFor('ldsgc/c/1')).rejects.toThrow('ffmpeg 1');
    expect(await r.pathFor('ldsgc/c/2')).toBe(path.join(base, '_derived/talk-audio/ldsgc/c/2.m4a'));
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('removes temp files left by a killed build (older than the ffmpeg timeout), keeps fresh ones', async () => {
    const base = setup();
    const dir = path.join(base, '_derived/talk-audio/ldsgc/c');
    fs.mkdirSync(dir, { recursive: true });
    const old = path.join(dir, '12.m4a.999.tmp');
    const fresh = path.join(dir, '12.m4a.998.tmp');
    const other = path.join(dir, '13.m4a.997.tmp');
    for (const f of [old, fresh, other]) fs.writeFileSync(f, 'part');
    const past = new Date(Date.now() - 10 * 60_000);
    fs.utimesSync(old, past, past);
    fs.utimesSync(other, past, past);
    const r = new TalkAudioRendition({ mediaBasePath: base, run: writeOut, logger: {} });
    await r.pathFor('ldsgc/c/12');
    expect(fs.readdirSync(dir).sort()).toEqual(['12.m4a', '12.m4a.998.tmp', '13.m4a.997.tmp']);
  });

  it('a request arriving while another for the talk is still checking shares its whole answer', async () => {
    const base = setup();
    const stat = vi.fn(file => fs.promises.stat(file));
    const r = new TalkAudioRendition({ mediaBasePath: base, run: vi.fn(writeOut), logger: {}, stat });
    const src = path.join(base, 'video/readalong/talks/ldsgc/c/12.mp4');
    const [a, b] = await Promise.all([r.pathFor('ldsgc/c/12'), r.pathFor('ldsgc/c/12')]);
    expect(b).toBe(a);
    expect(stat.mock.calls.filter(([f]) => f === src)).toHaveLength(1);
  });

  it('a stat error other than missing is passed up, not taken as "no video"', async () => {
    const base = setup();
    const stat = async () => { throw Object.assign(new Error('EACCES: denied'), { code: 'EACCES' }); };
    const r = new TalkAudioRendition({ mediaBasePath: base, run: vi.fn(), logger: {}, stat });
    await expect(r.pathFor('ldsgc/c/12')).rejects.toThrow('EACCES');
  });

  it('refuses ids that leave the folder', async () => {
    const r = new TalkAudioRendition({ mediaBasePath: setup(), run: vi.fn(), logger: {} });
    for (const bad of ['../x', 'ldsgc/../../x', '/etc/passwd', 'ldsgc//12', 'a/b.c', '', 'ldsgc/c/12\0']) {
      const error = await r.pathFor(bad).then(() => null, e => e);
      expect(error).toBeInstanceOf(InvalidTalkIdError);
      expect(error).toBeInstanceOf(TypeError);
      expect(error.code).toBe('INVALID_TALK_ID');
    }
  });
});
