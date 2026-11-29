// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { makeMarket } from '../../testing/marketTestkit.mjs';
import { walletId, houseId } from '../../domain/market/journal.mjs';

const fp = (person) => ({ kind: 'fingerprint', person });
const sys = { kind: 'system', job: 'test' };

const MONEY = {
  transfers: { enabled: true, currencies: ['silver', 'gold'], limits: { per_transfer: { gold: 20 }, per_week_sent: { gold: 25 } }, parent_approval_over: { gold: 10 }, lands_as_tranche: 'gift' },
  pools: { enabled: true, max_active_per_person: 2, max_share_of_balance: '50%', spend_rules: ['unanimous', 'creator-decides'], default_spend_rule: 'unanimous' },
  cash_in: { enabled: true, rate: { source: 'usd-silver' }, currency: 'silver', tranche: 'purchased' },
  cash_out: { enabled: true, currency: 'gold', rate: { source: 'gold-usd' }, tranches: ['earned', 'returns'], min_usd: 1, max_per_week_usd: 10, parent_preapproval_over_usd: 8, certificate: { expires: '60d', on_expire: 'refund' } },
  reserve: { funding: { usd_per_month: 40, coins_per_usd: { gold: 2 } }, interest_share: 0.25 },
  price_sources: { gt: { kind: 'fixed', value: 1 }, gtg: { kind: 'fixed', value: 0.1 }, 'usd-silver': { kind: 'fixed', value: 10 }, 'gold-usd': { kind: 'fixed', value: 0.5 }, spy: { kind: 'feed', max_age_ms: 600000 }, rate4: { kind: 'fixed', value: 0.01 } },
  deposit_offers: { 'save-4w': { currency: 'gold', term: '4w', rate: { source: 'rate4', period: 'week' }, accrual: { every: 'week', compound: true }, amount: { min: 5, max: 100 }, early_withdrawal: { mode: 'penalty', forfeit: 'interest' } } },
  assets: { spy: { name: 'The market', source: 'spy', currency: 'gold' } },
  investing: { enabled: true, max_percent_of_balance: 50, max_per_asset: 40, min_hold: '3d', require_fresh_quote: true, gains_funding: 'reserve' },
};

describe('transfers', () => {
  it('moves value as a gift, holds big ones for a parent, enforces weekly limits', async () => {
    const m = makeMarket(MONEY);
    await m.fund('a', 'gold', 100);
    expect(await m.money.transfer({ from: 'a', to: 'b', currency: 'gold', amount: 5, intentId: 't1', authorizedBy: fp('a') })).toEqual({ state: 'done' });
    expect(m.ledger.tranches(walletId('b', 'gold'))).toEqual({ gift: 5 });
    const held = await m.money.transfer({ from: 'a', to: 'b', currency: 'gold', amount: 12, intentId: 't2', authorizedBy: fp('a') });
    expect(held.state).toBe('pending-approval');
    expect(m.ledger.balance(walletId('b', 'gold'))).toBe(5);
    await m.money.decideApproval(held.approval, { approve: true, parent: 'p' });
    expect(m.ledger.balance(walletId('b', 'gold'))).toBe(17);
    const pre = await m.money.previewTransfer({ from: 'a', to: 'b', currency: 'gold', amount: 9 });
    expect(pre).toMatchObject({ outcome: 'refuse', limits: ['per_week_sent'] });
    expect((await m.money.previewTransfer({ from: 'a', to: 'a', currency: 'gold', amount: 1 })).outcome).toBe('refuse');
  });
  it('declined approval returns the coins', async () => {
    const m = makeMarket(MONEY);
    await m.fund('a', 'gold', 50);
    const held = await m.money.transfer({ from: 'a', to: 'b', currency: 'gold', amount: 15, intentId: 't3', authorizedBy: fp('a') });
    await m.money.decideApproval(held.approval, { approve: false, parent: 'p' });
    expect(m.ledger.balance(walletId('a', 'gold'))).toBe(50);
  });
});

