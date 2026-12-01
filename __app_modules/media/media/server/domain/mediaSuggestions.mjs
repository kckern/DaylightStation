/**
 * Start-page suggestions — pure rules (RQ-FIND-16, FIND.7a).
 *
 * Rows, in order: Favourites → Carry on. (The start page's "New" and "Usually
 * at this time" rows were removed on 2026-12-01: nobody opens the app asking
 * either question. Being new is one reason a pick is offered instead; see
 * mediaPicks.mjs.)
 *
 * Assembly: ≤ 12 per row, ≤ 24 in all, duplicates removed with precedence
 * favourites > carry on (an item also matches through its show/album),
 * nothing that is playing anywhere or was removed from the household list,
 * empty rows hidden. Nothing at all → `{ rows: [], empty: true }`. The page
 * shows as many whole tiles as fit and offers the rest under See all.
 *
 * @module domains/media/mediaSuggestions
 */

export const SUGGESTION_DEFAULTS = Object.freeze({
  perRow: 12,
  maxTotal: 24,
});

/** Every id an entry stands for: itself, its show/album/season, its continue part. */
function keysOf(entry) {
  return [entry.id, entry.parentId, entry.grandparentId, entry.continue?.contentId].filter(Boolean);
}

const ROWS = [
  { id: 'favourites', title: 'Favourites', field: 'favourites' },
  { id: 'carry-on', title: 'Carry on', field: 'carryOn' },
];

/**
 * @param {{favourites?, carryOn?: Object[], exclude?: Set<string>, perRow?: number, maxTotal?: number}} input
 *   Entries: `{ id, kind, type, title, thumbnail, parentId?, grandparentId?, continue? , ... }`
 * @returns {{rows: Array<{id, title, items}>, empty: boolean}}
 */
export function assembleSuggestions({
  favourites = [], carryOn = [],
  exclude = new Set(),
  perRow = SUGGESTION_DEFAULTS.perRow,
  maxTotal = SUGGESTION_DEFAULTS.maxTotal,
} = {}) {
  const source = { favourites, carryOn };
  const taken = new Map(); // key → the entry that holds it
  const rows = [];
  let total = 0;
  for (const def of ROWS) {
    const items = [];
    for (const entry of source[def.field] || []) {
      if (!entry?.id) continue;
      const keys = keysOf(entry);
      if (keys.some((k) => exclude.has(k))) continue;
      const holder = keys.map((k) => taken.get(k)).find(Boolean);
      if (holder) {
        // A dropped carry-on episode of a favourite show still says where to resume.
        if (!holder.continue && holder.kind === 'collection' && def.field === 'carryOn' && entry.id !== holder.id) {
          holder.continue = { contentId: entry.id, title: entry.title ?? null };
        }
        continue;
      }
      if (items.length >= perRow || total >= maxTotal) continue;
      const item = { ...entry };
      items.push(item);
      total += 1;
      for (const k of keysOf(item)) taken.set(k, item);
    }
    if (items.length) rows.push({ id: def.id, title: def.title, items });
  }
  return { rows, empty: rows.length === 0 };
}
