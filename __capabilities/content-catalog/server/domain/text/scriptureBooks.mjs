// __capabilities/content-catalog/server/domain/text/scriptureBooks.mjs
// A scripture book's display title, shared by the text: library (TextCollectionAdapter)
// and the book row of search (ReadalongAdapter). Pure.
import { generateReference } from 'scripture-guide';

/** Words kept lower case inside a title made from a slug. */
const MINOR_WORDS = new Set(['of', 'and', 'the', 'to', 'in']);

/** "doctrine-and-covenants" → "Doctrine and Covenants". */
export function titleCase(name) {
  return String(name).split(/[-_ ]+/).filter(Boolean)
    .map((w, i) => (i > 0 && MINOR_WORDS.has(w) ? w : w[0].toUpperCase() + w.slice(1)))
    .join(' ');
}

/**
 * A book's title from its first verse ("Alma 1:1" → "Alma"), or from its slug when the
 * reference library has no proper name for it (it answers "solomon_s_song 1:1").
 */
export function bookTitle(verseId, slug) {
  let ref = null;
  try { ref = generateReference(Number(verseId)); } catch { ref = null; }
  const name = ref ? ref.replace(/\s+\d+:\d+(-\d+)?$/, '') : '';
  return name && !name.includes('_') ? name : titleCase(slug);
}
