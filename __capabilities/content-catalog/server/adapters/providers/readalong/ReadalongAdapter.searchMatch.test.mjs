/**
 * ReadalongAdapter.search says how each result matched (spec 10.4, 10.5; plan A14b):
 * a scripture reference (with the verse and its block when a verse is named), a book
 * name, a chapter heading, and poems by title or author. Only each volume's default
 * text version is returned. Real temp tree.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ReadalongAdapter } from './ReadalongAdapter.mjs';
import { scriptureBlocks } from '../../../domain/text/textBlocks.mjs';

function write(file, body = '') {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body);
}

const verse = (id, n, text, headings) => ({ verse_id: String(id), verse: String(n), text, ...(headings ? { headings } : {}) });

// John 3 with a heading and a section note before verse 1, so a verse's block index is not its number.
const JOHN_3 = [
  verse(26122, 1, 'There was a man of the Pharisees, named Nicodemus.', { section_title: 'Jesus and Nicodemus', heading: 'Born again by faith' }),
  verse(26123, 2, 'The same came to Jesus by night.'),
  verse(26137, 16, 'For God so loved the world, that he gave his only begotten Son.'),
];
const ALMA_32 = [
  verse(34541, 1, 'And it came to pass that they did go forth.', { heading: 'Some Success among the Poor' }),
  verse(34542, 2, 'And it came to pass that after much labor among them.'),
];
const ALMA_1 = [verse(33578, 1, 'Now it came to pass in the first year.', { heading: 'Nehor teaches false doctrine' })];

const yaml = (verses) => verses.map(v => [
  `- verse_id: '${v.verse_id}'`,
  `  verse: '${v.verse}'`,
  ...(v.headings ? ['  headings:', ...Object.entries(v.headings).map(([k, x]) => `    ${k}: ${JSON.stringify(x)}`)] : []),
  `  text: ${JSON.stringify(v.text)}`,
].join('\n')).join('\n') + '\n';

let root;
let adapter;

beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ra-search-match-'));
  const data = path.join(root, 'content', 'readalong');
  write(path.join(data, 'scripture/manifest.yml'),
    'resolver: scripture\ndefaults:\n  bom: { text: sebom, audio: rex }\n  nt: { text: kjvf, audio: kjv-maxmclean }\n'
    + 'volumeTitles:\n  bom: Book of Mormon\n  nt: New Testament\n');
  write(path.join(data, 'scripture/bom/sebom/33578-alma-1.yml'), yaml(ALMA_1));
  write(path.join(data, 'scripture/bom/sebom/34541-alma-32.yml'), yaml(ALMA_32));
  write(path.join(data, 'scripture/nt/kjvf/26122-john-3.yml'), yaml(JOHN_3));
  write(path.join(data, 'scripture/bom/sebom/31103-1-nephi-1.yml'), yaml([verse(31103, 1, 'I, Nephi, having been born of goodly parents.')]));
  write(path.join(data, 'scripture/pgp/lds/42649-articles-of-faith-1.yml'), yaml([verse(42649, 1, 'We believe in God, the Eternal Father.')]));
  write(path.join(data, 'scripture/bom/sebom/36050-3-nephi-1.yml'), yaml([verse(36050, 1, 'Now it came to pass that the ninety and first year.')]));
  write(path.join(data, 'scripture/nt/nirv/26122-john-3.yml'), yaml(JOHN_3));

  write(path.join(data, 'poetry/manifest.yml'), 'contentType: paragraphs\n');
  write(path.join(data, 'poetry/remedy/01.yaml'), 'title: The Peace of Wild Things\nauthor: Wendell Berry\nverses: [[When despair for the world grows in me]]\n');
  write(path.join(data, 'poetry/remedy/02.yaml'), 'title: Stopping by Woods\nauthor: Robert Frost\nverses: [[Whose woods these are]]\n');
  write(path.join(data, 'poetry/remedy/manifest.yml'), 'title: x\n');

  adapter = new ReadalongAdapter({ dataPath: data, mediaPath: path.join(root, 'media', 'audio', 'readalong') });
});

afterAll(() => { if (root) fs.rmSync(root, { recursive: true, force: true }); });

const search = async (text) => (await adapter.search({ text, take: 20 })).items;

describe('ReadalongAdapter.search: scripture results say how they matched', () => {
  it('"alma 32" is that chapter, matched as a reference with no verse', async () => {
    const [first] = await search('alma 32');
    expect(first.id).toBe('readalong:scripture/bom/sebom/34541');
    expect(first.metadata.match).toEqual({ kind: 'reference' });
    expect(first.metadata.textKind).toBe('scripture');
  });

  it('"john 3:16" is the chapter, with the verse and the block the text route draws it in', async () => {
    const items = await search('john 3:16');
    expect(items.map(i => i.id)).toEqual(['readalong:scripture/nt/kjvf/26122']);
    const block = scriptureBlocks(JOHN_3).findIndex(b => b.t === 'verse' && b.n === '16');
    expect(block).toBeGreaterThan(2);
    expect(items[0].metadata.match).toEqual({ kind: 'reference', verse: '16', block });
  });

  it('a bare book name is one book row: the text: book container, its chapter count and volume', async () => {
    const items = await search('alma');
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      id: 'text:scripture/bom/alma',
      title: 'Alma',
      itemType: 'container',
      metadata: { textKind: 'scripture', match: { kind: 'book' }, chapters: 2, volumeTitle: 'Book of Mormon' },
    });
  });

  it('a name several books share is one row per book, in canon order', async () => {
    const items = await search('nephi');
    expect(items.map(i => [i.id, i.title, i.metadata.chapters])).toEqual([
      ['text:scripture/bom/1-nephi', '1 Nephi', 1],
      ['text:scripture/bom/3-nephi', '3 Nephi', 1],
    ]);
  });

  it('a book-name match leaves chapter headings after the book row', async () => {
    const items = await search('faith');
    expect(items.map(i => [i.id, i.metadata.match.kind])).toEqual([
      ['text:scripture/pgp/articles-of-faith', 'book'],
      ['readalong:scripture/nt/kjvf/26122', 'heading'],
    ]);
  });

  it('a book and chapter is still the chapter', async () => {
    const items = await search('alma 1');
    expect(items.map(i => [i.id, i.metadata.match.kind])).toEqual([['readalong:scripture/bom/sebom/33578', 'reference']]);
  });

  it('a chapter heading matches as a heading', async () => {
    const items = await search('success among the poor');
    expect(items[0].id).toBe('readalong:scripture/bom/sebom/34541');
    expect(items[0].metadata.match).toEqual({ kind: 'heading' });
  });

  it('returns each volume in its default version only, never nirv by default', async () => {
    const items = await search('john 3');
    expect(items.map(i => i.id)).toEqual(['readalong:scripture/nt/kjvf/26122']);
  });
});

describe('ReadalongAdapter.search: poems by title and author', () => {
  it('"wendell berry" is his poem, matched by name', async () => {
    const items = await search('wendell berry');
    expect(items.map(i => i.id)).toEqual(['readalong:poetry/remedy/01']);
    expect(items[0].metadata.match).toEqual({ kind: 'name' });
    expect(items[0].metadata.textKind).toBe('poem');
  });

  it('a title, typed in part, finds the poem', async () => {
    expect((await search('peace of wild')).map(i => i.id)).toEqual(['readalong:poetry/remedy/01']);
    expect((await search('frost')).map(i => i.id)).toEqual(['readalong:poetry/remedy/02']);
  });

  it('a word in a poem but not its title or author is not a name match', async () => {
    expect(await search('despair')).toEqual([]);
  });

  it('a poem added to the collection is found on the next search', async () => {
    const dir = path.join(root, 'content/readalong/poetry/remedy');
    write(path.join(dir, '03.yaml'), 'title: Wild Geese\nauthor: Mary Oliver\nverses: [[You do not have to be good]]\n');
    expect((await search('mary oliver')).map(i => i.id)).toEqual(['readalong:poetry/remedy/03']);
  });
});
