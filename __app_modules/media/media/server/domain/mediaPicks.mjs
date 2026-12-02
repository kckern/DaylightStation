/**
 * Something for now — pure rules for the start page's picks (job 5 in
 * __docs/reference/media/media-app.md, "Jobs to be done").
 *
 * A handful of things the household already holds, each with ONE reason it
 * can state, the same all day: the choice is seeded by the local date (and the
 * household), so every visit that day sees the same picks in the same order.
 *
 * Reasons, taken in turn so one kind never fills the line:
 *   next       the next part of a series someone was in (one carry on did not show)
 *   favourite  a favourite nobody has played for 60 days
 *   added      added to the library this week, not played yet
 *   unwatched  a film (or a show) nobody has started
 *
 * No gateway call and no randomness beyond the date seed.
 *
 * @module domains/media/mediaPicks
 */

export const PICKS_DEFAULTS = Object.freeze({
  max: 5,
  favouriteQuietDays: 60,
  addedWithinDays: 7,
});

/** The order reasons are taken in, one each per turn. */
export const PICK_REASON_ORDER = Object.freeze(['next', 'favourite', 'added', 'unwatched']);

/** FNV-1a: a stable 32-bit hash of the seed text. */
function hash(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** mulberry32: a small seeded generator; the same seed gives the same sequence. */
export function seededRandom(seedText) {
  let a = hash(String(seedText ?? ''));
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A copy of `list` in an order fixed by `seed` (Fisher–Yates). */
export function seededShuffle(list, seed) {
  const out = [...(list || [])];
  const random = seededRandom(seed);
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** Every id an entry stands for: itself and its show/album/season. */
export function pickKeys(entry) {
  return [entry?.id, entry?.parentId, entry?.grandparentId].filter(Boolean);
}

/**
 * The one line that says why a pick is here.
 * @param {'next'|'favourite'|'added'|'unwatched'} code
 * @param {Object} entry - `seriesTitle` (next), `quietDays` (favourite), `type` (unwatched)
 */
export function reasonText(code, entry = {}) {
  switch (code) {
    case 'next':
      return entry.seriesTitle ? `Next in ${entry.seriesTitle}` : 'Next in a series you were watching';
    case 'favourite':
      return Number.isFinite(entry.quietDays)
        ? `A favourite, last played ${entry.quietDays} days ago`
        : 'A favourite, not played for a while';
    case 'added':
      return 'Added this week';
    case 'unwatched':
      return entry.type === 'show' ? 'Not started yet' : 'Not watched yet';
    default:
      return null;
  }
}

/**
 * Choose today's picks.
 * @param {{sources: {next?, favourite?, added?, unwatched?: Object[]}, exclude?: Set<string>,
 *          seed: string, max?: number}} input
 *   Entries: `{ id, kind, type, title, thumbnail, parentId?, grandparentId?, ... }`
 * @returns {Array<Object & {reason: {code: string, text: string}}>}
 */
export function choosePicks({ sources = {}, exclude = new Set(), seed, max = PICKS_DEFAULTS.max } = {}) {
  const queues = PICK_REASON_ORDER.map((code) => ({
    code,
    items: seededShuffle((sources[code] || []).filter((e) => e?.id), `${seed}|${code}`),
  }));
  const taken = new Set(exclude);
  const picks = [];
  let progressed = true;
  while (picks.length < max && progressed) {
    progressed = false;
    for (const queue of queues) {
      if (picks.length >= max) break;
      while (queue.items.length) {
        const entry = queue.items.shift();
        const keys = pickKeys(entry);
        if (keys.some((k) => taken.has(k))) continue;
        for (const k of keys) taken.add(k);
        picks.push({ ...entry, reason: { code: queue.code, text: reasonText(queue.code, entry) } });
        progressed = true;
        break;
      }
    }
  }
  return picks;
}

export default choosePicks;
