import { describe, it, expect } from 'vitest';
import { TextIndex, foldWords, snippetOf } from './TextIndex.mjs';

const q = (index, text, options) => index.query(text, options).hits;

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
  it('folds case, "&", apostrophes and punctuation', () => {
    expect(foldWords('Zion’s Hill & Rock-Bound, "Peace"')).toEqual(['zions', 'hill', 'and', 'rock', 'bound', 'peace']);
    expect(foldWords('')).toEqual([]);
  });
});

describe('TextIndex.query', () => {
  it('answers blocks that hold every word, an exact phrase above scattered words', () => {
    const { hits, truncated } = sample().query('after much labor');
    expect(hits.map(h => [h.docId, h.block, h.phrase])).toEqual([
      ['readalong:scripture/bom/sebom/34541', 2, true],
      ['readalong:scripture/bom/sebom/34541', 5, false],
      ['readalong:scripture/bom/sebom/34584', 1, false],
    ]);
    expect(truncated).toBe(false);
    expect(hits[0].label).toBe('2');
  });

  it('every word must be in the one block', () => {
    expect(q(sample(), 'success mountain')).toEqual([]);
    expect(q(sample(), 'labor zzz')).toEqual([]);
  });

  it('"&" and "and" are the same word; apostrophes fold away', () => {
    expect(q(sample(), 'communities and homes').map(h => [h.docId, h.phrase])).toEqual([['talk:ldsgc/ldsgc202510/12', true]]);
    expect(q(sample(), "zion's love").map(h => h.docId)).toEqual(['talk:ldsgc/ldsgc202510/12']);
  });

  it('one hit per document keeps its best block', () => {
    const hits = q(sample(), 'much labor', { onePerDoc: true });
    expect(hits.map(h => [h.docId, h.block, h.phrase])).toEqual([
      ['readalong:scripture/bom/sebom/34541', 2, true],
      ['readalong:scripture/bom/sebom/34584', 1, true],
    ]);
    const scattered = q(sample(), 'labor after', { onePerDoc: true });
    expect(scattered.map(h => [h.docId, h.block])).toEqual([
      ['readalong:scripture/bom/sebom/34541', 2],
      ['readalong:scripture/bom/sebom/34584', 1],
    ]);
  });

  it('limits the answer', () => {
    expect(q(sample(), 'labor much', { limit: 1 })).toHaveLength(1);
  });

  it('past its budget answers what it has and says so', () => {
    const index = new TextIndex();
    for (let i = 0; i < 1000; i += 1) index.add(`doc:${i}`, 0, 'alpha beta gamma');
    let t = 0;
    const now = () => { t += 1; return t; };
    const { hits, truncated } = index.query('alpha beta', { budgetMs: 2, now, limit: 2000 });
    expect(truncated).toBe(true);
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.length).toBeLessThan(1000);
  });

  it('a snippet is up to 60 characters around the first hit, cut at words', () => {
    const [hit] = q(sample(), 'success have');
    expect(hit.snippet.replace(/…/g, '').length).toBeLessThanOrEqual(60);
    expect(hit.snippet).toContain('have success');
    expect(hit.snippet.startsWith('…')).toBe(true);
    expect(snippetOf('Short text.', ['short'], false)).toBe('Short text.');
    expect(snippetOf('Peacemaking in our communities & homes begins', ['communities', 'and', 'homes'], true)).toContain('communities & homes');
  });
});
