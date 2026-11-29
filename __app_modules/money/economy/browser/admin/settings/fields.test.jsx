import { describe, it, expect } from 'vitest';
import { setIn, getIn, toNumber } from './fields.jsx';

describe('settings fields', () => {
  it('reads a NumberInput value as a number, or nothing for empty and not-a-number', () => {
    expect(toNumber('12.5')).toBe(12.5);
    expect(toNumber(0)).toBe(0);
    expect(toNumber('')).toBeUndefined();
    expect(toNumber(null)).toBeUndefined();
    expect(toNumber('-')).toBeUndefined();
  });

  it('sets and removes nested paths without touching the original', () => {
    const a = { metered: { settle_step_ms: 60000, warnings: [] } };
    const b = setIn(a, 'metered.blind_grace_ms', 90000);
    expect(b.metered).toEqual({ settle_step_ms: 60000, warnings: [], blind_grace_ms: 90000 });
    expect(a.metered.blind_grace_ms).toBeUndefined();
    expect(setIn(b, 'metered.settle_step_ms', undefined).metered).toEqual({ warnings: [], blind_grace_ms: 90000 });
    expect(getIn(setIn({}, 'a.b.c', 1), 'a.b.c')).toBe(1);
  });
});
