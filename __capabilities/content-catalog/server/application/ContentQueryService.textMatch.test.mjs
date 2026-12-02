/**
 * A text item matched two ways (a chapter by its heading and by words in a verse; spec
 * 10.4) is one row: the best-ranked match is kept, so names rank above text and the
 * item never appears twice. Items without `metadata.match` are never merged.
 */
import { describe, it, expect, vi } from 'vitest';
import { ContentQueryService } from './ContentQueryService.mjs';

function setup(bySource) {
  const contentCatalog = {
    hasSource: (s) => s in bySource,
    sourcesFor: () => Object.keys(bySource),
    searchCapabilities: () => ({ canonical: ['text'], specific: [] }),
    queryMappings: () => ({}),
    parseDirectReference: () => null,
    search: vi.fn(async (source) => ({ items: bySource[source] })),
  };
  return new ContentQueryService({ contentCatalog, logger: { debug() {}, info() {}, warn() {} } });
}

const chapter = (match) => ({ id: 'readalong:scripture/bom/sebom/34541', title: 'Alma 32', source: 'readalong', metadata: { textKind: 'scripture', match } });

describe('ContentQueryService.search: one row per text item', () => {
  it('keeps the heading match and drops the same chapter matched by its words', async () => {
    const svc = setup({
      readalong: [chapter({ kind: 'heading' })],
      text: [chapter({ kind: 'phrase', block: 3, snippet: '…success among the poor…' })],
    });
    const { items } = await svc.search({ text: 'success among the poor' });
    expect(items.map(i => [i.id, i.metadata.match.kind])).toEqual([['readalong:scripture/bom/sebom/34541', 'heading']]);
  });

  it('never merges two results that carry no match (other sources keep their rows)', async () => {
    const svc = setup({
      plex: [{ id: 'plex:1', title: 'Alma Story', source: 'plex', metadata: {} }, { id: 'plex:1', title: 'Alma Story', source: 'plex', metadata: {} }],
    });
    const { items } = await svc.search({ text: 'alma story' });
    expect(items).toHaveLength(2);
  });
});

describe('ContentQueryService.searchStream: one row per text item', () => {
  it('streams a chapter matched by two sources once', async () => {
    const svc = setup({
      readalong: [chapter({ kind: 'heading' })],
      text: [chapter({ kind: 'phrase', block: 3 })],
    });
    const ids = [];
    for await (const ev of svc.searchStream({ text: 'success among the poor' })) {
      if (ev.event === 'results') ids.push(...ev.items.map(i => i.id));
    }
    expect(ids).toEqual(['readalong:scripture/bom/sebom/34541']);
  });

  it('never merges two results that carry no match', async () => {
    const svc = setup({
      a: [{ id: 'plex:1', title: 'Alma Story', source: 'a', metadata: {} }],
      b: [{ id: 'plex:1', title: 'Alma Story', source: 'b', metadata: {} }],
    });
    const ids = [];
    for await (const ev of svc.searchStream({ text: 'alma story' })) {
      if (ev.event === 'results') ids.push(...ev.items.map(i => i.id));
    }
    expect(ids).toEqual(['plex:1', 'plex:1']);
  });
});
