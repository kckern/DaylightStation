/**
 * What the words-in-the-text index reads from singalong (plan A14d): one loader per
 * hymn, by canonical id, answering its stanza blocks; and a folder signature.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SingalongAdapter } from './SingalongAdapter.mjs';

let root;
let adapter;

beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'singalong-docs-'));
  const song = (coll, file, body) => {
    fs.mkdirSync(path.join(root, 'data', coll), { recursive: true });
    fs.writeFileSync(path.join(root, 'data', coll, file), body);
  };
  song('hymn', '0005-high.yml', "title: High on the Mountain Top\nverses: [['High on the mountain top', 'A banner is unfurled.'], ['For God remembers still']]\n");
  song('hymn', '0002-spirit.yml', "title: The Spirit of God\nverses: [['The Spirit of God like a fire is burning!']]\n");
  song('primary', '0001-child.yml', "title: I Am a Child of God\nverses: [['x']]\n");
  fs.mkdirSync(path.join(root, 'media'), { recursive: true });
  adapter = new SingalongAdapter({ dataPath: path.join(root, 'data'), mediaPath: path.join(root, 'media') });
});

afterAll(() => { if (root) fs.rmSync(root, { recursive: true, force: true }); });

describe('SingalongAdapter.textDocuments', () => {
  it('one loader per hymn in number order, answering its stanzas', async () => {
    const docs = await adapter.textDocuments('hymn');
    expect(docs.map(d => [d.id, d.kind])).toEqual([['singalong:hymn/2', 'hymn'], ['singalong:hymn/5', 'hymn']]);
    const blocks = await docs[1].load();
    expect(blocks.map(b => [b.t, b.n])).toEqual([['stanza', 1], ['stanza', 2]]);
    expect(blocks[0].lines.map(l => l.text)).toEqual(['High on the mountain top', 'A banner is unfurled.']);
  });

  it('a signature of the hymn folder', () => {
    expect(adapter.textSourcesSignature('hymn')).toBeTruthy();
    expect(adapter.textSourcesSignature('nope')).toBe('');
  });
});
