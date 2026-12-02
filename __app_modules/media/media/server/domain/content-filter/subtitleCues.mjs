/**
 * Subtitle cues: a film's text subtitles turned into a rough cue list (`source: subtitles`).
 * ops:docs/superpowers/specs/2026-12-01-content-filter-subtitle-to-cue-pipeline-design.md ("The cue shape")
 *
 * Pure. A word cue is one word-list hit with Jev's judgement of its use; a situation cue is
 * something a stretch of dialogue implies (violence, frightening, sex, alcohol or drugs). Both
 * stay on the subtitle clock at `srt-line` precision; refine fits that clock to the file.
 * Jev never removes a cue: an innocent or unjudged word stays, marked for review.
 */
import { SITUATION_GROUPS } from '../../../../../../shared/contracts/content-filter/categories.mjs';
import { HAND_SOURCE } from './householdFilm.mjs';

export const SUBTITLES_SOURCE = 'subtitles';

/**
 * A film started from its subtitles has no cue list until its run saves one: it stays listed (library,
 * review page, Start a filter's `reading`) while its latest subtitles run has one of these statuses.
 */
export const SUBTITLE_PENDING_STATUSES = Object.freeze(new Set(['queued', 'running', 'failed', 'interrupted']));

/** A subtitles run refuses to save over a cue list the film gained meanwhile (the command, the jobs). */
export const GAINED_EDL_TEXT = 'This film got a cue list while its subtitles were read; nothing was saved.';
const PRECISION = 'srt-line';

/** A cue list read from subtitles, rough (its source) or refined (its clock). */
export const isSubtitlesFilm = (edl) => edl?.source === SUBTITLES_SOURCE || edl?.timebase?.clock === SUBTITLES_SOURCE;

/** The pass's knobs; `household/content-filter/subtitle-pass.yml` may override any of them. */
export const SUBTITLE_PASS_DEFAULTS = Object.freeze({
  linesPerBatch: 12, overlap: 2, maxBatches: 150, maxLinesPerBatch: 40,
  minPresent: 0.6, minConfidence: 0.75, maxWordChecks: 300,
  timeoutMs: 20000, retries: 1, maxUnreadShare: 0.5, mergeGapSec: 5,
});

/** Knobs that are shares (0..1) or a time budget: a household value out of range keeps the default. */
const RANGE_KNOBS = Object.freeze({ minPresent: [0, 1], minConfidence: [0, 1], maxUnreadShare: [0, 1], timeoutMs: [1000, 120000] });

/** Knobs that count things: floored; under their minimum (1, or 0 for these) they are dropped. */
const COUNT_KNOBS = Object.freeze({ linesPerBatch: 1, overlap: 0, maxBatches: 1, maxLinesPerBatch: 1, maxWordChecks: 0, retries: 0 });

/** Ceilings on the knobs that set a film's Jev spend; a household value above one is clamped to it. */
const SPEND_CEILINGS = Object.freeze({ retries: 3, maxBatches: 300, maxWordChecks: 500, maxLinesPerBatch: 60 });

/**
 * The defaults with any finite number from the household file laid over them (known keys only).
 * Count knobs are floored to integers; one below its minimum keeps the default; spend knobs
 * are clamped to their ceilings; a share outside 0..1 or a timeout outside 1-120 s keeps the default.
 */
export function passConfig(doc) {
  const out = { ...SUBTITLE_PASS_DEFAULTS };
  for (const k of Object.keys(out)) {
    let v = doc?.[k];
    if (typeof v !== 'number' || !Number.isFinite(v)) continue;
    if (k in COUNT_KNOBS) { v = Math.floor(v); if (v < COUNT_KNOBS[k]) continue; }
    if (k in RANGE_KNOBS && (v < RANGE_KNOBS[k][0] || v > RANGE_KNOBS[k][1])) continue;
    if (k in SPEND_CEILINGS) v = Math.min(v, SPEND_CEILINGS[k]);
    out[k] = v;
  }
  return out;
}

/**
 * Line index ranges `[from, to)` for the situation pass, one Jev call each. A stretch is
 * `linesPerBatch` lines, longer when the film would need more than `maxBatches`; past
 * `maxLinesPerBatch` the film is refused. Stretches overlap by `overlap` lines, less when the
 * overlap alone would push the count past `maxBatches` (every line is always read).
 */
