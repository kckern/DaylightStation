/**
 * Spec B7: a readalong talk id answers the one talk item (`talk:…`, its mp4 stream),
 * and /list/readalong takes the compound id the list router passes. Real temp tree.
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
let data;
let media;

beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ra-talk-alias-'));
  data = path.join(root, 'content', 'readalong');
  media = path.join(root, 'media');
  write(path.join(data, 'poetry/manifest.yml'), 'contentType: stanzas\n');
  write(path.join(data, 'poetry/remedy/01.yaml'), 'title: P\nauthor: A\nverses:\n  - [one]\n');
  write(path.join(data, 'talks/manifest.yml'), 'contentType: paragraphs\n');
  write(path.join(data, 'talks/ldsgc/ldsgc202510/12.yaml'), 'title: T\nspeaker: By Elder A\ncontent: [p]\n');
  write(path.join(data, 'talks/ldsgc/ldsgc202510/index.yaml'), 'talks: []\n');
  // A talk is listed only with its video (talks are video; no mediaPathMap here, so under media/talks).
  write(path.join(media, 'talks/ldsgc/ldsgc202510/12.mp4'), 'x');
  write(path.join(data, 'talks/_ingest/download.sh'), '#!/bin/sh\n');
  // Decoy beside the readalong tree: a `..` id would read or list it.
  write(path.join(root, 'content', 'decoy/secret.yml'), 'title: Decoy\nverses: [[x]]\n');
  // Folders that are not content: hidden, tooling, dependencies.
  for (const dir of ['poetry/.claude', 'poetry/_backups', 'poetry/node_modules',
    'poetry/remedy/.cache', 'poetry/remedy/_deleteme', 'poetry/remedy/node_modules', '.git', '_scratch', 'node_modules']) {
    fs.mkdirSync(path.join(data, dir), { recursive: true });
  }
  fs.mkdirSync(path.join(media, 'poetry/remedy'), { recursive: true });
});

afterAll(() => { if (root) fs.rmSync(root, { recursive: true, force: true }); });

const talkItem = (lid) => ({ id: `talk:${lid}`, mediaUrl: `/api/v1/proxy/local-content/stream/talk/${lid}` });
// Like LocalContentAdapter: a talk is playable, a series or conference folder is a container.
const localTalks = async (lid) => (lid.split('/').length === 3 ? talkItem(lid) : { id: `talk:${lid}`, itemType: 'container' });

describe('ReadalongAdapter talk ids', () => {
  it('readalong:talks/… is the talk: item', async () => {
    const talk = talkItem('ldsgc/ldsgc202510/12');
    const seen = [];
    const a = new ReadalongAdapter({
      dataPath: data, mediaPath: media,
      resolveTalk: async (lid) => { seen.push(lid); return lid === 'ldsgc/ldsgc202510/12' ? talk : null; },
    });
    expect(await a.getItem('readalong:talks/ldsgc/ldsgc202510/12')).toBe(talk);
    expect(await a.getItem('talks/ldsgc/ldsgc202510/12')).toBe(talk);
    expect(seen).toEqual(['ldsgc/ldsgc202510/12', 'ldsgc/ldsgc202510/12']);
  });

  it('answers null, never the readalong stream, without a talk resolver', async () => {
    const a = new ReadalongAdapter({ dataPath: data, mediaPath: media });
    expect(await a.getItem('readalong:talks/ldsgc/ldsgc202510/12')).toBeNull();
  });

  it('does not ask the talk resolver for an unsafe id', async () => {
    let asked = false;
    const a = new ReadalongAdapter({ dataPath: data, mediaPath: media, resolveTalk: async () => { asked = true; return {}; } });
    expect(await a.getItem('readalong:talks/ldsgc/../12')).toBeNull();
    expect(asked).toBe(false);
  });

  it('a conference listing and its playables are talk: items, without index.yaml', async () => {
    const a = new ReadalongAdapter({ dataPath: data, mediaPath: media, resolveTalk: localTalks });
    const list = await a.getList('readalong:talks/ldsgc/ldsgc202510');
    expect(list.items.map(i => i.id)).toEqual(['talk:ldsgc/ldsgc202510/12']);
    const playables = await a.resolvePlayables('readalong:talks/ldsgc/ldsgc202510');
    expect(playables.map(i => i.id)).toEqual(['talk:ldsgc/ldsgc202510/12']);
    expect(playables.every(i => !i.mediaUrl.startsWith('/api/v1/stream/readalong/talks/'))).toBe(true);
  });
});

describe('ReadalongAdapter getItem containment', () => {
  it.each([
    'readalong:../decoy/secret',
    'readalong:../decoy',
    'readalong:..',
    'readalong:.',
    'readalong:/decoy/secret',
    '../decoy/secret',
  ])('an id whose collection segment is unsafe (%s) answers no item', async (id) => {
    const a = new ReadalongAdapter({ dataPath: data, mediaPath: media });
    expect(await a.getItem(id)).toBeNull();
  });

  it('the decoy is reachable by a plain read, so the refusals above are real', () => {
    expect(fs.existsSync(path.join(data, '../decoy/secret.yml'))).toBe(true);
  });
});

describe('ReadalongAdapter getList ids', () => {
  const adapter = () => new ReadalongAdapter({ dataPath: data, mediaPath: media });

  it('takes a prefixed id without doubling it', async () => {
    const list = await adapter().getList('readalong:poetry');
    const ids = list.items.map(i => i.id);
    expect(list.id).toBe('readalong:poetry');
    expect(ids).toEqual(['readalong:poetry/remedy']);
  });

  it('the root, bare or prefixed, lists the collections', async () => {
    for (const id of ['', 'readalong:']) {
      const ids = (await adapter().getList(id)).items.map(i => i.id).sort();
      expect(ids).toEqual(['readalong:poetry', 'readalong:talks']);
    }
  });

  it('a prefixed subfolder lists its items', async () => {
    const list = await adapter().getList('readalong:poetry/remedy');
    expect(list.id).toBe('readalong:poetry/remedy');
    expect(list.items.map(i => i.id)).toEqual(['readalong:poetry/remedy/01']);
  });

  it('never lists the collection manifest as an item', async () => {
    const ids = (await adapter().getList('readalong:talks')).items.map(i => i.id);
    expect(ids).toEqual(['readalong:talks/ldsgc']);
  });

  it('a subfolder listing leaves out hidden, tooling and dependency folders', async () => {
    const list = await adapter().getList('readalong:poetry/remedy');
    expect(list.items.map(i => i.id)).toEqual(['readalong:poetry/remedy/01']);
  });

  it.each([
    'readalong:..',
    'readalong:../decoy',
    'readalong:poetry/..',
    'readalong:poetry/../../decoy',
    'readalong:poetry/./remedy',
  ])('an unsafe list id %s lists nothing', async (id) => {
    const list = await adapter().getList(id);
    expect(list.items).toEqual([]);
    expect(await adapter().resolvePlayables(id)).toEqual([]);
  });
});