describe('pools', () => {
  it('collects, needs agreement to spend, refunds by share on dissolve', async () => {
    const m = makeMarket(MONEY);
    await m.fund('a', 'silver', 40); await m.fund('b', 'silver', 40);
    const pool = await m.money.createPool({ creator: 'a', name: 'movie', currency: 'silver', target: 30 });
    await m.money.joinPool(pool.id, 'b');
    await m.money.contribute({ poolId: pool.id, person: 'a', amount: 20, intentId: 'c1', authorizedBy: fp('a') });
    await m.money.contribute({ poolId: pool.id, person: 'b', amount: 10, intentId: 'c2', authorizedBy: fp('b') });
    await expect(m.money.contribute({ poolId: pool.id, person: 'b', amount: 25, intentId: 'c3', authorizedBy: fp('b') })).rejects.toMatchObject({ code: 'CAP_REACHED' });
    const q = await m.market.quote('a', 'block', 'silver');
    await expect(m.money.spendPool({ poolId: pool.id, offerId: 'block', quote: q, authorizedBy: sys })).rejects.toMatchObject({ code: 'NEEDS_AGREEMENT' });
    await m.money.dissolvePool(pool.id, { authorizedBy: sys });
    expect(m.ledger.balance(walletId('a', 'silver'))).toBe(40);
    expect(m.ledger.balance(walletId('b', 'silver'))).toBe(40);
  });
  it('spends on a collective product when everyone agrees', async () => {
    const m = makeMarket(MONEY);
    await m.fund('a', 'silver', 40); await m.fund('b', 'silver', 40);
    const pool = await m.money.createPool({ creator: 'a', name: 'g', currency: 'silver' });
    await m.money.joinPool(pool.id, 'b');
    await m.money.contribute({ poolId: pool.id, person: 'a', amount: 10, intentId: 'c1', authorizedBy: fp('a') });
    await m.money.approvePoolSpend(pool.id, 'a'); await m.money.approvePoolSpend(pool.id, 'b');
    const q = await m.market.quote('a', 'block', 'silver');
    const r = await m.money.spendPool({ poolId: pool.id, offerId: 'block', quote: q, authorizedBy: sys });
    expect(r.entitlement.remaining).toBe(10);
  });
});

describe('cash in and out', () => {
  it('cash-in coins are purchased and can never cash out', async () => {
    const m = makeMarket(MONEY);
    expect(await m.money.cashIn({ person: 'a', usd: 2, parent: 'p', intentId: 'ci1', authorizedBy: fp('a') })).toEqual({ coins: 20, currency: 'silver' });
    expect(m.ledger.tranches(walletId('a', 'silver'))).toEqual({ purchased: 20 });
  });
  it('certificate: hold, print, redeem once, reserve drawn', async () => {
    const m = makeMarket(MONEY);
    await m.money.fundReserve({ periodRef: '2026-11' });
    await m.fund('a', 'gold', 30);
    await m.fund('a', 'gold', 30, 'gift');
    const r = await m.money.cashOut({ person: 'a', coins: 10, intentId: 'co1', authorizedBy: fp('a') });
    expect(r.state).toBe('issued');
    expect(m.printed).toHaveLength(1);
    expect(m.ledger.tranches(walletId('a', 'gold'))).toEqual({ earned: 20, gift: 30 });
    const token = m.printed[0].lines.find((l) => l.style === 'qr').text;
    await m.money.redeem({ token, parent: 'p' });
    await expect(m.money.redeem({ token, parent: 'p' })).rejects.toMatchObject({ code: 'ALREADY_REDEEMED' });
    expect(m.money.reserveUsd()).toBeCloseTo(40 - 10 - 5, 5);
    await expect(m.money.cashOut({ person: 'a', coins: 30, intentId: 'co2', authorizedBy: fp('a') })).rejects.toMatchObject({ code: 'UNAFFORDABLE' });
    expect(m.ledger.integrity()).toEqual([]);
  });
  it('a print failure takes nothing; big ones wait for a parent; expiry refunds', async () => {
    const m = makeMarket(MONEY, { printOk: false });
    await m.money.fundReserve({ periodRef: 'p1' });
    await m.fund('a', 'gold', 40);
    await expect(m.money.cashOut({ person: 'a', coins: 10, intentId: 'x1', authorizedBy: fp('a') })).rejects.toMatchObject({ code: 'PRINT_FAILED' });
    expect(m.ledger.balance(walletId('a', 'gold'))).toBe(40);
    m.printer.ok = true;
    const big = await m.money.cashOut({ person: 'a', coins: 18, intentId: 'x2', authorizedBy: fp('a') });
    expect(big.state).toBe('pending-approval');
    const ok = await m.money.decideApproval(big.approval, { approve: true, parent: 'p' });
    expect(ok.state).toBe('issued');
    m.clock.now += 61 * 86400000;
    await m.money.sweepInstruments();
    expect(m.ledger.balance(walletId('a', 'gold'))).toBe(40);
  });
});

