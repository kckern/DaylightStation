/**
 * Feed quotes for price sources of kind `feed` (spec §5); implements the
 * market's IMarketQuotes port. Polls only the sources that live config
 * references, caches the last good reading, and never invents one: a failed
 * poll leaves the old reading to age out and go stale (the market then refuses
 * offers that depend on it).
 *
 * Vendors are IQuoteProvider adapters in ./quoteProviders/, chosen by each
 * source's `provider:` (config price_sources.<id>.provider):
 *   yahoo       equities/ETFs, `symbol: SPY`
 *   stooq       equities/ETFs, `symbol: spy.us` (endpoint removed 2026-11)
 *   frankfurter FX, `pair: USD/KRW`
 *   static      `value:` (for tests and household-defined pegs)
 * This class owns only the polling, the cache and staleness.
 */
import { IMarketQuotes } from '../../application/ports/IMarketQuotes.mjs';
import { YahooChartQuoteProvider } from './quoteProviders/YahooChartQuoteProvider.mjs';
import { StooqQuoteProvider } from './quoteProviders/StooqQuoteProvider.mjs';
import { FrankfurterFxProvider } from './quoteProviders/FrankfurterFxProvider.mjs';
import { StaticQuoteProvider } from './quoteProviders/StaticQuoteProvider.mjs';

export const defaultQuoteProviders = ({ fetchImpl = globalThis.fetch, clock = () => Date.now() } = {}) => [
  new YahooChartQuoteProvider({ fetchImpl, clock }),
  new StooqQuoteProvider({ fetchImpl, clock }),
  new FrankfurterFxProvider({ fetchImpl }),
  new StaticQuoteProvider(),
];

export class MarketQuoteFeed extends IMarketQuotes {
  #getConfig; #providers; #logger; #values = {}; #timer = null; #clock;

  constructor({ getConfig, fetchImpl = globalThis.fetch, providers = null, logger = null, clock = () => Date.now() }) {
    super();
    this.#getConfig = getConfig; this.#logger = logger; this.#clock = clock;
    this.#providers = new Map((providers || defaultQuoteProviders({ fetchImpl, clock })).map((p) => [p.name, p]));
  }

  snapshot() { return this.#values; }

  #feeds() {
    const src = this.#getConfig()?.config?.price_sources || {};
    return Object.entries(src).filter(([, s]) => s.kind === 'feed');
  }

  async pollOnce() {
    // An off market reaches out to nobody.
    if ((this.#getConfig()?.config?.mode ?? 'off') === 'off') return this.#values;
    for (const [id, s] of this.#feeds()) {
      try {
        const provider = this.#providers.get(s.provider);
        if (!provider) throw new Error(`unknown feed provider ${s.provider}`);
        const q = await provider.quote(s);
        if (q && Number.isFinite(q.value)) this.#values[id] = { ...q, at: this.#clock() };
      } catch (e) {
        this.#logger?.warn?.('economy.feed.poll-failed', { source: id, provider: s.provider, error: e.message });
      }
    }
    const now = this.#clock();
    for (const [id, s] of this.#feeds()) {
      const v = this.#values[id];
      if (!v || now - v.at > (s.max_age_ms ?? 15 * 60000)) this.#logger?.warn?.('economy.feed.stale', { source: id });
    }
    return this.#values;
  }

  start(everyMs = 5 * 60000) {
    if (this.#timer) return;
    // Started even while off (the mode can change without a restart);
    // each poll checks the mode first.
    this.pollOnce();
    this.#timer = setInterval(() => this.pollOnce(), everyMs);
    this.#timer.unref?.();
  }

  stop() { if (this.#timer) clearInterval(this.#timer); this.#timer = null; }
}
