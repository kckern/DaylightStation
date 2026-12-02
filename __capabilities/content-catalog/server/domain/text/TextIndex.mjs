// __capabilities/content-catalog/server/domain/text/TextIndex.mjs
/**
 * The words in the text (spec 10.4, 10.5): a word → postings map over text blocks (a
 * verse, a talk paragraph, a hymn or poem stanza). A query's words must all be in one
 * block; an exact phrase ranks above scattered words. "&" and "and" are one word, as
 * everywhere in search. Pure: no I/O, no clock of its own (the caller passes `now`).
 *
 * Entries are kept in insertion order (the caller adds in canonical order: scripture by
 * verse id, talks by conference and file number), and hits come back in that order
 * within each rank.
 */

const APOSTROPHES = /['‘’ʼ]/g;

/**
 * Text folded into words: lowercase, "&" as "and", apostrophes dropped ("Zion’s" is
 * "zions"), every other non-letter, non-digit a space. RelevanceScoringService folds
 * titles the same way.
 * @param {string} text
 * @returns {string[]}
 */
export function foldWords(text) {
  const s = String(text ?? '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(APOSTROPHES, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
  return s ? s.split(' ') : [];
}

/** Checked every this many candidates against the budget. */
const BUDGET_STRIDE = 128;

/** Longest snippet, in characters of the original text (ellipses not counted). */
const SNIPPET_CHARS = 60;

/** Characters kept before the first hit in a snippet. */
const SNIPPET_LEAD = 20;

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** A folded word as a pattern over the original text: apostrophes may sit between letters, "and" may be "&". */
function wordPattern(word) {
  if (word === 'and') return '(?:and|&)';
  return [...word].map(escapeRegExp).join("['‘’ʼ]?");
}

/**
 * Up to SNIPPET_CHARS of the original text around the first hit (the phrase, else the
 * first query word found), cut at word boundaries, "…" where text was cut.
 */
export function snippetOf(text, words, phrase) {
  const src = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!src) return '';
  const tryFind = (pattern) => {
    const re = new RegExp(`(?<![\\p{L}\\p{N}])${pattern}(?![\\p{L}\\p{N}])`, 'iu');
    const m = re.exec(src);
    return m ? m.index : -1;
  };
  let at = phrase ? tryFind(words.map(wordPattern).join('[^\\p{L}\\p{N}]+')) : -1;
  for (let i = 0; at < 0 && i < words.length; i += 1) at = tryFind(wordPattern(words[i]));
  if (at < 0) at = 0;
  if (src.length <= SNIPPET_CHARS) return src;
  let start = Math.max(0, at - SNIPPET_LEAD);
  let end = Math.min(src.length, start + SNIPPET_CHARS);
  if (end === src.length) start = Math.max(0, end - SNIPPET_CHARS);
  // Whole words only: move a cut inside a word to the next (start) or previous (end) space.
  if (start > 0) {
    const space = src.indexOf(' ', start);
    if (space >= 0 && space < at) start = space + 1;
  }
  if (end < src.length) {
    const space = src.lastIndexOf(' ', end);
    if (space > Math.max(start, at)) end = space;
  }
  const body = src.slice(start, end).trim();
  return `${start > 0 ? '…' : ''}${body}${end < src.length ? '…' : ''}`;
}

/** Sorted ascending number arrays intersected (smallest first). */
function intersect(lists) {
  const sorted = [...lists].sort((a, b) => a.length - b.length);
  let result = sorted[0];
  for (let k = 1; k < sorted.length && result.length; k += 1) {
    const other = sorted[k];
    const next = [];
    let j = 0;
    for (let i = 0; i < result.length; i += 1) {
      const v = result[i];
      while (j < other.length && other[j] < v) j += 1;
      if (j >= other.length) break;
      if (other[j] === v) next.push(v);
    }
    result = next;
  }
  return result;
}

export class TextIndex {
  /** @type {Map<string, number[]>} word → entry numbers, ascending */
  #postings = new Map();
  /** @type {string[]} */
  #docIds = [];
  /** @type {Map<string, number>} */
  #docNumber = new Map();
  /** entry → doc number */
  #entryDoc = [];
  /** entry → block index */
  #entryBlock = [];
  /** entry → original text */
  #entryText = [];
  /** entry → label (a verse number), or null */
  #entryLabel = [];

  /** Blocks indexed. */
  get size() { return this.#entryText.length; }

  /** Distinct documents indexed. */
  get docs() { return this.#docIds.length; }

  /** Distinct words. */
  get words() { return this.#postings.size; }

  /**
   * Index one block's text.
   * @param {string} docId - the item the block belongs to
   * @param {number} blockIndex - the block's index in the item's text blocks
   * @param {string} text - the block's text (its lines joined)
   * @param {string|null} [label] - returned with a hit (a verse number)
   */
  add(docId, blockIndex, text, label = null) {
    const words = foldWords(text);
    if (!words.length) return;
    let doc = this.#docNumber.get(docId);
    if (doc == null) {
      doc = this.#docIds.length;
      this.#docIds.push(docId);
      this.#docNumber.set(docId, doc);
    }
    const entry = this.#entryText.length;
    this.#entryDoc.push(doc);
    this.#entryBlock.push(blockIndex);
    this.#entryText.push(String(text));
    this.#entryLabel.push(label == null ? null : String(label));
    for (const word of words) {
      let list = this.#postings.get(word);
      if (!list) {
        list = [];
        this.#postings.set(word, list);
      }
      if (list[list.length - 1] !== entry) list.push(entry);
    }
  }

  /**
   * The blocks holding every word of the query, exact phrases first, then scattered
   * words, each in insertion order. With `onePerDoc`, a document answers once, with
   * its best block (its first phrase hit, else its first block). Past `budgetMs`
   * (measured with `now`) the scan stops and what was found is answered with
   * `truncated: true`.
   *
   * A query of fewer than two words is the caller's to refuse (spec 10.4); this answers
   * any non-empty query.
   *
   * @param {string|string[]} query - text, or words already folded
   * @param {{limit?: number, budgetMs?: number, now?: () => number, onePerDoc?: boolean}} [options]
   * @returns {{hits: Array<{docId: string, block: number, phrase: boolean, snippet: string, label: string|null}>, truncated: boolean}}
   */
  query(query, { limit = 50, budgetMs = Infinity, now = () => 0, onePerDoc = false } = {}) {
    const words = Array.isArray(query) ? query.flatMap(foldWords) : foldWords(query);
    const answer = (hits, truncated) => ({ hits, truncated });
    if (!words.length) return answer([], false);
    const lists = [];
    for (const word of new Set(words)) {
      const list = this.#postings.get(word);
      if (!list) return answer([], false);
      lists.push(list);
    }
    const started = now();
    const candidates = intersect(lists);
    const phraseText = words.join(' ');
    const phrase = [];
    const scattered = [];
    const bestOfDoc = new Map();
    let truncated = false;
    for (let i = 0; i < candidates.length; i += 1) {
      if (i % BUDGET_STRIDE === BUDGET_STRIDE - 1 && now() - started > budgetMs) {
        truncated = true;
        break;
      }
      const entry = candidates[i];
      const isPhrase = words.length > 1 && ` ${foldWords(this.#entryText[entry]).join(' ')} `.includes(` ${phraseText} `);
      if (onePerDoc) {
        const doc = this.#entryDoc[entry];
        const kept = bestOfDoc.get(doc);
        if (kept && (kept.phrase || !isPhrase)) continue;
        if (kept) scattered.splice(scattered.indexOf(kept.entry), 1);
        bestOfDoc.set(doc, { entry, phrase: isPhrase });
      }
      (isPhrase ? phrase : scattered).push(entry);
      // Enough phrase hits to fill the answer: scattered ones can never make it in.
      if (!onePerDoc && phrase.length >= limit) break;
    }
    const hits = [...phrase, ...scattered].slice(0, limit).map((entry) => {
      const isPhrase = phrase.includes(entry);
      return {
        docId: this.#docIds[this.#entryDoc[entry]],
        block: this.#entryBlock[entry],
        phrase: isPhrase,
        snippet: snippetOf(this.#entryText[entry], words, isPhrase),
        label: this.#entryLabel[entry],
      };
    });
    return answer(hits, truncated);
  }
}

export default TextIndex;
