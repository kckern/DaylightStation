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
