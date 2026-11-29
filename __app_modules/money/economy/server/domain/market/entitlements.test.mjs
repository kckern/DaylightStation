import { describe, it, expect } from 'vitest';
import {
  drawOrder, planDraw, applyDraw, remainingUnits, expiredEntitlements, minutesToSettle, advancePlay,
  remainingMs, dueWarning, billingPlan, coopFactor, onExhausted,
} from './entitlements.mjs';

const now = Date.parse('2026-11-28T20:00:00Z');
const ent = (o) => ({ owner: 'k1', product: 'game-time', state: 'active', units: 60, remaining: 60, price: { currency: 'silver', amount: 48 }, ...o });

describe('entitlements', () => {
  it('draws oldest expiry first and skips dead ones', () => {
    const es = [
      ent({ id: 'b', expiresAt: '2026-12-01T00:00:00Z' }),
      ent({ id: 'a', expiresAt: '2026-11-29T00:00:00Z' }),
      ent({ id: 'x', expiresAt: '2026-11-01T00:00:00Z' }),
      ent({ id: 'c', state: 'refunded' }),
    ];
    expect(drawOrder(es, { owner: 'k1', product: 'game-time', nowMs: now }).map((e) => e.id)).toEqual(['a', 'b']);
    expect(remainingUnits(es, { owner: 'k1', product: 'game-time', nowMs: now })).toBe(120);
    expect(expiredEntitlements(es, now).map((e) => e.id)).toEqual(['x']);
  });
  it('splits a draw across entitlements, settling exact escrow at the end', () => {
    const es = [ent({ id: 'a', units: 15, remaining: 15, price: { currency: 'silver', amount: 20 } }), ent({ id: 'b' })];
    const { draws, short } = planDraw(es, { owner: 'k1', product: 'game-time', nowMs: now, units: 20 });
    expect(short).toBe(0);
    expect(draws).toEqual([
      { entitlementId: 'a', units: 15, amount: 20, currency: 'silver' },
      { entitlementId: 'b', units: 5, amount: 4, currency: 'silver' },
    ]);
    let e = ent({ id: 'z', units: 3, remaining: 3, price: { currency: 'silver', amount: 10 } });
    let total = 0;
    for (let i = 0; i < 3; i++) {
      const { draws: [d] } = planDraw([e], { owner: 'k1', product: 'game-time', nowMs: now, units: 1 });
      total += d.amount; e = applyDraw(e, d);
    }
    expect(total).toBe(10);
    expect(e.state).toBe('consumed');
    expect(planDraw([], { owner: 'k1', product: 'game-time', nowMs: now, units: 5 }).short).toBe(5);
  });
});

describe('grants', () => {
  it('settles in whole steps, part-step on close', () => {
    expect(minutesToSettle({ playedMs: 150000, settledMinutes: 0 })).toBe(2);
    expect(minutesToSettle({ playedMs: 150000, settledMinutes: 2, final: true })).toBe(1);
    expect(minutesToSettle({ playedMs: 120000, settledMinutes: 2, final: true })).toBe(0);
  });
  it('only playing time counts, blind gaps are capped', () => {
    const p = { playedMs: 0 };
    expect(advancePlay(p, { deltaMs: 5000, status: 'paused' }).playedMs).toBe(0);
    expect(advancePlay(p, { deltaMs: 5000 }).playedMs).toBe(5000);
    expect(advancePlay(p, { deltaMs: 600000, blindGraceMs: 90000 }).playedMs).toBe(90000);
    expect(advancePlay({ playedMs: 100 }, { observedPlayingMs: 50 }).playedMs).toBe(100);
  });
  it('remaining and warnings, most urgent after a blind spot', () => {
    expect(remainingMs({ availableMinutes: 10, playedMs: 90000, settledMinutes: 1 })).toBe(570000);
    const rungs = [{ remaining_ms: 180000, say: '3' }, { remaining_ms: 60000, say: '1' }];
    expect(dueWarning({ rungs, remaining: 200000 }).warning).toBeNull();
    const w1 = dueWarning({ rungs, remaining: 170000 });
    expect(w1.warning.say).toBe('3');
    expect(dueWarning({ rungs, warned: w1.warned, remaining: 150000 }).warning).toBeNull();
    const jump = dueWarning({ rungs, remaining: 30000 });
    expect(jump.warning.say).toBe('1');
    expect(jump.warned.sort()).toEqual([180000, 60000].sort());
  });
  it('billing modes', () => {
    const participants = ['h', 'g'];
    const m = { h: 10, g: 7 };
    expect(billingPlan({ participants, host: 'h', minutesByPerson: m })).toEqual([
      { payer: 'h', forPerson: 'h', minutes: 10 }, { payer: 'g', forPerson: 'g', minutes: 7 }]);
    expect(billingPlan({ participants, host: 'h', minutesByPerson: m, covers: { g: 'h' } })[1].payer).toBe('h');
    expect(billingPlan({ participants, host: 'h', billing: 'host-pays-all', minutesByPerson: m }).every((b) => b.payer === 'h')).toBe(true);
    expect(billingPlan({ participants, host: 'h', billing: 'split', minutesByPerson: m }).map((b) => b.minutes)).toEqual([9, 8]);
    expect(coopFactor({ factor: 0.75, min_players: 2 }, 2)).toBe(0.75);
    expect(coopFactor({ factor: 0.75 }, 1)).toBe(1);
  });
  it('exhaustion policies', () => {
    expect(onExhausted({ exhausted: ['g'] }).action).toBe('ask-cover');
    expect(onExhausted({ exhausted: ['g'], askedAtWarning: true }).action).toBe('continue');
    expect(onExhausted({ exhausted: ['g'], atZero: true }).action).toBe('stop');
    expect(onExhausted({ exhausted: ['g'], covered: ['g'], atZero: true }).action).toBe('continue');
    expect(onExhausted({ policy: 'drop-billing', exhausted: ['g'], atZero: true })).toMatchObject({ action: 'continue', unbilled: ['g'] });
    expect(onExhausted({ policy: 'stop-all', exhausted: ['g'], atZero: true }).action).toBe('stop');
  });
});
