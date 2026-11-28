// Sidecar subtitles: the WebVTT the backend serves for a TEXT subtitle stream
// (GET /api/v1/proxy/plex/subtitles/:ratingKey/:streamId.vtt), drawn by the
// Player's own overlay (components/SubtitleOverlay.jsx) — not a <track>:
// hls.js and dash.js both manage the element's textTracks and switch off
// subtitle tracks they did not create. Pure functions only.

const TIMING = /^\s*((?:\d+:)?\d{1,2}:\d{1,2}\.\d{1,3})\s+-->\s+((?:\d+:)?\d{1,2}:\d{1,2}\.\d{1,3})/;

function seconds(stamp) {
  const parts = stamp.split(':');
  const last = Number(parts.pop());
  const m = Number(parts.pop() ?? 0);
  const h = Number(parts.pop() ?? 0);
  return h * 3600 + m * 60 + last;
}

/**
 * WebVTT text → cues sorted by start: `{ start, end, text }` (text keeps
 * <i>/<b>/<u>; line breaks are "\n"). NOTE/STYLE/REGION blocks are skipped.
 */
export function parseWebVtt(text) {
  const src = String(text ?? '').replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  if (!/^WEBVTT/.test(src)) return [];
  const cues = [];
  for (const block of src.split(/\n{2,}/).slice(1)) {
    const lines = block.split('\n');
    const i = lines.findIndex((l) => TIMING.test(l));
    if (i < 0) continue;
    if (/^(NOTE|STYLE|REGION)\b/.test(lines[0])) continue;
    const [, a, b] = TIMING.exec(lines[i]);
    const start = seconds(a);
    const end = seconds(b);
    const body = lines.slice(i + 1).join('\n').trim();
    if (!body || !(end > start)) continue;
    cues.push({ start, end, text: body });
  }
  cues.sort((x, y) => x.start - y.start || x.end - y.end);
  return cues;
}

/** The cues showing at `t` (content seconds), in start order. */
export function cuesAt(cues, t) {
  if (!Array.isArray(cues) || cues.length === 0 || !Number.isFinite(t)) return [];
  // Last cue starting at or before t.
  let lo = 0;
  let hi = cues.length - 1;
  let idx = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (cues[mid].start <= t) { idx = mid; lo = mid + 1; } else hi = mid - 1;
  }
  const out = [];
  // Overlapping cues are rare and short; look back a bounded distance.
  for (let k = idx; k >= 0 && k > idx - 8; k -= 1) {
    if (cues[k].end > t) out.unshift(cues[k]);
  }
  return out;
}

/**
 * One cue's text → lines of spans `{ text, i, b, u }` for rendering without
 * innerHTML. Unknown tags are dropped.
 */
export function cueSpans(text) {
  const state = { i: false, b: false, u: false };
  return String(text ?? '').split('\n').map((line) => {
    const spans = [];
    const re = /<(\/?)([ibu])>|<[^>]*>|([^<]+)/g;
    let m;
    while ((m = re.exec(line)) !== null) {
      if (m[3] != null) spans.push({ text: m[3].replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' '), ...state });
      else if (m[2]) state[m[2]] = m[1] !== '/';
    }
    return spans;
  });
}
