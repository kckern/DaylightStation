/**
 * Waveform peaks for a review clip: one byte per 5 ms of audio (the loudest sample in the bin,
 * square-rooted so quiet sound still shows), cut by the filter worker and stored beside the clip.
 * Pure: plain typed arrays, no Node imports.
 * Reference: __docs/reference/core/content-filter.md (Review clips).
 */

export const PEAKS_PER_SEC = 200;
export const PEAK_SAMPLE_RATE = 8000;
/** The base64 `peaks` string of one clip is at most this long (a 5-minute clip is 60 000 bins = 80 000 chars). */
export const PEAKS_MAX_CHARS = 120000;

const bad = (message) => Object.assign(new Error(message), { status: 400 });

/** @param {Uint8Array} pcm signed 16-bit little-endian mono */
export function peaksFromPcm(pcm, { sampleRate = PEAK_SAMPLE_RATE, rate = PEAKS_PER_SEC } = {}) {
  const per = Math.max(1, Math.round(sampleRate / rate));
  const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength - (pcm.byteLength % 2));
  const samples = view.byteLength / 2;
  const out = new Uint8Array(Math.ceil(samples / per));
  for (let b = 0; b < out.length; b++) {
    let max = 0;
    const end = Math.min(samples, (b + 1) * per);
    for (let i = b * per; i < end; i++) {
      const a = Math.abs(view.getInt16(i * 2, true));
      if (a > max) max = a;
    }
    out[b] = Math.min(255, Math.round(Math.sqrt(max / 32768) * 255));
  }
  return out;
}

export function encodePeaks({ start, end, rate, peaks }) {
  let bin = '';
  for (let i = 0; i < peaks.length; i += 8192) bin += String.fromCharCode(...peaks.subarray(i, i + 8192));
  return { v: 1, start, end, rate, peaks: btoa(bin) };
}

/** @returns {{ v: number, start: number, end: number, rate: number, peaks: string }} the body, checked */
export function checkPeaks(body, { start, end }) {
  if (!body || typeof body !== 'object') throw bad('peaks body required');
  if (body.v !== 1) throw bad('unsupported peaks version');
  if (body.start !== start || body.end !== end) throw bad('peaks are for another clip');
  if (!Number.isInteger(body.rate) || body.rate < 1 || body.rate > 1000) throw bad('bad peaks rate');
  const p = body.peaks;
  if (typeof p !== 'string' || p.length > PEAKS_MAX_CHARS || p.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(p)) throw bad('bad peaks data');
  return { v: 1, start, end, rate: body.rate, peaks: p };
}

export const peaksFileName = (clipName) => `${clipName}.peaks.json`;
