// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { makeMarket } from '../../testing/marketTestkit.mjs';
import { walletId, houseId } from '../../domain/market/journal.mjs';

const auth = { kind: 'fingerprint', person: 'k1', intent: 'i1' };

describe('MarketService purchases', () => {
  it('quotes, buys, escrows and is idempotent per intent', async () => {
    const m = makeMarket();
    await m.fund('k1', 'silver', 25);
    const q = await m.market.quote('k1', 'block', 'silver');
    expect(q).toMatchObject({ amount: 10, units: 10, outcome: 'allow' });
    const r = await m.market.purchase({ person: 'k1', quote: q, intentId: 'i1', authorizedBy: auth });
    expect(r.entitlement).toMatchObject({ remaining: 10, state: 'active', price: { currency: 'silver', amount: 10 } });
    expect(m.ledger.balance(walletId('k1', 'silver'))).toBe(15);
    const again = await m.market.purchase({ person: 'k1', quote: q, intentId: 'i1', authorizedBy: auth });
    expect(again.duplicate).toBe(true);
    expect(m.ledger.balance(walletId('k1', 'silver'))).toBe(15);
    expect(m.market.available('k1', 'game-time')).toBe(10);
  });
  it('refuses unaffordable, expired quotes and caps', async () => {
    const m = makeMarket({}, { facts: { usage: { 'k1:week': 25 } } });
    await m.fund('k1', 'silver', 5);
    const q = await m.market.quote('k1', 'block', 'silver');
    expect(q.outcome).toBe('refuse');
    await expect(m.market.purchase({ person: 'k1', quote: q, intentId: 'i2', authorizedBy: auth })).rejects.toMatchObject({ code: 'POLICY_REFUSED' });
    const m2 = makeMarket();
    await m2.fund('k1', 'silver', 5);
    const q2 = await m2.market.quote('k1', 'block', 'silver');
    await expect(m2.market.purchase({ person: 'k1', quote: q2, intentId: 'i3', authorizedBy: auth })).rejects.toMatchObject({ code: 'UNAFFORDABLE', details: { shortfall: 5 } });
    m2.clock.now += 10 * 60000;
    await expect(m2.market.purchase({ person: 'k1', quote: q2, intentId: 'i4', authorizedBy: auth })).rejects.toMatchObject({ code: 'QUOTE_EXPIRED' });
  });
  it('gold buys at its own rate and keeps the fraction', async () => {
    const m = makeMarket();
    await m.fund('k1', 'gold', 1.5);
    const q = await m.market.quote('k1', 'block', 'gold');
    expect(q.amount).toBe(1);
    await m.market.purchase({ person: 'k1', quote: q, intentId: 'g1', authorizedBy: auth });
    expect(m.ledger.balance(walletId('k1', 'gold'))).toBe(0.5);
  });
  it('the catalogue explains what can be bought', async () => {
    const m = makeMarket();
    await m.fund('k1', 'silver', 3);
    const [c] = await m.market.catalogue('k1');
    expect(c).toMatchObject({ offer: 'block', outcome: 'allow', affordable: { silver: false, gold: false } });
  });
  it('dry-run computes and writes nothing; invalid config refuses writes', async () => {
    const m = makeMarket();
    await m.fund('k1', 'silver', 20);
    m.setConfig({ mode: 'dry-run' });
    const q = await m.market.quote('k1', 'block', 'silver');
    const r = await m.market.purchase({ person: 'k1', quote: q, intentId: 'd1', authorizedBy: auth });
    expect(r.txn).toBeTruthy();
    expect(m.ledger.balance(walletId('k1', 'silver'))).toBe(20);
    m.setConfig({ bogus: true });
    await expect(m.fund('k1', 'silver', 1)).rejects.toMatchObject({ code: 'CONFIG_INVALID' });
  });
});

