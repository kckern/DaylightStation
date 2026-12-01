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
