/**
 * Review clips: short low-resolution copies of the film around each part of its review list, cut
 * ahead of time by the filter worker so stepping to a part in Admin review never waits on a live
 * Plex transcode (owner, 2026-11-30: "optimistically gather chunks around the cues in question").
 * Pure: which windows a film needs, what a clip file is called, and which rows a set of clips covers.
 * Reference: __docs/reference/core/content-filter-review-page.md (Review clips).
 */

/** Seconds of film kept before a part's `in` and after its `out` (the jump lead is 4 s; ← steps back 1-5 s). */
export const CLIP_PAD_BEFORE_SEC = 15;
export const CLIP_PAD_AFTER_SEC = 15;
/** Two windows closer than this become one clip. */
export const CLIP_MERGE_GAP_SEC = 10;
/** A longer window (a long scene) is cut as consecutive clips of at most this length. */
export const CLIP_MAX_SEC = 300;
/** At most this much film per title is clipped; the parts still to judge come first. */
export const CLIP_FILM_BUDGET_SEC = 40 * 60;
/** A row counts as covered when one clip holds its `in - lead` .. `out + tail`. */
export const CLIP_COVER_LEAD_SEC = 4;
export const CLIP_COVER_TAIL_SEC = 2;

const NAME = /^([0-9]+-[0-9x]+)_([0-9]+)-([0-9]+)\.mp4$/;

/** `<partId>-<size>_<start>-<end>.mp4`: whole seconds, the film copy it was cut from in front. */
export function clipFileName({ source, start, end }) {
  const src = String(source || '').replace(/[^0-9x-]/g, '');
  if (!/^[0-9]+-[0-9x]+$/.test(src)) throw new Error(`bad clip source: ${source}`);
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end <= start) throw new Error(`bad clip window: ${start}-${end}`);
  return `${src}_${start}-${end}.mp4`;
}

/** @returns {{ source: string, start: number, end: number }|null} */
export function parseClipFileName(name) {
  const m = NAME.exec(String(name || ''));
  if (!m) return null;
  const start = Number(m[2]); const end = Number(m[3]);
  return end > start ? { source: m[1], start, end } : null;
}

/** Sort and merge [start, end] spans that overlap or sit within `gap` of each other. */
function merge(spans, gap) {
  const out = [];
  for (const s of [...spans].sort((a, b) => a.start - b.start)) {
    const last = out.at(-1);
    if (last && s.start <= last.end + gap) last.end = Math.max(last.end, s.end);
    else out.push({ ...s });
  }
  return out;
}

/** Split a window into consecutive pieces of at most `max` seconds. */
function split({ start, end }, max) {
  const pieces = [];
  for (let a = start; a < end; a += max) pieces.push({ start: a, end: Math.min(end, a + max) });
  return pieces;
}

const rank = (r) => (r.acts === false ? 2 : r.verdict ? 1 : 0);

/**
 * The clip windows a review list needs, in whole seconds, merged and split.
 * Rows to judge first (acting, no verdict), then acting ones, then parts that play, up to `budget` seconds.
 * @param {{ in: number, out: number, acts?: boolean, verdict?: object|null }[]} rows
 * @param {{ budget?: number, padBefore?: number, padAfter?: number, gap?: number, max?: number }} [opts]
 * @returns {{ start: number, end: number }[]}
 */
export function clipWindows(rows, { budget = CLIP_FILM_BUDGET_SEC, padBefore = CLIP_PAD_BEFORE_SEC, padAfter = CLIP_PAD_AFTER_SEC,
  gap = CLIP_MERGE_GAP_SEC, max = CLIP_MAX_SEC } = {}) {
  const usable = (rows || []).filter((r) => Number.isFinite(r?.in) && Number.isFinite(r?.out) && r.out >= r.in);
  const ordered = usable.map((r, i) => ({ r, i })).sort((a, b) => rank(a.r) - rank(b.r) || a.r.in - b.r.in || a.i - b.i).map(({ r }) => r);
  let chosen = [];
  for (const r of ordered) {
    const span = { start: Math.max(0, Math.floor(r.in - padBefore)), end: Math.ceil(r.out + padAfter) };
    if (span.end <= span.start) continue;
    const next = merge([...chosen, span], gap);
    if (next.reduce((sum, s) => sum + (s.end - s.start), 0) > budget) continue;
    chosen = next;
  }
  return chosen.flatMap((w) => split(w, max));
}

/**
 * Is `row` held by clips end to end (with the jump lead before it and a little after)? Consecutive
 * clips count together, so a long scene cut in pieces is covered. A clip's name keeps the window
 * asked for even where the film ends sooner, so a part at the very end is covered too.
 */
export function rowCovered(row, clips) {
  const from = Math.max(0, row.in - CLIP_COVER_LEAD_SEC); const to = row.out + CLIP_COVER_TAIL_SEC;
  let reach = from;
  for (const c of [...(clips || [])].sort((a, b) => a.start - b.start)) {
    if (c.start > reach) break;
    reach = Math.max(reach, c.end);
    if (reach >= to) return true;
  }
  return false;
}

/**
 * The windows still to cut: those of the rows no clip covers (budget counted against what is kept).
 * @param {object[]} rows
 * @param {{ start: number, end: number }[]} clips - the clips kept for this film copy
 */
export function missingWindows(rows, clips, opts = {}) {
  const have = (clips || []).reduce((sum, c) => sum + (c.end - c.start), 0);
  const budget = Math.max(0, (opts.budget ?? CLIP_FILM_BUDGET_SEC) - have);
  const open = (rows || []).filter((r) => Number.isFinite(r?.in) && Number.isFinite(r?.out) && !rowCovered(r, clips));
  return clipWindows(open, { ...opts, budget });
}
