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

/** Resolves on the next turn of the event loop, after pending I/O callbacks. */
const defaultYield = () => new Promise(resolve => setImmediate(resolve));

/** Separator between two words in the original text: none needed beside an "&". */
const SEP = '[^\\p{L}\\p{N}]+';
const SEP_AMP = '[^\\p{L}\\p{N}]*';

/**
 * The query words as one phrase over the original text (what folding the text and
 * looking for the folded phrase would find, without folding every candidate):
 * apostrophes may sit inside words, "and" may be "&", words are whole.
 */
function phraseRegExp(words) {
  let body = wordPattern(words[0]);
  for (let i = 1; i < words.length; i += 1) {
    if (words[i] === 'and') {
      // "x and" or "x&" / "x & ".
      body += `(?:${SEP}and|${SEP_AMP}&)`;
    } else {
      // After an "&" no separator is needed ("rock&roll"); after a spelled "and", one is.
      const sep = words[i - 1] === 'and' ? `(?:(?<=&)${SEP_AMP}|${SEP})` : SEP;
      body += sep + wordPattern(words[i]);
    }
  }
  return new RegExp(`(?<![\\p{L}\\p{N}])${body}(?![\\p{L}\\p{N}])`, 'iu');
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
   * Every indexed block, in insertion order (to carry a collection into a new index).
   * @param {(docId: string, block: number, text: string, label: string|null) => void} fn
   */
  forEachEntry(fn) {
    for (let e = 0; e < this.#entryText.length; e += 1) {
      fn(this.#docIds[this.#entryDoc[e]], this.#entryBlock[e], this.#entryText[e], this.#entryLabel[e]);
    }
  }

  /**
   * The blocks holding every word of the query, exact phrases first, then scattered
   * words, each in insertion order. With `onePerDoc`, a document answers once, with
   * its best block (its first phrase hit, else its first block).
   *
   * The scan stops as soon as the answer cannot change: `limit` phrase hits found, or,
   * for a one-word query (no phrase possible), `limit` hits found. Past `budgetMs`
   * (measured with `now`) it stops and answers what it found with `truncated: true`.
   * Every `yieldEveryMs` it yields to the event loop (`yieldToLoop`), so a long scan
   * never holds the loop for more than about that long.
   *
   * A query of fewer than two words is the caller's to refuse (spec 10.4); this answers
   * any non-empty query.
   *
   * @param {string|string[]} query - text, or words already folded
   * @param {{limit?: number, budgetMs?: number, now?: () => number, onePerDoc?: boolean,
   *   yieldEveryMs?: number, yieldToLoop?: () => Promise<void>}} [options]
   * @returns {Promise<{hits: Array<{docId: string, block: number, phrase: boolean, snippet: string, label: string|null}>, truncated: boolean}>}
   */
  async query(query, {
    limit = 50, budgetMs = Infinity, now = () => 0, onePerDoc = false,
    yieldEveryMs = 10, yieldToLoop = defaultYield,
  } = {}) {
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
    let sliceStarted = started;
    const candidates = intersect(lists);
    const phraseRe = words.length > 1 ? phraseRegExp(words) : null;
    const phrase = [];
    const scattered = [];
    /** doc → its kept entry and whether that entry is a phrase hit */
    const bestOfDoc = onePerDoc ? new Map() : null;
    let truncated = false;
    for (let i = 0; i < candidates.length; i += 1) {
      if (i % BUDGET_STRIDE === BUDGET_STRIDE - 1) {
        const t = now();
        if (t - started > budgetMs) {
          truncated = true;
          break;
        }
        if (t - sliceStarted >= yieldEveryMs) {
          await yieldToLoop();
          sliceStarted = now();
        }
      }
      const entry = candidates[i];
      const isPhrase = phraseRe ? phraseRe.test(this.#entryText[entry]) : false;
      if (bestOfDoc) {
        const doc = this.#entryDoc[entry];
        const kept = bestOfDoc.get(doc);
        if (kept && (kept.phrase || !isPhrase)) continue;
        // A phrase hit replaces the doc's scattered one; the stale entry is dropped below.
        bestOfDoc.set(doc, { entry, phrase: isPhrase });
      }
      (isPhrase ? phrase : scattered).push(entry);
      // Enough phrase hits to fill the answer: nothing found later can make it in.
      if (phrase.length >= limit) break;
      // No phrase is possible: the first `limit` hits are the answer.
      if (!phraseRe && scattered.length >= limit) break;
    }
    const kept = bestOfDoc
      ? scattered.filter(entry => bestOfDoc.get(this.#entryDoc[entry]).entry === entry)
      : scattered;
    const phraseSet = new Set(phrase);
    const hits = [...phrase, ...kept].slice(0, limit).map((entry) => {
      const isPhrase = phraseSet.has(entry);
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
