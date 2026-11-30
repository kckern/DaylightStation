/**
 * Equities and ETFs from Stooq's CSV quote endpoint (`symbol: spy.us`).
 * Stooq removed that endpoint (404 since 2026-11); kept so a config that still
 * names it fails as a logged poll error and goes stale, never silently.
 */
import { IQuoteProvider } from '../../../application/ports/IQuoteProvider.mjs';

const OPEN_WITHIN_MS = 30 * 60000;

export class StooqQuoteProvider extends IQuoteProvider {
  #fetch; #clock;
  constructor({ fetchImpl = globalThis.fetch, clock = () => Date.now() } = {}) { super(); this.#fetch = fetchImpl; this.#clock = clock; }
  get name() { return 'stooq'; }

  async quote(source) {
    const sym = encodeURIComponent(String(source.symbol || '').toLowerCase());
    const res = await this.#fetch(`https://stooq.com/q/l/?s=${sym}&f=sd2t2c&h&e=csv`);
    if (!res.ok) throw new Error(`stooq ${res.status}`);
    const [, row] = (await res.text()).trim().split('\n');
    const [, date, time, close] = String(row || '').split(',');
    const value = Number(close);
    if (!Number.isFinite(value)) throw new Error('stooq returned no price');
    const ageMs = this.#clock() - Date.parse(`${date}T${time}Z`);
    return { value, open: Number.isFinite(ageMs) ? ageMs < OPEN_WITHIN_MS : null, quoteDate: date };
  }
}

export default StooqQuoteProvider;
