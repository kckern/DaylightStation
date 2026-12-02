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
  a.use('/text', createTextRouter({ textService: { item: vi.fn(), anchor: vi.fn(), ...svc }, logger }));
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

  it('requires a text service with item and anchor', () => {
    expect(() => createTextRouter({})).toThrow(TypeError);
    expect(() => createTextRouter({ textService: { item() {} } })).toThrow(TypeError);
  });
});

describe('POST /text/anchors', () => {
  const TIMING = { source: 'anchored', starts: [null, 9000] };

  it('saves and answers the merged timing, with the new etag', async () => {
    const logger = quietLogger();
    const anchor = vi.fn(async () => ({ kind: 'ok', timing: TIMING, deltaMs: 1200, etag: ETAG }));
    const r = await request(app({ anchor }, logger)).post('/text/anchors/readalong/scripture/bom/sebom/34541')
      .send({ block: 1, positionMs: 9000, rev: 'r' }).expect(200);
    expect(r.body).toEqual({ timing: TIMING });
    expect(r.headers.etag).toBe(`"${ETAG}"`);
    expect(anchor).toHaveBeenCalledWith('readalong', 'scripture/bom/sebom/34541', { block: 1, positionMs: 9000, rev: 'r' });
    // TextService logs text.anchor.saved (with recording and deltaMs); the router adds no second line.
    expect(logger.info).not.toHaveBeenCalled();
  });

  it('coerces numeric strings and passes only block, positionMs and rev', async () => {
    const anchor = vi.fn(async () => ({ kind: 'ok', timing: TIMING, deltaMs: 0, etag: ETAG }));
    await request(app({ anchor })).post('/text/anchors/talk/x').send({ block: '2', positionMs: '4500', rev: 'r', extra: 1 }).expect(200);
    expect(anchor).toHaveBeenCalledWith('talk', 'x', { block: 2, positionMs: 4500, rev: 'r' });
  });

  it('409 with the reason when refused (TextService logs text.anchor.refused)', async () => {
    const logger = quietLogger();
    const r = await request(app({ anchor: async () => ({ kind: 'refused', why: 'order' }) }, logger))
      .post('/text/anchors/talk/x').send({ block: 1, positionMs: 5, rev: 'r' }).expect(409);
    expect(r.body).toEqual({ error: 'refused', why: 'order' });
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it.each([
    ['no body', undefined],
    ['a block that is not a number', { block: 'a', positionMs: 5, rev: 'r' }],
    ['a fractional block', { block: 1.5, positionMs: 5, rev: 'r' }],
    ['a negative block', { block: -1, positionMs: 5, rev: 'r' }],
    ['no position', { block: 1, rev: 'r' }],
    ['a fractional position', { block: 1, positionMs: 5.5, rev: 'r' }],
    ['a negative position', { block: 1, positionMs: -5, rev: 'r' }],
    ['an empty position string', { block: 1, positionMs: '', rev: 'r' }],
    ['a hex position string', { block: 1, positionMs: '0x10', rev: 'r' }],
    ['an exponent position string', { block: 1, positionMs: '1e3', rev: 'r' }],
    ['a padded block string', { block: ' 12 ', positionMs: 5, rev: 'r' }],
    ['a null block', { block: null, positionMs: 5, rev: 'r' }],
    ['no rev', { block: 1, positionMs: 5 }],
    ['an empty rev', { block: 1, positionMs: 5, rev: '' }],
  ])('400 for %s, never calling the service', async (_, body) => {
    const anchor = vi.fn();
    const req = request(app({ anchor })).post('/text/anchors/talk/x');
    await (body === undefined ? req : req.send(body)).expect(400);
    expect(anchor).not.toHaveBeenCalled();
  });

  it('400 with no id', async () => {
    const anchor = vi.fn();
    await request(app({ anchor })).post('/text/anchors/talk').send({ block: 1, positionMs: 5, rev: 'r' }).expect(400);
    expect(anchor).not.toHaveBeenCalled();
  });

  it('404 for an unknown item and for an item with no text', async () => {
    const body = { block: 1, positionMs: 5, rev: 'r' };
    await request(app({ anchor: async () => ({ kind: 'not_found' }) })).post('/text/anchors/plex/1').send(body).expect(404);
    await request(app({ anchor: async () => ({ kind: 'none', id: 'talk:x' }) })).post('/text/anchors/talk/x').send(body).expect(404);
  });

  it('502 when the service answers failed (already logged by TextService)', async () => {
    const logger = quietLogger();
    const r = await request(app({ anchor: async () => ({ kind: 'failed' }) }, logger))
      .post('/text/anchors/talk/x').send({ block: 1, positionMs: 5, rev: 'r' }).expect(502);
    expect(r.body).toEqual({ error: 'failed' });
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('500 with text.anchor.failed when the service throws', async () => {
    const logger = quietLogger();
    await request(app({ anchor: async () => { throw new Error('boom'); } }, logger))
      .post('/text/anchors/talk/x').send({ block: 1, positionMs: 5, rev: 'r' }).expect(500);
    expect(logger.warn).toHaveBeenCalledWith('text.anchor.failed', expect.objectContaining({ source: 'talk', id: 'x', error: 'boom' }));
  });
});

describe('GET /text/browse', () => {
  const level = { id: 'text:hymn', title: 'Hymns', kind: 'collection', parents: [], items: [{ id: 'singalong:hymn/5' }], total: 1 };
  const browseApp = (browse) => {
    const a = express();
    a.use('/text', createTextRouter({ textService: { item: vi.fn(), anchor: vi.fn() }, textBrowse: { browse }, logger: quietLogger() }));
    return a;
  };

  it('200 with the level for a path', async () => {
    const browse = vi.fn(async () => ({ kind: 'ok', level }));
    const r = await request(browseApp(browse)).get('/text/browse/hymn').expect(200);
    expect(browse).toHaveBeenCalledWith('hymn');
    expect(r.body).toEqual(level);
  });

  it('passes a deep and an encoded path whole', async () => {
    const browse = vi.fn(async () => ({ kind: 'ok', level }));
    await request(browseApp(browse)).get('/text/browse/scripture/bom/alma').expect(200);
    await request(browseApp(browse)).get('/text/browse/talk%2Fldsgc').expect(200);
    expect(browse.mock.calls.map(c => c[0])).toEqual(['scripture/bom/alma', 'talk/ldsgc']);
  });

  it('404 for an unknown path and for no path', async () => {
    const browse = vi.fn(async () => ({ kind: 'not_found' }));
    await request(browseApp(browse)).get('/text/browse/nope').expect(404);
    await request(browseApp(browse)).get('/text/browse').expect(404);
    await request(browseApp(browse)).get('/text/browse/').expect(404);
  });

  it('502 when the level cannot be read, 500 when the service throws', async () => {
    await request(browseApp(async () => ({ kind: 'failed' }))).get('/text/browse/hymn').expect(502);
    await request(browseApp(async () => { throw new Error('boom'); })).get('/text/browse/hymn').expect(500);
  });

  it('404 when the router has no browse service', async () => {
    await request(app({})).get('/text/browse/hymn').expect(404);
  });
});
