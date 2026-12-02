/**
 * The share routes against the real path: router, shared quick-input route
 * and intake, ShareRouter and a fake handler. No app-wide body parser or CORS
 * handler, as in the real app (app.mjs exceptPaths).
 */
import { describe, it, expect, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { Readable } from 'node:stream';
import { createShareRouter } from './share.mjs';
import { ShareRouter } from '../application/ShareRouter.mjs';
import { ShareGateway } from '../application/ShareGateway.mjs';
import { createShareQuickInputs } from '../application/shareQuickInputs.mjs';
import { sharePolicy, shareTargetsView } from '../domain/sharePolicy.mjs';

const nullLogger = { debug() {}, info() {}, warn() {}, error() {} };

/** A Journalist-shaped destination whose intake is a fake: it records what it was handed. */
function journalDestination({ reason = null, allows, retryAfterSeconds = 3600 } = {}) {
  const delivered = [];
  return {
    delivered,
    id: 'journal',
    label: 'Journalist',
    ...(allows ? { allows } : {}),
    accepts: (shared) => shared.text.trim().length > 0,
    deliver: vi.fn(async (shared, sharer) => { delivered.push({ shared, sharer }); return reason ? { ok: false, reason, ...(reason === 'daily_limit' && { retryAfterSeconds }) } : { ok: true }; }),
  };
}

function build({ devices = { phone: { quick_input: { share: ['user_1'] } } }, now = Date.now(), logger = nullLogger, journal = null } = {}) {
  const handler = {
    kind: 'media',
    matches: (url) => url.startsWith('https://video.example/') || url.startsWith('https://books.example/'),
    // A books.example link is recognised and declined (a direct source's book not on loan): no job.
    accept: vi.fn(({ target, url }) => (url.startsWith('https://books.example/')
      ? { declined: url.includes('/unavailable/') ? 'unavailable' : 'not-loaned', kind: 'audio', provider: 'libby' }
      : { kind: 'video', provider: 'example', jobId: 's000000000001', target })),
    status: async (id) => (id === 's000000000001' ? { id, state: 'downloading', progress: 0.4 } : null),
    playlistStatus: (pl) => (pl === 'pl-0a1b2c3d' ? { id: pl, kind: 'playlist', title: 'A list', count: 2, items: [{ index: 0, contentId: 'share:pl-0a1b2c3d:0', title: 'One', jobId: 's000000000001' }, { index: 1, contentId: 'share:pl-0a1b2c3d:1', title: 'Two', jobId: null }] } : null),
    playlistItemJobId: (pl, i) => (pl === 'pl-0a1b2c3d' && i === 0 ? 's000000000001' : null),
    playlistThumbnail: vi.fn(async (pl, i) => (pl === 'pl-0a1b2c3d' && i < 2 ? { contentType: 'image/jpeg', body: Buffer.from('still') } : null)),
    playlistItem: vi.fn((pl, i) => (pl === 'pl-0a1b2c3d' && i < 2 ? { jobId: 's000000000001', index: i, count: 2 } : null)),
    thumbnail: vi.fn(async (id) => (id === 's000000000001' ? { contentType: 'image/jpeg', body: Buffer.from('jpegbytes') } : (id === 's0000000000bb' ? { contentType: 'text/html', body: Buffer.from('<x>') } : null))),
    retry: vi.fn(async (id, { target }) => {
      if (id === 's0000000000ff') return { ok: false, reason: 'stale' };
      if (id === 's0000000000ee') return { ok: false, reason: 'too_many' };
      if (id === 's0000000000dd') return { ok: false, reason: 'busy' };
      if (id === 's0000000000cc') return { ok: false, reason: 'unplayable' };
      if (id === 's0000000000aa') return { ok: false, reason: 'declined', declined: 'not-loaned' };
      if (id === 's0000000000ab') return { ok: false, reason: 'declined', declined: 'unavailable' };
      if (id !== 's000000000001') return null;
      return { ok: true, summary: { kind: 'video', provider: 'example', jobId: 's000000000002', target: target || 'livingroom-tv', reused: false, previousJobId: id }, origin: { username: 'user_1', inputId: 'in_1' } };
    }),
    preview: vi.fn(async () => ({ kind: 'video', provider: 'example', title: 'T', channel: 'C', thumbnail: 'https://img.example/t.jpg', durationSec: 5 })),
    media: async (id) => (id === 's000000000001' ? {
      size: 10, mimeType: 'video/mp4',
      open: (range) => Readable.from([Buffer.from('0123456789'.slice(range ? range.start : 0, range ? range.end + 1 : 10))]),
    } : null),
  };
  const policy = sharePolicy({ default_target: 'livingroom-tv', fallback: 'journal', targets: { 'livingroom-tv': { label: 'Living room TV' }, 'office-tv': { label: 'Office' } } });
  const gateway = new ShareGateway({ destinations: journal ? [journal] : [], labels: { journal: 'Journal' }, fallback: 'journal', logger: nullLogger });
  const router = new ShareRouter({ handlers: [handler], gateway, logger, clock: () => now });
  const ledgerFiles = new Map();
  const endpoints = createShareQuickInputs({
    router,
    policy,
    ledgerStore: {
      read: (u) => (ledgerFiles.has(u) ? structuredClone(ledgerFiles.get(u)) : null),
      write: (u, d) => { ledgerFiles.set(u, structuredClone(d)); return true; },
    },
    timezone: () => 'UTC',
    deviceConfig: (key) => devices[key],
    logger: nullLogger,
  });
  const app = express();
  app.use('/api/v1/share', createShareRouter({ endpoints, policy, router, logger }));
  return { app, handler };
}

const share = (app, path, text, { id = 'in_1', device = 'fleet:phone', recordedAt = null } = {}) => {
  const req = request(app)
    .post(`${path}?user=user_1`)
    .set('Content-Type', 'text/plain; charset=utf-8')
    .set('X-Daylight-Device', device)
    .set('X-Daylight-Input-Id', id);
  if (recordedAt != null) req.set('X-Daylight-Recorded-At', String(recordedAt));
  return req.send(text);
};

describe('share routes', () => {
  it('routes a shared link to the default target and answers the receipt the phone checks', async () => {
    const { app, handler } = build();
    const res = await share(app, '/api/v1/share/text', 'Watch this https://video.example/v/1 !');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: true, inputId: 'in_1', duplicate: false, share: { jobId: 's000000000001', target: 'livingroom-tv' } });
    expect(handler.accept).toHaveBeenCalledWith({ url: 'https://video.example/v/1', target: 'livingroom-tv', username: 'user_1', inputId: 'in_1', features: [] });
  });

  it('a duplicate answers with the same share summary, so a retrying phone can follow the job', async () => {
    const { app, handler } = build();
    const first = await share(app, '/api/v1/share/to/office-tv/text', 'https://video.example/v/1');
    const again = await share(app, '/api/v1/share/to/office-tv/text', 'https://video.example/v/1');
    expect(again.body.duplicate).toBe(true);
    expect(again.body.share).toEqual(first.body.share);
    expect(again.body.share).toEqual({ kind: 'video', provider: 'example', jobId: 's000000000001', target: 'office-tv' });
    expect(handler.accept).toHaveBeenCalledTimes(1);
  });

  it('a share to the phone is accepted at /to/phone/text and wakes nothing itself', async () => {
    const { app, handler } = build();
    const res = await share(app, '/api/v1/share/to/phone/text', 'https://video.example/v/1');
    expect(res.status).toBe(200);
    expect(handler.accept).toHaveBeenCalledWith({ url: 'https://video.example/v/1', target: 'phone', username: 'user_1', inputId: 'in_1', features: [] });
    expect((await request(app).get('/api/v1/share/targets')).body).toMatchObject({ phone: true });
  });

  describe('POST /jobs/:id/retry', () => {
    const retry = (app, id, body = {}) => request(app).post(`/api/v1/share/jobs/${id}/retry`).set('Content-Type', 'application/json').send(JSON.stringify(body));

    it('requires application/json: a cross-site text/plain form post is refused', async () => {
      const { app, handler } = build();
      const res = await request(app).post('/api/v1/share/jobs/s000000000001/retry').set('Content-Type', 'text/plain').send('target=office-tv');
      expect(res.status).toBe(415);
      expect((await request(app).post('/api/v1/share/jobs/s000000000001/retry').send()).status).toBe(415);
      expect(handler.retry).not.toHaveBeenCalled();
    });

    it('answers 429 when a job has been retried too often or its person has too many live jobs', async () => {
      const { app } = build();
      expect((await retry(app, 's0000000000ee')).status).toBe(429);
      expect((await retry(app, 's0000000000dd')).status).toBe(429);
    });

    it('409 when the share cannot play on the phone (an embed)', async () => {
      const { app } = build();
      const res = await retry(app, 's0000000000cc', { target: 'phone' });
      expect(res.status).toBe(409);
      expect(res.body).toEqual({ error: 'not playable on the phone' });
    });

    it('a retry the source now declines names why: 422, or 503 when the source could not answer', async () => {
      const { app } = build();
      const loan = await retry(app, 's0000000000aa', { target: 'office-tv' });
      expect(loan.status).toBe(422);
      expect(loan.body).toEqual({ error: 'declined', reason: 'not-loaned' });
      const down = await retry(app, 's0000000000ab', { target: 'office-tv' });
      expect(down.status).toBe(503);
      expect(down.body).toEqual({ error: 'declined', reason: 'unavailable' });
    });

    it('writes a new job back to the ledger, so a duplicate send follows the retry', async () => {
      const { app } = build();
      const first = await share(app, '/api/v1/share/text', 'https://video.example/v/1');
      expect(first.body.share.jobId).toBe('s000000000001');
      expect((await retry(app, 's000000000001', { target: 'office-tv' })).status).toBe(200);
      const again = await share(app, '/api/v1/share/text', 'https://video.example/v/1');
      expect(again.body.duplicate).toBe(true);
      expect(again.body.share).toMatchObject({ jobId: 's000000000002', target: 'office-tv' });
    });

    it('retries for the same target when none is named', async () => {
      const { app, handler } = build();
      const res = await retry(app, 's000000000001');
      expect(res.status).toBe(200);
      expect(handler.retry).toHaveBeenCalledWith('s000000000001', { target: null });
      expect(res.body).toMatchObject({ jobId: 's000000000002', previousJobId: 's000000000001' });
    });

    it('re-targets to another configured target, and to the phone', async () => {
      const { app, handler } = build();
      expect((await retry(app, 's000000000001', { target: 'office-tv' })).body.target).toBe('office-tv');
      expect((await retry(app, 's000000000001', { target: 'phone' })).body.target).toBe('phone');
      expect(handler.retry).toHaveBeenLastCalledWith('s000000000001', { target: 'phone' });
    });

    it('404 gone for a job nobody holds, and for one too old', async () => {
      const { app } = build();
      const gone = await retry(app, 's999999999999', {});
      expect(gone.status).toBe(404);
      expect(gone.body).toEqual({ state: 'gone' });
      const old = await retry(app, 's0000000000ff', {});
      expect(old.status).toBe(404);
      expect(old.body).toEqual({ state: 'gone', failure: 'stale' });
    });

    it('400 for a bad id and for a target that is not configured', async () => {
      const { app, handler } = build();
      expect((await retry(app, 'bad', {})).status).toBe(400);
      expect((await retry(app, 's000000000001', { target: 'nowhere' })).status).toBe(400);
      expect((await retry(app, 's000000000001', { target: 5 })).status).toBe(400);
      expect(handler.retry).not.toHaveBeenCalled();
    });
  });

  it('a target route sends there', async () => {
    const { app } = build();
    const res = await share(app, '/api/v1/share/to/office-tv/text', 'https://video.example/v/1');
    expect(res.body.share.target).toBe('office-tv');
  });

  it('a retry of the same input does not start it twice', async () => {
    const { app, handler } = build();
    await share(app, '/api/v1/share/text', 'https://video.example/v/1');
    const again = await share(app, '/api/v1/share/text', 'https://video.example/v/1');
    expect(again.status).toBe(200);
    expect(again.body.duplicate).toBe(true);
    expect(handler.accept).toHaveBeenCalledTimes(1);
  });

  it('refuses for good what no handler takes (the phone parks it)', async () => {
    const { app } = build();
    expect((await share(app, '/api/v1/share/text', 'no link here')).status).toBe(422);
    expect((await share(app, '/api/v1/share/text', 'https://elsewhere.example/', { id: 'in_2' })).status).toBe(422);
  });

  it('refuses a device that is not bound for shares', async () => {
    const { app } = build({ devices: { phone: { quick_input: { journalist: ['user_1'] } } } });
    const res = await share(app, '/api/v1/share/text', 'https://video.example/v/1');
    expect(res.status).toBe(403);
    expect(res.body.error).toBe('device_not_allowed');
  });

  it('lists targets and reports a job', async () => {
    const { app } = build();
    expect((await request(app).get('/api/v1/share/targets')).body.defaultTarget).toBe('livingroom-tv');
    expect((await request(app).get('/api/v1/share/jobs/s000000000001')).body).toMatchObject({ state: 'downloading', progress: 0.4 });
    expect((await request(app).get('/api/v1/share/jobs/s999999999999')).status).toBe(404);
    expect((await request(app).get('/api/v1/share/jobs/bad')).status).toBe(400);
  });

  it('refuses a share made long ago (queued while the phone was offline)', async () => {
    const now = Date.now();
    const { app, handler } = build({ now });
    const res = await share(app, '/api/v1/share/text', 'https://video.example/v/1', { recordedAt: now - 11 * 60_000 });
    expect(res.status).toBe(422);
    expect(handler.accept).not.toHaveBeenCalled();
    const fresh = await share(app, '/api/v1/share/text', 'https://video.example/v/1', { id: 'in_2', recordedAt: now - 60_000 });
    expect(fresh.status).toBe(200);
  });

  it('streams a fetched video with Range, and 404s one not fetched', async () => {
    const { app } = build();
    const whole = await request(app).get('/api/v1/share/jobs/s000000000001/media');
    expect(whole.status).toBe(200);
    expect(whole.headers['content-type']).toMatch(/video\/mp4/);
    const part = await request(app).get('/api/v1/share/jobs/s000000000001/media').set('Range', 'bytes=2-4');
    expect(part.status).toBe(206);
    expect(part.headers['content-range']).toBe('bytes 2-4/10');
    expect((await request(app).get('/api/v1/share/jobs/s999999999999/media')).status).toBe(404);
  });

  describe('an input the server already knows is answered before the stale check', () => {
    it('a duplicate older than 10 minutes answers 200 duplicate with the stored share', async () => {
      const now = Date.now();
      const { app, handler } = build({ now });
      const first = await share(app, '/api/v1/share/text', 'https://video.example/v/1', { recordedAt: now - 60_000 });
      expect(first.status).toBe(200);
      // The phone queued it when the answer timed out, and sends it again much later.
      const late = await share(app, '/api/v1/share/text', 'https://video.example/v/1', { recordedAt: now - 11 * 60_000 });
      expect(late.status).toBe(200);
      expect(late.body).toMatchObject({ ok: true, duplicate: true, share: first.body.share });
      expect(handler.accept).toHaveBeenCalledTimes(1);
    });

    it('a NEW input that old is still refused 422', async () => {
      const now = Date.now();
      const { app } = build({ now });
      await share(app, '/api/v1/share/text', 'https://video.example/v/1', { recordedAt: now - 60_000 });
      const stale = await share(app, '/api/v1/share/text', 'https://video.example/v/1', { id: 'in_new', recordedAt: now - 11 * 60_000 });
      expect(stale.status).toBe(422);
    });
  });

  describe('GET /jobs/:id/thumbnail', () => {
    it('serves the job\'s own thumbnail, cached briefly, as an image', async () => {
      const { app, handler } = build();
      const res = await request(app).get('/api/v1/share/jobs/s000000000001/thumbnail');
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toMatch(/image\/jpeg/);
      expect(res.headers['cache-control']).toMatch(/max-age=\d+/);
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(res.body.toString()).toBe('jpegbytes');
      expect(handler.thumbnail).toHaveBeenCalledWith('s000000000001');
    });

    it('404 for an unknown job, 400 for a bad id, and never takes a URL from the client', async () => {
      const { app, handler } = build();
      expect((await request(app).get('/api/v1/share/jobs/s999999999999/thumbnail')).status).toBe(404);
      expect((await request(app).get('/api/v1/share/jobs/bad/thumbnail')).status).toBe(400);
      const res = await request(app).get('/api/v1/share/jobs/s999999999999/thumbnail').query({ url: 'https://evil.example/x.jpg' });
      expect(res.status).toBe(404);
      expect(handler.thumbnail.mock.calls.every(([id, ...rest]) => rest.length === 0 && /^s/.test(id))).toBe(true);
    });

    it('refuses to relay anything that is not an image type', async () => {
      const { app } = build();
      expect((await request(app).get('/api/v1/share/jobs/s0000000000bb/thumbnail')).status).toBe(404);
    });
  });

  describe('what nothing can cast goes to the journal', () => {
    it('a video link still casts to a screen', async () => {
      const journal = journalDestination();
      const { app, handler } = build({ journal });
      const res = await share(app, '/api/v1/share/to/office-tv/text', 'https://video.example/v/1');
      expect(res.body.share).toMatchObject({ kind: 'video', target: 'office-tv' });
      expect(handler.accept).toHaveBeenCalledTimes(1);
      expect(journal.deliver).not.toHaveBeenCalled();
    });

    it.each([
      ['a Plex link', 'Inception on Plex https://l.plex.tv/abc123'],
      ['an article URL', 'Read this https://example.com/article?id=7'],
      ['plain text', 'remember to call the dentist'],
    ])('%s sent to the journal destination is delivered verbatim and answered {kind:journal, ok:true}', async (_n, text) => {
      const journal = journalDestination();
      const { app, handler } = build({ journal });
      const res = await share(app, '/api/v1/share/to/journal/text', text);
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ ok: true, duplicate: false, share: { kind: 'journal', ok: true } });
      expect(journal.delivered[0].shared.text).toBe(text);
      expect(journal.delivered[0].sharer).toMatchObject({ username: 'user_1', inputId: 'in_1' });
      expect(handler.accept).not.toHaveBeenCalled();
    });

    it('the same send retried is delivered once and answers the same', async () => {
      const journal = journalDestination();
      const { app } = build({ journal });
      const first = await share(app, '/api/v1/share/to/journal/text', 'a note');
      const again = await share(app, '/api/v1/share/to/journal/text', 'a note');
      expect(again.body).toMatchObject({ duplicate: true, share: first.body.share });
      expect(journal.deliver).toHaveBeenCalledTimes(1);
    });

    it('non-castable text sent to a SCREEN is 422 not-castable (an old phone build gets a plain error)', async () => {
      const { app, handler } = build({ journal: journalDestination() });
      for (const [i, text] of [['a', 'just a note'], ['b', 'https://example.com/article'], ['c', 'https://l.plex.tv/abc123']]) {
        const res = await share(app, '/api/v1/share/to/office-tv/text', text, { id: `in_${i}` });
        expect(res.status).toBe(422);
        expect(res.body).toMatchObject({ ok: false, error: 'unusable_input', failure: 'not-castable' });
      }
      const dflt = await share(app, '/api/v1/share/text', 'plain', { id: 'in_d' });
      expect(dflt.body.failure).toBe('not-castable');
      expect(handler.accept).not.toHaveBeenCalled();
    });

    it('a stale share keeps its plain refusal (no failure word)', async () => {
      const now = Date.now();
      const { app } = build({ now, journal: journalDestination() });
      const res = await share(app, '/api/v1/share/to/office-tv/text', 'https://video.example/v/1', { recordedAt: now - 11 * 60_000 });
      expect(res.status).toBe(422);
      expect(res.body.failure).toBeUndefined();
    });

    it('a destination that is not set up or whose allowance is used answers 503 (try again later)', async () => {
      const res = await share(build({ journal: journalDestination({ reason: 'unavailable' }) }).app, '/api/v1/share/to/journal/text', 'a note');
      expect(res.status).toBe(503);
      const none = await share(build({ journal: null }).app, '/api/v1/share/to/journal/text', 'a note');
      expect(none.status).toBe(503);
    });

    it('a device bound for shares but not for the Journalist is refused at the journal (403), and still sends to a screen', async () => {
      const { app } = build({ journal: journalDestination({ allows: () => false }) });
      const refused = await share(app, '/api/v1/share/to/journal/text', 'a note');
      expect(refused.status).toBe(403);
      expect(refused.body.error).toBe('device_not_allowed');
      const bound = build({ journal: journalDestination({ allows: (key, user) => key === 'phone' && user === 'user_1' }) });
      expect((await share(bound.app, '/api/v1/share/to/journal/text', 'a note')).status).toBe(200);
    });

    it('a destination that cannot tell yet (early boot) is a retryable 503, not a 403', async () => {
      const { app } = build({ journal: journalDestination({ allows: () => null, reason: 'unavailable' }) });
      expect((await share(app, '/api/v1/share/to/journal/text', 'a note')).status).toBe(503);
    });

    it('a share made long ago still reaches the journal; a screen still refuses it', async () => {
      const now = Date.now();
      const journal = journalDestination();
      const { app } = build({ now, journal });
      const old = { recordedAt: now - 3 * 3_600_000 };
      expect((await share(app, '/api/v1/share/to/journal/text', 'an old note', { id: 'in_j', ...old })).status).toBe(200);
      expect(journal.delivered).toHaveLength(1);
      expect((await share(app, '/api/v1/share/to/office-tv/text', 'https://video.example/v/1', { id: 'in_s', ...old })).status).toBe(422);
    });

    it('the same input id refused on a screen can still go to the journal, and the other way round', async () => {
      const journal = journalDestination();
      const { app } = build({ journal });
      const refused = await share(app, '/api/v1/share/to/office-tv/text', 'a note worth keeping', { id: 'same' });
      expect(refused.body.failure).toBe('not-castable');
      const kept = await share(app, '/api/v1/share/to/journal/text', 'a note worth keeping', { id: 'same' });
      expect(kept.status).toBe(200);
      expect(kept.body.share).toEqual({ kind: 'journal', ok: true });
      // and a retry of the refusal is still the refusal
      expect((await share(app, '/api/v1/share/to/office-tv/text', 'a note worth keeping', { id: 'same' })).status).toBe(422);

      const second = build({ journal: journalDestination() });
      expect((await share(second.app, '/api/v1/share/to/journal/text', 'another note', { id: 'other' })).status).toBe(200);
      expect((await share(second.app, '/api/v1/share/to/office-tv/text', 'another note', { id: 'other' })).status).toBe(422);
    });

    it('the Journalist\'s own daily allowance is a 429 with Retry-After', async () => {
      const { app } = build({ journal: journalDestination({ reason: 'daily_limit', retryAfterSeconds: 4200 }) });
      const res = await share(app, '/api/v1/share/to/journal/text', 'one note too many');
      expect(res.status).toBe(429);
      expect(res.headers['retry-after']).toBe('4200');
      expect(res.body).toMatchObject({ error: 'daily_limit', limit: 'inputs', retryAfterSeconds: 4200 });
    });

    it('tracking parameters are shed before delivery, the rest of the link kept', async () => {
      const journal = journalDestination();
      const { app } = build({ journal });
      await share(app, '/api/v1/share/to/journal/text', 'read https://example.com/a?id=7&utm_source=x&fbclid=y now');
      expect(journal.delivered[0].shared.text).toBe('read https://example.com/a?id=7 now');
      expect(journal.delivered[0].shared.url).toBe('https://example.com/a?id=7');
    });

    describe('a link a source recognises but declines (a book not on loan)', () => {
      it('sent to a screen is saved to the journal and answered as a journal send is', async () => {
        const journal = journalDestination({ allows: (key, user) => key === 'phone' && user === 'user_1' });
        const { app } = build({ journal });
        const res = await share(app, '/api/v1/share/to/office-tv/text', 'Listen https://books.example/title/1?utm_source=x');
        expect(res.status).toBe(200);
        expect(res.body).toMatchObject({ ok: true, duplicate: false, share: { kind: 'journal', ok: true, declined: 'not-loaned' } });
        expect(journal.delivered[0].shared.text).toBe('Listen https://books.example/title/1');
        expect(journal.delivered[0].sharer).toMatchObject({ username: 'user_1', inputId: 'in_1' });
        // a retry of the same input answers the same and saves once
        const again = await share(app, '/api/v1/share/to/office-tv/text', 'Listen https://books.example/title/1?utm_source=x');
        expect(again.body).toMatchObject({ duplicate: true, share: res.body.share });
        expect(journal.deliver).toHaveBeenCalledTimes(1);
      });

      it('from a phone the journal does not admit: the plain not-castable refusal, nothing saved', async () => {
        const journal = journalDestination({ allows: () => false });
        const { app } = build({ journal });
        const res = await share(app, '/api/v1/share/to/office-tv/text', 'https://books.example/title/1');
        expect(res.status).toBe(422);
        expect(res.body).toMatchObject({ ok: false, error: 'unusable_input', failure: 'not-castable' });
        expect(journal.deliver).not.toHaveBeenCalled();
      });

      it('a book shared to the phone itself and declined is saved to the journal too', async () => {
        const journal = journalDestination({ allows: (key) => key === 'phone' });
        const { app } = build({ journal });
        const res = await share(app, '/api/v1/share/to/phone/text', 'https://books.example/title/1');
        expect(res.status).toBe(200);
        expect(res.body.share).toEqual({ kind: 'journal', ok: true, declined: 'not-loaned' });
      });

      it('a source that could not answer is a 503 (try again), nothing saved', async () => {
        const journal = journalDestination();
        const { app } = build({ journal });
        const res = await share(app, '/api/v1/share/to/office-tv/text', 'https://books.example/unavailable/1');
        expect(res.status).toBe(503);
        expect(journal.deliver).not.toHaveBeenCalled();
      });

      it('a journal that is not available answers 503, and the same input sent again is saved', async () => {
        const journal = journalDestination();
        journal.deliver.mockResolvedValueOnce({ ok: false, reason: 'unavailable' });
        const { app } = build({ journal });
        const first = await share(app, '/api/v1/share/to/office-tv/text', 'https://books.example/title/1');
        expect(first.status).toBe(503);
        const again = await share(app, '/api/v1/share/to/office-tv/text', 'https://books.example/title/1');
        expect(again.status).toBe(200);
        expect(again.body.share).toMatchObject({ kind: 'journal', ok: true, declined: 'not-loaned' });
        expect(journal.deliver).toHaveBeenCalledTimes(2);
      });

      it('the journal\'s daily allowance used is a 429 with Retry-After', async () => {
        const { app } = build({ journal: journalDestination({ reason: 'daily_limit', retryAfterSeconds: 4200 }) });
        const res = await share(app, '/api/v1/share/to/office-tv/text', 'https://books.example/title/1');
        expect(res.status).toBe(429);
        expect(res.headers['retry-after']).toBe('4200');
      });

      it('with no journal set up: not castable', async () => {
        const res = await share(build().app, '/api/v1/share/to/office-tv/text', 'https://books.example/title/1');
        expect(res.status).toBe(422);
        expect(res.body.failure).toBe('not-castable');
      });
    });

    it('lists the destinations and the fallback beside the targets', async () => {
      const { app } = build({ journal: journalDestination() });
      expect((await request(app).get('/api/v1/share/targets')).body).toMatchObject({ destinations: [{ id: 'journal', label: 'Journal' }], fallback: 'journal' });
    });

    describe('the preview of what nothing can cast', () => {
      it('is the text shape with the default destination, for a URL or plain text', async () => {
        const { app } = build({ journal: journalDestination() });
        const shape = { kind: 'text', castable: false, title: null, destination: { id: 'journal', label: 'Journal' }, destinations: [{ id: 'journal', label: 'Journal' }] };
        const url = await request(app).get('/api/v1/share/preview').query({ url: 'https://l.plex.tv/abc123' });
        expect(url.status).toBe(200);
        expect(url.body).toEqual(shape);
        const text = await request(app).get('/api/v1/share/preview').query({ text: '1' });
        expect(text.status).toBe(200);
        expect(text.body).toEqual(shape);
      });

      it('plain text previews with text=1 (the text itself never rides in the URL)', async () => {
        const { app } = build({ journal: journalDestination() });
        const res = await request(app).get('/api/v1/share/preview').query({ text: '1' });
        expect(res.status).toBe(200);
        expect(res.body).toMatchObject({ kind: 'text', castable: false, destination: { id: 'journal' } });
      });

      it('a castable link still previews as a video, and nothing at all is still a 400', async () => {
        const { app } = build({ journal: journalDestination() });
        expect((await request(app).get('/api/v1/share/preview').query({ url: 'https://video.example/v/1' })).body.kind).toBe('video');
        expect((await request(app).get('/api/v1/share/preview')).status).toBe(400);
      });
    });
  });

  describe('a shared playlist', () => {
    it('lists its items, and 404s an unknown playlist', async () => {
      const { app } = build();
      const res = await request(app).get('/api/v1/share/playlists/pl-0a1b2c3d');
      expect(res.status).toBe(200);
      expect(res.body.items.map((i) => [i.contentId, i.jobId])).toEqual([['share:pl-0a1b2c3d:0', 's000000000001'], ['share:pl-0a1b2c3d:1', null]]);
      expect((await request(app).get('/api/v1/share/playlists/pl-ffffffff')).status).toBe(404);
      expect((await request(app).get('/api/v1/share/playlists/nope')).status).toBe(400);
    });

    it('the queue reaching an item creates its job through the route (idempotent), 404 past the end', async () => {
      const { app, handler } = build();
      const ok = await request(app).post('/api/v1/share/playlists/pl-0a1b2c3d/items/1/job');
      expect(ok.body).toEqual({ jobId: 's000000000001', index: 1, count: 2 });
      expect(handler.playlistItem).toHaveBeenCalledWith('pl-0a1b2c3d', 1);
      expect((await request(app).post('/api/v1/share/playlists/pl-0a1b2c3d/items/9/job')).status).toBe(404);
      expect((await request(app).post('/api/v1/share/playlists/pl-0a1b2c3d/items/x/job')).status).toBe(400);
    });

    it('an item the service refused answers 200 with state unavailable (no job), and every known refused item', async () => {
      const { app, handler } = build();
      handler.playlistItem.mockImplementationOnce((pl, i) => ({ jobId: null, index: i, count: 3, unavailable: true, unavailableIds: ['youtube:aaaaaaaaaa1'] }));
      const res = await request(app).post('/api/v1/share/playlists/pl-0a1b2c3d/items/1/job');
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ jobId: null, index: 1, count: 3, state: 'unavailable', unavailable: ['youtube:aaaaaaaaaa1'] });
    });

    it('the screen asks with the item\'s own id: the handler finds the item by its video, the index only a hint', async () => {
      const { app, handler } = build();
      await request(app).post('/api/v1/share/playlists/pl-0a1b2c3d/items/1/job').query({ contentId: 'youtube:qr0f6t2UbOo' });
      expect(handler.playlistItem).toHaveBeenLastCalledWith('pl-0a1b2c3d', 1, { contentId: 'youtube:qr0f6t2UbOo' });
      expect((await request(app).post('/api/v1/share/playlists/pl-0a1b2c3d/items/1/job').query({ contentId: 'not an id' })).status).toBe(400);
    });

    it('the item\'s file streams like a job\'s, READ-ONLY: it never creates a job', async () => {
      const { app, handler } = build();
      const res = await request(app).get('/api/v1/share/playlists/pl-0a1b2c3d/items/0/media');
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toMatch(/video\/mp4/);
      expect((await request(app).get('/api/v1/share/playlists/pl-0a1b2c3d/items/1/media')).status).toBe(404);   // no job yet
      expect(handler.playlistItem).not.toHaveBeenCalled();
    });

    it('an item\'s still comes through the relay, with no job', async () => {
      const { app, handler } = build();
      const res = await request(app).get('/api/v1/share/playlists/pl-0a1b2c3d/items/1/thumbnail');
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toMatch(/image\/jpeg/);
      expect((await request(app).get('/api/v1/share/playlists/pl-0a1b2c3d/items/9/thumbnail')).status).toBe(404);
      expect((await request(app).get('/api/v1/share/playlists/nope/items/1/thumbnail')).status).toBe(400);
      expect(handler.playlistItem).not.toHaveBeenCalled();
    });

    it('a stuck client cannot churn jobs: more than 60 DIFFERENT-item asks a minute is a 429; repeating one item is idempotent and free', async () => {
      const { app } = build();
      for (let i = 0; i < 100; i += 1) expect((await request(app).post('/api/v1/share/playlists/pl-0a1b2c3d/items/0/job')).status).toBe(200);
      let last;
      for (let i = 0; i < 70; i += 1) last = await request(app).post(`/api/v1/share/playlists/pl-0a1b2c3d/items/${i % 2}/job`);
      expect(last.status).toBe(429);
      expect(last.headers['retry-after']).toBe('60');
    });

    it('the client\'s advertised features reach the handler (a phone that supports playlists says so)', async () => {
      const { app, handler } = build({ journal: null });
      await share(app, '/api/v1/share/to/phone/text', 'https://video.example/v/1').set('X-Daylight-Share-Features', 'Playlist, other');
      expect(handler.accept).toHaveBeenCalledWith(expect.objectContaining({ features: ['playlist', 'other'] }));
    });

    it('a playlist share answers its queue id, count and cap in the share summary', async () => {
      const { app, handler } = build();
      handler.matches = () => true;
      handler.accept.mockResolvedValueOnce({ kind: 'playlist', provider: 'youtube', target: 'office-tv', playlistId: 'pl-0a1b2c3d', contentId: 'share:pl-0a1b2c3d', count: 50, total: 120, capped: true });
      const res = await share(app, '/api/v1/share/to/office-tv/text', 'https://www.youtube.com/playlist?list=PLabcdefghijklmnop');
      expect(res.body.share).toEqual({ kind: 'playlist', provider: 'youtube', target: 'office-tv', playlistId: 'pl-0a1b2c3d', contentId: 'share:pl-0a1b2c3d', count: 50, total: 120, capped: true });
    });
  });

  describe('GET /preview log hygiene', () => {
    const spy = () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() });
    const everything = (l) => JSON.stringify([l.debug.mock.calls, l.info.mock.calls, l.warn.mock.calls, l.error.mock.calls]);

    it('logs no query string whether the URL is routed, unrouted or the handler throws', async () => {
      const logger = spy();
      const { app, handler } = build({ logger });
      handler.preview.mockRejectedValueOnce(new Error('lookup failed for https://video.example/v/1?si=trackingsecret&list=PLtokensecret'));
      await request(app).get('/api/v1/share/preview').query({ url: 'https://video.example/v/1?si=trackingsecret&list=PLtokensecret' });
      await request(app).get('/api/v1/share/preview').query({ url: 'https://video.example/v/1?si=trackingsecret' });
      await request(app).get('/api/v1/share/preview').query({ url: 'https://other.example/p?token=querysecret' });
      const logged = everything(logger);
      for (const secret of ['trackingsecret', 'tokensecret', 'querysecret', 'si=', 'token=']) expect(logged).not.toContain(secret);
      expect(logged).toContain('other.example');
    });
  });

  describe('GET /preview', () => {
    it('answers the preview of a URL a handler takes, and fetches nothing', async () => {
      const { app, handler } = build();
      const res = await request(app).get('/api/v1/share/preview').query({ url: 'https://video.example/v/1?si=x' });
      expect(res.status).toBe(200);
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.body).toEqual({ kind: 'video', provider: 'example', title: 'T', channel: 'C', thumbnail: 'https://img.example/t.jpg', durationSec: 5 });
      expect(handler.accept).not.toHaveBeenCalled();
    });

    it('a URL nothing takes is the text shape (no destination when none is set up), never a refusal', async () => {
      const { app, handler } = build();
      const res = await request(app).get('/api/v1/share/preview').query({ url: 'https://other.example/x' });
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ kind: 'text', castable: false, title: null, destination: null, destinations: [] });
      expect(handler.preview).not.toHaveBeenCalled();
    });

    it('400 for a repeated url parameter', async () => {
      const { app } = build();
      const res = await request(app).get('/api/v1/share/preview?url=https://video.example/a&url=https://video.example/b');
      expect(res.status).toBe(400);
    });

    it.each([[undefined], [''], ['not a url'], ['javascript:alert(1)'], ['ftp://video.example/x']])('400 for %s', async (url) => {
      const { app } = build();
      const res = await request(app).get('/api/v1/share/preview').query(url === undefined ? {} : { url });
      expect(res.status).toBe(400);
    });
  });
});

