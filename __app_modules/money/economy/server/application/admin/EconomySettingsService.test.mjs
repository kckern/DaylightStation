// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';
import { EconomySettingsService } from './EconomySettingsService.mjs';
import { resolveMarketConfig } from '../../domain/market/config.mjs';

const LIVE = { mode: 'dry-run', quote_ttl_ms: 120000 };

function fakes(initial = LIVE) {
  let rev = 1;
  let market = structuredClone(initial);
  const copies = [];
  const writer = {
    read: () => ({ text: '', revision: `r${rev}`, doc: { mode: 'live', market: structuredClone(market) } }),
    writeMarket: vi.fn(({ market: m, baseRevision, actor, summary }) => {
      if (baseRevision !== `r${rev}`) throw Object.assign(new Error('stale'), { code: 'STALE_DRAFT' });
      copies.push({ market: structuredClone(market), actor, summary });
      market = structuredClone(m); rev += 1;
      return { revision: `r${rev}`, historyNumber: copies.length };
    }),
    history: () => copies.map((c, i) => ({ n: i + 1, actor: c.actor, summary: c.summary })).reverse(),
    readHistory: (n) => { if (!copies[n - 1]) throw Object.assign(new Error('none'), { code: 'NO_HISTORY' }); return structuredClone(copies[n - 1].market); },
    bump: () => { rev += 1; },
  };
  let stored = null;
  const draftStore = { read: () => stored, write: vi.fn((o) => { stored = structuredClone(o); }), clear: vi.fn(() => { stored = null; }) };
  const reload = vi.fn();
  const preview = vi.fn(() => ({ rates: [], prices: [] }));
  const logger = { info: vi.fn(), warn: vi.fn() };
  const svc = new EconomySettingsService({ writer, reload, draftStore, resolve: resolveMarketConfig, preview, logger, clock: () => Date.parse('2026-11-29T10:00:00Z') });
  return { svc, writer, draftStore, reload, preview, logger, stored: () => stored };
}

