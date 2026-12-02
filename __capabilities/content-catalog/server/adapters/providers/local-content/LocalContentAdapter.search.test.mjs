/**
 * LocalContentAdapter.search returns conference talks only (plan A14c, spec 10.2, 10.5):
 * a talk row carries the cleaned speaker as its subtitle, its conference, its text kind
 * and how it matched; non-talks are left out; hymns come only from the singalong source
 * (one id per hymn) and poems only from readalong. Real temp tree.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LocalContentAdapter } from './LocalContentAdapter.mjs';

function write(file, body = '') {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body);
}

let root;
let adapter;

beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'local-search-'));
  const content = path.join(root, 'content');
  const conf = path.join(content, 'readalong/talks/ldsgc/ldsgc202510');
  write(path.join(conf, '11.yaml'), 'title: Sustaining of General Authorities, Area Seventies, and General Officers\nspeaker: By President Dallin H. Oaks\ncontent: [p]\n');
  write(path.join(conf, '12.yaml'), 'title: Blessed Are the Peacemakers\nspeaker: By Elder Gary E. Stevenson • Of the Quorum of the Twelve Apostles\nduration: 780\ncontent: [Peacemaking in our communities.]\n');
  write(path.join(conf, '13.yaml'), 'title: Peace in Christ\nspeaker: By Sister Ana Reyes\nduration: 600\ncontent: [p]\n');
  write(path.join(content, 'readalong/talks/ldsgc/ldsgc202504/21.yaml'), 'title: Hearts Knit Together\nspeaker: By Elder Gary E. Stevenson\nduration: 700\ncontent: [p]\n');
  const media = path.join(root, 'media/video/readalong/talks/ldsgc/ldsgc202510');
  for (const n of ['11', '12', '13']) write(path.join(media, `${n}.mp4`), 'x');
  write(path.join(root, 'media/video/readalong/talks/ldsgc/ldsgc202504/21.mp4'), 'x');
  // A talk by the same speaker whose video is not there: neither a row nor counted.
  write(path.join(content, 'readalong/talks/ldsgc/ldsgc202504/22.yaml'), 'title: No Video Yet\nspeaker: By Elder Gary E. Stevenson\ncontent: [p]\n');
  write(path.join(content, 'singalong/hymn/0005-high-on-the-mountain-top.yml'), 'title: High on the Mountain Top\nverses: [[High on the mountain top]]\n');
  write(path.join(content, 'singalong/primary/0005-child.yml'), 'title: High Child\nverses: [[x]]\n');
  write(path.join(content, 'poetry/remedy/01.yaml'), 'title: High Peace\nauthor: Wendell Berry\nverses: [[x]]\n');
  write(path.join(content, 'readalong/poetry/remedy/01.yaml'), 'title: High Peace\nauthor: Wendell Berry\nverses: [[x]]\n');
  adapter = new LocalContentAdapter({ dataPath: content, mediaPath: path.join(root, 'media') });
});

afterAll(() => { if (root) fs.rmSync(root, { recursive: true, force: true }); });

const search = async (text) => (await adapter.search({ text })).items;

describe('LocalContentAdapter.search: talks', () => {
  it('a talk row says who gave it, at which conference, what it is and how it matched', async () => {
    const [talk, ...rest] = await search('peacemakers');
    expect(rest).toEqual([]);
    expect(talk.id).toBe('talk:ldsgc/ldsgc202510/12');
    expect(talk.subtitle).toBe('Elder Gary E. Stevenson');
    expect(talk.metadata.conference).toBe('October 2025');
    expect(talk.metadata.textKind).toBe('talk');
    expect(talk.metadata.speaker).toBe('Elder Gary E. Stevenson');
    expect(talk.metadata.match).toEqual({ kind: 'name', field: 'title' });
  });

  it('two or more talks by the speaker: one speaker row first, then the talks, matched on the speaker', async () => {
    const items = await search('gary stevenson');
    expect(items.map(i => i.id)).toEqual([
      'text:talk/speaker/gary-e-stevenson',
      'talk:ldsgc/ldsgc202510/12',
      'talk:ldsgc/ldsgc202504/21',
    ]);
    expect(items[0]).toMatchObject({
      title: 'Gary E. Stevenson',
      itemType: 'container',
      metadata: { textKind: 'talk', match: { kind: 'name', field: 'speaker' }, talks: 2 },
    });
    expect(items.slice(1).every(i => i.metadata.match.field === 'speaker')).toBe(true);
  });

  it('an office title is no speaker: "elder", "sister", "president" match no talk by its speaker', async () => {
    expect(await search('elder')).toEqual([]);
    expect(await search('sister')).toEqual([]);
    expect(await search('president')).toEqual([]);
  });

  it('a title matches by whole words, the last perhaps in part', async () => {
    expect((await search('peace in')).map(i => i.id)).toEqual(['talk:ldsgc/ldsgc202510/13']);
    expect((await search('peace')).map(i => i.id)).toEqual(['talk:ldsgc/ldsgc202510/12', 'talk:ldsgc/ldsgc202510/13']);
    expect((await search('eacemakers')).map(i => i.id)).toEqual([]);
  });

  it('one talk by the speaker: no speaker row', async () => {
    expect((await search('ana reyes')).map(i => i.id)).toEqual(['talk:ldsgc/ldsgc202510/13']);
  });

  it('leaves out a non-talk (P3)', async () => {
    expect(await search('sustaining')).toEqual([]);
    expect(await search('oaks')).toEqual([]);
  });
});

describe('LocalContentAdapter.search: no hymn, Primary song or poem twins', () => {
  it('a hymn title returns no hymn: item (hymns come from singalong)', async () => {
    const items = await search('high on the mountain');
    expect(items.filter(i => /^(hymn|primary|poem):/.test(i.id))).toEqual([]);
  });

  it('a word in a hymn, a Primary song and a poem returns none of them', async () => {
    expect(await search('high')).toEqual([]);
    expect(await search('wendell')).toEqual([]);
  });
});

describe('LocalContentAdapter.search: the talk names come from the search index', () => {
  it('a talk whose video is missing is neither a row nor in the speaker count', async () => {
    const items = await search('gary stevenson');
    expect(items[0].metadata.talks).toBe(2);
    expect(items.map(i => i.id)).not.toContain('talk:ldsgc/ldsgc202504/22');
    expect(await search('no video yet')).toEqual([]);
  });

  it('a rebuild re-reads only a changed conference folder (an in-place edit waits for a folder change)', async () => {
    const file = path.join(root, 'content/readalong/talks/ldsgc/ldsgc202510/13.yaml');
    const start = Date.now();
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(start);
      await search('peace in');
      fs.writeFileSync(file, 'title: Renamed in Place\nspeaker: By Sister Ana Reyes\nduration: 600\ncontent: [p]\n');
      expect((await search('peace in')).map(i => i.id)).toEqual(['talk:ldsgc/ldsgc202510/13']);
      // Past the index lifetime the folder, unchanged, keeps the names already read.
      vi.setSystemTime(start + 11 * 60 * 1000);
      await adapter.prepareSearch();
      expect(await search('renamed in place')).toEqual([]);
      // A file added to the folder changes its signature: the next build reads it again.
      await new Promise(r => setTimeout(r, 20));
      write(path.join(root, 'content/readalong/talks/ldsgc/ldsgc202510/14.yaml'), 'title: Brand New Talk\nspeaker: By Elder Q\ncontent: [p]\n');
      write(path.join(root, 'media/video/readalong/talks/ldsgc/ldsgc202510/14.mp4'), 'x');
      vi.setSystemTime(start + 22 * 60 * 1000);
      await search('brand new');
      await adapter.prepareSearch();
      expect((await search('brand new')).map(i => i.id)).toEqual(['talk:ldsgc/ldsgc202510/14']);
      expect((await search('renamed in place')).map(i => i.id)).toEqual(['talk:ldsgc/ldsgc202510/13']);
    } finally {
      vi.useRealTimers();
    }
  });
});
