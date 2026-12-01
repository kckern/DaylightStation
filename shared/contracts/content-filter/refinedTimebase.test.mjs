import { describe, it, expect } from 'vitest';
import { isRefinedEdl } from './refinedTimebase.mjs';

describe('isRefinedEdl', () => {
  it('an EDL is refined when it carries a timebase clock, whatever the source', () => {
    expect(isRefinedEdl({ timebase: { clock: 'vidangel' } })).toBe(true);
    expect(isRefinedEdl({ timebase: { clock: 'videoskip' } })).toBe(true);
    expect(isRefinedEdl({ cues: [] })).toBe(false);
    expect(isRefinedEdl({ timebase: {} })).toBe(false);
    expect(isRefinedEdl(null)).toBe(false);
  });
});
