/** Exchange rates from frankfurter.app (`pair: USD/KRW`). No key. */
import { IQuoteProvider } from '../../../application/ports/IQuoteProvider.mjs';

export class FrankfurterFxProvider extends IQuoteProvider {
  #fetch;
  constructor({ fetchImpl = globalThis.fetch } = {}) { super(); this.#fetch = fetchImpl; }
  get name() { return 'frankfurter'; }

  async quote(source) {
    const [from, to] = String(source.pair || '').split('/');
    const res = await this.#fetch(`https://api.frankfurter.app/latest?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`);
    if (!res.ok) throw new Error(`frankfurter ${res.status}`);
    const j = await res.json();
    const value = Number(j?.rates?.[to]);
    if (!Number.isFinite(value)) throw new Error('frankfurter returned no rate');
    return { value, open: true, quoteDate: j?.date };
  }
}

export default FrankfurterFxProvider;
