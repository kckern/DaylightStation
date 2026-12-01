/**
 * TextBrowseService: one level of the phone's Read along library (spec 8.2),
 * `GET /api/v1/text/browse/<path>` → the `text:<path>` level of the text: source
 * (TextCollectionAdapter), through the content catalog.
 *
 * Answers `{kind:'ok', level}` with the level in the browse shape
 * `{ id, title, kind, parents, items, total }`, `{kind:'not_found'}` for a path that is
 * no level, `{kind:'failed'}` (logged `text.browse.failed`) when it cannot be read.
 * Each answer is logged `text.browse.served {path, items, ms}` at debug (spec 14.2).
 *
 * Layer: APPLICATION. Depends on the content catalog gateway only.
 */
export class TextBrowseService {
  #catalog;
  #logger;
  #clock;

  /**
   * @param {object} deps
   * @param {{resolve: Function, getList: Function}} deps.contentCatalog
   * @param {object} [deps.logger]
   * @param {() => number} [deps.clock] - milliseconds, for the served time
   */
  constructor({ contentCatalog, logger = {}, clock = () => performance.now() } = {}) {
    if (!contentCatalog) throw new TypeError('TextBrowseService requires contentCatalog');
    this.#catalog = contentCatalog;
    this.#logger = logger || {};
    this.#clock = clock;
  }

  /** @param {string} path - the level's path below `text:` ("scripture/bom/alma") */
  async browse(path) {
    const started = this.#clock();
    const id = `text:${path}`;
    const resolution = this.#catalog.resolve(id);
    if (!resolution || resolution.source !== 'text') return { kind: 'not_found' };
    let list;
    try {
      list = await this.#catalog.getList(resolution, id);
    } catch (err) {
      this.#logger.warn?.('text.browse.failed', { path, error: String(err?.message ?? err) });
      return { kind: 'failed' };
    }
    if (!list || !Array.isArray(list.items)) return { kind: 'not_found' };
    const level = {
      id: list.id,
      title: list.title,
      kind: list.kind,
      parents: list.parents ?? [],
      items: list.items,
      total: list.total ?? list.items.length,
    };
    this.#logger.debug?.('text.browse.served', { path, items: level.items.length, ms: Math.round(this.#clock() - started) });
    return { kind: 'ok', level };
  }
}

export default TextBrowseService;
