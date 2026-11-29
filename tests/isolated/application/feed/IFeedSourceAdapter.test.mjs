import { vi } from 'vitest';
import { IFeedSourceAdapter, isFeedSourceAdapter, CONTENT_TYPES } from "../../../../__app_modules/media/feed/server/application/ports/IFeedSourceAdapter.mjs";

describe('IFeedSourceAdapter', () => {
  describe('CONTENT_TYPES', () => {
    test('is frozen, so adapters cannot add or rename a content type at runtime', () => {
      expect(Object.isFrozen(CONTENT_TYPES)).toBe(true);
    });
  });

  describe('provides getter', () => {
    test('base class returns empty array', () => {
      const adapter = new IFeedSourceAdapter();
      expect(adapter.provides).toEqual([]);
    });

    test('subclass can override provides', () => {
      class TestAdapter extends IFeedSourceAdapter {
        get sourceType() { return 'test'; }
        get provides() { return [CONTENT_TYPES.FEEDS]; }
      }
      const adapter = new TestAdapter();
      expect(adapter.provides).toEqual(['feeds']);
    });
  });
});
