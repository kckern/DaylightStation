// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { MarketCalendar, localParts } from './MarketCalendar.mjs';
import { MarketQuoteFeed } from './MarketQuoteFeed.mjs';
import { MarketPrinter, instrumentPrintJob } from './MarketPrinter.mjs';

describe('MarketCalendar', () => {
  const cal = new MarketCalendar({ timezone: 'America/Los_Angeles', getConfig: () => ({ config: { week: { closes: { weekday: 0, hour: 23 } } } }) });
  const wed = Date.parse('2026-11-25T21:30:00Z'); // Wed 13:30 PST
  it('reads household time and day type', () => {
    expect(localParts(wed, 'America/Los_Angeles')).toMatchObject({ date: '2026-11-25', weekday: 3, hour: 13 });
    expect(cal.at(wed)).toMatchObject({ weekday: 3, minutes: 13 * 60 + 30, dayType: 'school-day' });
    expect(cal.at(Date.parse('2026-11-28T20:00:00Z')).dayType).toBe('weekend');
    const school = new MarketCalendar({ timezone: 'UTC', dayTypeFor: (d) => (d === '2026-11-26' ? 'holiday' : null), getConfig: () => ({}) });
    expect(school.at(Date.parse('2026-11-26T12:00:00Z')).dayType).toBe('holiday');
  });
  it('windows and the next week close', () => {
    expect(new Date(cal.windowStart('day', wed)).toISOString()).toBe('2026-11-25T08:00:00.000Z');
    expect(new Date(cal.weekCloseMs(wed)).toISOString()).toBe('2026-11-30T07:00:00.000Z');
    expect(cal.windowStart('week', wed)).toBe(cal.weekCloseMs(wed) - 7 * 86400000);
  });
});

describe('MarketQuoteFeed', () => {
  it('polls configured feeds and keeps the last good reading', async () => {
    const cfg = { config: { mode: 'live', price_sources: { spy: { kind: 'feed', provider: 'stooq', symbol: 'spy.us' }, krw: { kind: 'feed', provider: 'frankfurter', pair: 'USD/KRW' }, f: { kind: 'fixed', value: 1 } } } };
    let fail = false;
    const fetchImpl = async (url) => {
      if (fail) throw new Error('offline');
      if (url.includes('stooq')) return { ok: true, text: async () => 'Symbol,Date,Time,Close\nSPY.US,2026-11-25,21:00:00,600.5' };
      return { ok: true, json: async () => ({ rates: { KRW: 1400 }, date: '2026-11-25' }) };
    };
    const feed = new MarketQuoteFeed({ getConfig: () => cfg, fetchImpl, clock: () => Date.parse('2026-11-25T21:10:00Z') });
    await feed.pollOnce();
    expect(feed.snapshot().spy).toMatchObject({ value: 600.5, open: true });
    expect(feed.snapshot().krw.value).toBe(1400);
    fail = true;
    await feed.pollOnce();
    expect(feed.snapshot().spy.value).toBe(600.5);
    let calls = 0;
    const off = new MarketQuoteFeed({ getConfig: () => ({ config: { ...cfg.config, mode: 'off' } }), fetchImpl: async () => { calls++; throw new Error('x'); } });
    await off.pollOnce();
    expect(calls).toBe(0);
  });

  it('reads a yahoo chart quote, sending a User-Agent (yahoo refuses requests without one)', async () => {
    const cfg = { config: { mode: 'live', price_sources: { sp500: { kind: 'feed', provider: 'yahoo', symbol: 'spy' } } } };
    const seen = [];
    const at = Date.parse('2026-11-25T21:00:00Z');
    const fetchImpl = async (url, init) => {
      seen.push({ url, ua: init?.headers?.['User-Agent'] });
      return { ok: true, json: async () => ({ chart: { result: [{ meta: { regularMarketPrice: 728.32, regularMarketTime: at / 1000 } }] } }) };
    };
    const feed = new MarketQuoteFeed({ getConfig: () => cfg, fetchImpl, clock: () => at + 10 * 60000 });
    await feed.pollOnce();
    expect(seen[0].url).toBe('https://query1.finance.yahoo.com/v8/finance/chart/SPY?range=1d&interval=1d');
    expect(seen[0].ua).toBeTruthy();
    expect(feed.snapshot().sp500).toMatchObject({ value: 728.32, open: true, quoteDate: '2026-11-25' });
    // A quote hours old reads as a closed market, not a failure.
    const later = new MarketQuoteFeed({ getConfig: () => cfg, fetchImpl, clock: () => at + 5 * 3600000 });
    await later.pollOnce();
    expect(later.snapshot().sp500).toMatchObject({ value: 728.32, open: false });
  });

  it('keeps the last yahoo reading when yahoo refuses or returns no price', async () => {
    const cfg = { config: { mode: 'live', price_sources: { sp500: { kind: 'feed', provider: 'yahoo', symbol: 'SPY' } } } };
    const warns = [];
    let reply = { ok: true, json: async () => ({ chart: { result: [{ meta: { regularMarketPrice: 700, regularMarketTime: 1 } }] } }) };
    const feed = new MarketQuoteFeed({ getConfig: () => cfg, fetchImpl: async () => reply, logger: { warn: (e, d) => warns.push([e, d]) }, clock: () => 2000 });
    await feed.pollOnce();
    reply = { ok: false, status: 429 };
    await feed.pollOnce();
    reply = { ok: true, json: async () => ({ chart: { result: null, error: { code: 'Not Found' } } }) };
    await feed.pollOnce();
    expect(feed.snapshot().sp500.value).toBe(700);
    expect(warns.filter(([e]) => e === 'economy.feed.poll-failed').map(([, d]) => d.error)).toEqual(['yahoo 429', 'yahoo returned no price']);
  });
});

