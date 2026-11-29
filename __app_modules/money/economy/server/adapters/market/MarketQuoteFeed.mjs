/**
 * Feed quotes for price sources of kind `feed` (spec §5). Polls only the
 * symbols that live config references, caches the last good reading, and
 * never invents one: a failed poll leaves the old reading to age out and go
 * stale (the market then refuses offers that depend on it).
 *
 * Providers (config price_sources.<id>.provider):
 *   stooq       equities/ETFs, `symbol: spy.us` (no key; CSV quote endpoint)
 *   frankfurter FX, `pair: USD/KRW`
 *   static      `value:` (for tests and household-defined pegs)
 */
export class MarketQuoteFeed {
  #getConfig; #fetch; #logger; #values = {}; #timer = null; #clock;

  constructor({ getConfig, fetchImpl = globalThis.fetch, logger = null, clock = () => Date.now() }) {
    this.#getConfig = getConfig; this.#fetch = fetchImpl; this.#logger = logger; this.#clock = clock;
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
        const q = await this.#quote(s);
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

  async #quote(s) {
    if (s.provider === 'static') return { value: s.value, open: true };
    if (s.provider === 'stooq') {
      const sym = encodeURIComponent(String(s.symbol || '').toLowerCase());
      const res = await this.#fetch(`https://stooq.com/q/l/?s=${sym}&f=sd2t2c&h&e=csv`);
      if (!res.ok) throw new Error(`stooq ${res.status}`);
      const [, row] = (await res.text()).trim().split('\n');
      const [, date, time, close] = row.split(',');
      const value = Number(close);
      if (!Number.isFinite(value)) throw new Error('stooq returned no price');
      const ageMs = this.#clock() - Date.parse(`${date}T${time}Z`);
      return { value, open: Number.isFinite(ageMs) ? ageMs < 30 * 60000 : null, quoteDate: date };
    }
    if (s.provider === 'frankfurter') {
      const [from, to] = String(s.pair || '').split('/');
      const res = await this.#fetch(`https://api.frankfurter.app/latest?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`);
      if (!res.ok) throw new Error(`frankfurter ${res.status}`);
      const j = await res.json();
      return { value: Number(j?.rates?.[to]), open: true, quoteDate: j?.date };
    }
    throw new Error(`unknown feed provider ${s.provider}`);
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