describe('MarketService grants', () => {
  async function withTime(minutes = 10) {
    const m = makeMarket();
    await m.fund('k1', 'silver', 100);
    for (let i = 0; i < minutes / 10; i++) {
      const q = await m.market.quote('k1', 'block', 'silver');
      await m.market.purchase({ person: 'k1', quote: q, intentId: `b${i}`, authorizedBy: auth });
    }
    return m;
  }
  it('burns only observed play, warns at the rungs, stops at zero, settles escrow to sales', async () => {
    const m = await withTime(10);
    const { grant } = await m.market.openGrant({ product: 'game-time', device: 'tv', consumer: 'arcade', participants: ['k1'] });
    let r = await m.market.reportUsage(grant.id, { observedPlayingMs: 5 * 60000 });
    expect(r.action).toBe('continue');
    expect(r.remainingMs).toBe(5 * 60000);
    expect(m.ledger.balance(houseId('sales', 'silver'))).toBe(5);
    r = await m.market.reportUsage(grant.id, { observedPlayingMs: 7.5 * 60000 });
    expect(r).toMatchObject({ action: 'warn', say: 'three' });
    r = await m.market.reportUsage(grant.id, { observedPlayingMs: 9.5 * 60000 });
    expect(r).toMatchObject({ action: 'warn', say: 'one' });
    r = await m.market.reportUsage(grant.id, { observedPlayingMs: 10 * 60000 });
    expect(r.action).toBe('stop');
    const closed = await m.market.closeGrant(grant.id, { observedPlayingMs: 10 * 60000 });
    expect(closed.state).toBe('closed');
    expect(m.ledger.balance(houseId('sales', 'silver'))).toBe(10);
    expect(m.market.available('k1', 'game-time')).toBe(0);
    expect(m.ledger.integrity({ escrowExpected: m.market.expectedEscrow() })).toEqual([]);
  });
  it('one open grant per person, no time means no start, a failed stop keeps it open', async () => {
    const m = await withTime(10);
    const { grant } = await m.market.openGrant({ product: 'game-time', device: 'tv', consumer: 'arcade', participants: ['k1'] });
    await expect(m.market.openGrant({ product: 'game-time', device: 'garage', consumer: 'arcade', participants: ['k1'] })).rejects.toMatchObject({ code: 'GRANT_OPEN' });
    await expect(m.market.openGrant({ product: 'game-time', device: 'tv', consumer: 'arcade', participants: ['k2'] })).rejects.toMatchObject({ code: 'NO_TIME' });
    const r = await m.market.closeGrant(grant.id, { stopFailed: true });
    expect(r.stillOpen).toBe(true);
    expect(m.market.grant(grant.id).state).toBe('open');
  });
  it('multiplayer: each pays own, a cover moves billing to the host', async () => {
    const m = await withTime(20);
    await m.fund('k2', 'silver', 10);
    const q = await m.market.quote('k2', 'block', 'silver');
    await m.market.purchase({ person: 'k2', quote: q, intentId: 'k2b', authorizedBy: { ...auth, person: 'k2' } });
    const { grant } = await m.market.openGrant({ product: 'game-time', device: 'tv', consumer: 'arcade', participants: ['k1'] });
    await m.market.joinGrant(grant.id, 'k2');
    await m.market.reportUsage(grant.id, { observedPlayingMs: 4 * 60000 });
    expect(m.market.available('k1', 'game-time')).toBe(16);
    expect(m.market.available('k2', 'game-time')).toBe(6);
    await m.market.coverGuest(grant.id, { host: 'k1', guest: 'k2' });
    await m.market.reportUsage(grant.id, { observedPlayingMs: 6 * 60000 });
    expect(m.market.available('k1', 'game-time')).toBe(12);
    expect(m.market.available('k2', 'game-time')).toBe(6);
  });
  it('a player who joins mid-game is billed only from when they joined', async () => {
    const m = await withTime(20);
    await m.fund('k2', 'silver', 10);
    const q = await m.market.quote('k2', 'block', 'silver');
    await m.market.purchase({ person: 'k2', quote: q, intentId: 'k2j', authorizedBy: { ...auth, person: 'k2' } });
    const { grant } = await m.market.openGrant({ product: 'game-time', device: 'tv', consumer: 'arcade', participants: ['k1'] });
    await m.market.reportUsage(grant.id, { observedPlayingMs: 8 * 60000 });
    await m.market.joinGrant(grant.id, 'k2');
    await m.market.reportUsage(grant.id, { observedPlayingMs: 11 * 60000 });
    expect(m.market.available('k1', 'game-time')).toBe(9);
    expect(m.market.available('k2', 'game-time')).toBe(7);
  });
  it('unlimited (family) grants never settle; orphan grants are reaped', async () => {
    const m = makeMarket();
    const { grant } = await m.market.openGrant({ product: 'game-time', device: 'tv', consumer: 'arcade', participants: ['parent'], unlimited: true });
    const r = await m.market.reportUsage(grant.id, { observedPlayingMs: 3600000 });
    expect(r).toMatchObject({ action: 'continue', unlimited: true });
    m.clock.now += 3600000;
    expect(await m.market.reapOrphanGrants()).toBe(1);
  });
  it('expired entitlements settle to sales (or refund when the product says so)', async () => {
    const m = makeMarket({ products: { 'game-time': { kind: 'metered', consumers: ['arcade'], entitlement: { expires: { after: '1d' }, refund_unused: true } } } });
    await m.fund('k1', 'silver', 10);
    const q = await m.market.quote('k1', 'block', 'silver');
    await m.market.purchase({ person: 'k1', quote: q, intentId: 'e1', authorizedBy: auth });
    m.clock.now += 2 * 86400000;
    expect(await m.market.expireEntitlements()).toBe(1);
    expect(m.ledger.balance(walletId('k1', 'silver'))).toBe(10);
  });
});