describe('MarketPrinter', () => {
  it('builds a QR job and only counts an unfaulted dispatched print', async () => {
    const job = instrumentPrintJob([{ style: 'title', text: 'CASH' }, { style: 'qr', text: 'dsx:certificate:c1' }], { id: 'c1' });
    expect(job.items.find((i) => i.type === 'qrcode').content).toBe('dsx:certificate:c1');
    const reg = (res) => ({ resolve: () => ({ print: async () => res }) });
    expect((await new MarketPrinter({ printerRegistry: reg({ dispatched: true, verification: 'verified' }) }).print([], { id: 'x' })).ok).toBe(true);
    expect((await new MarketPrinter({ printerRegistry: reg({ dispatched: true, verification: 'faulted', faults: ['paper-out'] }) }).print([], { id: 'x' }))).toEqual({ ok: false, error: 'paper-out' });
    expect((await new MarketPrinter({ printerRegistry: { resolve: () => { throw new Error('none'); } } }).print([], { id: 'x' })).ok).toBe(false);
  });

  it('quotes through an injected IQuoteProvider, and logs a source naming no known provider', async () => {
    const cfg = { config: { mode: 'live', price_sources: { a: { kind: 'feed', provider: 'house', symbol: 'X' }, b: { kind: 'feed', provider: 'nobody' } } } };
    const warns = [];
    const house = { name: 'house', quote: async (s) => ({ value: s.symbol === 'X' ? 42 : 0, open: true }) };
    const feed = new MarketQuoteFeed({ getConfig: () => cfg, providers: [house], logger: { warn: (e, d) => warns.push([e, d]) }, clock: () => 1000 });
    await feed.pollOnce();
    expect(feed.snapshot().a).toEqual({ value: 42, open: true, at: 1000 });
    expect(feed.snapshot().b).toBeUndefined();
    expect(warns).toContainEqual(['economy.feed.poll-failed', { source: 'b', provider: 'nobody', error: 'unknown feed provider nobody' }]);
  });

  it('the feed and every bundled vendor implement their ports', async () => {
    const { IMarketQuotes } = await import('../../application/ports/IMarketQuotes.mjs');
    const { IQuoteProvider } = await import('../../application/ports/IQuoteProvider.mjs');
    const { defaultQuoteProviders } = await import('./MarketQuoteFeed.mjs');
    expect(new MarketQuoteFeed({ getConfig: () => ({}) })).toBeInstanceOf(IMarketQuotes);
    const providers = defaultQuoteProviders({ fetchImpl: async () => ({}) });
    expect(providers.map((p) => p.name)).toEqual(['yahoo', 'stooq', 'frankfurter', 'static']);
    for (const p of providers) expect(p).toBeInstanceOf(IQuoteProvider);
  });
});
