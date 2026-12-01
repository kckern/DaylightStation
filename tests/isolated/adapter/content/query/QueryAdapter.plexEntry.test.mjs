import { describe, it, expect, vi } from 'vitest';
import { QueryAdapter } from "../../../../../__capabilities/content-catalog/server/adapters/providers/query/QueryAdapter.mjs";

const query = { title: 'Christmas Fireplace', audio: { contentId: 'plex:672290', behavior: 'skip' },
  items: [{ type: 'plex', contentId: 'plex:663034' }] };

describe('QueryAdapter plex entry', () => {
  it('resolves the named Plex item and carries the root audio', async () => {
    const resolvePlayables = vi.fn(async () => [{ id: 'plex:663034', mediaType: 'video' }]);
    const registry = { resolve: vi.fn(() => ({ adapter: { resolvePlayables }, localId: '663034' })) };
    const adapter = new QueryAdapter({ savedQueryService: { getQuery: () => query }, registry });
    const items = await adapter.resolvePlayables('query:christmas-fireplace');
    expect(registry.resolve).toHaveBeenCalledWith('plex:663034');
    expect(resolvePlayables).toHaveBeenCalledWith('663034');
    expect(items.map(i => i.id)).toEqual(['plex:663034']);
    expect(items.audio).toEqual({ contentId: 'plex:672290', behavior: 'skip' });
  });
  it('returns nothing, without throwing, for a bad contentId or an unresolvable item', async () => {
    const bad = new QueryAdapter({ savedQueryService: { getQuery: () => ({ items: [{ type: 'plex', contentId: 'nope' }] }) } });
    expect(await bad.resolvePlayables('query:x')).toHaveLength(0);
    const gone = new QueryAdapter({ savedQueryService: { getQuery: () => query }, registry: { resolve: () => null } });
    expect(await gone.resolvePlayables('query:x')).toHaveLength(0);
  });
});

describe('QueryAdapter per-entry days and audio', () => {
  const ambiance = { title: 'Christmas Ambiance', items: [
    { type: 'plex', contentId: 'plex:663034', days: 'M•W', audio: { contentId: 'plex:672291', behavior: 'skip' } },
    { type: 'plex', contentId: 'plex:111', days: 'Sunday', audio: { contentId: 'plex:999' } },
    { type: 'plex', contentId: 'plex:222' },
  ] };
  const registry = { resolve: (id) => ({ adapter: { resolvePlayables: async () => [{ id }] }, localId: id.slice(5) }) };
  const on = (iso) => new QueryAdapter({ savedQueryService: { getQuery: () => ambiance }, registry, now: () => new Date(`${iso}T12:00:00`) });

  it('Monday: the M•W entry and its audio, plus the entry with no days', async () => {
    const items = await on('2026-11-30').resolvePlayables('query:a');
    expect(items.map(i => i.id)).toEqual(['plex:663034', 'plex:222']);
    expect(items.audio.contentId).toBe('plex:672291');
  });
  it('Sunday: the Sunday entry and its audio instead', async () => {
    const items = await on('2026-11-29').resolvePlayables('query:a');
    expect(items.map(i => i.id)).toEqual(['plex:111', 'plex:222']);
    expect(items.audio.contentId).toBe('plex:999');
  });
  it('Tuesday: only the entry with no days, and no audio', async () => {
    const items = await on('2026-12-01').resolvePlayables('query:a');
    expect(items.map(i => i.id)).toEqual(['plex:222']);
    expect(items.audio).toBeUndefined();
  });
});
