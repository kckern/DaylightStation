import { describe, it, expect, vi } from 'vitest';
import { TextIndex, foldWords, snippetOf } from './TextIndex.mjs';

const q = async (index, text, options) => (await index.query(text, options)).hits;

function sample() {
  const index = new TextIndex();
  index.add('readalong:scripture/bom/sebom/34541', 2, 'And it came to pass that after much labor among them, they began to have success.', '2');
  index.add('readalong:scripture/bom/sebom/34541', 5, 'Labor much, and after a while the people came.', '5');
  index.add('readalong:scripture/bom/sebom/34584', 1, 'Now after the people had heard these words, there was much labor of the mind.', '1');
  index.add('talk:ldsgc/ldsgc202510/12', 3, 'Peacemaking in our communities & homes begins with Zion’s love.');
  index.add('singalong:hymn/5', 0, 'High on the mountain top A banner is unfurled.');
  return index;
}

describe('foldWords', () => {
  it('folds case, "&", apostrophes and punctuation', async () => {
    expect(foldWords('Zion’s Hill & Rock-Bound, "Peace"')).toEqual(['zions', 'hill', 'and', 'rock', 'bound', 'peace']);
    expect(foldWords('')).toEqual([]);
  });
});

describe('TextIndex.query', () => {
  it('answers blocks that hold every word, an exact phrase above scattered words', async () => {
    const { hits, truncated } = await sample().query('after much labor');
    expect(hits.map(h => [h.docId, h.block, h.phrase])).toEqual([
      ['readalong:scripture/bom/sebom/34541', 2, true],
      ['readalong:scripture/bom/sebom/34541', 5, false],
      ['readalong:scripture/bom/sebom/34584', 1, false],
    ]);
    expect(truncated).toBe(false);
    expect(hits[0].label).toBe('2');
  });

  it('every word must be in the one block', async () => {
    expect(await q(sample(), 'success mountain')).toEqual([]);
    expect(await q(sample(), 'labor zzz')).toEqual([]);
  });

  it('"&" and "and" are the same word; apostrophes fold away', async () => {
    expect((await q(sample(), 'communities and homes')).map(h => [h.docId, h.phrase])).toEqual([['talk:ldsgc/ldsgc202510/12', true]]);
    expect((await q(sample(), "zion's love")).map(h => h.docId)).toEqual(['talk:ldsgc/ldsgc202510/12']);
  });

  it('a phrase is whole words: "and the" is not in "andthe" or "band the"; "&" stands for "and"', async () => {
    const index = new TextIndex();
    index.add('a', 0, 'the band the andthe and');
    index.add('b', 0, 'rock&roll and the rest');
    index.add('c', 0, 'rock & roll');
    expect((await q(index, 'and the')).map(h => [h.docId, h.phrase])).toEqual([['b', true], ['a', false]]);
    expect((await q(index, 'rock and roll')).map(h => [h.docId, h.phrase])).toEqual([['b', true], ['c', true]]);
  });

  it('one hit per document keeps its best block', async () => {
    const hits = await q(sample(), 'much labor', { onePerDoc: true });
    expect(hits.map(h => [h.docId, h.block, h.phrase])).toEqual([
      ['readalong:scripture/bom/sebom/34541', 2, true],
      ['readalong:scripture/bom/sebom/34584', 1, true],
    ]);
    const scattered = await q(sample(), 'labor after', { onePerDoc: true });
    expect(scattered.map(h => [h.docId, h.block])).toEqual([
      ['readalong:scripture/bom/sebom/34541', 2],
      ['readalong:scripture/bom/sebom/34584', 1],
    ]);
  });

  it('limits the answer', async () => {
    expect(await q(sample(), 'labor much', { limit: 1 })).toHaveLength(1);
  });

  it('past its budget answers what it has and says so', async () => {
    const index = new TextIndex();
    for (let i = 0; i < 1000; i += 1) index.add(`doc:${i}`, 0, 'alpha beta gamma');
    let t = 0;
    const now = () => { t += 1; return t; };
    const { hits, truncated } = await index.query('alpha beta', { budgetMs: 2, now, limit: 2000 });
    expect(truncated).toBe(true);
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.length).toBeLessThan(1000);
  });

  it('a snippet is up to 60 characters around the first hit, cut at words', async () => {
    const [hit] = await q(sample(), 'success have');
    expect(hit.snippet.replace(/…/g, '').length).toBeLessThanOrEqual(60);
    expect(hit.snippet).toContain('have success');
    expect(hit.snippet.startsWith('…')).toBe(true);
    expect(snippetOf('Short text.', ['short'], false)).toBe('Short text.');
    expect(snippetOf('Peacemaking in our communities & homes begins', ['communities', 'and', 'homes'], true)).toContain('communities & homes');
  });
});

describe('TextIndex.query on a large index (stop words)', () => {
  const big = () => {
    const index = new TextIndex();
    for (let i = 0; i < 40000; i += 1) {
      index.add(`doc:${i}`, 0, i % 2 ? 'And the people came, and the Lord spake.' : 'The people and their children went to the city of the Lord.');
    }
    return index;
  };
  const clock = () => performance.now();

  it('"and the" answers its limit of phrases at once, not truncated, inside the budget', async () => {
    const index = big();
    const started = performance.now();
    const { hits, truncated } = await index.query('and the', { limit: 20, budgetMs: 150, now: clock, onePerDoc: true });
    expect(truncated).toBe(false);
    expect(hits).toHaveLength(20);
    expect(hits.every(h => h.phrase)).toBe(true);
    expect(performance.now() - started).toBeLessThan(150);
  });

  it('a phrase found only at the end still leads, found inside the budget', async () => {
    const index = new TextIndex();
    for (let i = 0; i < 40000; i += 1) index.add(`doc:${i}`, 0, 'The people and their children came to the Lord.');
    index.add('doc:last', 0, 'And the Lord said.');
    const { hits, truncated } = await index.query('and the', { limit: 20, budgetMs: 150, now: clock, onePerDoc: true });
    expect(truncated).toBe(false);
    expect(hits[0]).toMatchObject({ docId: 'doc:last', phrase: true });
  });

  it('a one-word query stops once it has its limit', async () => {
    const { hits, truncated } = await big().query('lord', { limit: 20, budgetMs: 150, now: clock });
    expect(truncated).toBe(false);
    expect(hits).toHaveLength(20);
  });

  it('yields to the event loop while it scans', async () => {
    const index = new TextIndex();
    for (let i = 0; i < 5000; i += 1) index.add(`doc:${i}`, 0, 'the people and their children');
    let t = 0;
    const yields = vi.fn(async () => {});
    await index.query('people children', { limit: 10000, budgetMs: 1e9, now: () => (t += 1), yieldToLoop: yields, yieldEveryMs: 10 });
    expect(yields).toHaveBeenCalled();
  });
});
