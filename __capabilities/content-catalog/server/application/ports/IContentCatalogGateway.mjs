/** Semantic outbound contract for the heterogeneous content catalog. */
export class IContentCatalogGateway {
  resolve() { throw new Error('resolve must be implemented'); }
  resolveSource() { throw new Error('resolveSource must be implemented'); }
  hasSource() { throw new Error('hasSource must be implemented'); }
  getItem() { throw new Error('getItem must be implemented'); }
  /** getList(resolution, contentRef, {viewer, participantLaunchVersion}) forwards request context to a source. */
  getList() { throw new Error('getList must be implemented'); }
  /**
   * Optional: one `{ skip, take }` window of a container as `{ items, total }`,
   * or null when the source cannot page it (the caller then uses getList).
   */
  async getListPage() { return null; }
  resolvePlayables() { throw new Error('resolvePlayables must be implemented'); }
  resolveLaunchables() { throw new Error('resolveLaunchables must be implemented'); }
  sourceNames() { throw new Error('sourceNames must be implemented'); }
  sourcesFor() { throw new Error('sourcesFor must be implemented'); }
  resolveQueryScope() { throw new Error('resolveQueryScope must be implemented'); }
  /**
   * search(sourceName, query, options?) — `options.signal` cancels the
   * source's search (a client that moved on, a source past its deadline);
   * `options.onPartial({ items })` lets a source hand over an early batch.
   * Sources may ignore both.
   */
  search() { throw new Error('search must be implemented'); }
  progressNamespace() { throw new Error('progressNamespace must be implemented'); }
  describeItem() { throw new Error('describeItem must be implemented'); }
}

export function assertContentCatalogGateway(catalog) {
  const required = [
    'resolve', 'resolveSource', 'hasSource', 'getItem', 'getList',
    'resolvePlayables', 'resolveLaunchables', 'sourceNames', 'sourcesFor',
    'resolveQueryScope', 'search', 'progressNamespace', 'describeItem',
  ];
  for (const method of required) {
    if (typeof catalog?.[method] !== 'function') {
      throw new Error(`Content catalog gateway requires ${method}()`);
    }
  }
  return catalog;
}
