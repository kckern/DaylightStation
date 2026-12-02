/**
 * What the words-in-the-text index (TextSearchIndex, plan A14d) reads from readalong:
 * one loader per scripture chapter of each volume's default text version, per talk
 * (non-talks and talks without their video left out) and per poem, each answering the
 * item's text blocks; and a signature that changes when a collection's folders change.
 * Real temp tree.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ReadalongAdapter } from './ReadalongAdapter.mjs';

function write(file, body = '') {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body);
}

let root;
let data;
let adapter;

beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ra-text-docs-'));
  data = path.join(root, 'content', 'readalong');
  const video = path.join(root, 'media', 'video', 'readalong');
  write(path.join(data, 'scripture/manifest.yml'), 'resolver: scripture\ndefaults:\n  bom: { text: sebom }\n');
  write(path.join(data, 'scripture/bom/sebom/34541-alma-32.yml'),
    "- verse_id: '34541'\n  verse: '1'\n  headings:\n    heading: Some Success\n  text: And it came to pass.\n"
    + "- verse_id: '34542'\n  verse: '2'\n  text: After much labor.\n");
  write(path.join(data, 'scripture/bom/lds/34541-alma-32.yml'), "- verse_id: '34541'\n  verse: '1'\n  text: Other version.\n");
  const conf = path.join(data, 'talks/ldsgc/ldsgc202510');
  write(path.join(conf, '11.yaml'), 'title: Sustaining of General Authorities\ncontent: [Those in favor.]\n');
  write(path.join(conf, '12.yaml'), "title: Blessed Are the Peacemakers\nspeaker: By Elder Gary E. Stevenson\ncontent: ['## Peace', 'Peacemaking in our communities.']\n");
  write(path.join(conf, '13.yaml'), 'title: No Video\ncontent: [x]\n');
  for (const n of ['11', '12']) write(path.join(video, 'talks/ldsgc/ldsgc202510', `${n}.mp4`), 'x');
  write(path.join(data, 'poetry/remedy/01.yaml'), "title: P1\nauthor: A\nverses: [['When despair for the world grows in me']]\n");
  adapter = new ReadalongAdapter({
    dataPath: data,
    mediaPath: path.join(root, 'media', 'audio', 'readalong'),
    mediaPathMap: { talks: video },
  });
});

afterAll(() => { if (root) fs.rmSync(root, { recursive: true, force: true }); });

describe('ReadalongAdapter.textDocuments', () => {
  it('one loader per default-version chapter, talk and poem, by canonical id', async () => {
    const docs = await adapter.textDocuments();
    expect(docs.map(d => [d.id, d.kind])).toEqual([
      ['readalong:scripture/bom/sebom/34541', 'scripture'],
      ['talk:ldsgc/ldsgc202510/12', 'talk'],
      ['readalong:poetry/remedy/01', 'poem'],
    ]);
  });

  it('each loader answers the blocks the text route draws', async () => {
    const docs = await adapter.textDocuments();
    const [chapter, talk, poem] = await Promise.all(docs.map(d => d.load()));
    expect(chapter.map(b => b.t)).toEqual(['heading', 'verse', 'verse']);
    expect(chapter[2]).toMatchObject({ n: '2', lines: [{ text: 'After much labor.' }] });
    expect(talk.map(b => b.t)).toEqual(['heading', 'para']);
    expect(poem).toMatchObject([{ t: 'stanza', lines: [{ text: 'When despair for the world grows in me' }] }]);
  });

  it('the signature changes when a collection folder changes', async () => {
    const before = adapter.textSourcesSignature();
    expect(before).toBeTruthy();
    expect(adapter.textSourcesSignature()).toBe(before);
    await new Promise(r => setTimeout(r, 20));
    write(path.join(data, 'poetry/remedy/02.yaml'), "title: P2\nverses: [['x']]\n");
    expect(adapter.textSourcesSignature()).not.toBe(before);
  });
});
