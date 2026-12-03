// __capabilities/content-catalog/server/application/text/TextSearchIndex.mjs
/**
 * The words-in-the-text index (spec 10.4, 10.5; plan A14d): one TextIndex over the
 * default text version of every scripture volume (verse blocks), conference talks
 * (paragraphs; non-talks are not offered by the readalong adapter), hymns and poems
 * (stanzas).
 *
 * Built off the request path (the text: source's boot warm-up calls `build()`), from
 * document loaders the readalong and singalong adapters hand over. Loaders are read a
 * few at a time and the build yields to the event loop between documents, so no
 * stretch of it holds the loop for more than one document's parse and indexing. The
 * index answers from memory; a query never reads a file.
 *
 * Rebuilt when a collection's folders change: on a query, at most once a minute, the
 * adapters' signatures are compared with the ones the index was built from and a
 * rebuild starts in the background. The old index answers until the new one is done.
 * In-place edits of a file are not seen until a folder changes or a restart. A
 * collection that had documents and builds empty (a mount away) keeps its previous
 * documents (`text.index.kept-previous`).
 *
 * Layer: APPLICATION. Depends on the content source registry (injected) and the pure
 * domain TextIndex.
 */
import { TextIndex, foldWords } from '../../domain/text/TextIndex.mjs';
import { textKindOf } from '../../domain/text/textIds.mjs';

/**
 * `fn` over `items`, at most `limit` at once, answers in input order, each worker
 * yielding to the event loop before every item (the adapters' boundedMap, kept here so
 * the application layer imports no adapter).
 */
