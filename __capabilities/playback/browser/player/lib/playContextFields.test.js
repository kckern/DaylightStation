import { describe, it, expect } from 'vitest';
import { playContextFields } from './playContextFields.js';

describe('playContextFields', () => {
  it('forwards the item meta playContext as the report context', () => {
    const playContext = { surface: 'fitness', initiation: 'app' };
    expect(playContextFields({ title: 'T', playContext })).toEqual({ context: playContext });
  });
  it('adds nothing when the item has no playContext', () => {
    expect(playContextFields({ title: 'T' })).toEqual({});
    expect(playContextFields(null)).toEqual({});
    expect(playContextFields(undefined)).toEqual({});
  });
  it('ignores a playContext that is not an object', () => {
    expect(playContextFields({ playContext: 'fitness' })).toEqual({});
    expect(playContextFields({ playContext: ['fitness'] })).toEqual({});
  });
});
