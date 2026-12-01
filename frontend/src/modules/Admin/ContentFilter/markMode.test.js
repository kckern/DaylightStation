import { describe, it, expect } from 'vitest';
import { markMode, markLabel, NEAR_PART_SEC } from './markMode.js';

// I / O near the part in hand move its edges; away from it they start a new part (review UX redesign, Task 10).
describe('markMode: what I and O will do at the playhead', () => {
  const part = { in: 100, out: 101 };
  // Arriving at a part the film waits 4 s before it (PREVIEW_LEAD_SEC); near must cover that (coordinator ruling, 2026-12-01).
  it('the near distance is 5 s: the 4 s arrival lead plus 1', () => expect(NEAR_PART_SEC).toBe(5));
  it('the arrival point, 4 s before the part, is near', () => expect(markMode({ t: 96, part })).toBe('edges'));
  it('inside the part → edges', () => expect(markMode({ t: 100.5, part })).toBe('edges'));
  it('within 5 s of either edge → edges, boundary included', () => {
    expect(markMode({ t: 95, part })).toBe('edges'); expect(markMode({ t: 106, part })).toBe('edges');
  });
  it('beyond 5 s → new', () => {
    expect(markMode({ t: 94.99, part })).toBe('new'); expect(markMode({ t: 106.01, part })).toBe('new');
  });
  it('no part in hand → new', () => expect(markMode({ t: 5, part: null })).toBe('new'));
  it('a pending mark wins everywhere', () => expect(markMode({ t: 100.5, part, pending: 40 })).toBe('pending'));
  it('near a part with no single edge → none', () => expect(markMode({ t: 100.5, part, adjustable: false })).toBe('none'));
  it('no playhead → none', () => expect(markMode({ t: null, part })).toBe('none'));
  it('labels', () => {
    expect(markLabel('edges', { index: 16 })).toBe('I/O → Part 17 edges');
    expect(markLabel('edges')).toBe('I/O → this part\'s edges');
    expect(markLabel('new')).toBe('I/O → new part');
    expect(markLabel('pending', { pending: 754.5 })).toBe('marking new part from 12:34.5 — O to finish, Esc to cancel');
    expect(markLabel('none')).toBe('I/O off: several parts together');
  });
});
