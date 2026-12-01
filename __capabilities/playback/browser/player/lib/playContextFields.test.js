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

import { withInitiation, withCurrentInitiation } from './playContextFields.js';
import { heldQueueStart } from './heldQueueStart.js';

const ctx = { surface: 'media', initiation: 'queue', entry: { point: 'home', section: 'new', position: 2 } };

describe('withInitiation / withCurrentInitiation', () => {
  it('changes only the initiation and keeps every other field', () => {
    expect(withInitiation({ contentId: 'a', playContext: ctx }, 'picked')).toEqual({ contentId: 'a', playContext: { ...ctx, initiation: 'picked' } });
  });
  it('leaves an item without a context alone', () => {
    const item = { contentId: 'a' };
    expect(withInitiation(item, 'picked')).toBe(item);
  });
  it('marks the current item and its queue entry only', () => {
    const snapshot = { queue: { currentIndex: 1, items: [{ queueItemId: 'x', playContext: ctx }, { queueItemId: 'y', playContext: ctx }] },
      currentItem: { contentId: 'y', playContext: ctx } };
    const out = withCurrentInitiation(snapshot, 'resumed');
    expect(out.queue.items.map((item) => item.playContext.initiation)).toEqual(['queue', 'resumed']);
    expect(out.currentItem.playContext.initiation).toBe('resumed');
  });
});

describe('heldQueueStart (a screen Player starting a held queue on Play)', () => {
  it('starts the first entry as picked; the rest stay queued', () => {
    const out = heldQueueStart({ currentIndex: -1, items: [{ queueItemId: 'x', playContext: ctx }, { queueItemId: 'y', playContext: ctx }] });
    expect(out.currentIndex).toBe(0);
    expect(out.executionOrder).toEqual(['x', 'y']);
    expect(out.items.map((item) => item.playContext.initiation)).toEqual(['picked', 'queue']);
  });
});
