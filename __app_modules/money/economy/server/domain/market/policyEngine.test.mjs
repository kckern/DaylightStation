import { describe, it, expect } from 'vitest';
import { evaluatePolicies, refusalMessage } from './policyEngine.mjs';

const config = {
  policy_check_at: ['purchase', 'start'],
  policies: [
    { id: 'hours', applies_to: { product: 'game-time' },
      when: [{ any: [{ day_type: ['school-day'], time_after: '15:30' }, { day_type: ['weekend', 'holiday'], time_after: '09:00' }] }],
      message: 'Game time opens after 3:30 on school days.' },
    { id: 'school-first', applies_to: { product: 'game-time' }, when: [{ gate: 'schoolwork-done' }] },
    { id: 'caps', applies_to: { product: 'game-time' }, limits: [{ per: 'week', minutes: 180 }, { per: 'day', minutes: 45 }],
      per_person_override: { kid2: { per: 'day', minutes: 30 } } },
    { id: 'big-transfers', applies_to: { action: 'transfer' }, when: [{ amount_over: { gold: 10 } }], on_match: 'parent-approval' },
    { id: 'continuous-only', applies_to: { product: 'game-time' }, check_at: ['continuous'], when: [{ switch: 'never' }] },
    { id: 'invest-share', applies_to: { action: 'trade' }, limits: [{ per: 'all', percent_of_balance: 30, currency: 'gold' }] },
  ],
};
const usage = (u) => (limit) => u[limit.per] ?? 0;
const facts = (o = {}) => ({
  calendar: { weekday: 2, minutes: 16 * 60, dayType: 'school-day' },
  gates: { 'schoolwork-done': true }, balances: { gold: 100 }, usageFor: usage({}), ...o,
});
const buy = (o = {}) => ({ action: 'purchase', checkPoint: 'purchase', person: 'kid1', product: 'game-time', units: { minutes: 15 }, ...o });

describe('policy engine', () => {
  it('allows when every policy holds', () => {
    expect(evaluatePolicies(buy(), facts(), config).outcome).toBe('allow');
  });
  it('refuses outside hours, with the policy message', () => {
    const r = evaluatePolicies(buy(), facts({ calendar: { weekday: 2, minutes: 10 * 60, dayType: 'school-day' } }), config);
    expect(r.outcome).toBe('refuse');
    expect(refusalMessage(r)).toBe('Game time opens after 3:30 on school days.');
    expect(evaluatePolicies(buy(), facts({ calendar: { weekday: 6, minutes: 10 * 60, dayType: 'weekend' } }), config).outcome).toBe('allow');
  });
  it('refuses when a gate is closed', () => {
    const r = evaluatePolicies(buy(), facts({ gates: { 'schoolwork-done': false } }), config);
    expect(r.reasons[0]).toMatchObject({ policy: 'school-first', why: 'gate:schoolwork-done' });
  });
  it('limits count usage and honour per-person overrides', () => {
    expect(evaluatePolicies(buy(), facts({ usageFor: usage({ day: 40 }) }), config).outcome).toBe('refuse');
    expect(evaluatePolicies(buy(), facts({ usageFor: usage({ day: 30 }) }), config).outcome).toBe('allow');
    expect(evaluatePolicies(buy({ person: 'kid2' }), facts({ usageFor: usage({ day: 20 }) }), config).outcome).toBe('refuse');
    const r = evaluatePolicies(buy(), facts({ usageFor: usage({ week: 170 }) }), config);
    expect(r.trace.find((t) => t.why === 'cap-reached')).toMatchObject({ remaining: 10 });
    expect(refusalMessage(r)).toBe('Only 10 more minutes this week.');
    expect(refusalMessage(evaluatePolicies(buy(), facts({ usageFor: usage({ day: 45 }) }), config))).toBe("You've used all of this today.");
  });
  it('on_match escalates to parent approval only when matched', () => {
    const t = { action: 'transfer', checkPoint: 'purchase', person: 'kid1', amount: { gold: 12 } };
    expect(evaluatePolicies(t, facts(), config).outcome).toBe('parent-approval');
    expect(evaluatePolicies({ ...t, amount: { gold: 5 } }, facts(), config).outcome).toBe('allow');
  });
  it('check points skip policies not checked there; spending pause always refuses', () => {
    expect(evaluatePolicies(buy({ checkPoint: 'continuous' }), facts({ gates: {} }), config).outcome).toBe('refuse'); // continuous-only fails (switch never off)
    expect(evaluatePolicies(buy({ checkPoint: 'continuous' }), facts({ gates: {}, switches: { never: true } }), config).outcome).toBe('allow');
    expect(evaluatePolicies(buy(), facts({ switches: { spending_paused: true } }), config).outcome).toBe('refuse');
  });
  it('percent-of-balance limits', () => {
    const t = { action: 'trade', checkPoint: 'purchase', person: 'kid1', amount: { gold: 20 } };
    expect(evaluatePolicies(t, facts({ usageFor: () => 0 }), config).outcome).toBe('allow');
    expect(evaluatePolicies(t, facts({ usageFor: () => 20 }), config).outcome).toBe('refuse'); // 40 of 120 > 30%
  });
});
