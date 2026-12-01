import { describe, it, expect, vi } from 'vitest';
import { TextBrowseService } from './TextBrowseService.mjs';

const logger = () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn() });
const LEVEL = {
  id: 'text:scripture/bom', source: 'text', itemType: 'container', title: 'Book of Mormon', kind: 'collection',
  parents: [{ id: 'text:scripture', title: 'Scripture' }],
  items: [{ id: 'text:scripture/bom/alma', title: 'Alma', line2: '63 chapters', kind: 'book', playable: false, browsable: true }],
  total: 1,
};

function catalog({ list = LEVEL, source = 'text', fail = null } = {}) {
  return {
    resolve: vi.fn((id) => (id.startsWith('text:') ? { source, localId: id.slice(5) } : null)),
    getList: vi.fn(async () => { if (fail) throw fail; return list; }),
  };
}

describe('TextBrowseService', () => {
  it('answers the level in the browse shape and logs it at debug', async () => {
    const log = logger();
    const c = catalog();
    const out = await new TextBrowseService({ contentCatalog: c, logger: log }).browse('scripture/bom');
    expect(c.getList).toHaveBeenCalledWith({ source: 'text', localId: 'scripture/bom' }, 'text:scripture/bom');
    expect(out).toEqual({ kind: 'ok', level: {
      id: 'text:scripture/bom', title: 'Book of Mormon', kind: 'collection',
      parents: [{ id: 'text:scripture', title: 'Scripture' }], items: LEVEL.items, total: 1,
    } });
    expect(log.debug).toHaveBeenCalledWith('text.browse.served', { path: 'scripture/bom', items: 1, ms: expect.any(Number) });
  });

  it('not_found for a path that is no level, or no text source', async () => {
    expect(await new TextBrowseService({ contentCatalog: catalog({ list: null }) }).browse('nope')).toEqual({ kind: 'not_found' });
    expect(await new TextBrowseService({ contentCatalog: catalog({ source: 'readalong' }) }).browse('x')).toEqual({ kind: 'not_found' });
    expect(await new TextBrowseService({ contentCatalog: { resolve: () => null, getList: vi.fn() } }).browse('x')).toEqual({ kind: 'not_found' });
  });

  it('failed, logged, when the level cannot be read', async () => {
    const log = logger();
    const out = await new TextBrowseService({ contentCatalog: catalog({ fail: new Error('mount gone') }), logger: log }).browse('hymn');
    expect(out).toEqual({ kind: 'failed' });
    expect(log.warn).toHaveBeenCalledWith('text.browse.failed', { path: 'hymn', error: 'mount gone' });
  });
});