async function mapBounded(items, fn, { limit, yieldToLoop }) {
  const out = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next;
      next += 1;
      await yieldToLoop();
      out[i] = await fn(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

/** Documents read at once while building. */
const DOC_READS = 4;

/** Documents read before their blocks are added (insertion order is canonical order). */
const CHUNK = 32;

/** How often a query may look for changed folders. */
const CHECK_EVERY_MS = 60 * 1000;

/** The block types whose text is searched. Headings and notes are names, not text. */
const TEXT_BLOCKS = new Set(['verse', 'para', 'stanza']);

const blockText = (block) => (block?.lines || []).map(line => line?.text ?? '').join(' ');

const errorText = (error) => String(error?.message ?? error);

export class TextSearchIndex {
  #registry;
  #logger;
  #now;
  #checkEveryMs;
  #yieldToLoop;
  #heapUsed;
  /** @type {TextIndex|null} */
  #index = null;
  #signature = null;
  /** @type {Promise|null} */
  #building = null;
  #checkedAt = 0;
  #stats = null;

  /**
   * @param {object} deps
   * @param {{get: Function}} deps.registry - the content source registry
   * @param {object} [deps.logger]
   * @param {() => number} [deps.now] - wall clock in ms (for the change check)
   * @param {number} [deps.checkEveryMs]
   * @param {() => Promise<void>} [deps.yieldToLoop] - yield before document work
   * @param {() => number} [deps.heapUsed] - heap usage in bytes for build metrics
   */
  constructor({
    registry, logger = null, now = Date.now, checkEveryMs = CHECK_EVERY_MS,
    yieldToLoop = async () => {}, heapUsed = () => 0,
  } = {}) {
    if (!registry?.get) throw new TypeError('TextSearchIndex requires registry');
    this.#registry = registry;
    this.#logger = logger;
    this.#now = now;
    this.#checkEveryMs = checkEveryMs;
    this.#yieldToLoop = yieldToLoop;
    this.#heapUsed = heapUsed;
  }

  /** Whether an index has been built. */
  get ready() { return this.#index !== null; }

  /** The last build's `{collections, entries, docs, words, ms, bytes}`, or null. */
  get stats() { return this.#stats; }

  /**
   * Builds the index (one build at a time; a second call joins the first). The built
   * index replaces the previous one only when it holds something: an empty build (a
   * mount away) keeps the old index and is logged.
   * @returns {Promise<{collections: object, entries: number, ms: number, bytes: number}>}
   */
  build() {
    if (!this.#building) {
      this.#building = this.#build().finally(() => { this.#building = null; });
    }
    return this.#building;
  }

  /**
   * The blocks holding every word of the query, one per document (its best block),
   * exact phrases first. `[]` until the first build is done. May start a rebuild in the
   * background when a collection's folders changed (checked at most once a minute).
   * @param {string[]} words - folded query words
   * @param {{limit?: number, budgetMs?: number, now?: () => number}} [options]
   * The scan yields to the event loop about every 10 ms (TextIndex.query).
   * @returns {Promise<{hits: Array<{docId, kind, block, phrase, snippet, label}>, truncated: boolean}>}
   */
  async query(words, { limit = 20, budgetMs = 150, now = () => performance.now() } = {}) {
    this.#maybeRefresh();
    if (!this.#index) return { hits: [], truncated: false };
    const { hits, truncated } = await this.#index.query(words, { limit, budgetMs, now, onePerDoc: true });
    return { hits: hits.map(hit => ({ ...hit, kind: textKindOf(hit.docId) })), truncated };
  }

  // ---------------------------------------------------------------------------

  #sources() {
    const out = [];
    const readalong = this.#registry.get('readalong');
    if (typeof readalong?.textDocuments === 'function') out.push({ adapter: readalong, args: [] });
    const singalong = this.#registry.get('singalong');
    if (typeof singalong?.textDocuments === 'function') out.push({ adapter: singalong, args: ['hymn'] });
    return out;
  }

  /** The adapters' signatures joined (each may answer a promise), or null when none can say. */
  async #currentSignature() {
    const parts = await Promise.all(this.#sources().map(async ({ adapter, args }) => {
      try { return (await adapter.textSourcesSignature?.(...args)) ?? ''; } catch { return ''; }
    }));
    return parts.length ? parts.join('#') : null;
  }

  /** At most once a minute, in the background: rebuild when a source's signature changed. */
  #maybeRefresh() {
    if (!this.#index || this.#building) return;
    const now = this.#now();
    if (now - this.#checkedAt < this.#checkEveryMs) return;
    this.#checkedAt = now;
    this.#currentSignature().then((signature) => {
      if (signature && signature !== this.#signature && !this.#building) {
        this.#logger?.info?.('text.index.changed', {});
        this.build().catch(() => {});
      }
    }, () => {});
  }

  async #build() {
    const started = performance.now();
    const heapBefore = this.#heapUsed();
    const signature = await this.#currentSignature();
    const index = new TextIndex();
    const collections = { scripture: 0, talk: 0, hymn: 0, poem: 0 };
    let failed = 0;
    for (const { adapter, args } of this.#sources()) {
      let docs = [];
      try {
        docs = (await adapter.textDocuments(...args)) || [];
      } catch (error) {
        this.#logger?.warn?.('text.index.source-failed', { source: adapter.source, error: errorText(error) });
        continue;
      }
      for (let start = 0; start < docs.length; start += CHUNK) {
        const chunk = docs.slice(start, start + CHUNK);
        const loaded = await mapBounded(chunk, async (doc) => {
          try { return await doc.load(); } catch { failed += 1; return null; }
        }, { limit: DOC_READS, yieldToLoop: this.#yieldToLoop });
        for (let i = 0; i < chunk.length; i += 1) {
          const blocks = loaded[i];
          if (!Array.isArray(blocks)) continue;
          const kind = chunk[i].kind;
          let added = false;
          blocks.forEach((block, b) => {
            if (!TEXT_BLOCKS.has(block?.t)) return;
            const text = blockText(block);
            if (!foldWords(text).length) return;
            index.add(chunk[i].id, b, text, block.t === 'verse' ? block.n : null);
            added = true;
          });
          if (added && kind in collections) collections[kind] += 1;
          await this.#yieldToLoop();
        }
      }
    }
    // A collection that had documents and now has none is a mount away or a tree being
    // replaced, not a household without it: its previous documents are kept.
    const previous = this.#index;
    for (const kind of Object.keys(collections)) {
      if (collections[kind] > 0 || !previous || !(this.#stats?.collections?.[kind] > 0)) continue;
      const docs = new Set();
      previous.forEachEntry((docId, block, text, label) => {
        if (textKindOf(docId) !== kind) return;
        index.add(docId, block, text, label);
        docs.add(docId);
      });
      collections[kind] = docs.size;
      this.#logger?.warn?.('text.index.kept-previous', { kind, docs: docs.size });
    }
    const ms = Math.round(performance.now() - started);
    const bytes = Math.max(0, this.#heapUsed() - heapBefore);
    const stats = { collections, entries: index.size, docs: index.docs, words: index.words, ms, bytes, failed };
    if (!index.size) {
      this.#logger?.warn?.('text.index.empty', { ms, failed });
      return stats;
    }
    this.#index = index;
    this.#signature = signature;
    this.#checkedAt = this.#now();
    this.#stats = stats;
    this.#logger?.info?.('text.index.built', stats);
    return stats;
  }
}

export default TextSearchIndex;
