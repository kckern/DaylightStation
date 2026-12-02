/**
 * The scripture branch of ReadalongAdapter.getItem reads `<collection>/<dirname(textPath)>`
 * by verse-id prefix. An id carrying `.` or `..` must never move that folder: it answers
 * no item. Real temp tree, no FileIO mock.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ReadalongAdapter } from './ReadalongAdapter.mjs';

function write(file, body) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body);
}

let root;
let adapter;

beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'readalong-contain-'));
  const data = path.join(root, 'content', 'readalong');
  write(path.join(data, 'scripture/manifest.yml'),
    'resolver: scripture\ncontentType: verses\ndefaults:\n  bom: { text: sebom, audio: rex }\n');
  write(path.join(data, 'scripture/bom/sebom/34541-alma-32.yml'), '- verse: "1"\n  text: The real chapter.\n');
  // Decoys one and two folders up: a traversal id would read these.
  write(path.join(data, 'scripture/bom/34541-decoy.yml'), '- verse: "1"\n  text: Decoy in the volume.\n');
  write(path.join(data, 'scripture/34541-decoy.yml'), '- verse: "1"\n  text: Decoy in the collection root.\n');
  adapter = new ReadalongAdapter({ dataPath: data, mediaPath: path.join(root, 'media') });
});

afterAll(() => { if (root) fs.rmSync(root, { recursive: true, force: true }); });

describe('ReadalongAdapter scripture containment', () => {
  it('reads the chapter for a plain id', async () => {
    const item = await adapter.getItem('readalong:scripture/bom/sebom/34541');
    expect(item?.content?.data?.[0]?.text).toBe('The real chapter.');
  });

  it.each([
    ['a chapter reference', 'readalong:scripture/alma-32'],
    ['a text version and a reference', 'readalong:scripture/sebom/alma-32'],
    ['a bare verse id', 'readalong:scripture/34541'],
    ['the full volume/version/verse path', 'readalong:scripture/bom/sebom/34541'],
  ])('still resolves %s', async (_, id) => {
    const item = await adapter.getItem(id);
    expect(item?.id).toBe('readalong:scripture/bom/sebom/34541');
    expect(item?.content?.data?.[0]?.text).toBe('The real chapter.');
  });

  it('still selects a chapter for a volume id', async () => {
    const item = await adapter.getItem('readalong:scripture/bom');
    expect(item?.id).toBe('readalong:scripture/bom/sebom/34541');
    expect(item?.content?.data?.[0]?.text).toBe('The real chapter.');
  });

  it.each([
    'readalong:scripture/sebom/../alma-32',
    'readalong:scripture/sebom/./alma-32',
    'readalong:scripture/sebom//alma-32',
    'readalong:scripture/bom/../34541',
    'readalong:scripture/bom/./34541',
    'readalong:scripture/../rex/34541',
    'readalong:scripture/./rex/34541',
    'readalong:scripture/../34541',
  ])('no item for %s', async (id) => {
    expect(await adapter.getItem(id)).toBeNull();
  });
});
