/**
 * Equities and ETFs from Yahoo Finance's v8 chart endpoint (`symbol: SPY`).
 * No key; not an official API, so it can change without notice. It refuses
 * requests without a User-Agent (429), so one is sent.
 */
import { IQuoteProvider } from '../../../application/ports/IQuoteProvider.mjs';

const OPEN_WITHIN_MS = 30 * 60000;

export class YahooChartQuoteProvider extends IQuoteProvider {
  #fetch; #clock;
  constructor({ fetchImpl = globalThis.fetch, clock = () => Date.now() } = {}) { super(); this.#fetch = fetchImpl; this.#clock = clock; }
  get name() { return 'yahoo'; }

  async quote(source) {
    const sym = encodeURIComponent(String(source.symbol || '').toUpperCase());
    const res = await this.#fetch(`https://query1.finance.yahoo.com/v8/finance/chart/${sym}?range=1d&interval=1d`, {
      headers: { 'User-Agent': 'market-quotes/1.0', Accept: 'application/json' },
    });
    if (!res.ok) throw new Error(`yahoo ${res.status}`);
    const meta = (await res.json())?.chart?.result?.[0]?.meta;
    const value = Number(meta?.regularMarketPrice);
    if (!Number.isFinite(value)) throw new Error('yahoo returned no price');
    const atMs = Number(meta?.regularMarketTime) * 1000;
    const ageMs = this.#clock() - atMs;
    return {
      value,
      open: Number.isFinite(ageMs) ? ageMs < OPEN_WITHIN_MS : null,
      quoteDate: Number.isFinite(atMs) ? new Date(atMs).toISOString().slice(0, 10) : undefined,
    };
  }
}

export default YahooChartQuoteProvider;
