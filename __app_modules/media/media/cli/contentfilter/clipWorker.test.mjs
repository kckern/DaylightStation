import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { execFileSync } from 'child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import os from 'os';
import path from 'path';
import { clipArgs, peakArgs, planCuts, selectedAudioIndex, runClipWorker, resolveClipFilm } from './clipWorker.mjs';

describe('clipArgs', () => {
  it('seeks both inputs alike and takes picture from the copy, sound from the film', () => {
    const a = clipArgs({ src: '/f.mkv', proxy: '/p.mkv', start: 85, end: 116, audio: 2, out: '/o.mp4' });
    expect(a.join(' ')).toContain('-ss 85 -t 31 -i /p.mkv -ss 85 -t 31 -i /f.mkv');
    expect(a.join(' ')).toContain('-map 0:V:0 -map 1:2?');
    expect(a).toContain('+faststart');
    expect(a.at(-1)).toBe('/o.mp4');
    expect(a).toContain('libx264');
  });
  it('copies the copy\'s picture as it is when it can', () => {
    const a = clipArgs({ src: '/f.mkv', proxy: '/p.mkv', copyVideo: true, start: 85, end: 116, out: '/o.mp4' }).join(' ');
    expect(a).toContain('-c:v copy');
    expect(a).not.toContain('libx264');
    // Never without a copy to take it from.
    expect(clipArgs({ src: '/f.mkv', copyVideo: true, start: 1, end: 2, out: '/o.mp4' }).join(' ')).toContain('libx264');
  });
  it('without a copy reads both from the film, first sound track when Plex names none', () => {
    const a = clipArgs({ src: '/f.mkv', start: 0, end: 19, out: '/o.mp4' }).join(' ');
    expect(a).toContain('-ss 0 -t 19 -i /f.mkv -map 0:V:0 -map 0:a:0?');
  });
});

describe('planCuts and the sound track', () => {
  it('cuts the missing windows, or the whole list when the film copy changed', () => {
    const job = { windows: [{ start: 1, end: 2 }], full: [{ start: 1, end: 2 }, { start: 5, end: 9 }], sources: ['7-100'] };
    expect(planCuts(job, '7-100')).toEqual({ cuts: job.windows, replaced: false });
    expect(planCuts(job, '8-200')).toEqual({ cuts: job.full, replaced: true });
    expect(planCuts({ ...job, sources: [] }, '8-200').cuts).toBe(job.windows);
  });
  it('picks the selected audio stream index', () => {
    expect(selectedAudioIndex({ Stream: [{ streamType: 1, index: 0 }, { streamType: 2, index: 1 }, { streamType: 2, index: 2, selected: true }] })).toBe(2);
    expect(selectedAudioIndex({ Stream: [{ streamType: 2, index: 3, default: true }] })).toBe(3);
    expect(selectedAudioIndex({})).toBeNull();
  });
});

describe('runClipWorker', () => {
  it('cuts each window, uploads it, reports the batch done and cleans up', async () => {
    const scratch = mkdtempSync(path.join(os.tmpdir(), 'cf-clipw-'));
    try {
      const api = {
        claimClips: vi.fn().mockResolvedValueOnce({ ratingKey: '42', windows: [{ start: 85, end: 116 }, { start: 885, end: 916 }], full: [], sources: [] }).mockResolvedValue(null),
        putClip: vi.fn(async () => ({ bytes: 3 })), putPeaks: vi.fn(async () => ({ ok: true })),
        clipsDone: vi.fn(async () => ({ ok: true })),
      };
      const run = vi.fn(async (args) => { writeFileSync(args.at(-1), 'abc'); });
      const log = vi.fn();
      await runClipWorker({ api, owner: 'w', scratch, run, runPcm: async () => Buffer.alloc(16000), log, sleep: async () => {}, ticks: 2,
        resolveFilm: async () => ({ src: '/f.mkv', proxy: null, audio: 1, source: '7-100' }) });
      expect(api.putClip.mock.calls.map((c) => c[1])).toEqual(['7-100_85-116.mp4', '7-100_885-916.mp4']);
      expect(api.putClip.mock.calls[0][3]).toBe('w');
      expect(api.clipsDone).toHaveBeenCalledWith('42', { owner: 'w', cut: 2, failed: 0, error: null });
      expect(log).toHaveBeenCalledWith('content-filter.clips.worker.cut', expect.objectContaining({ ratingKey: '42', name: '7-100_85-116.mp4' }));
      expect(execFileSync('ls', [scratch]).toString()).toBe('');
    } finally { rmSync(scratch, { recursive: true, force: true }); }
  });

  it('a failed cut is counted and the batch still finishes', async () => {
    const api = {
      claimClips: vi.fn().mockResolvedValueOnce({ ratingKey: '42', windows: [{ start: 1, end: 20 }], sources: [] }).mockResolvedValue(null),
      putClip: vi.fn(), clipsDone: vi.fn(async () => ({})),
    };
    await runClipWorker({ api, owner: 'w', scratch: os.tmpdir(), run: async () => { throw new Error('ffmpeg broke'); }, sleep: async () => {}, ticks: 1,
      resolveFilm: async () => ({ src: '/f.mkv', source: '7-100' }) });
    expect(api.putClip).not.toHaveBeenCalled();
    expect(api.clipsDone).toHaveBeenCalledWith('42', expect.objectContaining({ cut: 0, failed: 1, error: 'ffmpeg broke' }));
  });
});

