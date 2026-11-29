// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { makeMarket } from '../../testing/marketTestkit.mjs';
import { IntentService } from './IntentService.mjs';
import { walletId } from '../../domain/market/journal.mjs';

const people = { isKnown: (id) => ['a', 'b', 'p'].includes(id), parents: () => ['p'] };
const flush = () => new Promise((r) => setTimeout(r, 30));

function setup(cfg = {}) {
  const m = makeMarket({ transfers: { enabled: true, currencies: ['silver'] }, ...cfg });
  let n = 0;
  const intents = new IntentService({ ledger: m.ledger, market: m.market, money: m.money, savings: m.savings, people, events: m.events, newId: () => `int_${++n}` });
  return { ...m, intents };
}

describe('IntentService', () => {
  it('a purchase waits for the right finger and runs once', async () => {
    const m = setup();
    await m.fund('a', 'silver', 30);
    const quote = await m.market.quote('a', 'block', 'silver');
    const i = await m.intents.create({ owner: 'a', action: 'purchase', quote });
    expect(m.intents.onMatched({ userId: 'b' })).toBe(false);
    expect(m.intents.onMatched({ userId: 'a' })).toBe(true);
    await flush();
    expect(m.intents.get(i.id)).toMatchObject({ state: 'done', result: { entitlement: { remaining: 10 } } });
    expect(m.ledger.balance(walletId('a', 'silver'))).toBe(20);
    expect(m.intents.onMatched({ userId: 'a' })).toBe(false);
  });
  it('a transfer needs both fingers in order; a wrong finger is reported, not fatal', async () => {
    const m = setup();
    await m.fund('a', 'silver', 30);
    const i = await m.intents.create({ owner: 'a', action: 'transfer', details: { to: 'b', currency: 'silver', amount: 5 } });
    const r1 = await m.intents.scan(i.id, { person: 'b' });
    expect(r1).toMatchObject({ result: 'mismatch', expected: 'a' });
    expect((await m.intents.scan(i.id, { person: 'a' })).result).toBe('progress');
    expect((await m.intents.scan(i.id, { person: 'b' })).result).toBe('done');
    expect(m.ledger.balance(walletId('b', 'silver'))).toBe(5);
  });
  it('a failing action is stored as failed with its code; expired intents do nothing', async () => {
    const m = setup();
    const quote = await m.market.quote('a', 'block', 'silver');
    const i = await m.intents.create({ owner: 'a', action: 'purchase', quote });
    const r = await m.intents.scan(i.id, { person: 'a' });
    expect(r).toMatchObject({ result: 'failed', error: { code: 'UNAFFORDABLE' } });
    const j = await m.intents.create({ owner: 'a', action: 'identify' });
    m.clock.now += 120000;
    expect((await m.intents.scan(j.id, { person: 'a' })).result).toBe('expired');
    await expect(m.intents.create({ owner: 'ghost', action: 'identify' })).rejects.toMatchObject({ code: 'UNKNOWN_PERSON' });
  });
  it('an identify-anyone intent is claimed by the next recognized finger; a named wait wins', async () => {
    const m = setup();
    const any = await m.intents.create({ owner: '*', action: 'identify', details: { device: 'garage' } });
    const named = await m.intents.create({ owner: 'a', action: 'identify' });
    m.intents.onMatched({ userId: 'a' }); await flush();
    expect(m.intents.get(named.id).state).toBe('done');
    expect(m.intents.get(any.id).state).toBe('open');
    m.intents.onMatched({ userId: 'b' }); await flush();
    expect(m.intents.get(any.id)).toMatchObject({ state: 'done', owner: 'b' });
    expect(m.intents.onMatched({ userId: 'stranger' })).toBe(false);
    await expect(m.intents.create({ owner: '*', action: 'purchase' })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });
  it('a new intent replaces the old one for the same person; remote-start codes redeem once', async () => {
    const m = setup();
    const a = await m.intents.create({ owner: 'a', action: 'identify' });
    const b = await m.intents.create({ owner: 'a', action: 'remote-start', details: { product: 'game-time', device: 'tv' } });
    expect(m.intents.get(a.id).state).toBe('cancelled');
    await m.intents.scan(b.id, { person: 'a' });
    const code = m.intents.get(b.id).code;
    expect(await m.intents.redeemStartCode({ code, device: 'tv' })).toEqual({ person: 'a', product: 'game-time' });
    await expect(m.intents.redeemStartCode({ code, device: 'tv' })).rejects.toMatchObject({ code: 'BAD_CODE' });
  });
});