export function stretchesOf(lines, opts = {}) {
  // Missing or invalid knobs take the defaults (passConfig): a NaN size would never end the loop.
  const { linesPerBatch, overlap, maxBatches, maxLinesPerBatch } = passConfig(opts);
  const n = lines?.length || 0;
  if (!n) return [];
  const size = Math.max(linesPerBatch, Math.ceil(n / maxBatches));
  if (size > maxLinesPerBatch) throw new Error('too many subtitle lines');
  const count = (step) => (n <= size ? 1 : 1 + Math.ceil((n - size) / step));
  let o = Math.max(0, Math.min(overlap, size - 1));
  while (o > 0 && count(size - o) > maxBatches) o--;
  const step = size - o;
  if (!Number.isFinite(size) || !(step >= 1)) throw new Error(`bad stretch size ${size} (step ${step})`);
  const out = [];
  for (let from = 0; ; from += step) {
    const to = Math.min(from + size, n);
    out.push({ index: out.length, from, to });
    if (to >= n) break;
  }
  return out;
}

const evidenceOf = (line) => ({ at: line.start, text: line.text ?? '' });

/**
 * The mute cue for one word-list hit (`findWordHits`), with Jev's judgement of its use
 * (`SubtitleCueReview` item.jev) or null when Jev could not judge it. The cue always keeps the
 * list's category: the household's word list decides the effect, so Jev regrouping a word (say to
 * a group the profile lets play) can never unmute it. Jev's other group is kept as
 * `subtitles.jevGroup` for the parent to see.
 */
export function wordCue(hit, line, judgement, { minConfidence = SUBTITLE_PASS_DEFAULTS.minConfidence } = {}) {
  let judged = 'agree'; let jevGroup = null;
  if (!judgement) judged = 'unjudged';
  else if (judgement.category === 'none') judged = 'innocent';
  else if (judgement.category && judgement.category !== hit.group && (judgement.categoryConfidence ?? 0) >= minConfidence) {
    judged = 'differs';
    jevGroup = judgement.category;
  }
  const category = hit.category;
  return {
    id: hit.cueId, source: SUBTITLES_SOURCE, type: 'mute', channel: 'audio', category, label: hit.leaf,
    severity: judgement?.severity || hit.severity,
    in: hit.in, out: hit.out, precision: PRECISION,
    confidence: judgement ? (judgement.categoryConfidence ?? null) : null,
    evidence: line ? [evidenceOf(line)] : [],
    subtitles: { pass: 'words', judged, ...(jevGroup ? { jevGroup } : {}) },
  };
}

const NEIGHBOUR_GAP_SEC = 4;
const groupOf = (key) => SITUATION_GROUPS.find((g) => g.key === key) || null;
const groupOfCategory = (category) => SITUATION_GROUPS.find((g) => String(category || '').split('/')[0] === g.path) || null;

/**
 * A situation cue anchored on `lines[anchor]` (the stretch's lines): the anchor line plus each
 * neighbour in the stretch that sits within 4 s of it. Its category is the chosen leaf, or the
 * group's own path when the group has no leaves (or the leaf is not one of them).
 */
export function situationCue({ group, leaf = null, anchor, lines, probability }) {
  const g = groupOf(group);
  if (!g) throw new Error(`unknown situation group ${group}`);
  const a = lines[anchor];
  if (!a) throw new Error(`situation anchor ${anchor} is not a line of the stretch`);
  const span = [a];
  const prev = lines[anchor - 1]; const next = lines[anchor + 1];
  if (prev && a.start - prev.end <= NEIGHBOUR_GAP_SEC) span.unshift(prev);
  if (next && next.start - a.end <= NEIGHBOUR_GAP_SEC) span.push(next);
  const known = g.leaves && leaf && g.leaves[leaf];
  return {
    id: `sit${Math.round(a.start * 1000)}-${g.key}`, source: SUBTITLES_SOURCE, type: 'skip', channel: 'both',
    category: known ? leaf : g.path, label: known ? g.leaves[leaf] : g.label,
    in: Math.min(...span.map((l) => l.start)), out: Math.max(...span.map((l) => l.end)),
    precision: PRECISION, confidence: probability ?? null,
    evidence: span.map(evidenceOf),
    subtitles: { pass: 'situations' },
  };
}

