/**
 * The hymns as the text: source lists them (spec 8.2): number and title from the
 * search index, in number order, without building every song. Real temp tree.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SingalongAdapter } from './SingalongAdapter.mjs';

function write(file, body = '') {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body);
}

let root;
let adapter;

beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'singalong-browse-'));
  const data = path.join(root, 'singalong');
  write(path.join(data, 'hymn/0010-come-we-that-love.yml'), 'title: Come, We That Love the Lord\nverses: [[a]]\n');
  write(path.join(data, 'hymn/0005-high-on-the-mountain-top.yml'), 'title: High on the Mountain Top\nverses: [[a]]\n');
  write(path.join(data, 'hymn/0002-the-spirit-of-god.yml'), 'verses: [[a]]\n');
  write(path.join(data, 'hymn/manifest.yml'), 'contentType: stanzas\n');
  write(path.join(data, 'primary/0001-i-am.yml'), 'title: I Am a Child\nverses: [[a]]\n');
  adapter = new SingalongAdapter({ dataPath: data, mediaPath: path.join(root, 'media') });
});

afterAll(() => { if (root) fs.rmSync(root, { recursive: true, force: true }); });

describe('SingalongAdapter.songEntries', () => {
  it('a collection\'s songs in number order, titles as written', async () => {
    expect(await adapter.songEntries('hymn')).toEqual([
      { id: 'singalong:hymn/2', number: 2, title: 'hymn 2' },
      { id: 'singalong:hymn/5', number: 5, title: 'High on the Mountain Top' },
      { id: 'singalong:hymn/10', number: 10, title: 'Come, We That Love the Lord' },
    ]);
  });

  it('an unknown collection has none', async () => {
    expect(await adapter.songEntries('sacred')).toEqual([]);
  });
});
