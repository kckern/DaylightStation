import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, existsSync, readdirSync, utimesSync } from 'fs';
import os from 'os';
import path from 'path';
import { Readable } from 'stream';
import { ContentFilterClips } from './ContentFilterClips.mjs';
import { FilesystemReviewClipStore } from '../../../adapters/persistence/FilesystemReviewClipStore.mjs';

const mp4 = (bytes = 64) => { const b = Buffer.alloc(bytes); b.write('ftypisom', 4, 'latin1'); return b; };
const body = (buf) => Readable.from([buf]);

describe('ContentFilterClips', () => {
  let dir; let store; let logger; let rows; let t;
  const make = (opts = {}) => new ContentFilterClips({ store, rowsOf: async () => rows, logger, now: () => t, ...opts });
  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'cf-clips-'));
    store = new FilesystemReviewClipStore({ mediaDir: dir });
    logger = { info: vi.fn(), warn: vi.fn(), debug: vi.fn() };
    rows = [{ in: 100, out: 101 }, { in: 900, out: 901 }];
    t = 1_000_000;
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('queues the windows a film lacks, hands them to one worker, keeps what it sends', async () => {
    const clips = make();
    expect(await clips.want('42')).toEqual({ queued: true, windows: [{ start: 85, end: 116 }, { start: 885, end: 916 }] });
    expect((await clips.list('42')).pending).toBe(true);
    const claimed = clips.claim('w1');
    expect(claimed).toMatchObject({ ratingKey: '42', windows: [{ start: 85, end: 116 }, { start: 885, end: 916 }], sources: [] });
    expect(clips.claim('w2')).toBeNull();
    await clips.save('42', { owner: 'w1', name: '7-100_85-116.mp4' }, body(mp4()));
    await expect(clips.save('42', { owner: 'w2', name: '7-100_885-916.mp4' }, body(mp4()))).rejects.toMatchObject({ status: 409 });
    clips.done('42', { owner: 'w1', cut: 1 });
    expect(await clips.list('42')).toEqual({ clips: [{ name: '7-100_85-116.mp4', start: 85, end: 116, bytes: 64, peaks: false }], pending: false, peaksPending: false });
    expect(logger.info).toHaveBeenCalledWith('content-filter.clips.saved', expect.objectContaining({ ratingKey: '42', bytes: 64 }));
  });

  it('asks only for the uncovered rows, and nothing once all are covered and checked', async () => {
    const clips = make();
    await clips.want('42'); clips.claim('w');
    await clips.save('42', { owner: 'w', name: '7-100_85-116.mp4' }, body(mp4()));
    clips.done('42', { owner: 'w' });
    expect((await clips.want('42')).windows).toEqual([{ start: 885, end: 916 }]);
    clips.claim('w');
    await clips.save('42', { owner: 'w', name: '7-100_885-916.mp4' }, body(mp4()));
    // Clips without peaks still queue the film (the worker cuts the peaks); with them, nothing is asked.
    clips.done('42', { owner: 'w' });
    expect((await clips.want('42')).queued).toBe(true);
    clips.claim('w');
    for (const [start, end] of [[85, 116], [885, 916]]) {
      await clips.savePeaks('42', { owner: 'w', name: `7-100_${start}-${end}.mp4` }, { v: 1, start, end, rate: 200, peaks: 'AAAA' });
    }
    clips.done('42', { owner: 'w' });
    expect(await clips.want('42')).toEqual({ queued: false, windows: [] });
    // A while later the worker re-checks the film copy, even with nothing missing.
    t += 7 * 3600e3;
    expect(await clips.want('42')).toEqual({ queued: true, windows: [] });
    expect(clips.claim('w')).toMatchObject({ windows: [], sources: ['7-100'], full: [{ start: 85, end: 116 }, { start: 885, end: 916 }] });
  });

  it('a batch asked for again while cut goes out again after done', async () => {
    const clips = make();
    await clips.want('42'); clips.claim('w');
    t += 1000; rows = [...rows, { in: 2000, out: 2001 }];
    await clips.want('42', { reason: 'audit' });
    expect(clips.claim('other')).toBeNull();
    clips.done('42', { owner: 'w' });
    expect(clips.claim('w')?.windows).toContainEqual({ start: 1985, end: 2016 });
  });

  it('a claim the worker never finished is handed out again', async () => {
    const clips = make();
    await clips.want('42'); clips.claim('w1');
    t += 11 * 60e3;
    expect(clips.claim('w2')?.ratingKey).toBe('42');
  });

  it('a clip of another film copy replaces the old copy\'s clips', async () => {
    const clips = make();
    await clips.want('42'); clips.claim('w');
    await clips.save('42', { owner: 'w', name: '7-100_85-116.mp4' }, body(mp4()));
    await clips.save('42', { owner: 'w', name: '8-200_885-916.mp4' }, body(mp4()));
    expect(readdirSync(path.join(dir, 'content-filter', 'clips', '42'))).toEqual(['8-200_885-916.mp4']);
  });

  it('refuses a file that is not an MP4, leaving nothing behind', async () => {
    const clips = make();
    await clips.want('42'); clips.claim('w');
    await expect(clips.save('42', { owner: 'w', name: '7-100_85-116.mp4' }, body(Buffer.from('hello world!')))).rejects.toMatchObject({ status: 400 });
    expect(readdirSync(path.join(dir, 'content-filter', 'clips', '42'))).toEqual([]);
  });

  it('evicts the least recently used clips of other films over the cap', async () => {
    const clips = make({ maxBytes: 150 });
    rows = [{ in: 100, out: 101 }];
    for (const rk of ['1', '2']) {
      await clips.want(rk); clips.claim('w');
      await clips.save(rk, { owner: 'w', name: '7-100_85-116.mp4' }, body(mp4(64)));
      clips.done(rk, { owner: 'w' });
    }
    const old = new Date(Date.now() - 3600e3);
    utimesSync(path.join(dir, 'content-filter', 'clips', '1', '7-100_85-116.mp4'), old, old);
    await clips.want('3'); clips.claim('w');
    await clips.save('3', { owner: 'w', name: '9-1_85-116.mp4' }, body(mp4(64)));
    expect(existsSync(path.join(dir, 'content-filter', 'clips', '1', '7-100_85-116.mp4'))).toBe(false);
    expect(existsSync(path.join(dir, 'content-filter', 'clips', '2', '7-100_85-116.mp4'))).toBe(true);
    expect(await clips.fileOf('3', '9-1_85-116.mp4')).toMatch(/9-1_85-116\.mp4$/);
    expect(await clips.fileOf('3', '../x.mp4')).toBeNull();
  });

  it('a film with no list asks for nothing', async () => {
    rows = [];
    expect(await make().want('42')).toEqual({ queued: false, windows: [] });
  });

  describe('peaks', () => {
    const peaksBody = (start, end) => ({ v: 1, start, end, rate: 200, peaks: Buffer.from([1, 2, 3]).toString('base64') });
    const stored = async (clips) => {
      await clips.want('42'); clips.claim('w');
      await clips.save('42', { owner: 'w', name: '7-100_85-116.mp4' }, body(mp4()));
      return clips;
    };

    it('keeps peaks for the claimer only, for a stored clip only', async () => {
      const clips = await stored(make());
      await expect(clips.savePeaks('42', { owner: 'x', name: '7-100_85-116.mp4' }, peaksBody(85, 116))).rejects.toMatchObject({ status: 409 });
      await expect(clips.savePeaks('42', { owner: 'w', name: '7-100_885-916.mp4' }, peaksBody(885, 916))).rejects.toMatchObject({ status: 404 });
      await expect(clips.savePeaks('42', { owner: 'w', name: '7-100_85-116.mp4' }, peaksBody(85, 117))).rejects.toMatchObject({ status: 400 });
      expect(await clips.savePeaks('42', { owner: 'w', name: '7-100_85-116.mp4' }, peaksBody(85, 116))).toEqual({ ok: true });
      expect((await clips.list('42')).clips[0].peaks).toBe(true);
      expect(await clips.peaksFileOf('42', '7-100_85-116.mp4')).toMatch(/7-100_85-116\.mp4\.peaks\.json$/);
      expect(await clips.peaksFileOf('42', '7-100_885-916.mp4')).toBeNull();
      expect(logger.info).toHaveBeenCalledWith('content-filter.clips.peaks-saved', expect.objectContaining({ ratingKey: '42', name: '7-100_85-116.mp4', bins: 3 }));
    });

    it('queues a film whose clips are all there but lack peaks, and says which', async () => {
      const clips = make();
      rows = [{ in: 100, out: 101 }];
      await stored(clips);
      clips.done('42', { owner: 'w' });
      expect(await clips.want('42')).toEqual({ queued: true, windows: [] });
      expect(clips.claim('w')).toMatchObject({ ratingKey: '42', peaks: [{ name: '7-100_85-116.mp4', start: 85, end: 116 }] });
      await clips.savePeaks('42', { owner: 'w', name: '7-100_85-116.mp4' }, peaksBody(85, 116));
      clips.done('42', { owner: 'w' });
      expect(await clips.want('42')).toEqual({ queued: false, windows: [] });
    });

    it('is not pending while only peaks are queued: every clip is there, so "preparing clips" stays off', async () => {
      const clips = make();
      rows = [{ in: 100, out: 101 }];
      await stored(clips);
      clips.done('42', { owner: 'w' });
      expect(await clips.want('42')).toEqual({ queued: true, windows: [] });
      expect((await clips.list('42')).pending).toBe(false);
      expect((await clips.list('42')).peaksPending).toBe(true);
      rows = [{ in: 100, out: 101 }, { in: 900, out: 901 }];
      await clips.want('42');
      expect((await clips.list('42')).pending).toBe(true);
    });

    it('does not ask again for peaks the worker could not cut, until the recheck passes', async () => {
      const clips = make();
      await clips.want('42'); clips.claim('w');
      await clips.save('42', { owner: 'w', name: '7-100_85-116.mp4' }, body(mp4()));
      await clips.save('42', { owner: 'w', name: '7-100_885-916.mp4' }, body(mp4()));
      await clips.savePeaks('42', { owner: 'w', name: '7-100_885-916.mp4' }, peaksBody(885, 916));
      clips.done('42', { owner: 'w', cut: 2, peaksFailed: ['7-100_85-116.mp4'] });
      expect(await clips.want('42')).toEqual({ queued: false, windows: [] });
      t += 7 * 3600e3;
      expect((await clips.want('42')).queued).toBe(true);
      expect(clips.claim('w')).toMatchObject({ peaks: [{ name: '7-100_85-116.mp4', start: 85, end: 116 }] });
    });

    it('removes a clip\'s peaks with the clip', async () => {
      const clips = await stored(make());
      await clips.savePeaks('42', { owner: 'w', name: '7-100_85-116.mp4' }, peaksBody(85, 116));
      await store.remove('42', '7-100_85-116.mp4');
      expect(readdirSync(path.join(dir, 'content-filter', 'clips', '42'))).toEqual([]);
    });
  });
});
