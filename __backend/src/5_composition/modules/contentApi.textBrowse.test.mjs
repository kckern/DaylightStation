/**
 * Wiring: the text: source over the REAL content registry (createContentRegistry) and
 * the real createApiRouters composition: /text/browse levels, the queue of a text
 * container, the text-collections catalog, a single talk's queue, and the legacy
 * readalong conference queue without its non-talks. Temp data tree only; no backend.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { createContentRegistry } from '#composition/contentRegistry.mjs';
import { createApiRouters } from './contentApi.mjs';
import { ReadalongRuntimePaths } from '../../../../__capabilities/playback/server/adapters/ReadalongRuntimePaths.mjs';

const logger = () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), sampled: vi.fn(), child() { return this; } });

function write(file, body = 'x') {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body);
}

const CONF = 'ldsgc/ldsgc202510';
let root;
let app;
let log;

beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'text-browse-wiring-'));
  const data = path.join(root, 'data');
  const content = path.join(data, 'content');
  const media = path.join(root, 'media');
  const ra = path.join(content, 'readalong');

  write(path.join(ra, 'scripture/manifest.yml'),
    'resolver: scripture\ncontainerType: watchlist\ncontentType: verses\ntitleGenerator: scripture-reference\n'
    + 'defaults:\n  bom: { text: sebom, audio: rex }\nvolumeTitles:\n  bom: Book of Mormon\n');
  for (const name of ['33578-alma-1', '34541-alma-32', '31103-1-nephi-1']) {
    write(path.join(ra, 'scripture/bom/sebom', `${name}.yml`), `- verse_id: ${parseInt(name, 10)}\n  verse: 1\n  text: Words.\n`);
    write(path.join(media, 'audio/readalong/scripture/bom/rex', `${parseInt(name, 10)}.mp3`));
  }

  write(path.join(ra, 'talks/manifest.yml'), 'contentType: paragraphs\n');
  write(path.join(ra, 'talks', CONF, 'index.yaml'), 'talks: []\n');
  write(path.join(ra, 'talks', CONF, '11.yaml'), 'title: Sustaining of General Authorities, Area Seventies, and General Officers\nspeaker: By President A\ncontent: [p]\n');
  write(path.join(ra, 'talks', CONF, '12.yaml'), 'title: Blessed Are the Peacemakers\nspeaker: By Elder Gary E. Stevenson\ncontent: [p]\n');
  write(path.join(ra, 'talks', CONF, '13.yaml'), 'title: Tune Your Heart\nspeaker: By Sister Tracy Y. Browning\ncontent: [p]\n');
  write(path.join(ra, 'talks', CONF, '14.yaml'), 'title: Not Yet Downloaded\nspeaker: By Elder B\ncontent: [p]\n');
  for (const n of ['11', '12', '13']) write(path.join(media, 'video/readalong/talks', CONF, `${n}.mp4`));

  write(path.join(ra, 'poetry/manifest.yml'), 'contentType: stanzas\n');
  write(path.join(ra, 'poetry/remedy/01.yaml'), 'title: The Peace of Wild Things\nauthor: Wendell Berry\nverses: [[When despair]]\n');
  write(path.join(media, 'audio/readalong/poetry/remedy/01.mp3'));

  write(path.join(content, 'singalong/hymn/0005-high-on-the-mountain-top.yml'), 'title: High on the Mountain Top\nverses: [[High]]\n');
  write(path.join(content, 'singalong/hymn/0002-the-spirit-of-god.yml'), 'title: The Spirit of God\nverses: [[The Spirit]]\n');

  const household = path.join(data, 'household');
  fs.mkdirSync(household, { recursive: true });
  const configService = {
    getHouseholdPath: (rel) => (rel ? `${household}/${rel}` : household),
    getHouseholdAppConfig: () => ({}),
    getAppConfig: () => ({}),
    getDataDir: () => data,
  };
  const { registry } = createContentRegistry({
    mediaBasePath: media,
    dataPath: content,
    listDataPath: data,
    singalong: { dataPath: path.join(content, 'singalong'), mediaPath: path.join(media, 'audio', 'singalong') },
    readalong: new ReadalongRuntimePaths({ contentPath: content, mediaPath: media }).read(),
  });
  log = logger();
  const { routers } = createApiRouters({ registry, dataPath: data, mediaBasePath: media, configService, mediaProgressMemory: null, menuMemoryRepository: { load: () => ({}), save: () => {} }, logger: log });
  app = express();
  app.use('/text', routers.text);
  app.use('/queue', routers.queue);
});

afterAll(() => { if (root) fs.rmSync(root, { recursive: true, force: true }); });

describe('/text/browse over the real registry', () => {
  it('scripture → volume → book, chapters in the default version', async () => {
    const top = await request(app).get('/text/browse/scripture').expect(200);
    expect(top.body.items.map(r => [r.id, r.title, r.line2])).toEqual([['text:scripture/bom', 'Book of Mormon', '2 books']]);
    const vol = await request(app).get('/text/browse/scripture/bom').expect(200);
    expect(vol.body.items.map(r => [r.id, r.title, r.line2])).toEqual([
      ['text:scripture/bom/1-nephi', '1 Nephi', '1 chapter'],
      ['text:scripture/bom/alma', 'Alma', '2 chapters'],
    ]);
    const book = await request(app).get('/text/browse/scripture/bom/alma').expect(200);
    expect(book.body).toMatchObject({ id: 'text:scripture/bom/alma', title: 'Alma', kind: 'book', total: 2 });
    expect(book.body.items.map(r => [r.id, r.title, r.playable, r.listId])).toEqual([
      ['readalong:scripture/bom/sebom/33578', 'Alma 1', true, 'text:scripture/bom/alma'],
      ['readalong:scripture/bom/sebom/34541', 'Alma 32', true, 'text:scripture/bom/alma'],
    ]);
  });

  it('a conference: talk: ids in order, the sustaining and the talk with no video left out', async () => {
    const series = await request(app).get('/text/browse/talk/ldsgc').expect(200);
    expect(series.body.items).toEqual([
      { id: `text:talk/${CONF}`, title: 'October 2025', line2: '2 talks', kind: 'series', playable: false, browsable: true },
    ]);
    const conf = await request(app).get(`/text/browse/talk/${CONF}`).expect(200);
    expect(conf.body.items.map(r => [r.id, r.title, r.line2])).toEqual([
      [`talk:${CONF}/12`, 'Blessed Are the Peacemakers', 'Elder Gary E. Stevenson'],
      [`talk:${CONF}/13`, 'Tune Your Heart', 'Sister Tracy Y. Browning'],
    ]);
  });

  it('hymns by number, poems by collection', async () => {
    const hymns = await request(app).get('/text/browse/hymn').expect(200);
    expect(hymns.body.items.map(r => [r.id, r.title, r.number])).toEqual([
      ['singalong:hymn/2', 'The Spirit of God', 2], ['singalong:hymn/5', 'High on the Mountain Top', 5],
    ]);
    const poems = await request(app).get('/text/browse/poem').expect(200);
    expect(poems.body.items.map(r => [r.id, r.line2])).toEqual([['text:poem/remedy', '1 poem']]);
    const remedy = await request(app).get('/text/browse/poem/remedy').expect(200);
    expect(remedy.body.items.map(r => [r.id, r.line2])).toEqual([['readalong:poetry/remedy/01', 'Wendell Berry']]);
  });

  it('404 for a path that is no level', async () => {
    await request(app).get('/text/browse/scripture/bom/nope').expect(404);
    await request(app).get('/text/browse/talk/ldsgc/ldsgc209912').expect(404);
    await request(app).get('/text/browse/plex').expect(404);
  });

  it('logs each served level at debug', () => {
    expect(log.debug).toHaveBeenCalledWith('text.browse.served', expect.objectContaining({ path: 'scripture/bom/alma', items: 2 }));
  });
});

describe('queues and the catalog over the real registry', () => {
  it('a conference queues its talks in order, the conference as their list', async () => {
    const r = await request(app).get(`/queue/text/talk/${CONF}?profile=audio-only`).expect(200);
    expect(r.body.items.map(i => [i.id, i.listId, i.metadata.textKind])).toEqual([
      [`talk:${CONF}/12`, `text:talk/${CONF}`, 'talk'],
      [`talk:${CONF}/13`, `text:talk/${CONF}`, 'talk'],
    ]);
    expect(r.body.startIndex).toBe(0);
  });

  it('a book queues its chapters in order', async () => {
    const r = await request(app).get('/queue/text/scripture/bom/alma').expect(200);
    expect(r.body.items.map(i => [i.id, i.listId])).toEqual([
      ['readalong:scripture/bom/sebom/33578', 'text:scripture/bom/alma'],
      ['readalong:scripture/bom/sebom/34541', 'text:scripture/bom/alma'],
    ]);
  });

  it('one talk queues as that talk', async () => {
    for (const profile of ['', '?profile=audio-only']) {
      const r = await request(app).get(`/queue/talk/${CONF}/12${profile}`).expect(200);
      expect(r.body.items.map(i => i.id)).toEqual([`talk:${CONF}/12`]);
    }
  });

  it('the legacy readalong conference queue has no non-talk and no talk without its video', async () => {
    const r = await request(app).get(`/queue/readalong/talks/${CONF}?profile=audio-only`).expect(200);
    expect(r.body.items.map(i => i.id)).toEqual([`talk:${CONF}/12`, `talk:${CONF}/13`]);
  });

  it('the text-collections catalog names the four defaults with their counts', async () => {
    const r = await request(app).get('/queue/catalog/text-collections?profile=audio-only').expect(200);
    expect(r.body.items).toEqual([
      { id: 'text:scripture', title: 'Scripture', kind: 'collection', count: 1 },
      { id: 'text:talk/ldsgc', title: 'General Conference', kind: 'collection', count: 1 },
      { id: 'text:hymn', title: 'Hymns', kind: 'collection', count: 2 },
      { id: 'text:poem', title: 'Poems', kind: 'collection', count: 1 },
    ]);
  });
});
