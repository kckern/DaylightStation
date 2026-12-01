import { describe, it, expect, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { createTextRouter } from './text.mjs';

const text = {
  id: 'talk:ldsgc/ldsgc202510/12', kind: 'talk', title: 'T', byline: 'B', context: {},
  blocks: [{ t: 'para', lines: [{ text: 'x' }], chars: 1 }],
  timing: { source: 'estimated', leadInMs: 0, tailMs: 0 }, rev: 'abcdefabcdef',
};
const ETAG = '0123456789abcdef';
const quietLogger = () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), sampled: vi.fn() });
const app = (svc, logger = quietLogger()) => {
  const a = express();
  a.use('/text', createTextRouter({ textService: svc, logger }));
  return a;
};

describe('GET /text/item', () => {
  it('answers only the text, with cache headers and the service etag', async () => {
    const item = vi.fn(async () => ({ kind: 'ok', text, etag: ETAG, recording: 'never-sent' }));
    const r = await request(app({ item })).get('/text/item/talk/ldsgc/ldsgc202510/12').expect(200);
    expect(item).toHaveBeenCalledWith('talk', 'ldsgc/ldsgc202510/12');
    expect(r.body).toEqual(text);
    expect(r.headers['cache-control']).toBe('private, max-age=3600');
    expect(r.headers.etag).toBe(`"${ETAG}"`);
  });

  it('the ETag is the service etag, not the text rev', async () => {
    const r = await request(app({ item: async () => ({ kind: 'ok', text, etag: ETAG }) })).get('/text/item/talk/x').expect(200);
    expect(r.headers.etag).not.toContain(text.rev);
  });

  it('304 with no body when If-None-Match matches', async () => {
    const r = await request(app({ item: async () => ({ kind: 'ok', text, etag: ETAG }) }))
      .get('/text/item/talk/x').set('If-None-Match', `"${ETAG}"`).expect(304);
    expect(r.text).toBe('');
    expect(r.headers.etag).toBe(`"${ETAG}"`);
  });

  it('304 when the matching tag is one of several or weak', async () => {
    const svc = { item: async () => ({ kind: 'ok', text, etag: ETAG }) };
    await request(app(svc)).get('/text/item/talk/x').set('If-None-Match', `"zzz", W/"${ETAG}"`).expect(304);
    await request(app(svc)).get('/text/item/talk/x').set('If-None-Match', '*').expect(304);
  });

  it('200 when If-None-Match names an older tag (a new anchor changed the timing)', async () => {
    await request(app({ item: async () => ({ kind: 'ok', text, etag: ETAG }) }))
      .get('/text/item/talk/x').set('If-None-Match', '"fedcba9876543210"').expect(200);
  });

  it('204 for an item with no text (the service logs text.item.none)', async () => {
    const r = await request(app({ item: async () => ({ kind: 'none', id: 'readalong:poetry/x' }) })).get('/text/item/readalong/poetry/x').expect(204);
    expect(r.text).toBe('');
  });

  it('404 for an unknown item or a container', async () => {
    await request(app({ item: async () => ({ kind: 'not_found' }) })).get('/text/item/plex/1').expect(404);
  });

  it('400 with no id, never calling the service', async () => {
    const item = vi.fn();
    await request(app({ item })).get('/text/item/talk').expect(400);
    expect(item).not.toHaveBeenCalled();
  });

  it('502 when the service answers failed (TextService already warned text.item.failed; the router adds no second line)', async () => {
    const logger = quietLogger();
    const r = await request(app({ item: async () => ({ kind: 'failed' }) }, logger)).get('/text/item/talk/x/1').expect(502);
    expect(r.body).toEqual({ error: 'failed' });
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('500 with text.item.failed when the service throws', async () => {
    const logger = quietLogger();
    await request(app({ item: async () => { throw new Error('boom'); } }, logger)).get('/text/item/talk/x').expect(500);
    expect(logger.warn).toHaveBeenCalledWith('text.item.failed', expect.objectContaining({ source: 'talk', id: 'x', error: 'boom' }));
  });

  it('requires a text service', () => {
    expect(() => createTextRouter({})).toThrow(TypeError);
  });
});