describe('savings', () => {
  it('deposit accrues weekly from house:interest and matures', async () => {
    const m = makeMarket(MONEY);
    await m.money.fundReserve({ periodRef: 'p1' });
    await m.fund('a', 'gold', 100);
    const d = await m.savings.openDeposit({ person: 'a', offerId: 'save-4w', amount: 50, intentId: 'd1', authorizedBy: fp('a') });
    expect(d.maxInterest).toBeCloseTo(2.030201, 5);
    m.clock.now += 2 * 604800000 + 1000;
    await m.savings.accrueAndMature();
    expect(m.ledger.balance(`deposit:${d.id}:gold`)).toBeCloseTo(51.005, 5);
    m.clock.now += 3 * 604800000;
    const r = await m.savings.accrueAndMature();
    expect(r.matured).toBe(1);
    expect(m.ledger.balance(walletId('a', 'gold'))).toBeCloseTo(102.030201, 5);
    expect(m.ledger.integrity()).toEqual([]);
  });
  it('early break forfeits interest; no backing, no deposit', async () => {
    const m = makeMarket(MONEY);
    await m.fund('a', 'gold', 100);
    await expect(m.savings.openDeposit({ person: 'a', offerId: 'save-4w', amount: 50, intentId: 'd0', authorizedBy: fp('a') })).rejects.toMatchObject({ code: 'RESERVE_SHORT' });
    await m.money.fundReserve({ periodRef: 'p1' });
    const d = await m.savings.openDeposit({ person: 'a', offerId: 'save-4w', amount: 50, intentId: 'd1', authorizedBy: fp('a') });
    m.clock.now += 604800000 + 1;
    await m.savings.accrueAndMature();
    const r = await m.savings.breakDeposit({ person: 'a', id: d.id, authorizedBy: fp('a') });
    expect(r).toEqual({ returned: 50, penalty: 0.5 });
    expect(m.ledger.balance(walletId('a', 'gold'))).toBe(100);
  });
  it('positions: real gains and losses against house:interest, hold period, caps, stale feeds', async () => {
    const m = makeMarket(MONEY);
    await m.money.fundReserve({ periodRef: 'p1' });
    await m.fund('a', 'gold', 100);
    m.quotes.values = { spy: { value: 400, at: m.clock.now, open: true } };
    await expect(m.savings.buy({ person: 'a', assetId: 'spy', amount: 60, intentId: 'b0', authorizedBy: fp('a') })).rejects.toMatchObject({ code: 'CAP_REACHED' });
    const { position } = await m.savings.buy({ person: 'a', assetId: 'spy', amount: 20, intentId: 'b1', authorizedBy: fp('a') });
    await expect(m.savings.sell({ person: 'a', positionId: position.id, intentId: 's0', authorizedBy: fp('a') })).rejects.toMatchObject({ code: 'HOLD_PERIOD' });
    m.clock.now += 4 * 86400000;
    await expect(m.savings.sell({ person: 'a', positionId: position.id, intentId: 's1', authorizedBy: fp('a') })).rejects.toMatchObject({ code: 'FEED_STALE' });
    m.quotes.values = { spy: { value: 460, at: m.clock.now, open: true } };
    expect(m.savings.positionsFor('a')[0]).toMatchObject({ value: 23, gain: 3 });
    const r = await m.savings.sell({ person: 'a', positionId: position.id, units: 0.025, intentId: 's2', authorizedBy: fp('a') });
    expect(r.gain).toBe(1.5);
    m.quotes.values = { spy: { value: 300, at: m.clock.now, open: true } };
    const r2 = await m.savings.sell({ person: 'a', positionId: position.id, intentId: 's3', authorizedBy: fp('a') });
    expect(r2.gain).toBe(-2.5);
    expect(m.ledger.balance(walletId('a', 'gold'))).toBe(99);
    expect(m.ledger.integrity()).toEqual([]);
  });
});

describe('weekly statement', () => {
  it('sums the week in plain words and prints it', async () => {
    const { weeklyStatement } = await import('./BankReadModel.mjs');
    const m = makeMarket(MONEY);
    await m.fund('a', 'silver', 30);
    await m.fund('a', 'gold', 10);
    const q = await m.market.quote('a', 'block', 'silver');
    await m.market.purchase({ person: 'a', quote: q, intentId: 'w1', authorizedBy: fp('a') });
    await m.money.transfer({ from: 'a', to: 'b', currency: 'gold', amount: 2.5, intentId: 'w2', authorizedBy: fp('a') });
    const st = weeklyStatement(m.ledger.transactions(), 'a', m.ledger.config().config.currencies, 0);
    expect(st.lines).toEqual(['Earned: 30 silver, 10 gold', 'Spent: 10 silver', 'Gave away: 2 gold']);
    expect(await m.money.printStatement({ person: 'a', statement: st })).toEqual({ printed: true });
    expect(m.printed.at(-1).lines.map((l) => l.text)).toContain('Spent: 10 silver');
  });
});
