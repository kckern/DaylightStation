import { describe, it, expect } from 'vitest';
import { libraryKindOf, isOrderedWork, libraryKindMap } from './orderedWork.mjs';

describe('item-declared library kind', () => {
  const kinds = libraryKindMap({ Music: 'music' });
  it('an item may declare its own kind', () => {
    expect(libraryKindOf({ metadata: { libraryKind: 'books' } }, kinds)).toBe('books');
  });
  it('a declared kind outside the known set is ignored', () => {
    expect(libraryKindOf({ metadata: { libraryKind: 'podcasts' } }, kinds)).toBe(null);
  });
  it('declared books are an ordered work even with no library config', () => {
    const parts = [{ metadata: { libraryKind: 'books' } }, { metadata: { libraryKind: 'books' } }];
    expect(isOrderedWork(parts, new Map())).toBe(true);
  });
  it('a Plex library still decides when the item declares nothing', () => {
    expect(libraryKindOf({ metadata: { librarySectionTitle: 'Music' } }, kinds)).toBe('music');
  });
  it('with no config, items that name a library and declare nothing are not an ordered work', () => {
    const parts = [{ metadata: { librarySectionTitle: 'Audiobooks' } }];
    expect(isOrderedWork(parts, new Map())).toBe(false);
    expect(isOrderedWork(parts, null)).toBe(false);
    expect(isOrderedWork([{ metadata: {} }], new Map())).toBe(false);
  });
  it('a declared book mixed with songs is not an ordered work', () => {
    const items = [{ metadata: { libraryKind: 'books' } }, { metadata: { librarySectionTitle: 'Music' } }];
    expect(isOrderedWork(items, kinds)).toBe(false);
  });
});
