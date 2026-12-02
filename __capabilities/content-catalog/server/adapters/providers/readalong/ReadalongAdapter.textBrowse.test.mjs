/**
 * What the text: source (TextCollectionAdapter, spec 8.2) reads from ReadalongAdapter:
 * the scripture chapter index of each volume's default text version, a conference's
 * talks (non-talks and talks without their video left out), the conferences of a
 * series and the poem collections. Real temp tree.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ReadalongAdapter } from './ReadalongAdapter.mjs';

function write(file, body = '') {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body);
}

// <volume>/<version>/<firstVerseId>-<book-slug>-<chapter>.yml, real verse ids.
const FIXTURE = {
  'bom/sebom': ['34541-alma-32', '34584-alma-33', '31103-1-nephi-1'],
  'bom/lds': ['31103-1-nephi-1'],
  'ot/kjvf': ['00001-genesis-1'],
};

let root;
let data;
let video;
let adapter;
const talksDir = () => path.join(data, 'talks/ldsgc/ldsgc202510');

beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ra-text-browse-'));
  data = path.join(root, 'content', 'readalong');
  video = path.join(root, 'media', 'video', 'readalong');
  write(path.join(data, 'scripture/manifest.yml'),
    'resolver: scripture\ndefaults:\n  bom: { text: sebom, audio: rex }\n  ot: { text: kjvf, audio: kjv-maxmclean }\n'
    + 'volumeTitles:\n  bom: Book of Mormon\n  ot: Old Testament\n');
  for (const [dir, files] of Object.entries(FIXTURE)) {
    for (const name of files) write(path.join(data, 'scripture', dir, `${name}.yml`), '- verse: "1"\n  text: x\n');
  }

  write(path.join(talksDir(), 'index.yaml'), 'talks: []\n');
  write(path.join(talksDir(), '11.yaml'), 'title: Sustaining of General Authorities, Area Seventies, and General Officers\nspeaker: By President A\ncontent: [p]\n');
  write(path.join(talksDir(), '12.yaml'), 'title: Blessed Are the Peacemakers\nspeaker: By Elder Gary E. Stevenson\nsession: Saturday Morning\ncontent: [p]\n');
  write(path.join(talksDir(), '13.yaml'), 'title: No Video Yet\nspeaker: By Elder B\ncontent: [p]\n');
  write(path.join(talksDir(), '19.yaml'), 'title: Introduction\nspeaker: By Elder C\ncontent: [p]\n');
  write(path.join(talksDir(), '2.yaml'), 'title: Second\nspeaker: By Elder D\ncontent: [p]\n');
  for (const n of ['11', '12', '19', '2']) write(path.join(video, 'talks/ldsgc/ldsgc202510', `${n}.mp4`), 'x');
  write(path.join(data, 'talks/ldsgc/ldsgc202504/13.yaml'), 'title: April\ncontent: [p]\n');
  fs.mkdirSync(path.join(data, 'talks/ldsgc/_ingest'), { recursive: true });

  write(path.join(data, 'poetry/manifest.yml'), 'contentType: stanzas\n');
  write(path.join(data, 'poetry/remedy/01.yaml'), 'title: P1\nauthor: A\nverses: [[one]]\n');
  write(path.join(data, 'poetry/remedy/02.yaml'), 'title: P2\nauthor: B\nverses: [[two]]\n');
  write(path.join(data, 'poetry/remedy/manifest.yml'), 'title: x\n');
  fs.mkdirSync(path.join(data, 'poetry/_backups'), { recursive: true });

  const talkItem = (lid) => ({ id: `talk:${lid}`, title: lid, mediaUrl: `/api/v1/proxy/local-content/stream/talk/${lid}` });
  adapter = new ReadalongAdapter({
    dataPath: data,
    mediaPath: path.join(root, 'media', 'audio', 'readalong'),
    mediaPathMap: { talks: video },
    resolveTalk: async (lid) => (lid.split('/').length === 3 ? talkItem(lid) : { id: `talk:${lid}`, itemType: 'container' }),
  });
});

afterAll(() => { if (root) fs.rmSync(root, { recursive: true, force: true }); });

describe('ReadalongAdapter.scriptureIndex', () => {
  it('indexes each volume in its default text version, in verse-id order, with the volume titles', async () => {
    const index = await adapter.scriptureIndex();
    expect(index.volumeTitles).toEqual({ bom: 'Book of Mormon', ot: 'Old Testament' });
    expect(index.chapters.map(c => [c.volume, c.textVersion, c.verseId, c.book, c.chapter])).toEqual([
      ['ot', 'kjvf', 1, 'genesis', 1],
      ['bom', 'sebom', 31103, '1-nephi', 1],
      ['bom', 'sebom', 34541, 'alma', 32],
      ['bom', 'sebom', 34584, 'alma', 33],
    ]);
  });

  it('is built once and reused', async () => {
    expect(await adapter.scriptureIndex()).toBe(await adapter.scriptureIndex());
  });

  it('an index with no chapters is not kept: the chapters are read again next time', async () => {
    const empty = path.join(root, 'late');
    write(path.join(empty, 'scripture/manifest.yml'), 'resolver: scripture\ndefaults:\n  bom: { text: sebom }\n');
    const late = new ReadalongAdapter({ dataPath: empty, mediaPath: path.join(root, 'media') });
    expect((await late.scriptureIndex()).chapters).toEqual([]);
    write(path.join(empty, 'scripture/bom/sebom/34541-alma-32.yml'), '- verse: "1"\n  text: x\n');
    expect((await late.scriptureIndex()).chapters.map(c => c.verseId)).toEqual([34541]);
  });
});

describe('ReadalongAdapter talks for browsing', () => {
  it('a conference\'s talks in file-number order, without non-talks or talks with no video', async () => {
    expect(await adapter.talkEntries('ldsgc/ldsgc202510')).toEqual([
      { localId: 'ldsgc/ldsgc202510/2', number: 2, title: 'Second', speaker: 'By Elder D' },
      { localId: 'ldsgc/ldsgc202510/12', number: 12, title: 'Blessed Are the Peacemakers', speaker: 'By Elder Gary E. Stevenson', session: 'Saturday Morning' },
    ]);
  });

  it('an unknown or unsafe folder has no talks', async () => {
    expect(await adapter.talkEntries('ldsgc/ldsgc209912')).toEqual([]);
    expect(await adapter.talkEntries('ldsgc/../..')).toEqual([]);
  });

  it('a series\' conferences, newest first, tooling folders left out', () => {
    expect(adapter.talkConferences('ldsgc')).toEqual(['ldsgc202510', 'ldsgc202504']);
    expect(adapter.talkConferences('none')).toEqual([]);
    expect(adapter.talkConferences('..')).toEqual([]);
  });

  it('the legacy conference listing and queue leave out non-talks and talks with no video', async () => {
    const list = await adapter.getList('readalong:talks/ldsgc/ldsgc202510');
    expect(list.items.map(i => i.id)).toEqual(['talk:ldsgc/ldsgc202510/2', 'talk:ldsgc/ldsgc202510/12']);
    const playables = await adapter.resolvePlayables('readalong:talks/ldsgc/ldsgc202510');
    expect(playables.map(i => i.id)).toEqual(['talk:ldsgc/ldsgc202510/2', 'talk:ldsgc/ldsgc202510/12']);
  });
});

describe('ReadalongAdapter poem collections', () => {
  it('names each collection and how many poems it holds', () => {
    expect(adapter.poemCollections()).toEqual([{ collection: 'remedy', count: 2 }]);
  });

  it('a collection\'s poem ids in file order', () => {
    expect(adapter.poemIds('remedy')).toEqual(['readalong:poetry/remedy/01', 'readalong:poetry/remedy/02']);
    expect(adapter.poemIds('..')).toEqual([]);
  });
});

describe('ReadalongAdapter collection thumbnails', () => {
  it('looks the cover up once per collection and volume, not once per chapter', async () => {
    const a = new ReadalongAdapter({ dataPath: data, mediaPath: path.join(root, 'media', 'audio', 'readalong') });
    const spy = vi.spyOn(a, 'resolveCoverImage');
    await a.getItem('readalong:scripture/bom/sebom/34541');
    await a.getItem('readalong:scripture/bom/sebom/34584');
    await a.getItem('readalong:scripture/bom/sebom/31103');
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith('scripture', 'bom');
  });
});

describe('ReadalongAdapter presence checks', () => {
  it('a series has videos when any conference folder holds an mp4', async () => {
    expect(await adapter.talkVideosPresent('ldsgc')).toBe(true);
    expect(await adapter.talkVideosPresent('ldswc')).toBe(false);
    expect(await adapter.talkVideosPresent('..')).toBe(false);
  });

  it('says whether a collection folder is there', () => {
    expect(adapter.hasCollection('poetry')).toBe(true);
    expect(adapter.hasCollection('hymns')).toBe(false);
    expect(adapter.hasCollection('../x')).toBe(false);
  });
});
