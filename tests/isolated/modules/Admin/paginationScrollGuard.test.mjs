import { describe, it, expect } from 'vitest';
import { shouldRunScrollToHighlighted } from "../../../../__capabilities/content-catalog/browser/combobox/comboboxScroll.js";

// Since "Preserve Catalog scroll anchors across page commits" the guard no
// longer asks whether a load-more is in flight: it asks whether the SAME option
// is still highlighted. A page that prepends moves that option to a new index,
// and its position then belongs to the scroll anchor, not to this effect.
describe('shouldRunScrollToHighlighted', () => {
  it('returns false when highlightedIdx is negative', () => {
    expect(shouldRunScrollToHighlighted({
      highlightedIdx: -1, prevIdx: 5, hasSameHighlight: false
    })).toEqual({ run: false, reason: 'no-highlight' });
  });

  it('returns false on initial render (prevIdx === -1)', () => {
    expect(shouldRunScrollToHighlighted({
      highlightedIdx: 3, prevIdx: -1, hasSameHighlight: false
    })).toEqual({ run: false, reason: 'initial-render' });
  });

  it('returns false when a page shifts the same highlighted option to a new index', () => {
    expect(shouldRunScrollToHighlighted({
      highlightedIdx: 23, prevIdx: 3, hasSameHighlight: true
    })).toEqual({ run: false, reason: 'no-change' });
  });

  it('returns true when a different option is highlighted', () => {
    expect(shouldRunScrollToHighlighted({
      highlightedIdx: 4, prevIdx: 3, hasSameHighlight: false
    })).toEqual({ run: true, reason: 'navigation' });
  });

  it('returns false when highlightedIdx did not change', () => {
    // This covers benign re-runs from unrelated state changes.
    expect(shouldRunScrollToHighlighted({
      highlightedIdx: 3, prevIdx: 3, hasSameHighlight: false
    })).toEqual({ run: false, reason: 'no-change' });
  });
});
