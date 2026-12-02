/**
 * The text: source searches the words in the text (spec 10.4, 10.5; plan A14d): only a
 * query of two or more words, every word in one verse, paragraph or stanza, an exact
 * phrase above scattered words, each hit the chapter, talk, hymn or poem item with
 * `metadata.match = {kind: 'phrase'|'words', block, snippet}`. The index is built by the
 * boot warm-up (prepareSearch) from the adapters' text documents. Never logs the query.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { TextCollectionAdapter } from './TextCollectionAdapter.mjs';
import { TextSearchIndex } from '../../../application/text/TextSearchIndex.mjs';
import { scriptureBlocks, talkBlocks, stanzaBlocks } from '../../../domain/text/textBlocks.mjs';

const ALMA_17 = [
  { verse_id: '33996', verse: '1', text: 'And now it came to pass that as Alma was journeying.', headings: { heading: 'The sons of Mosiah' } },
  { verse_id: '33997', verse: '2', text: 'Now these sons of Mosiah had waxed strong after much labor in the knowledge of the truth.' },
];
const ALMA_32 = [
  { verse_id: '34541', verse: '1', text: 'And it came to pass that they did go forth.', headings: { heading: 'Some Success' } },
  { verse_id: '34542', verse: '2', text: 'And it came to pass that after much labor among them, they began to have success.' },
];
const TALK = ['## Peace', 'Peacemaking in our communities begins at home.', 'Labor much after the manner of happiness.'];
const HYMN_5 = [['High on the mountain top', 'A banner is unfurled.']];

function playable(id, title, metadata = {}) {
  return { id, title, mediaUrl: `/m/${id}`, metadata, isPlayable: () => true };
}

function makeAdapter({ withIndex = true } = {}) {
  const items = {
    'scripture/bom/sebom/33996': playable('readalong:scripture/bom/sebom/33996', 'Alma 17', { textKind: 'scripture' }),
    'scripture/bom/sebom/34541': playable('readalong:scripture/bom/sebom/34541', 'Alma 32', { textKind: 'scripture' }),
    'talks/ldsgc/ldsgc202510/12': playable('talk:ldsgc/ldsgc202510/12', 'Blessed Are the Peacemakers',
      { textKind: 'talk', speaker: 'Elder Gary E. Stevenson', conference: 'October 2025' }),
    'hymn/5': playable('singalong:hymn/5', 'High on the Mountain Top', { textKind: 'hymn' }),
  };
  const doc = (id, kind, blocks) => ({ id, kind, load: async () => blocks });
  const readalong = {
    source: 'readalong',
    textDocuments: vi.fn(async () => [
      doc('readalong:scripture/bom/sebom/33996', 'scripture', scriptureBlocks(ALMA_17)),
      doc('readalong:scripture/bom/sebom/34541', 'scripture', scriptureBlocks(ALMA_32)),
      doc('talk:ldsgc/ldsgc202510/12', 'talk', talkBlocks(TALK)),
    ]),
    textSourcesSignature: () => 'r1',
    getItem: async (localId) => items[localId] ?? null,
    scriptureIndex: async () => ({ chapters: [], volumeTitles: {} }),
  };
  const singalong = {
    source: 'singalong',
    textDocuments: vi.fn(async () => [doc('singalong:hymn/5', 'hymn', stanzaBlocks(HYMN_5))]),
    textSourcesSignature: () => 's1',
    getItem: async (localId) => items[localId] ?? null,
    songEntries: async () => [],
  };
  const registry = { get: (name) => ({ readalong, singalong })[name] };
  const logger = { info: vi.fn(), warn: vi.fn(), debug: vi.fn() };
  const textIndex = withIndex ? new TextSearchIndex({ registry, logger }) : null;
  const adapter = new TextCollectionAdapter({ registry, logger, textIndex });
  return { adapter, textIndex, logger, readalong };
}

describe('TextCollectionAdapter.search: words in the text', () => {
  let ctx;
  beforeEach(async () => {
    ctx = makeAdapter();
    await ctx.textIndex.build();
  });

  it('a one-word query never searches the text', async () => {
    expect(await ctx.adapter.search({ text: 'labor' })).toEqual({ items: [], total: 0 });
  });

  it('"after much labor": the exact phrase first, then scattered words, each the item with its block', async () => {
    const { items } = await ctx.adapter.search({ text: 'after much labor' });
    expect(items.map(i => i.id)).toEqual([
      'readalong:scripture/bom/sebom/33996',
      'readalong:scripture/bom/sebom/34541',
      'talk:ldsgc/ldsgc202510/12',
    ]);
    const alma32 = items[1];
    const block = scriptureBlocks(ALMA_32).findIndex(b => b.t === 'verse' && b.n === '2');
    expect(alma32.metadata.match).toMatchObject({ kind: 'phrase', block, verse: '2' });
    expect(alma32.metadata.match.snippet).toContain('after much labor');
    expect(alma32.metadata.textKind).toBe('scripture');
    expect(items[2].metadata.match).toMatchObject({ kind: 'words', block: talkBlocks(TALK).length - 1 });
    expect(items[2].subtitle).toBe('Elder Gary E. Stevenson');
  });

  it('finds a hymn by a line', async () => {
    const { items } = await ctx.adapter.search({ text: 'banner is unfurled' });
    expect(items.map(i => [i.id, i.metadata.match.kind])).toEqual([['singalong:hymn/5', 'phrase']]);
  });

  it('leaves the item the adapter answered untouched', async () => {
    await ctx.adapter.search({ text: 'after much labor' });
    const again = await ctx.readalong.getItem('scripture/bom/sebom/34541');
    expect(again.metadata.match).toBeUndefined();
  });

  it('logs the counts and time, never the query', async () => {
    await ctx.adapter.search({ text: 'after much labor' });
    const [event, data] = ctx.logger.debug.mock.calls.find(([e]) => e === 'text.search');
    expect(event).toBe('text.search');
    expect(data).toMatchObject({ words: 3, hits: { scripture: 2, talk: 1, hymn: 0, poem: 0 } });
    expect(typeof data.ms).toBe('number');
    expect(JSON.stringify(ctx.logger.debug.mock.calls)).not.toContain('labor');
  });

  it('the build logs text.index.built with its size', () => {
    const built = ctx.logger.info.mock.calls.find(([e]) => e === 'text.index.built');
    expect(built[1]).toMatchObject({ collections: { scripture: 2, talk: 1, hymn: 1, poem: 0 } });
    expect(built[1].entries).toBe(7);
    expect(typeof built[1].ms).toBe('number');
    expect(typeof built[1].bytes).toBe('number');
  });
});

describe('TextCollectionAdapter.search: text.search.slow', () => {
  const run = async (answer) => {
    const logger = { info: vi.fn(), warn: vi.fn(), debug: vi.fn() };
    const textIndex = { query: vi.fn(async () => answer), build: async () => ({}) };
    const adapter = new TextCollectionAdapter({ registry: { get: () => null }, logger, textIndex });
    await adapter.search({ text: 'after much labor' });
    return logger.warn.mock.calls.filter(([e]) => e === 'text.search.slow');
  };

  it('warns when the index scan was cut short by its budget', async () => {
    const slow = await run({ hits: [], truncated: true });
    expect(slow).toHaveLength(1);
    expect(slow[0][1]).toMatchObject({ truncated: true, words: 3 });
    expect(typeof slow[0][1].ms).toBe('number');
  });

  it('does not warn for a quick scan', async () => {
    expect(await run({ hits: [], truncated: false })).toEqual([]);
  });
});

describe('TextCollectionAdapter.search: before and without an index', () => {
  it('answers nothing while the index is not built', async () => {
    const { adapter } = makeAdapter();
    expect((await adapter.search({ text: 'after much labor' })).items).toEqual([]);
  });

  it('answers nothing with no index at all', async () => {
    const { adapter } = makeAdapter({ withIndex: false });
    expect((await adapter.search({ text: 'after much labor' })).items).toEqual([]);
  });

  it('prepareSearch builds the index', async () => {
    const { adapter, textIndex } = makeAdapter();
    await adapter.prepareSearch();
    expect(textIndex.ready).toBe(true);
  });

  it('prepareSearch warms the scripture chapter-heading cache, and a failure there is logged', async () => {
    const { adapter, readalong, logger } = makeAdapter();
    readalong.warmHeadingCache = vi.fn(async () => { throw new Error('mount away'); });
    await adapter.prepareSearch();
    expect(readalong.warmHeadingCache).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith('text.headings.warm-failed', { error: 'mount away' });
  });
});

describe('TextSearchIndex: rebuilt when a collection changes', () => {
  it('checks the folders at most once a minute and rebuilds in the background', async () => {
    let clock = 0;
    let sig = 'r1';
    const doc = (id, text) => ({ id, kind: 'hymn', load: async () => stanzaBlocks([[text]]) });
    let docs = [doc('singalong:hymn/1', 'alpha beta')];
    const singalong = { source: 'singalong', textDocuments: async () => docs, textSourcesSignature: () => sig };
    const index = new TextSearchIndex({ registry: { get: (n) => (n === 'singalong' ? singalong : null) }, now: () => clock });
    await index.build();
    expect((await index.query(['gamma', 'delta'])).hits).toEqual([]);

    docs = [...docs, doc('singalong:hymn/2', 'gamma delta')];
    sig = 'r2';
    clock = 30_000;
    await index.query(['gamma', 'delta']);
    await new Promise(r => setTimeout(r, 20));
    expect((await index.query(['gamma', 'delta'])).hits).toEqual([]);

    clock = 61_000;
    await index.query(['gamma', 'delta']);
    await index.build();
    expect((await index.query(['gamma', 'delta'])).hits.map(h => h.docId)).toEqual(['singalong:hymn/2']);
  });
});

describe('TextSearchIndex: a collection that builds empty keeps its documents (a mount away)', () => {
  it('keeps the previous talks when a rebuild finds none, and logs it', async () => {
    let clock = 0;
    let sig = 'with-videos';
    let talks = [{ id: 'talk:ldsgc/ldsgc202510/12', kind: 'talk', load: async () => talkBlocks(TALK) }];
    const readalong = {
      source: 'readalong',
      textDocuments: async () => [
        { id: 'readalong:scripture/bom/sebom/34541', kind: 'scripture', load: async () => scriptureBlocks(ALMA_32) },
        ...talks,
      ],
      textSourcesSignature: async () => sig,
    };
    const logger = { info: vi.fn(), warn: vi.fn(), debug: vi.fn() };
    const index = new TextSearchIndex({ registry: { get: (n) => (n === 'readalong' ? readalong : null) }, logger, now: () => clock });
    await index.build();
    talks = [];
    sig = 'videos-away';
    clock = 61_000;
    await index.query(['peacemaking', 'communities']);
    await vi.waitFor(() => expect(logger.info.mock.calls.filter(([e]) => e === 'text.index.built')).toHaveLength(2));
    const { hits } = await index.query(['peacemaking', 'communities']);
    expect(hits.map(h => h.docId)).toEqual(['talk:ldsgc/ldsgc202510/12']);
    expect((await index.query(['go', 'forth'])).hits.map(h => h.docId)).toEqual(['readalong:scripture/bom/sebom/34541']);
    expect(logger.warn).toHaveBeenCalledWith('text.index.kept-previous', expect.objectContaining({ kind: 'talk' }));
  });
});
