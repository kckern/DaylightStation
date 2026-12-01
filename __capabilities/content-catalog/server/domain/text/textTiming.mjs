// __capabilities/content-catalog/server/domain/text/textTiming.mjs
import { createHash } from 'node:crypto';

const TIMED = new Set(['verse', 'para', 'stanza']);

/** The indexes of the blocks that are read aloud and get a start (never headings or notes). */
export function timedIndexes(blocks) {
  const out = [];
  (blocks || []).forEach((b, i) => { if (TIMED.has(b?.t)) out.push(i); });
  return out;
}

/** A short hash of the blocks: changes when the text changes (anchors from an older text are dropped). */
export function textRev(blocks) {
  return createHash('sha1').update(JSON.stringify(blocks || [])).digest('hex').slice(0, 12);
}

/**
 * The cache key of a whole answer (HTTP ETag): changes when the text OR its timing
 * changes. Anchors are still validated against `textRev` alone (the answer's `rev`),
 * so a new anchor changes the ETag without invalidating the rev the phone holds.
 */
export function textEtag(rev, timing) {
  return createHash('sha1').update(`${rev}|${JSON.stringify(timing ?? null)}`).digest('hex').slice(0, 16);
}

/**
 * The route's `timing`. Home has no measured timings (no alignment job), so it answers
 * `estimated` (the phone estimates from lead-in/tail and the player's duration) or
 * `anchored` with one start per block (null where unknown).
 */
export function timingAnswer({ blocks, anchors, leadInMs = 0, tailMs = 0 }) {
  const base = { leadInMs: nonNegativeMs(leadInMs), tailMs: nonNegativeMs(tailMs) };
  if (!anchors?.length) return { source: 'estimated', ...base };
  const timed = new Set(timedIndexes(blocks));
  const starts = (blocks || []).map(() => null);
  for (const a of anchors) if (timed.has(a?.block)) starts[a.block] = a.positionMs;
  return { source: 'anchored', ...base, starts };
}

function nonNegativeMs(v) {
  return Number.isFinite(v) ? Math.max(0, Math.round(v)) : 0;
}

/** Adds one anchor: newest per block, older-rev anchors dropped, out-of-order refused. */
export function mergeAnchor(existing, anchor, { blocks, rev }) {
  if (!anchor || !Number.isInteger(anchor.block)) return { ok: false, why: 'not-timed' };
  if (anchor.rev !== rev) return { ok: false, why: 'rev' };
  if (!TIMED.has(blocks?.[anchor.block]?.t)) return { ok: false, why: 'not-timed' };
  if (!Number.isFinite(anchor.positionMs) || anchor.positionMs < 0) return { ok: false, why: 'position' };
  const kept = (existing || []).filter(a => a.rev === rev && a.block !== anchor.block);
  const next = [...kept, { block: anchor.block, positionMs: Math.round(anchor.positionMs), rev }].sort((a, b) => a.block - b.block);
  for (let i = 1; i < next.length; i++) if (next[i].positionMs <= next[i - 1].positionMs) return { ok: false, why: 'order' };
  return { ok: true, anchors: next };
}