const isSituation = (c) => c?.subtitles?.pass === 'situations';

/**
 * Same-group situation cues that overlap or sit within `mergeGapSec` become one: the union of
 * spans and evidence, the highest confidence, the leaf of the surest member, the earliest id.
 * Other cues pass through. Returned in time order.
 */
export function mergeSituations(cues, { mergeGapSec = SUBTITLE_PASS_DEFAULTS.mergeGapSec } = {}) {
  const byTime = (a, b) => a.in - b.in || a.out - b.out;
  const others = cues.filter((c) => !isSituation(c));
  const groups = new Map();
  for (const c of cues.filter(isSituation)) {
    const key = groupOfCategory(c.category)?.key ?? c.category;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(c);
  }
  const merged = [];
  for (const list of groups.values()) {
    let cur = null;
    for (const c of [...list].sort(byTime)) {
      if (cur && c.in <= cur.out + mergeGapSec) { cur = mergeTwo(cur, c); continue; }
      if (cur) merged.push(cur);
      cur = c;
    }
    if (cur) merged.push(cur);
  }
  return [...others, ...merged].sort(byTime);
}

/** The larger of the known confidences; null when neither is known. */
const maxKnown = (...v) => { const known = v.filter(Number.isFinite); return known.length ? Math.max(...known) : null; };

function mergeTwo(a, b) {
  const surer = (b.confidence ?? 0) > (a.confidence ?? 0) ? b : a;
  const seen = new Set();
  const evidence = [...a.evidence, ...b.evidence].sort((x, y) => x.at - y.at)
    .filter((e) => (seen.has(e.at) ? false : seen.add(e.at)));
  return {
    ...a, category: surer.category, label: surer.label,
    in: Math.min(a.in, b.in), out: Math.max(a.out, b.out),
    confidence: maxKnown(a.confidence, b.confidence),
    evidence,
  };
}

/**
 * The film's EDL from its subtitle pass. With no cues it is the household EDL of a film started
 * from scratch (project 1), with the subtitles noted in its header; otherwise a rough
 * `source: subtitles` cue list in time order.
 * @param {object} p
 * @param {{ total: number, read: number, failed: number }} p.stretches
 * @param {Array<{ in: number, out: number, reason?: string }>} p.unread - spans of stretches Jev did not answer,
 *   with why (`timeout`, `failed`, `malformed`) when the pass knows it
 */
export function subtitleEdl({ ratingKey, title = null, year = null, runtimeSec = null, stream = {}, lines = [], cues = [],
  stretches = { total: 0, read: 0, failed: 0 }, unread = [], words = null, linesPerBatch = SUBTITLE_PASS_DEFAULTS.linesPerBatch, model = null, at = null }) {
  const rk = String(ratingKey);
  const subtitles = {
    streamId: stream?.id ?? null, language: stream?.language ?? null, codec: stream?.codec ?? null, label: stream?.label ?? null,
    forced: !!stream?.forced, hearingImpaired: !!stream?.hearingImpaired,
    lines: lines?.length || 0,
    stretches: { total: stretches?.total ?? 0, read: stretches?.read ?? 0, failed: stretches?.failed ?? 0 },
    unread: (unread || []).map((u) => ({ in: u.in, out: u.out, ...(u.reason ? { reason: u.reason } : {}) })),
    // Whether the listed words were read (an English stream with English audio), and why not.
    words: words?.read === false ? { read: false, why: words.why ?? null } : { read: true, why: null },
    linesPerBatch, model, at,
  };
  const head = { contentId: `plex:${rk}`, title, year };
  if (!cues.length) {
    return { ...head, source: HAND_SOURCE, sourceRef: { ratingKey: rk }, runtimeUnalteredSec: runtimeSec, precision: 'ms', subtitles, cues: [] };
  }
  return {
    ...head, source: SUBTITLES_SOURCE, sourceRef: { ratingKey: rk }, runtimeUnalteredSec: runtimeSec, precision: PRECISION,
    subtitles, cues: [...cues].sort((a, b) => a.in - b.in || a.out - b.out),
  };
}
