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

describe('SingalongAdapter song lengths', () => {
  it('reads each song with audio once, keeps it, and answers it without reading', async () => {
    const media = path.join(root, 'media');
    write(path.join(media, 'hymn/0005-high-on-the-mountain-top.mp3'));
    write(path.join(media, 'hymn/0010-come-we-that-love.mp3'));
    const probed = [];
    const a = new SingalongAdapter({
      dataPath: path.join(root, 'singalong'), mediaPath: media,
      probeDuration: async (file) => { probed.push(path.basename(file)); return file.includes('0005') ? 236 : 0; },
    });
    expect(a.songDuration('hymn', 5)).toBeNull();
    const read = await a.songDurations('hymn');
    // A probe that read nothing (0) is not kept: the next warm-up reads it again.
    expect([...read.entries()]).toEqual([['hymn/5', 236]]);
    expect(a.songDuration('hymn', 10)).toBeNull();
    expect(a.songDuration('hymn', 5)).toBe(236);
    expect(a.songDuration('hymn', '0005')).toBe(236);
    expect(a.songDuration('hymn', 2)).toBeNull(); // no audio: not read
    await a.songDurations('hymn');
    expect(probed.sort()).toEqual(['0005-high-on-the-mountain-top.mp3', '0010-come-we-that-love.mp3', '0010-come-we-that-love.mp3']);
  });
});

describe('SingalongAdapter.hasCollection', () => {
  it('says whether a collection folder is there', () => {
    const a = new SingalongAdapter({ dataPath: path.join(root, 'singalong'), mediaPath: path.join(root, 'media') });
    expect(a.hasCollection('hymn')).toBe(true);
    expect(a.hasCollection('sacred')).toBe(false);
    expect(a.hasCollection('..')).toBe(false);
  });
});