describe('peakArgs', () => {
  it('seeks before the input and maps the given sound track, mono 8 kHz s16le to stdout', () => {
    const a = peakArgs({ src: '/f.mkv', start: 85, end: 116, audio: 2 }).join(' ');
    expect(a).toBe('-hide_banner -nostdin -v error -ss 85 -t 31 -i /f.mkv -map 0:2? -ac 1 -ar 8000 -f s16le -threads 2 -');
    expect(peakArgs({ src: '/f.mkv', start: 0, end: 4 }).join(' ')).toContain('-map 0:a:0?');
  });
});

describe('runClipWorker peaks', () => {
  const pcm = (start, end) => Buffer.alloc((end - start) * 8000 * 2, 1);
  const film = async () => ({ src: '/f.mkv', source: '7-100', audio: 1 });
  const mk = (claim, extra = {}) => ({
    api: { claimClips: vi.fn().mockResolvedValueOnce(claim).mockResolvedValue(null), putClip: vi.fn(async () => ({})), putPeaks: vi.fn(async () => ({ ok: true })), clipsDone: vi.fn(async () => ({})) },
    run: vi.fn(async (args) => { writeFileSync(args.at(-1), 'abc'); }),
    runPcm: vi.fn(async (args) => pcm(Number(args[args.indexOf('-ss') + 1]), Number(args[args.indexOf('-ss') + 1]) + Number(args[args.indexOf('-t') + 1]))),
    log: vi.fn(), ...extra,
  });
  const go = (m) => runClipWorker({ ...m, owner: 'w', scratch: os.tmpdir(), sleep: async () => {}, ticks: 1, resolveFilm: film });

  it('puts a clip, then its peaks: 200 bins a second', async () => {
    const m = mk({ ratingKey: '42', windows: [{ start: 85, end: 116 }], sources: [], peaks: [] });
    await go(m);
    expect(m.api.putPeaks).toHaveBeenCalledTimes(1);
    const [rk, name, body, owner] = m.api.putPeaks.mock.calls[0];
    expect([rk, name, owner]).toEqual(['42', '7-100_85-116.mp4', 'w']);
    expect(body).toMatchObject({ v: 1, start: 85, end: 116, rate: 200 });
    expect(Buffer.from(body.peaks, 'base64').length).toBe(200 * 31);
    expect(m.api.putClip.mock.invocationCallOrder[0]).toBeLessThan(m.api.putPeaks.mock.invocationCallOrder[0]);
    expect(m.log).toHaveBeenCalledWith('content-filter.clips.worker.peaks', expect.objectContaining({ ratingKey: '42', name: '7-100_85-116.mp4', bins: 6200 }));
    expect(m.api.clipsDone).toHaveBeenCalledWith('42', { owner: 'w', cut: 1, failed: 0, error: null });
  });

  it('a failed peaks cut is logged, never counted as a failed clip, and its name is reported', async () => {
    const m = mk({ ratingKey: '42', windows: [{ start: 85, end: 116 }], sources: [], peaks: [] }, { runPcm: vi.fn(async () => { throw new Error('no audio'); }) });
    await go(m);
    expect(m.api.putPeaks).not.toHaveBeenCalled();
    expect(m.log).toHaveBeenCalledWith('content-filter.clips.worker.peaks-failed', expect.objectContaining({ ratingKey: '42', name: '7-100_85-116.mp4', error: 'no audio' }));
    expect(m.api.clipsDone).toHaveBeenCalledWith('42', expect.objectContaining({ cut: 1, failed: 0, peaksFailed: ['7-100_85-116.mp4'] }));
  });

  it('makes the peaks the claim lists without cutting a clip', async () => {
    const m = mk({ ratingKey: '42', windows: [], sources: ['7-100'], peaks: [{ name: '7-100_100-140.mp4', start: 100, end: 140 }] });
    await go(m);
    expect(m.api.putClip).not.toHaveBeenCalled();
    expect(m.api.putPeaks.mock.calls.map((c) => c[1])).toEqual(['7-100_100-140.mp4']);
  });

  it('skips the claim\'s peaks when the film was replaced', async () => {
    const m = mk({ ratingKey: '42', windows: [], full: [{ start: 1, end: 5 }], sources: ['8-200'], peaks: [{ name: '8-200_100-140.mp4', start: 100, end: 140 }] });
    await go(m);
    expect(m.api.putPeaks.mock.calls.map((c) => c[1])).toEqual(['7-100_1-5.mp4']);
  });
});