describe('EconomySettingsService', () => {
  it('get returns the live market, its validity and no draft', () => {
    const { svc } = fakes();
    const g = svc.get();
    expect(g).toMatchObject({ revision: 'r1', market: LIVE, resolved: { valid: true, errors: [] }, draft: null });
    expect(g.resolved.defaultsUsed).toContain('currencies');
  });
  it('draft stores the patched market and returns preview, validity and the changed keys', () => {
    const { svc, preview, stored } = fakes();
    const r = svc.draft({ area: 'plumbing', patch: { quote_ttl_ms: 90000 }, actor: 'grown-up' });
    expect(r).toEqual({ valid: true, errors: [], preview: { rates: [], prices: [] }, changed: ['quote_ttl_ms'], live: { prices: [] } });
    // once for the draft, once for the live prices it is compared against
    expect(preview).toHaveBeenCalledTimes(2);
    expect(preview.mock.calls[1][0].quote_ttl_ms).toBe(120000);
    expect(stored()).toMatchObject({ baseRevision: 'r1', market: { mode: 'dry-run', quote_ttl_ms: 90000 }, areas: ['plumbing'], actor: 'grown-up' });
    const r2 = svc.draft({ area: 'plumbing', patch: { parents: ['grown-up'] }, actor: 'grown-up' });
    expect(r2.changed).toEqual(['parents', 'quote_ttl_ms']);
    svc.draft({ area: 'plumbing', patch: { quote_ttl_ms: 60000 }, actor: 'grown-up' });
    svc.draft({ area: 'money', patch: { week: {} }, actor: 'grown-up' });
    expect(stored().areas).toEqual(['plumbing', 'money']);
    expect(svc.get().draft).toMatchObject({ stale: false, market: { quote_ttl_ms: 60000 } });
  });
  it('an edit made against an older revision is refused STALE_DRAFT, and nothing is drafted', () => {
    const { svc, writer, draftStore } = fakes();
    expect(svc.draft({ area: 'plumbing', patch: { quote_ttl_ms: 90000 }, actor: 'grown-up', baseRevision: 'r1' }).changed).toEqual(['quote_ttl_ms']);
    writer.bump();
    draftStore.write.mockClear();
    expect(() => svc.draft({ area: 'plumbing', patch: { quote_ttl_ms: 60000 }, actor: 'grown-up', baseRevision: 'r1' }))
      .toThrow(expect.objectContaining({ code: 'STALE_DRAFT', details: { baseRevision: 'r1', revision: 'r2' } }));
    expect(draftStore.write).not.toHaveBeenCalled();
    // without a baseRevision the edit restarts from the live block, as before
    expect(svc.draft({ area: 'plumbing', patch: { quote_ttl_ms: 60000 }, actor: 'grown-up' }).changed).toEqual(['quote_ttl_ms']);
  });
  it('an invalid draft has no preview and cannot be saved', () => {
    const { svc, preview, writer } = fakes();
    const r = svc.draft({ area: 'store', patch: { offers: { x: { product: 'nope' } } }, actor: 'grown-up' });
    expect(r.valid).toBe(false);
    expect(r.preview).toBeNull();
    expect(r.live).toBeNull();
    expect(r.errors[0].path).toBe('offers.x.product');
    expect(preview).not.toHaveBeenCalled();
    expect(() => svc.save({ actor: 'grown-up' })).toThrow(expect.objectContaining({ code: 'CONFIG_INVALID', details: { errors: r.errors } }));
    expect(writer.writeMarket).not.toHaveBeenCalled();
  });
  it('save writes once, reloads once, clears the draft and logs', () => {
    const { svc, writer, reload, draftStore, logger } = fakes();
    svc.draft({ area: 'plumbing', patch: { quote_ttl_ms: 90000 }, actor: 'grown-up' });
    const out = svc.save({ actor: 'grown-up' });
    expect(out).toEqual({ revision: 'r2', historyNumber: 1, changed: ['quote_ttl_ms'], reloaded: true, restartNeeded: false, restartKeys: [] });
    expect(writer.writeMarket).toHaveBeenCalledTimes(1);
    expect(writer.writeMarket.mock.calls[0][0]).toMatchObject({ baseRevision: 'r1', actor: 'grown-up', summary: 'quote_ttl_ms', market: { mode: 'dry-run', quote_ttl_ms: 90000 } });
    expect(reload).toHaveBeenCalledTimes(1);
    expect(draftStore.clear).toHaveBeenCalledTimes(1);
    expect(logger.info).toHaveBeenCalledWith('economy.admin.settings.saved', { actor: 'grown-up', revision: 'r2', changed: ['quote_ttl_ms'] });
    expect(svc.get().market.quote_ttl_ms).toBe(90000);
  });
  it('a save that changes a job timer says it applies after a restart', () => {
    const { svc, logger } = fakes();
    svc.draft({ area: 'plumbing', patch: { jobs: { sweep_every_ms: 120000, feed_poll_every_ms: 60000 } }, actor: 'grown-up' });
    const out = svc.save({ actor: 'grown-up' });
    expect(out).toMatchObject({ restartNeeded: true, restartKeys: ['jobs.sweep_every_ms', 'jobs.feed_poll_every_ms'] });
    expect(logger.info).toHaveBeenCalledWith('economy.admin.settings.restart-needed', expect.objectContaining({ keys: ['jobs.sweep_every_ms', 'jobs.feed_poll_every_ms'] }));
  });
  it('a reload failure after a good write still clears the draft, logs, and says reloaded: false', () => {
    const f = fakes();
    f.reload.mockImplementation(() => { throw new Error('reload broke'); });
    f.svc.draft({ area: 'plumbing', patch: { quote_ttl_ms: 90000 }, actor: 'grown-up' });
    const out = f.svc.save({ actor: 'grown-up' });
    expect(out).toMatchObject({ revision: 'r2', reloaded: false });
    expect(f.stored()).toBeNull();
    expect(f.logger.info).toHaveBeenCalledWith('economy.admin.settings.saved', expect.anything());
    expect(f.logger.warn).toHaveBeenCalledWith('economy.admin.settings.reloadFailed', expect.objectContaining({ actor: 'grown-up', revision: 'r2', error: 'reload broke' }));
    expect(f.svc.rollback({ n: 1, actor: 'grown-up' })).toMatchObject({ reloaded: false });
  });
  it('the history summary names the first eight paths and counts the rest', () => {
    const { svc, writer } = fakes({ ...LIVE, products: {}, offers: {} });
    const offers = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`o${i}`, { product: 'p' }]));
    svc.draft({ area: 'store', patch: { products: { p: { kind: 'unit' } }, offers }, actor: 'grown-up' });
    svc.save({ actor: 'grown-up' });
    const summary = writer.writeMarket.mock.calls[0][0].summary;
    expect(summary.split(', ')).toHaveLength(8);
    expect(summary.endsWith(' +3 more')).toBe(true);
  });
  it('requires reload', () => {
    expect(() => new EconomySettingsService({ writer: {}, draftStore: {}, resolve: () => ({}), preview: () => ({}) })).toThrow(/reload/);
  });
  it('save without a draft is NO_DRAFT', () => {
    expect(() => fakes().svc.save({ actor: 'grown-up' })).toThrow(expect.objectContaining({ code: 'NO_DRAFT' }));
  });
  it('a stale draft surfaces STALE_DRAFT and keeps the draft', () => {
    const { svc, writer, reload, stored } = fakes();
    svc.draft({ area: 'plumbing', patch: { quote_ttl_ms: 90000 }, actor: 'grown-up' });
    writer.bump();
    expect(() => svc.save({ actor: 'grown-up' })).toThrow(expect.objectContaining({ code: 'STALE_DRAFT' }));
    expect(reload).not.toHaveBeenCalled();
    expect(stored()).not.toBeNull();
    expect(svc.get().draft.stale).toBe(true);
  });
  it('a draft on an older revision is dropped and rebuilt from the live market', () => {
    const { svc, writer, stored } = fakes();
    svc.draft({ area: 'plumbing', patch: { quote_ttl_ms: 90000 }, actor: 'grown-up' });
    writer.bump();
    const r = svc.draft({ area: 'plumbing', patch: { quote_ttl_ms: 1000 }, actor: 'grown-up' });
    expect(r.changed).toEqual(['quote_ttl_ms']);
    expect(stored()).toMatchObject({ baseRevision: 'r2', areas: ['plumbing'] });
  });
  it('discard clears the draft', () => {
    const { svc, draftStore } = fakes();
    svc.draft({ area: 'plumbing', patch: { quote_ttl_ms: 90000 }, actor: 'grown-up' });
    svc.discard();
    expect(draftStore.clear).toHaveBeenCalled();
    expect(svc.get().draft).toBeNull();
  });
  it('rollback restores an older market, reloads and clears the draft', () => {
    const { svc, writer, reload, draftStore, logger } = fakes();
    svc.draft({ area: 'plumbing', patch: { quote_ttl_ms: 90000 }, actor: 'grown-up' });
    svc.save({ actor: 'grown-up' });
    svc.draft({ area: 'plumbing', patch: { quote_ttl_ms: 5 }, actor: 'grown-up' });
    const out = svc.rollback({ n: 1, actor: 'grown-up' });
    expect(out).toEqual({ revision: 'r3', historyNumber: 2, reloaded: true, restartNeeded: false, restartKeys: [] });
    expect(svc.get().market).toEqual(LIVE);
    expect(writer.writeMarket.mock.calls[1][0].summary).toBe('rollback to 1');
    expect(reload).toHaveBeenCalledTimes(2);
    expect(draftStore.clear).toHaveBeenCalledTimes(2);
    expect(logger.info).toHaveBeenLastCalledWith('economy.admin.settings.rolledBack', expect.objectContaining({ actor: 'grown-up', n: 1, revision: 'r3' }));
    expect(svc.history().map((h) => h.n)).toEqual([2, 1]);
  });
  it('rollback refuses an invalid old copy', () => {
    const { svc, writer } = fakes({ ...LIVE, offers: { x: { product: 'nope' } } });
    svc.draft({ area: 'store', patch: { offers: null }, actor: 'grown-up' });
    svc.save({ actor: 'grown-up' });
    expect(() => svc.rollback({ n: 1, actor: 'grown-up' })).toThrow(expect.objectContaining({ code: 'CONFIG_INVALID' }));
    expect(writer.writeMarket).toHaveBeenCalledTimes(1);
  });
  it('mode belongs to no area', () => {
    expect(() => fakes().svc.draft({ area: 'plumbing', patch: { mode: 'live' }, actor: 'grown-up' })).toThrow(expect.objectContaining({ code: 'WRONG_AREA' }));
  });
  it('a save or rollback that would change the mode is PRECONDITION', () => {
    const f = fakes();
    // A draft carrying another mode (e.g. written before mode left the areas).
    f.draftStore.write({ baseRevision: 'r1', market: { ...LIVE, mode: 'live' }, areas: ['plumbing'] });
    expect(() => f.svc.save({ actor: 'grown-up' })).toThrow(expect.objectContaining({ code: 'PRECONDITION' }));
    expect(f.writer.writeMarket).not.toHaveBeenCalled();
    const g = fakes({ ...LIVE, mode: 'live' });
    g.svc.draft({ area: 'plumbing', patch: { quote_ttl_ms: 5 }, actor: 'grown-up' });
    g.svc.save({ actor: 'grown-up' });
    g.writer.writeMarket({ market: { ...LIVE, mode: 'off' }, baseRevision: 'r2', actor: 'hand-edit', summary: 'off' });
    expect(() => g.svc.rollback({ n: 1, actor: 'grown-up' })).toThrow(expect.objectContaining({ code: 'PRECONDITION' }));
  });
});
