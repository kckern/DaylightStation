import { describe, it, expect } from 'vitest';
import { createEventIdFilter } from './eventIdFilter.mjs';

describe('createEventIdFilter', () => {
  it('admits an event once and rejects the same id again', () => {
    const filter = createEventIdFilter();
    expect(filter.admit({ eid: 'a' })).toBe(true);
    expect(filter.admit({ eid: 'a' })).toBe(false);
    expect(filter.admit({ eid: 'b' })).toBe(true);
    expect(filter.stats()).toEqual({ remembered: 2, duplicates: 1 });
  });

  it('always admits events without an id (older bundles, other clients)', () => {
    const filter = createEventIdFilter();
    expect(filter.admit({})).toBe(true);
    expect(filter.admit({})).toBe(true);
    expect(filter.admit({ eid: '' })).toBe(true);
    expect(filter.admit(null)).toBe(true);
  });

  it('forgets the oldest ids past its capacity', () => {
    const filter = createEventIdFilter({ capacity: 2 });
    filter.admit({ eid: 'a' });
    filter.admit({ eid: 'b' });
    filter.admit({ eid: 'c' });
    expect(filter.admit({ eid: 'a' })).toBe(true);
    expect(filter.admit({ eid: 'c' })).toBe(false);
  });
});
