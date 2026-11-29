// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';
import { earningsWeekOwed } from './weekOwed.mjs';

describe('earningsWeekOwed', () => {
  it('previews fresh and answers silver and gems', async () => {
    const preview = { preview: vi.fn(async () => ({ totals: { silver: 7, gems: 2 } })) };
    expect(await earningsWeekOwed(preview)('kid-one', '2026-11-23')).toEqual({ silver: 7, gems: 2 });
    expect(preview.preview).toHaveBeenCalledWith({ learnerId: 'kid-one', week: '2026-11-23', fresh: true });
  });
  it('fills a missing currency with 0', async () => {
    expect(await earningsWeekOwed({ preview: async () => ({ totals: { silver: 3 } }) })('kid-one', '2026-11-23')).toEqual({ silver: 3, gems: 0 });
  });
  it('is null for a person the preview does not know, and throws anything else', async () => {
    const notFound = Object.assign(new Error('learner not found'), { name: 'EntityNotFoundError' });
    expect(await earningsWeekOwed({ preview: async () => { throw notFound; } })('nobody', '2026-11-23')).toBeNull();
    await expect(earningsWeekOwed({ preview: async () => { throw new Error('disk'); } })('kid-one', '2026-11-23')).rejects.toThrow('disk');
  });
});
