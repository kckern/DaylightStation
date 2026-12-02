/**
 * SingalongAdapter.search (plan A14c, spec 10.4): every collection unless
 * `singalong.collection` narrows it (the phone sends `hymn`), one id per hymn, a number only when the whole query
 * is one ("5", "hymn 5"), a hymn's first line as well as its title, each result with
 * `metadata.match.kind 'name'`. Real temp tree.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SingalongAdapter } from './SingalongAdapter.mjs';

let root;
let adapter;

beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'singalong-match-'));
  const song = (coll, file, body) => {
    fs.mkdirSync(path.join(root, 'data', coll), { recursive: true });
    fs.writeFileSync(path.join(root, 'data', coll, file), body);
  };
  song('hymn', '0001-the-morning-breaks.yml', 'title: The Morning Breaks\nverses: [["The morning breaks, the shadows flee"]]\n');
  song('hymn', '0005-high-on-the-mountain-top.yml', 'title: High on the Mountain Top\nverses: [["High on the mountain top", "A banner is unfurled."]]\n');
  song('hymn', '0015-come-ye-children.yml', 'title: Come, Ye Children of the Lord\nverses: [["Come, ye children of the Lord"]]\n');
  song('hymn', '0050-zion.yml', 'title: Zion’s Song\nverses: [["Lo, the mighty God appearing"]]\n');
  song('primary', '0005-i-am-a-child-of-god.yml', 'title: I Am a Child of God\nverses: [[I am a child of God]]\n');
  song('sacred', '0005-mountain-song.yml', 'title: A Mountain Song\nverses: [[x]]\n');
  fs.mkdirSync(path.join(root, 'media'), { recursive: true });
  adapter = new SingalongAdapter({ dataPath: path.join(root, 'data'), mediaPath: path.join(root, 'media') });
});

afterAll(() => { if (root) fs.rmSync(root, { recursive: true, force: true }); });

// The phone's search: hymns only (owner: no Primary or sacred songs on the phone).
const ids = async (text) => (await adapter.search({ text, 'singalong.collection': 'hymn' })).items.map(i => i.id);

describe('SingalongAdapter.search: hymns, once each', () => {
  it('"hymn 5" is hymn 5, matched by name', async () => {
    const { items } = await adapter.search({ text: 'hymn 5', 'singalong.collection': 'hymn' });
    expect(items.map(i => i.id)).toEqual(['singalong:hymn/5']);
    expect(items[0].metadata.match).toEqual({ kind: 'name' });
  });

  it('a number alone is that hymn only, never the hymns whose number holds it', async () => {
    expect(await ids('5')).toEqual(['singalong:hymn/5']);
    expect(await ids('50')).toEqual(['singalong:hymn/50']);
  });

  it('a number inside other words is not a hymn number', async () => {
    expect(await ids('mountain 5')).toEqual([]);
  });

  it('a title, typed with "and"/"&" or straight apostrophes, finds the hymn', async () => {
    expect(await ids('mountain')).toEqual(['singalong:hymn/5']);
    expect(await ids("zion's song")).toEqual(['singalong:hymn/50']);
  });

  it('whole words, the last one perhaps typed in part; never letters inside a word', async () => {
    expect(await ids('in')).toEqual([]);
    expect(await ids('mount')).toEqual(['singalong:hymn/5']);
    expect(await ids('ountain')).toEqual([]);
    expect(await ids('morning br')).toEqual(['singalong:hymn/1']);
  });

  it('a first line finds the hymn', async () => {
    expect(await ids('mighty god appearing')).toEqual(['singalong:hymn/50']);
  });

  it('narrowed to hymns, Primary and sacred songs are not returned', async () => {
    expect(await ids('child of god')).toEqual([]);
    expect(await ids('mountain song')).toEqual([]);
  });

  it('unnarrowed, every collection is searched', async () => {
    const all = async (text) => (await adapter.search({ text })).items.map(i => i.id);
    expect(await all('child of god')).toEqual(['singalong:primary/5']);
    expect(await all('mountain')).toEqual(['singalong:hymn/5', 'singalong:sacred/5']);
  });

  it('unnarrowed, "hymn 5" is the hymn and a bare "5" is number 5 in every collection', async () => {
    const all = async (text) => (await adapter.search({ text })).items.map(i => i.id);
    expect(await all('hymn 5')).toEqual(['singalong:hymn/5']);
    expect(await all('5')).toEqual(['singalong:hymn/5', 'singalong:primary/5', 'singalong:sacred/5']);
  });

  it('an explicit collection still narrows to it', async () => {
    expect(await adapter.search({ text: 'child', collection: 'primary' }).then(r => r.items.map(i => i.id)))
      .toEqual(['singalong:primary/5']);
  });
});
