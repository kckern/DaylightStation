import { useEffect, useMemo, useReducer } from 'react';
import { DaylightAPI } from '../../../lib/api.mjs';
import getLogger from '../../../lib/logging/Logger.js';

/**
 * The waveform's data on the review page (Task 13): the clips of the film in review that have peaks
 * (`peaksUrl`, from GET /:rk/clips), their peaks fetched as the strip's window reaches them and kept
 * for the visit. Mirrors the encoding in the server's clipPeaks.mjs (v1: one byte per 1/rate s, the
 * loudest sample of the bin, square-rooted); the frontend never imports server code.
 * Reference: __docs/reference/core/content-filter-review-page.md (Timing strip → Waveform).
 */

let _logger;
const logger = () => (_logger ||= getLogger().child({ component: 'content-filter-review-peaks' }));

let ratingKey = null;
let clipList = [];
/** peaksUrl -> segment (loaded) */
const loadedByUrl = new Map();
/** peaksUrl -> true while in flight or after a failure: either way it is not asked for again */
const asked = new Set();
const listeners = new Set();
const notify = () => listeners.forEach((l) => l());

export const reviewPeaks = {
  /** Called by useReviewClips on every load, and with (null, []) on leave (which forgets the visit). */
  setClips(rk, clips) {
    const same = rk === ratingKey;
    ratingKey = rk ? String(rk) : null;
    clipList = Array.isArray(clips) ? clips.filter((c) => c?.peaksUrl) : [];
    if (!same || !ratingKey) { loadedByUrl.clear(); asked.clear(); }
    notify();
  },
  clips: () => clipList,
  loaded: (url) => loadedByUrl.get(url) || null,
};

const unb64 = (s) => { const bin = atob(s); const out = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i); return out; };

/** The peaks JSON as a segment, or null when it is not version 1 or malformed. */
export function decodePeaks(json) {
  if (!json || json.v !== 1 || typeof json.peaks !== 'string') return null;
  const { start, end, rate } = json;
  if (![start, end, rate].every(Number.isFinite) || rate <= 0) return null;
  try { return { start, end, rate, peaks: unb64(json.peaks) }; } catch { return null; }
}

/** Where a segment's data ends. */
export const segmentEnd = (s) => s.start + s.peaks.length / s.rate;
export const overlaps = (s, from, to) => s.start < to && segmentEnd(s) > from;

/**
 * Per column of the window, the largest peak ÷ 255 within the column's slice of time, or -1 where
 * no segment has data.
 */
export function waveColumns(segments, from, to, columns) {
  const out = new Float32Array(columns).fill(-1);
  const step = (to - from) / columns;
  for (const s of segments) {
    if (!overlaps(s, from, to)) continue;
    const c0 = Math.max(0, Math.floor((s.start - from) / step));
    const c1 = Math.min(columns - 1, Math.ceil((segmentEnd(s) - from) / step));
    for (let c = c0; c <= c1; c++) {
      const t0 = from + c * step;
      const lo = Math.max(0, Math.floor((t0 - s.start) * s.rate + 1e-6));
      const hi = Math.min(s.peaks.length, Math.max(lo + 1, Math.ceil((t0 + step - s.start) * s.rate - 1e-6)));
      if (hi <= lo) continue;
      let max = 0;
      for (let i = lo; i < hi; i++) if (s.peaks[i] > max) max = s.peaks[i];
      const v = max / 255;
      if (v > out[c]) out[c] = v;
    }
  }
  return out;
}

/** The segments of the clips overlapping [from, to]; fetches each clip's peaks once. */
export function usePeaks(from, to, { api = DaylightAPI } = {}) {
  const [version, bump] = useReducer((n) => n + 1, 0);
  useEffect(() => { listeners.add(bump); return () => { listeners.delete(bump); }; }, []);
  useEffect(() => {
    for (const clip of clipList) {
      if (clip.start >= to || clip.end <= from || asked.has(clip.peaksUrl)) continue;
      asked.add(clip.peaksUrl);
      const rk = ratingKey;
      Promise.resolve().then(() => api(clip.peaksUrl)).then((json) => {
        if (rk !== ratingKey) return; // the film changed meanwhile
        const segment = decodePeaks(json);
        if (!segment) throw new Error('unreadable peaks');
        loadedByUrl.set(clip.peaksUrl, segment);
        logger().info('content-filter.review-peaks.loaded', { ratingKey: rk, name: clip.name, bins: segment.peaks.length });
        notify();
      }).catch((error) => {
        logger().warn('content-filter.review-peaks.load-failed', { ratingKey: rk, name: clip.name, error: error?.message });
      });
    }
  }, [from, to, api, version]);
  return useMemo(() => clipList
    .map((c) => loadedByUrl.get(c.peaksUrl))
    .filter((s) => s && overlaps(s, from, to))
    .sort((a, b) => a.start - b.start),
  // eslint-disable-next-line react-hooks/exhaustive-deps
  [from, to, version]);
}
