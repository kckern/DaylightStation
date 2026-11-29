import { describe, it, expect } from 'vitest';
import { resolveMarketConfig, currencyTable } from './config.mjs';

describe('market config', () => {
  it('empty config is valid, restrictive, and reports every default it used', () => {
    const r = resolveMarketConfig({});
    expect(r.valid).toBe(true);
    expect(r.config.mode).toBe('off');
    expect(r.config.transfers.enabled).toBe(false);
    expect(r.config.cash_out.enabled).toBe(false);
    expect(r.defaultsUsed).toEqual(expect.arrayContaining(['mode', 'currencies', 'transfers', 'metered']));
  });
  it('fills per-key defaults inside a section and inside a currency', () => {
    const r = resolveMarketConfig({ metered: { settle_step_ms: 30000 }, currencies: { silver: { precision: 0 } } });
    expect(r.config.metered.settle_step_ms).toBe(30000);
    expect(r.config.metered.blind_grace_ms).toBe(90000);
    expect(r.defaultsUsed).toContain('metered.blind_grace_ms');
    expect(r.defaultsUsed).toContain('currencies.silver.spendable_on');
    expect(r.defaultsUsed).not.toContain('metered.settle_step_ms');
    expect(currencyTable(r.config)).toEqual({ silver: { precision: 0 } });
  });
  it('rejects unknown keys and dangling references', () => {
    const r = resolveMarketConfig({
      bogus: 1,
      currencies: { silver: { precision: 0, conversion: { to: 'gold' } } },
      products: { gt: { kind: 'metered' }, bad: { kind: 'wat' } },
      offers: { o: { product: 'missing', price: { silver: { source: 'nope' } }, policies: ['p9'] } },
      policies: [{ id: 'p1', applies_to: { product: 'ghost' } }, { id: 'p1' }],
    });
    expect(r.valid).toBe(false);
    const paths = r.errors.map((e) => e.path);
    expect(paths).toEqual(expect.arrayContaining([
      'bogus', 'currencies.silver.conversion.to', 'products.bad.kind', 'offers.o.product',
      'offers.o.price.silver.source', 'offers.o.policies', 'policies.p1.applies_to.product', 'policies[1].id',
    ]));
  });
});
