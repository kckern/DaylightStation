// Subtitle text → WebVTT. Pure functions (no I/O): the sidecar route hands
// these the subtitle file's text and serves what comes back.
//
//   SubRip (.srt)   timestamps "00:01:02,345" → "00:01:02.345", index lines
//                   kept as cue ids, <i>/<b>/<u> kept, <font> and {\an8} dropped
//   ASS / SSA       [Events] Dialogue lines → cues, text only (override tags
//                   {\...} dropped, \N → line break); styling and positioning
//                   are not carried
//   WebVTT          passed through (header ensured)
//
// The input format is sniffed from the text itself; the codec Plex reports is
// only a hint, because an embedded stream can come back as SubRip.

const BOM = /^﻿/;
const SRT_TIME = /(\d{1,3}):(\d{1,2}):(\d{1,2})(?:[,.](\d{1,3}))?/;
const SRT_TIMING = /^\s*(\d{1,3}:\d{1,2}:\d{1,2}(?:[,.]\d{1,3})?)\s*-->\s*(\d{1,3}:\d{1,2}:\d{1,2}(?:[,.]\d{1,3})?)/;

const pad = (n, w = 2) => String(n).padStart(w, '0');

/** Seconds → "HH:MM:SS.mmm". */
export function vttTimestamp(totalSeconds) {
  const ms = Math.max(0, Math.round(Number(totalSeconds) * 1000));
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  const s = Math.floor((ms % 60_000) / 1000);
  return `${pad(h)}:${pad(m)}:${pad(s)}.${pad(ms % 1000, 3)}`;
}

function srtSeconds(stamp) {
  const m = SRT_TIME.exec(stamp);
  if (!m) return null;
  const frac = m[4] ? Number(m[4].padEnd(3, '0')) / 1000 : 0;
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + frac;
}

/** Cue text that WebVTT will read as text: no "-->", no blank lines, no stray tags. */
function cleanCueText(text) {
  return text
    .replace(/\{\\[^}]*\}/g, '')                 // ASS-style tags some SRTs carry
    .replace(/<\/?font[^>]*>/gi, '')
    .replace(/<(\/?)([ibu])\s*>/gi, (_, close, tag) => `<${close}${tag.toLowerCase()}>`)
    .replace(/<(?!\/?[ibu]>)[^>]*>/gi, '')       // any other markup
    .replace(/--+>/g, '->')
    .split('\n').map((l) => l.trimEnd()).filter((l) => l.trim() !== '')
    .join('\n');
}

const normalizeNewlines = (text) => String(text ?? '').replace(BOM, '').replace(/\r\n?/g, '\n');

/** SubRip → WebVTT. */
export function srtToVtt(text) {
  const blocks = normalizeNewlines(text).split(/\n{2,}/);
  const cues = [];
  for (const block of blocks) {
    const lines = block.split('\n');
    const timingIndex = lines.findIndex((l) => SRT_TIMING.test(l));
    if (timingIndex < 0) continue;
    const [, a, b] = SRT_TIMING.exec(lines[timingIndex]);
    const start = srtSeconds(a);
    const end = srtSeconds(b);
    if (start == null || end == null || end <= start) continue;
    const body = cleanCueText(lines.slice(timingIndex + 1).join('\n'));
    if (!body) continue;
    const id = timingIndex > 0 ? lines[timingIndex - 1].trim() : '';
    cues.push({ id: /^\d+$/.test(id) ? id : '', start, end, text: body });
  }
  return buildVtt(cues);
}

function assSeconds(stamp) {
  const m = /^\s*(\d+):(\d{1,2}):(\d{1,2})(?:\.(\d{1,3}))?\s*$/.exec(stamp ?? '');
  if (!m) return null;
  const frac = m[4] ? Number(`0.${m[4]}`) : 0;
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + frac;
}

/** ASS / SSA → WebVTT, text only. */
export function assToVtt(text) {
  const lines = normalizeNewlines(text).split('\n');
  let inEvents = false;
  let format = null;
  const cues = [];
  for (const raw of lines) {
    const line = raw.trim();
    if (/^\[.*\]$/.test(line)) { inEvents = /^\[events\]$/i.test(line); continue; }
    if (!inEvents) continue;
    if (/^format\s*:/i.test(line)) {
      format = line.replace(/^format\s*:/i, '').split(',').map((f) => f.trim().toLowerCase());
      continue;
    }
    if (!/^dialogue\s*:/i.test(line)) continue;
    const fields = format ?? ['layer', 'start', 'end', 'style', 'name', 'marginl', 'marginr', 'marginv', 'effect', 'text'];
    const values = line.replace(/^dialogue\s*:/i, '').split(',');
    // Text is the last field and may itself contain commas.
    const head = values.slice(0, fields.length - 1).map((v) => v.trim());
    const rest = values.slice(fields.length - 1).join(',');
    const get = (name) => head[fields.indexOf(name)];
    const start = assSeconds(get('start'));
    const end = assSeconds(get('end'));
    if (start == null || end == null || end <= start) continue;
    const body = cleanCueText(rest
      .replace(/\{[^}]*\}/g, '')
      .replace(/\\[Nn]/g, '\n')
      .replace(/\\h/g, ' '));
    if (!body) continue;
    cues.push({ id: '', start, end, text: body });
  }
  cues.sort((x, y) => x.start - y.start || x.end - y.end);
  return buildVtt(cues);
}

function buildVtt(cues) {
  const out = ['WEBVTT', ''];
  for (const cue of cues) {
    if (cue.id) out.push(cue.id);
    out.push(`${vttTimestamp(cue.start)} --> ${vttTimestamp(cue.end)}`);
    out.push(cue.text, '');
  }
  return out.join('\n');
}

/** 'vtt' | 'ass' | 'srt' — from the text, with the codec as a tie-break. */
export function sniffSubtitleFormat(text, codecHint = null) {
  const head = normalizeNewlines(text).trimStart().slice(0, 4096);
  if (/^WEBVTT/.test(head)) return 'vtt';
  if (/^\[script info\]/i.test(head) || /^\s*dialogue\s*:/im.test(head) || /^\[events\]/im.test(head)) return 'ass';
  if (SRT_TIMING.test(head.split('\n').find((l) => l.includes('-->')) ?? '')) return 'srt';
  const hint = String(codecHint ?? '').toLowerCase();
  if (hint === 'ass' || hint === 'ssa') return 'ass';
  if (hint === 'webvtt' || hint === 'vtt') return 'vtt';
  return 'srt';
}

/**
 * Any supported subtitle text → WebVTT.
 * @returns {{ vtt: string, sourceFormat: 'vtt'|'ass'|'srt', cueCount: number }}
 */
export function toWebVtt(text, codecHint = null) {
  const sourceFormat = sniffSubtitleFormat(text, codecHint);
  let vtt;
  if (sourceFormat === 'vtt') {
    vtt = normalizeNewlines(text);
    if (!vtt.endsWith('\n')) vtt += '\n';
  } else {
    vtt = sourceFormat === 'ass' ? assToVtt(text) : srtToVtt(text);
  }
  const cueCount = (vtt.match(/-->/g) ?? []).length;
  return { vtt, sourceFormat, cueCount };
}

/** Subtitle file bytes → text: UTF-8 when it is valid UTF-8, else Windows-1252. */
export function decodeSubtitleBytes(bytes) {
  const buf = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes ?? []);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf).replace(BOM, '');
  } catch {
    return new TextDecoder('windows-1252').decode(buf);
  }
}
