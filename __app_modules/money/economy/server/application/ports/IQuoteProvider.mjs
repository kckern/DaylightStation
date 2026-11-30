/**
 * One vendor that can quote a `kind: feed` price source. Each vendor's wire
 * format stays inside its adapter (adapters/market/quoteProviders/); the feed
 * picks a provider by the source's `provider:` name.
 *
 * name — the `provider:` value in config (e.g. 'yahoo').
 * quote(source) → Promise<{ value, open, quoteDate? }>
 *   `source` is the price source's config (symbol, pair, value, …). Throws
 *   with a short message when the vendor refuses or returns no usable price;
 *   the feed logs it and keeps the previous reading.
 */
export class IQuoteProvider {
  get name() { throw new Error('IQuoteProvider.name must be implemented'); }
  // eslint-disable-next-line no-unused-vars
  async quote(source) { throw new Error('IQuoteProvider.quote must be implemented'); }
}

export default IQuoteProvider;
