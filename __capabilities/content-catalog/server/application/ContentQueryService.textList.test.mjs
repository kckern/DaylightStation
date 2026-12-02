/**
 * A text search result names the list it plays in (readalong B14): `metadata.listId`
 * is its text: container (a chapter's book, a talk's conference, a poem's collection),
 * from the injected `textContainerOf` (TextCollectionAdapter.containerOf). Hymns,
 * containers and non-text items get none, and a failing lookup leaves the row as it was.
 */
import { describe, it, expect, vi } from 'vitest';
import { ContentQueryService } from './ContentQueryService.mjs';

function setup(items, textContainerOf) {
  const contentCatalog = {
    hasSource: () => true,
    sourcesFor: () => ['all'],
    searchCapabilities: () => ({ canonical: ['text'], specific: [] }),
    queryMappings: () => ({}),
    parseDirectReference: () => null,
    search: vi.fn(async () => ({ items })),
  };
  return new ContentQueryService({ contentCatalog, logger: { debug() {}, info() {}, warn() {} }, textContainerOf });
}

const containers = {
  'readalong:scripture/bom/sebom/34541': 'text:scripture/bom/alma',
  'talk:ldsgc/ldsgc202510/13': 'text:talk/ldsgc/ldsgc202510',
  'readalong:poetry/remedy/01': 'text:poem/remedy',
};

const chapter = { id: 'readalong:scripture/bom/sebom/34541', title: 'Alma 32', source: 'readalong', metadata: { textKind: 'scripture', match: { kind: 'reference' } } };
const talk = { id: 'talk:ldsgc/ldsgc202510/13', title: 'Alma Peacemakers', source: 'local-content', metadata: { textKind: 'talk', match: { kind: 'name', field: 'title' } } };
const poem = { id: 'readalong:poetry/remedy/01', title: 'Alma Poem', source: 'readalong', metadata: { textKind: 'poem', match: { kind: 'name' } } };
const hymn = { id: 'singalong:hymn/5', title: 'Alma Hymn', source: 'singalong', metadata: { textKind: 'hymn', match: { kind: 'name' } } };
const book = { id: 'text:scripture/bom/alma', title: 'Alma', source: 'text', itemType: 'container', metadata: { textKind: 'scripture', match: { kind: 'book' } } };
const song = { id: 'plex:1', title: 'Alma Song', source: 'plex', metadata: {} };

describe('ContentQueryService.search: a text result names its list', () => {
  it('sets metadata.listId on chapters, talks and poems; never on hymns, containers or other items', async () => {
    const containerOf = vi.fn(async (id) => containers[id] ?? null);
    const svc = setup([chapter, talk, poem, hymn, book, song], containerOf);
    const { items } = await svc.search({ text: 'alma' });
    const byId = Object.fromEntries(items.map(i => [i.id, i.metadata?.listId]));
    expect(byId['readalong:scripture/bom/sebom/34541']).toBe('text:scripture/bom/alma');
    expect(byId['talk:ldsgc/ldsgc202510/13']).toBe('text:talk/ldsgc/ldsgc202510');
    expect(byId['readalong:poetry/remedy/01']).toBe('text:poem/remedy');
    expect(byId['singalong:hymn/5']).toBeUndefined();
    expect(byId['text:scripture/bom/alma']).toBeUndefined();
    expect(byId['plex:1']).toBeUndefined();
    expect(containerOf).not.toHaveBeenCalledWith('text:scripture/bom/alma');
    expect(containerOf).not.toHaveBeenCalledWith('plex:1');
    // the match is kept as it came
    expect(items.find(i => i.id === chapter.id).metadata.match).toEqual({ kind: 'reference' });
  });

  it('times the step in the perf answer (content-query.search.perf)', async () => {
    const svc = setup([chapter], async (id) => containers[id] ?? null);
    const { _perf } = await svc.search({ text: 'alma' });
    expect(typeof _perf.textListMs).toBe('number');
  });

  it('a failed lookup leaves the row without a listId', async () => {
    const svc = setup([chapter], async () => { throw new Error('index away'); });
    const { items } = await svc.search({ text: 'alma' });
    expect(items).toHaveLength(1);
    expect(items[0].metadata.listId).toBeUndefined();
  });

  it('without a textContainerOf, rows are unchanged', async () => {
    const svc = setup([chapter], undefined);
    const { items } = await svc.search({ text: 'alma' });
    expect(items[0].metadata.listId).toBeUndefined();
  });
});
