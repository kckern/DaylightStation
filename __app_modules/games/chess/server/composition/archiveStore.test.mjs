// @vitest-environment node
// A chess game archived tells the economy's Gem Board (a win can be a gem).
import { describe, it, expect, vi } from 'vitest';
import { createChessArchiveStore } from './runtime.mjs';

describe('createChessArchiveStore', () => {
  it('writes the game under its day and tells the economy', () => {
    const writes = [];
    const dataService = { household: { write: (p, v) => { writes.push([p, v]); return true; } } };
    const onEvidenceChanged = vi.fn();
    const store = createChessArchiveStore({ dataService, onEvidenceChanged });
    expect(store.save({ played_on: '2026-11-04', result: 'win', completed: true, user_id: 'kid1' }, 'kid1')).toBe(true);
    expect(writes[0][0]).toContain('2026-11-04');
    expect(onEvidenceChanged).toHaveBeenCalledWith('chess.archive');
  });

  it('a hook that throws never fails the save', () => {
    const dataService = { household: { write: () => true } };
    const store = createChessArchiveStore({ dataService, onEvidenceChanged: () => { throw new Error('boom'); } });
    expect(store.save({ played_on: '2026-11-04' }, 'kid1')).toBe(true);
  });
});
