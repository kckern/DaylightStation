/**
 * Wiring: /api/v1/text/item and /text/anchors over the REAL content registry (createContentRegistry)
 * and the real createApiRouters composition. Proves that `talk:` reaches
 * LocalContentAdapter, `readalong:` ReadalongAdapter and `singalong:` SingalongAdapter
 * for TextService, and that anchors resolve into the household tree. Temp data tree
 * only; no backend is started.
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

function write(file, body) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body);
}

let root;
let app;
let log;
let registry;
let household;

beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'text-wiring-'));
  const data = path.join(root, 'data');
  const content = path.join(data, 'content');
  const media = path.join(root, 'media');

  write(path.join(content, 'readalong/talks/ldsgc/ldsgc202510/12.yaml'),
    'title: Blessed Are the Peacemakers\nspeaker: By Elder Gary E. Stevenson\ncontent:\n- First paragraph.\n- "## Peace"\n- Second paragraph.\n');
  write(path.join(content, 'readalong/talks/manifest.yml'), 'contentType: paragraphs\ntiming:\n  default: { leadIn: 2, tail: 1 }\n');
  write(path.join(media, 'video/readalong/talks/ldsgc/ldsgc202510/12.mp4'), 'x');
  write(path.join(content, 'readalong/talks/ldsgc/ldsgc202504/13.yaml'),
    'title: A Seventy Speaks\nspeaker: By Elder X • Of the Seventy\ncontent:\n- Words.\n');
  write(path.join(media, 'video/readalong/talks/ldsgc/ldsgc202504/13.mp4'), 'x');

  write(path.join(content, 'readalong/poetry/remedy/01.yaml'),
    'title: The Peace of Wild Things\nauthor: Wendell Berry\nverses:\n  - - When despair for the world grows in me\n    - and I wake in the night\n');
  write(path.join(content, 'readalong/poetry/manifest.yml'), 'contentType: paragraphs\n');
  write(path.join(media, 'audio/readalong/poetry/remedy/01.mp3'), 'x');

  write(path.join(content, 'singalong/hymn/0005-high-on-the-mountain-top.yml'),
    'title: High on the Mountain Top\nhymn_num: 5\nverses:\n  - - High on the mountain top\n    - A banner is unfurled.\n');
  write(path.join(media, 'audio/singalong/hymn/0005-high-on-the-mountain-top.mp3'), 'x');

  household = path.join(data, 'household');
  fs.mkdirSync(household, { recursive: true });
  const configService = {
    getHouseholdPath: (rel) => (rel ? `${household}/${rel}` : household),
    getHouseholdAppConfig: () => ({}),
    getAppConfig: () => ({}),
    getDataDir: () => data,
  };

  ({ registry } = createContentRegistry({
    mediaBasePath: media,
    dataPath: content,
    listDataPath: data,
    singalong: { dataPath: path.join(content, 'singalong'), mediaPath: path.join(media, 'audio', 'singalong') },
    readalong: new ReadalongRuntimePaths({ contentPath: content, mediaPath: media }).read(),
  }));

  log = logger();
  const { routers } = createApiRouters({ registry, dataPath: data, mediaBasePath: media, configService, mediaProgressMemory: null, menuMemoryRepository: { load: () => ({}), save: () => {} }, logger: log });
  app = express();
  app.use('/text', routers.text);
});

afterAll(() => { if (root) fs.rmSync(root, { recursive: true, force: true }); });

describe('/text/item over the real registry', () => {
  it('each text source resolves to its adapter', () => {
    expect(registry.resolve('talk:ldsgc/ldsgc202510/12')?.adapter?.source).toBe('local-content');
    expect(registry.resolve('readalong:poetry/remedy/01')?.adapter?.source).toBe('readalong');
    expect(registry.resolve('singalong:hymn/5')?.adapter?.source).toBe('singalong');
  });

  it('talk: resolves through LocalContentAdapter, with manifest lead-in and tail', async () => {
    const r = await request(app).get('/text/item/talk/ldsgc/ldsgc202510/12').expect(200);
    expect(r.body).toMatchObject({ id: 'talk:ldsgc/ldsgc202510/12', kind: 'talk', title: 'Blessed Are the Peacemakers', byline: 'Elder Gary E. Stevenson',
      timing: { source: 'estimated', leadInMs: 2000, tailMs: 1000 } });
    expect(r.body.blocks.map(b => b.t)).toEqual(['para', 'heading', 'para']);
    expect(r.headers.etag).toMatch(/^"[0-9a-f]{16}"$/);
    expect(r.headers['cache-control']).toBe('private, max-age=3600');
    await request(app).get('/text/item/talk/ldsgc/ldsgc202510/12').set('If-None-Match', r.headers.etag).expect(304);
  });

  it('a talk keeps its office and names its conference as metadata does', async () => {
    const r = await request(app).get('/text/item/talk/ldsgc/ldsgc202504/13').expect(200);
    expect(r.body).toMatchObject({ byline: 'Elder X', context: { office: 'Of the Seventy', conference: 'April 2025' } });
    const item = await registry.resolve('talk:ldsgc/ldsgc202504/13').adapter.getItem('talk:ldsgc/ldsgc202504/13');
    expect(item.metadata).toMatchObject({ speaker: 'Elder X', office: 'Of the Seventy', conference: 'April 2025' });
  });

  it('the legacy readalong:talks id answers the same canonical talk', async () => {
    const r = await request(app).get('/text/item/readalong/talks/ldsgc/ldsgc202510/12').expect(200);
    expect(r.body.id).toBe('talk:ldsgc/ldsgc202510/12');
  });

  it('readalong: a poem resolves through ReadalongAdapter', async () => {
    const r = await request(app).get('/text/item/readalong/poetry/remedy/01').expect(200);
    expect(r.body).toMatchObject({ id: 'readalong:poetry/remedy/01', kind: 'poem', title: 'The Peace of Wild Things', byline: 'Wendell Berry' });
    expect(r.body.blocks).toHaveLength(1);
    expect(r.body.blocks[0].t).toBe('stanza');
  });

  it('singalong: a hymn resolves through SingalongAdapter', async () => {
    const r = await request(app).get('/text/item/singalong/hymn/5').expect(200);
    expect(r.body).toMatchObject({ id: 'singalong:hymn/5', kind: 'hymn', title: 'High on the Mountain Top', context: { number: 5 } });
    expect(r.body.blocks[0].t).toBe('stanza');
  });

  it('an encoded id reaches the same item as the plain path', async () => {
    const plain = await request(app).get('/text/item/talk/ldsgc/ldsgc202510/12').expect(200);
    const encoded = await request(app).get('/text/item/talk/ldsgc%2Fldsgc202510%2F12').expect(200);
    expect(encoded.body).toEqual(plain.body);
  });

  it('404 for a poem id that climbs out of the collection', async () => {
    await request(app).get('/text/item/readalong/poetry/remedy/..%2F..%2Ftalks%2Fmanifest').expect(404);
    await request(app).get('/text/item/readalong/poetry%2F..%2Ftalks%2Fldsgc%2Fldsgc202510%2F12').expect(404);
  });

  it('404 for a real container (a conference), though the adapter picks a talk from it', async () => {
    await request(app).get('/text/item/talk/ldsgc/ldsgc202510').expect(404);
    await request(app).get('/text/item/readalong/talks/ldsgc/ldsgc202510').expect(404);
  });

  it('404 for an unknown talk and for a source with no text kind', async () => {
    await request(app).get('/text/item/talk/ldsgc/ldsgc202510/99').expect(404);
    await request(app).get('/text/item/plex/12345').expect(404);
  });

  it('a saved anchor in the household tree makes the timing anchored and changes the ETag, not rev', async () => {
    const before = await request(app).get('/text/item/talk/ldsgc/ldsgc202510/12').expect(200);
    write(path.join(household, 'history/text-anchors/talk/ldsgc/ldsgc202510/12/default.yml'),
      `anchors:\n  - { block: 2, positionMs: 30000, rev: "${before.body.rev}" }\n`);
    const after = await request(app).get('/text/item/talk/ldsgc/ldsgc202510/12').expect(200);
    expect(after.body.timing.source).toBe('anchored');
    expect(after.body.timing.starts[2]).toBe(30000);
    expect(after.body.rev).toBe(before.body.rev);
    expect(after.headers.etag).not.toBe(before.headers.etag);
    await request(app).get('/text/item/talk/ldsgc/ldsgc202510/12').set('If-None-Match', before.headers.etag).expect(200);
  });

  it('POST /text/anchors saves into the household tree and the next GET is anchored', async () => {
    const before = await request(app).get('/text/item/readalong/poetry/remedy/01').expect(200);
    const r = await request(app).post('/text/anchors/readalong/poetry/remedy/01')
      .send({ block: 0, positionMs: 1500, rev: before.body.rev }).expect(200);
    expect(r.body.timing).toMatchObject({ source: 'anchored' });
    expect(r.body.timing.starts[0]).toBe(1500);
    const file = path.join(household, 'history/text-anchors/readalong/poetry/remedy/01/default.yml');
    expect(fs.readFileSync(file, 'utf8')).toContain('positionMs: 1500');
    const after = await request(app).get('/text/item/readalong/poetry/remedy/01').expect(200);
    expect(after.body.timing.starts[0]).toBe(1500);
    expect(after.headers.etag).toBe(r.headers.etag);
  });

  it('POST /text/anchors refuses a stale rev with 409', async () => {
    const r = await request(app).post('/text/anchors/readalong/poetry/remedy/01')
      .send({ block: 0, positionMs: 1500, rev: 'not-this-text' }).expect(409);
    expect(r.body).toEqual({ error: 'refused', why: 'rev' });
  });

  it('no anchor read failed against the household tree', () => {
    expect(log.warn).not.toHaveBeenCalledWith('text.anchor.load-failed', expect.anything());
  });
});
