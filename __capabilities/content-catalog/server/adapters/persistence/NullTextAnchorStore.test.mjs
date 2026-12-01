import { describe, it, expect } from 'vitest';
import { NullTextAnchorStore } from './NullTextAnchorStore.mjs';
import { isTextAnchorStore } from '../../application/ports/ITextAnchorStore.mjs';

describe('NullTextAnchorStore', () => {
  it('is a text anchor store that has no anchors', () => {
    const store = new NullTextAnchorStore();
    expect(isTextAnchorStore(store)).toBe(true);
    expect(store.load('talk:x', 'default')).toEqual([]);
  });

  it('refuses to save, with an error that says why', () => {
    expect(() => new NullTextAnchorStore().save('talk:x', 'default', [])).toThrow(/no household/);
  });
});
