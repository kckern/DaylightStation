/**
 * The feed readings the market prices from. Implemented by the quote feed
 * adapter (adapters/market/MarketQuoteFeed) and injected by composition; the
 * market never names a vendor.
 *
 * snapshot() → { [sourceId]: { value, at, open, quoteDate? } }
 *   One entry per `kind: feed` price source that has had a good reading.
 *   `value` is the last good quote, `at` when it was read (ms), `open` whether
 *   the quote looked current (true), old enough to mean the market is closed
 *   (false) or unknown (null). A source with no reading is absent; the market
 *   then treats prices built on it as unavailable. Never invents a value.
 */
export class IMarketQuotes {
  snapshot() { throw new Error('IMarketQuotes.snapshot must be implemented'); }
}

export default IMarketQuotes;
