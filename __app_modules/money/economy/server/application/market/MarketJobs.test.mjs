// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { makeMarket } from '../../testing/marketTestkit.mjs';
import { MarketJobs } from './MarketJobs.mjs';
import { IntentService } from './IntentService.mjs';
import { walletId } from '../../domain/market/journal.mjs';

describe('MarketJobs', () => {
  it('settles gems of a valued type once their week has closed, once; badge types stay', async () => {
    const m = makeMarket({ currencies: {
      silver: { precision: 0, spendable_on: ['metered'] }, gold: { precision: 6 },
      gems: { precision: 0, types: { 'most-improved': { value: { settle_to: 'gold', rate: 1.5 } }, streak: { value: null } } },
    } });
    const post = (id, rule, at) => m.ledger.post({ id, at, type: 'payout', ref: `g:${id}`, authorizedBy: { kind: 'system' }, meta: { legacy: { ruleId: rule } },
      lines: [{ account: 'house:mint:gems', delta: -2 }, { account: walletId('k1', 'gems'), delta: 2, tranche: 'earned' }] });
    await post('a', 'most-improved', '2026-11-10T12:00:00Z');
    await post('b', 'streak', '2026-11-10T12:00:00Z');
    await post('c', 'most-improved', new Date(m.clock.now).toISOString());
    const calendar = { weekCloseMs: () => m.clock.now + 86400000 };
    const people = { isKnown: () => true, parents: () => [] };
    const intents = new IntentService({ ledger: m.ledger, market: m.market, money: m.money, savings: m.savings, people });
    const jobs = new MarketJobs({ ledger: m.ledger, market: m.market, money: m.money, savings: m.savings, intents, calendar });
    expect(await jobs.settleGems()).toBe(1);
    expect(await jobs.settleGems()).toBe(0);
    expect(m.ledger.balance(walletId('k1', 'gold'))).toBe(3);
    expect(m.ledger.balance(walletId('k1', 'gems'))).toBe(4);
    expect(jobs.integrity()).toEqual([]);
  });
  it('a sweep never throws and skips when the market is off', async () => {
    const m = makeMarket({ mode: 'off' });
    const jobs = new MarketJobs({ ledger: m.ledger, market: m.market, money: m.money, savings: m.savings, intents: { prune: async () => {} } });
    expect(await jobs.sweep()).toEqual({ skipped: 'off' });
  });
});
