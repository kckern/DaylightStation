/**
 * A talk id written before talks moved under a series folder (`talk:<conf>/<n>`) still
 * answers the talk, with the long id (`talk:<series>/<conf>/<n>`) so its stream and its
 * progress key are the ones every other answer uses. Real temp tree.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LocalContentAdapter } from './LocalContentAdapter.mjs';

function write(file, body) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body);
}

let root;
let adapter;

beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'local-talk-ids-'));
  const talks = path.join(root, 'content/readalong/talks');
  write(path.join(talks, 'ldsgc/ldsgc202510/26.yaml'), 'title: A Talk\nspeaker: By Elder A\ncontent: [One.]\n');
  fs.mkdirSync(path.join(root, 'media/video/readalong/talks/ldsgc/ldsgc202510'), { recursive: true });
  adapter = new LocalContentAdapter({ dataPath: path.join(root, 'content'), mediaPath: path.join(root, 'media') });
});

afterAll(() => { if (root) fs.rmSync(root, { recursive: true, force: true }); });

describe('LocalContentAdapter talk ids', () => {
  it('the long id answers the talk', async () => {
    const item = await adapter.getItem('talk:ldsgc/ldsgc202510/26');
    expect(item?.id).toBe('talk:ldsgc/ldsgc202510/26');
  });

  it('a conference/number id answers the same talk under its long id', async () => {
    const item = await adapter.getItem('talk:ldsgc202510/26');
    expect(item?.id).toBe('talk:ldsgc/ldsgc202510/26');
    expect(item?.localId).toBe('ldsgc/ldsgc202510/26');
    expect(item?.mediaUrl).toBe('/api/v1/proxy/local-content/stream/talk/ldsgc/ldsgc202510/26');
    expect(item?.title).toBe('A Talk');
  });

  it('a conference/number id for a talk that does not exist answers no item', async () => {
    expect(await adapter.getItem('talk:ldsgc202510/99')).toBeNull();
  });

  it('a conference id is lower case, as in textIds and the progress CLI', async () => {
    expect(await adapter.getItem('talk:LDSGC202510/12')).toBeNull();
    expect(await adapter.getItem('talk:LDSGC202510/26')).toBeNull();
  });

  it('a conference that is in no series answers no item', async () => {
    expect(await adapter.getItem('talk:ldsgc209912/26')).toBeNull();
  });
});

describe('LocalContentAdapter one talk as a queue', () => {
  // The queue asks with the resolved compound id, `local-content:talk:…`.
  it('a talk id resolves to that one talk, with or without the source prefix', async () => {
    for (const id of ['talk:ldsgc/ldsgc202510/26', 'local-content:talk:ldsgc/ldsgc202510/26']) {
      const items = await adapter.resolvePlayables(id);
      expect(items.map(i => i.id)).toEqual(['talk:ldsgc/ldsgc202510/26']);
    }
  });

  it('getItem accepts the source prefix too', async () => {
    expect((await adapter.getItem('local-content:talk:ldsgc/ldsgc202510/26'))?.id).toBe('talk:ldsgc/ldsgc202510/26');
  });
});

describe('LocalContentAdapter conference queue', () => {
  // Non-talks (isNonTalkTitle) are left out of a conference's queue, as in the text: source
  // and search; each still plays by its own id.
  let tree;
  let conf;
  beforeAll(() => {
    tree = fs.mkdtempSync(path.join(os.tmpdir(), 'local-talk-queue-'));
    const talks = path.join(tree, 'content/readalong/talks/ldsgc/ldsgc202604');
    write(path.join(talks, '11.yaml'), 'title: Sustaining of General Authorities\nspeaker: By President A\ncontent: [One.]\n');
    write(path.join(talks, '12.yaml'), 'title: A Real Talk\nspeaker: By Elder B\ncontent: [Two.]\n');
    write(path.join(talks, '13.yaml'), 'title: Introduction\nspeaker: By C\ncontent: [Three.]\n');
    write(path.join(talks, '14.yaml'), 'title: Church Auditing Department Report\nspeaker: By D\ncontent: [Four.]\n');
    write(path.join(talks, '15.yaml'), 'title: Another Talk\nspeaker: By Sister E\ncontent: [Five.]\n');
    const videos = path.join(tree, 'media/video/readalong/talks/ldsgc/ldsgc202604');
    for (const n of [11, 12, 13, 14, 15]) write(path.join(videos, `${n}.mp4`), '');
    conf = new LocalContentAdapter({ dataPath: path.join(tree, 'content'), mediaPath: path.join(tree, 'media') });
  });
  afterAll(() => { if (tree) fs.rmSync(tree, { recursive: true, force: true }); });

  it('a conference queues its talks and leaves the non-talks out', async () => {
    for (const id of ['talk:ldsgc202604', 'local-content:talk:ldsgc202604']) {
      const items = await conf.resolvePlayables(id);
      expect(items.map(i => i.id)).toEqual(['talk:ldsgc/ldsgc202604/12', 'talk:ldsgc/ldsgc202604/15']);
    }
  });

  // A series/conference id is not a container here: _selectFromFolder picks one unwatched
  // talk at random, and never a non-talk while the conference has talks.
  it('a series/conference id picks one talk, never a non-talk', async () => {
    const picked = new Set();
    for (let i = 0; i < 40; i++) {
      const items = await conf.resolvePlayables('talk:ldsgc/ldsgc202604');
      expect(items).toHaveLength(1);
      picked.add(items[0].id);
    }
    expect([...picked].sort()).toEqual(['talk:ldsgc/ldsgc202604/12', 'talk:ldsgc/ldsgc202604/15']);
  });

  it('a conference of non-talks alone still picks one of them (_selectFromFolder falls back to all)', async () => {
    const only = fs.mkdtempSync(path.join(os.tmpdir(), 'local-talk-nontalks-'));
    try {
      const talks = path.join(only, 'content/readalong/talks/ldsgc/ldsgc202605');
      const videos = path.join(only, 'media/video/readalong/talks/ldsgc/ldsgc202605');
      write(path.join(talks, '11.yaml'), 'title: Sustaining of General Authorities\nspeaker: By A\ncontent: [One.]\n');
      write(path.join(talks, '14.yaml'), 'title: Statistical Report\nspeaker: By B\ncontent: [Two.]\n');
      for (const n of [11, 14]) write(path.join(videos, `${n}.mp4`), '');
      const a = new LocalContentAdapter({ dataPath: path.join(only, 'content'), mediaPath: path.join(only, 'media') });
      const items = await a.resolvePlayables('talk:ldsgc/ldsgc202605');
      expect(items).toHaveLength(1);
      expect(['talk:ldsgc/ldsgc202605/11', 'talk:ldsgc/ldsgc202605/14']).toContain(items[0].id);
    } finally {
      fs.rmSync(only, { recursive: true, force: true });
    }
  });

  it('a non-talk still plays by its own id', async () => {
    const items = await conf.resolvePlayables('talk:ldsgc/ldsgc202604/11');
    expect(items.map(i => i.id)).toEqual(['talk:ldsgc/ldsgc202604/11']);
  });
});