describe('share routes: a link played from the household site', () => {
  const site = (app, body, { device = 'browser:abc123', type = 'application/json' } = {}) => {
    const req = request(app).post('/api/v1/share/link').set('Content-Type', type);
    return req.send(type === 'application/json' ? JSON.stringify(body) : String(body));
  };
  const withDevice = (device) => (app) => {
    const outer = express();
    outer.use((req, _res, next) => { req.deviceId = device; req.deviceIdSource = 'header'; next(); });
    outer.use(app);
    return outer;
  };

  it('/targets names the household device each target plays on (null when none is configured)', async () => {
    const handler = { kind: 'media', matches: () => false, accept: vi.fn() };
    const policy = sharePolicy({ targets: { 'livingroom-tv': { label: 'Living room TV' }, 'den-tv': { label: 'Den' } } });
    const app = express();
    app.use('/api/v1/share', createShareRouter({
      endpoints: { byTarget: new Map(), default: null }, policy, router: new ShareRouter({ handlers: [handler], logger: nullLogger }),
      targets: shareTargetsView(policy, (id) => id === 'livingroom-tv'), logger: nullLogger,
    }));
    const res = await request(app).get('/api/v1/share/targets');
    expect(res.body.targets).toEqual([
      { id: 'livingroom-tv', label: 'Living room TV', device: 'livingroom-tv' },
      { id: 'den-tv', label: 'Den', device: null },
    ]);
  });

  it('plays the link on a configured screen through the same handler, named for the asking device', async () => {
    const { app, handler } = build();
    const res = await site(withDevice('browser:abc123')(app), { url: 'https://video.example/v/1?si=track', target: 'office-tv', from: 'Kitchen iPad' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ kind: 'video', jobId: 's000000000001', target: 'office-tv' });
    expect(handler.accept).toHaveBeenCalledWith({
      url: 'https://video.example/v/1?si=track', target: 'office-tv', username: null, inputId: null, features: [],
      origin: { kind: 'device', id: 'browser:abc123', name: 'Kitchen iPad' },
    });
  });

  it('a declined link is 422 declined with its reason, never a journal save (the site names nobody to save it for)', async () => {
    const journal = journalDestination();
    const { app } = build({ journal });
    const res = await site(app, { url: 'https://books.example/title/1', target: 'office-tv' });
    expect(res.status).toBe(422);
    expect(res.body).toEqual({ error: 'declined', reason: 'not-loaned' });
    expect(journal.deliver).not.toHaveBeenCalled();
  });

  it('a declined link whose source could not answer is a 503 (try again)', async () => {
    const { app } = build({ journal: journalDestination() });
    const res = await site(app, { url: 'https://books.example/unavailable/1', target: 'office-tv' });
    expect(res.status).toBe(503);
    expect(res.body).toEqual({ error: 'declined', reason: 'unavailable' });
  });

  it('a request naming no device is a routine carrying the name', async () => {
    const { app, handler } = build();
    await site(app, { url: 'https://video.example/v/1', target: 'office-tv' });
    expect(handler.accept.mock.calls[0][0].origin).toEqual({ kind: 'routine', name: 'Media app' });
  });

  it('refuses what is not JSON, an unknown or phone target, a bad URL and a link nothing handles', async () => {
    const { app, handler } = build();
    expect((await site(app, 'https://video.example/v/1', { type: 'text/plain' })).status).toBe(415);
    expect((await site(app, { url: 'https://video.example/v/1', target: 'garage-tv' })).body).toEqual({ error: 'unknown target' });
    expect((await site(app, { url: 'https://video.example/v/1', target: 'phone' })).status).toBe(400);
    expect((await site(app, { url: 'javascript:alert(1)', target: 'office-tv' })).body).toEqual({ error: 'bad url' });
    const other = await site(app, { url: 'https://elsewhere.example/x', target: 'office-tv' });
    expect(other.status).toBe(422);
    expect(other.body).toEqual({ error: 'unusable_input' });
    expect(handler.accept).not.toHaveBeenCalled();
  });
});
