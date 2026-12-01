import { describe, it, expect } from 'vitest';
import { peaksFromPcm, encodePeaks, checkPeaks, peaksFileName, PEAKS_PER_SEC, PEAK_SAMPLE_RATE, PEAKS_MAX_CHARS } from './clipPeaks.mjs';

const pcm = (n, set = {}) => {
  const b = Buffer.alloc(n * 2);
  for (const [i, v] of Object.entries(set)) b.writeInt16LE(v, Number(i) * 2);
  return b;
};

describe('clip peaks', () => {
  it('has the agreed constants', () => {
    expect([PEAKS_PER_SEC, PEAK_SAMPLE_RATE, PEAKS_MAX_CHARS]).toEqual([200, 8000, 120000]);
  });

  it('gives zeros for silence, one value per 40 samples', () => {
    const p = peaksFromPcm(pcm(8000));
    expect(p).toBeInstanceOf(Uint8Array);
    expect(p.length).toBe(200);
    expect([...p].every((v) => v === 0)).toBe(true);
  });

  it('scales a full-scale sample to 255 in its own bin only', () => {
    const p = peaksFromPcm(pcm(8000, { 130: 32767 }));
    expect(p[3]).toBe(255);
    expect(p[2]).toBe(0);
    expect(p[4]).toBe(0);
  });

  it('uses the square root, so -20 dB reads about 81', () => {
    const p = peaksFromPcm(pcm(8000, { 5: 3277 }));
    expect(Math.abs(p[0] - 81)).toBeLessThanOrEqual(1);
  });

  it('counts the last partial bin', () => {
    expect(peaksFromPcm(pcm(8020)).length).toBe(201);
  });

  it('round-trips through encodePeaks and checkPeaks', () => {
    const peaks = Uint8Array.from([0, 1, 2, 255]);
    const body = encodePeaks({ start: 85, end: 116, rate: 200, peaks });
    expect(body).toMatchObject({ v: 1, start: 85, end: 116, rate: 200 });
    const back = checkPeaks(JSON.parse(JSON.stringify(body)), { start: 85, end: 116 });
    expect(Buffer.from(back.peaks, 'base64')).toEqual(Buffer.from(peaks));
  });

  it('refuses a bad body with a 400', () => {
    const ok = encodePeaks({ start: 85, end: 116, rate: 200, peaks: Uint8Array.from([1, 2, 3]) });
    const clip = { start: 85, end: 116 };
    for (const bad of [{ ...ok, v: 2 }, { ...ok, end: 117 }, { ...ok, start: 84 }, { ...ok, rate: 0 }, { ...ok, rate: 1001 }, { ...ok, rate: 2.5 }, { ...ok, peaks: '!!not base64!!' }, { ...ok, peaks: 'A'.repeat(PEAKS_MAX_CHARS + 4) }, null]) {
      expect(() => checkPeaks(bad, clip)).toThrow(expect.objectContaining({ status: 400 }));
    }
  });

  it('names the file beside the clip', () => {
    expect(peaksFileName('5-9_85-116.mp4')).toBe('5-9_85-116.mp4.peaks.json');
  });
});