describe('resolveClipFilm', () => {
  it('uses the cached 480p copy only when it fits the film', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'cf-clipr-'));
    try {
      writeFileSync(path.join(dir, '7-100-480p.mkv'), '');
      const deps = {
        metadata: async () => ({ Media: [{ Part: [{ id: 7, size: 100, file: '/x.mkv', Stream: [{ streamType: 2, index: 1, selected: true }] }] }] }),
        chooseSource: () => ({ src: '/local/x.mkv', kind: 'local' }),
        proxyDir: dir, proxyName: ({ partId, size }) => `${partId}-${size}-480p.mkv`, probe: async (p) => ({ p }),
      };
      expect(await resolveClipFilm('42', { ...deps, fit: () => ({ ok: true }), picture: async () => ({ codec: 'h264', pixFmt: 'yuv420p' }) }))
        .toEqual({ src: '/local/x.mkv', kind: 'local', proxy: path.join(dir, '7-100-480p.mkv'), copyVideo: true, audio: 1, source: '7-100' });
      expect((await resolveClipFilm('42', { ...deps, fit: () => ({ ok: true }), picture: async () => ({ codec: 'h264', pixFmt: 'yuv420p10le' }) })).copyVideo).toBe(false);
      expect((await resolveClipFilm('42', { ...deps, fit: () => ({ ok: false }) })).proxy).toBeNull();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

// The real cut: a synthetic film through ffmpeg, checked with ffprobe.
describe('clipArgs with ffmpeg', () => {
  let dir;
  beforeAll(() => { dir = mkdtempSync(path.join(os.tmpdir(), 'cf-clipff-')); });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  it('makes a 480p H.264/AAC MP4 of the window, from the copy and the film, re-encoded or copied', () => {
    const film = path.join(dir, 'film.mkv'); const proxy = path.join(dir, 'proxy.mkv'); const out = path.join(dir, 'clip.mp4');
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-threads', '2', '-f', 'lavfi', '-i', 'testsrc=size=1280x720:rate=24:duration=20', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=20',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', film]);
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-threads', '2', '-i', film, '-map', '0:v:0', '-an', '-vf', 'scale=-2:480', '-c:v', 'libx264', '-preset', 'ultrafast', proxy]);
    execFileSync('ffmpeg', clipArgs({ src: film, proxy, start: 5, end: 9, audio: 1, out }));
    const probe = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name,height:format=duration,format_name', '-of', 'json', out]).toString());
    expect(probe.streams.map((s) => s.codec_name).sort()).toEqual(['aac', 'h264']);
    expect(probe.streams.find((s) => s.codec_name === 'h264').height).toBe(480);
    expect(Number(probe.format.duration)).toBeGreaterThan(3.9);
    expect(Number(probe.format.duration)).toBeLessThan(4.2);
    // Copied: a keyframe every second in the copy, as videoProxy makes it; the same frame at clip 2 s as at film 7 s.
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-threads', '2', '-i', film, '-map', '0:v:0', '-an', '-vf', 'scale=-2:480', '-c:v', 'libx264', '-preset', 'ultrafast', '-bf', '0',
      '-force_key_frames', 'expr:gte(t,n_forced*1)', proxy]);
    const copied = path.join(dir, 'copied.mp4');
    execFileSync('ffmpeg', clipArgs({ src: film, proxy, copyVideo: true, start: 5, end: 9, audio: 1, out: copied }));
    const frame = (file, at) => execFileSync('ffmpeg', ['-v', 'error', '-threads', '2', '-ss', String(at), '-i', file, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'gray', '-']).toString('base64');
    expect(frame(copied, 2)).toBe(frame(proxy, 7));
  }, 90000);
});
