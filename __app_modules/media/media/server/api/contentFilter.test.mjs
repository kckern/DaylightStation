import { describe, it, expect, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { createContentFilterRouter } from './contentFilter.mjs';

// GET /:rk/review starts the audit a film is missing, so its list is never empty for want of one
// (2026-11-12: Terminator 2 had a refined filter and no audit; the review list showed nothing).
function appWith({ review, jobs }) {
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
  const app = express();
  app.use(express.json());
  app.use('/cf', createContentFilterRouter({ getContentFilter: { execute: async () => null }, contentFilterReview: { get: async () => review }, jobs, logger }));
  return { app, logger };
}
const jobsStub = () => ({ audit: vi.fn(async () => true), state: async () => ({ running: [], queued: [] }), busyWriting: async () => false, record: async () => null });

describe('GET /:rk/review starts a missing audit', () => {
  it('no audit and no open job: one audit is requested, reason missing', async () => {
    const jobs = jobsStub();
    const { app, logger } = appWith({ review: { title: 'T2', audit: null, job: null, rows: [] }, jobs });
    const res = await request(app).get('/cf/699056/review');
    expect(res.status).toBe(200);
    expect(jobs.audit).toHaveBeenCalledTimes(1);
    expect(jobs.audit).toHaveBeenCalledWith('699056');
    expect(logger.info).toHaveBeenCalledWith('content_filter.review.audit_requested', { ratingKey: '699056', reason: 'missing' });
  });
  it('a stale audit that is not running is requested again, reason stale', async () => {
    const jobs = jobsStub();
    const { app, logger } = appWith({ review: { audit: { ok: true, fresh: false, running: false }, job: null, rows: [] }, jobs });
    await request(app).get('/cf/5/review');
    expect(logger.info).toHaveBeenCalledWith('content_filter.review.audit_requested', { ratingKey: '5', reason: 'stale' });
  });
  it('an audit already running is not requested again', async () => {
    const jobs = jobsStub();
    const { app } = appWith({ review: { audit: { ok: true, fresh: false, running: true }, job: null, rows: [] }, jobs });
    await request(app).get('/cf/5/review');
    expect(jobs.audit).not.toHaveBeenCalled();
  });
  it('a queued or running job is not interrupted by an audit', async () => {
    const jobs = jobsStub();
    const { app } = appWith({ review: { audit: null, job: { status: 'running' }, rows: [] }, jobs });
    await request(app).get('/cf/5/review');
    expect(jobs.audit).not.toHaveBeenCalled();
  });
  it('a fresh audit asks for nothing', async () => {
    const jobs = jobsStub();
    const { app } = appWith({ review: { audit: { ok: true, fresh: true, running: false }, job: null, rows: [] }, jobs });
    await request(app).get('/cf/5/review');
    expect(jobs.audit).not.toHaveBeenCalled();
  });

  it('POST /:rk/jobs/:runId/cancel stops a run', async () => {
    const jobs = { ...jobsStub(), cancel: vi.fn(async ({ runId }) => ({ id: runId, status: 'cancelled' })) };
    const { app } = appWith({ review: {}, jobs });
    const res = await request(app).post('/cf/699056/jobs/r1/cancel').send({ by: 'admin' });
    expect(res.status).toBe(200);
    expect(res.body.run).toEqual({ id: 'r1', status: 'cancelled' });
    expect(jobs.cancel).toHaveBeenCalledWith({ ratingKey: '699056', runId: 'r1', by: 'admin' });
  });

  it('does not ask again while a check runs or after one failed (no endless re-audit)', async () => {
    for (const review of [{ audit: null, auditRunning: true, job: null }, { audit: null, auditError: { at: 'x', error: 'bad' }, job: null }]) {
      const jobs = jobsStub();
      const { app } = appWith({ review: { ...review, rows: [] }, jobs });
      await request(app).get('/cf/5/review');
      expect(jobs.audit).not.toHaveBeenCalled();
    }
  });
});

describe('content filter router: verdicts while a worker refines (2026-11-21)', () => {
  const held = (setVerdict) => {
    const jobs = { ...jobsStub(), busyWriting: async () => true, heldRemotely: async () => true };
    const app = express(); app.use(express.json());
    app.use('/cf', createContentFilterRouter({ getContentFilter: { execute: async () => null }, contentFilterReview: { get: async () => ({}), setVerdict }, jobs, logger: { info() {}, warn() {}, error() {}, debug() {} } }));
    return app;
  };
  it('a plain approve is recorded while a worker holds the film', async () => {
    const setVerdict = vi.fn(async () => ({ verdict: 'approve' }));
    const res = await request(held(setVerdict)).put('/cf/775444/review/cue:va1').send({ verdict: 'approve', span: [1, 2] });
    expect(res.status).toBe(200);
    expect(setVerdict).toHaveBeenCalled();
  });
  it('a remove or an effect change waits for the run', async () => {
    const setVerdict = vi.fn(async () => ({}));
    const app = held(setVerdict);
    expect((await request(app).put('/cf/775444/review/cue:va1').send({ verdict: 'remove', span: [1, 2] })).status).toBe(409);
    expect((await request(app).put('/cf/775444/review/cue:va1').send({ verdict: 'approve', span: [1, 2], change: { from: 'mute', to: 'bleep' } })).status).toBe(409);
    expect((await request(app).put('/cf/775444/cues/va1').send({ effect: 'mute' })).status).toBe(409);
    expect(setVerdict).not.toHaveBeenCalled();
  });
});


describe('PUT /:rk/cues/:id { bleepLevel }: a bleep level for one cue', () => {
  const app = (ruleCue, jobs = jobsStub()) => {
    const a = express(); a.use(express.json());
    a.use('/cf', createContentFilterRouter({ getContentFilter: { execute: async () => null }, contentFilterScenes: { ruleCue }, jobs, logger: { info() {}, warn() {}, error() {}, debug() {} } }));
    return { a, jobs };
  };
  it('passes the level through and, being loudness only, asks for no new audit', async () => {
    const ruleCue = vi.fn(async () => ({ effect: 'bleep', bleepLevel: 0.3 }));
    const { a, jobs } = app(ruleCue);
    const res = await request(a).put('/cf/775444/cues/va1').send({ bleepLevel: 0.3 });
    expect(res.status).toBe(200);
    expect(ruleCue).toHaveBeenCalledWith(expect.objectContaining({ ratingKey: '775444', cueId: 'va1', bleepLevel: 0.3 }));
    expect(jobs.audit).not.toHaveBeenCalled();
  });
  it('null follows the film again; an effect change still asks for an audit', async () => {
    const ruleCue = vi.fn(async () => ({}));
    const { a, jobs } = app(ruleCue);
    await request(a).put('/cf/5/cues/va1').send({ bleepLevel: null });
    expect(ruleCue).toHaveBeenCalledWith(expect.objectContaining({ bleepLevel: null }));
    expect(jobs.audit).not.toHaveBeenCalled();
    await request(a).put('/cf/5/cues/va1').send({ effect: 'mute' });
    expect(ruleCue.mock.calls[1][0].bleepLevel).toBeUndefined();
    expect(jobs.audit).toHaveBeenCalledWith('5');
  });
});

// The worker's build lands in the log store and the run state: it is kept to a version-like charset.
describe('POST /:rk/jobs/:runId/usage: a stopped run hands back its spend', () => {
  it('passes the owner and rows to the jobs; a refusal is 409', async () => {
    const jobs = { ...jobsStub(), reportUsage: vi.fn(async () => ({ recorded: 2 })) };
    const { app } = appWith({ review: null, jobs });
    const rows = [{ provider: 'jev' }, { provider: 'jev' }];
    const res = await request(app).post('/cf/5/jobs/r1/usage').send({ owner: 'w1', aiUsage: rows });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ recorded: 2 });
    expect(jobs.reportUsage).toHaveBeenCalledWith({ ratingKey: '5', runId: 'r1', owner: 'w1', aiUsage: rows });
    jobs.reportUsage.mockRejectedValueOnce(Object.assign(new Error('This run is no longer yours.'), { status: 409 }));
    expect((await request(app).post('/cf/5/jobs/r1/usage').send({ owner: 'w2', aiUsage: rows })).status).toBe(409);
    expect((await request(app).post('/cf/5/jobs/r1/usage').send({ aiUsage: rows })).status).toBe(400);
  });
});

describe('POST /jobs/claim keeps the worker build to a safe charset', () => {
  const claim = async (build) => {
    const jobs = { ...jobsStub(), claimRemote: vi.fn(async () => null) };
    const { app } = appWith({ review: null, jobs });
    const res = await request(app).post('/cf/jobs/claim').send({ owner: 'worker-1', build });
    expect(res.status).toBe(204);
    return jobs.claimRemote.mock.calls[0][0].build;
  };
  it('a commit-and-date build passes through', async () => {
    expect(await claim('3e2a85d5.2026-11-23_10-00')).toBe('3e2a85d5.2026-11-23_10-00');
  });
  it('markup and control characters are removed, and the result is at most 40 characters', async () => {
    expect(await claim('abc<script>\n"x" $(rm)')).toBe('abcscriptxrm');
    expect(await claim('a'.repeat(60))).toHaveLength(40);
  });
  it('nothing usable, or no build, is null', async () => {
    expect(await claim('<>!!')).toBeNull();
    expect(await claim(undefined)).toBeNull();
  });
});

describe('review clip routes', () => {
  it('worker claims, uploads and finishes; the page lists and plays the clip with ranges', async () => {
    const { mkdtempSync, rmSync } = await import('fs');
    const os = await import('os'); const path = await import('path');
    const { ContentFilterClips } = await import('../application/content-filter/usecases/ContentFilterClips.mjs');
    const { FilesystemReviewClipStore } = await import('../adapters/persistence/FilesystemReviewClipStore.mjs');
    const dir = mkdtempSync(path.join(os.tmpdir(), 'cf-clip-api-'));
    try {
      const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
      const clips = new ContentFilterClips({ store: new FilesystemReviewClipStore({ mediaDir: dir }), rowsOf: async () => [{ in: 100, out: 101 }], logger });
      const jobs = { ...jobsStub(), busyWriting: async () => true };
      const app = express();
      app.use(express.json());
      app.use('/cf', createContentFilterRouter({ getContentFilter: { execute: async () => null }, contentFilterClips: clips, jobs, logger }));
      expect((await request(app).post('/cf/clips/claim').send({ owner: 'w' })).status).toBe(204);
      expect((await request(app).post('/cf/42/clips/want')).body).toEqual({ queued: true, windows: [{ start: 85, end: 116 }] });
      expect((await request(app).post('/cf/clips/claim').send({ owner: 'w' })).body).toMatchObject({ ratingKey: '42', windows: [{ start: 85, end: 116 }] });
      const file = Buffer.alloc(1000); file.write('ftypisom', 4, 'latin1');
      // A film busy with a run still takes clips: they change nothing the filter does.
      const put = await request(app).put('/cf/42/clips/5-9_85-116.mp4').set('X-Clip-Owner', 'w').set('Content-Type', 'video/mp4').send(file);
      expect(put.status).toBe(200);
      expect(put.body).toMatchObject({ bytes: 1000 });
      expect((await request(app).put('/cf/42/clips/5-9_85-116.mp4').set('X-Clip-Owner', 'other').set('Content-Type', 'video/mp4').send(file)).status).toBe(409);
      expect((await request(app).post('/cf/42/clips/done').send({ owner: 'w', cut: 1 })).body).toEqual({ ok: true });
      const list = await request(app).get('/cf/42/clips');
      expect(list.body).toEqual({ pending: false, peaksPending: false, clips: [{ name: '5-9_85-116.mp4', start: 85, end: 116, bytes: 1000, url: '/cf/42/clips/5-9_85-116.mp4' }] });
      const ranged = await request(app).get('/cf/42/clips/5-9_85-116.mp4').set('Range', 'bytes=0-99');
      expect(ranged.status).toBe(206);
      expect(ranged.headers['content-type']).toMatch(/video\/mp4/);
      expect((await request(app).get('/cf/42/clips/nope.mp4')).status).toBe(404);
      // Peaks: none yet, no link; saved by the claimer, linked and served as cached JSON.
      expect((await request(app).get('/cf/42/clips/5-9_85-116.mp4/peaks')).status).toBe(404);
      expect((await request(app).post('/cf/42/clips/want')).body).toMatchObject({ queued: true, windows: [] });
      await request(app).post('/cf/clips/claim').send({ owner: 'w' });
      const pk = { v: 1, start: 85, end: 116, rate: 200, peaks: Buffer.from([1, 2, 3]).toString('base64') };
      expect((await request(app).put('/cf/42/clips/5-9_85-116.mp4/peaks').set('X-Clip-Owner', 'other').send(pk)).status).toBe(409);
      expect((await request(app).put('/cf/42/clips/5-9_85-116.mp4/peaks').set('X-Clip-Owner', 'w').send({ ...pk, v: 2 })).status).toBe(400);
      expect((await request(app).put('/cf/42/clips/5-9_85-116.mp4/peaks').set('X-Clip-Owner', 'w').send(pk)).body).toEqual({ ok: true });
      const withPeaks = await request(app).get('/cf/42/clips');
      expect(withPeaks.body.clips[0].peaksUrl).toBe('/cf/42/clips/5-9_85-116.mp4/peaks');
      const got = await request(app).get('/cf/42/clips/5-9_85-116.mp4/peaks');
      expect(got.status).toBe(200);
      expect(got.body).toEqual(pk);
      expect(got.headers['cache-control']).toMatch(/max-age=604800.*immutable/);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('start a filter from its subtitles', () => {
  const build = ({ library = {}, review = {}, jobs = {} } = {}) => {
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
    const app = express();
    app.use(express.json());
    const contentFilterLibrary = {
      matchOf: async (rk) => ({ ratingKey: rk, title: 'Film A', year: 1990, match: 'verified', unmatched: null }),
      invalidate: vi.fn(),
      startFilm: vi.fn(async () => ({})),
      startFromSubtitles: vi.fn(async ({ ratingKey }) => ({ ratingKey, title: 'Film A', year: 1990, run: { id: 'r1', kind: 'subtitles', status: 'queued' } })),
      ...library,
    };
    const contentFilterReview = {
      get: async () => { throw Object.assign(new Error('no filter'), { status: 404 }); },
      pendingSubtitles: vi.fn(async () => null),
      ...review,
    };
    const j = { ...jobsStub(), enqueue: vi.fn(async () => ({ id: 'r1' })), ...jobs };
    app.use('/cf', createContentFilterRouter({ getContentFilter: { execute: async () => null }, contentFilterReview, contentFilterLibrary, jobs: j, logger }));
    return { app, contentFilterLibrary, contentFilterReview, jobs: j };
  };

  it('POST /:rk/start {from:subtitles} gives 202 with the run', async () => {
    const { app, contentFilterLibrary } = build();
    const res = await request(app).post('/cf/5/start').send({ from: 'subtitles', by: 'parent' });
    expect(res.status).toBe(202);
    expect(res.body).toEqual({ ratingKey: '5', title: 'Film A', year: 1990, run: { id: 'r1', kind: 'subtitles', status: 'queued' } });
    expect(contentFilterLibrary.startFromSubtitles).toHaveBeenCalledWith({ ratingKey: '5', by: 'parent' });
    expect(contentFilterLibrary.startFilm).not.toHaveBeenCalled();
  });

  it('a refusal passes through with its message', async () => {
    const { app } = build({ library: { startFromSubtitles: async () => { throw Object.assign(new Error('This film has only picture subtitles; add its parts by hand.'), { status: 409 }); } } });
    const res = await request(app).post('/cf/5/start').send({ from: 'subtitles' });
    expect(res.status).toBe(409);
    expect(res.body).toEqual({ error: 'This film has only picture subtitles; add its parts by hand.' });
  });

  it('POST /:rk/start with no `from` still starts an empty filter (200) and audits it', async () => {
    const { app, contentFilterLibrary, jobs } = build();
    const res = await request(app).post('/cf/5/start').send({});
    expect(res.status).toBe(200);
    expect(contentFilterLibrary.startFilm).toHaveBeenCalled();
    expect(jobs.audit).toHaveBeenCalledWith('5');
  });

  it('a subtitles start asks for no audit (the film has no list yet)', async () => {
    const { app, jobs } = build();
    expect((await request(app).post('/cf/5/start').send({ from: 'subtitles' })).status).toBe(202);
    expect(jobs.audit).not.toHaveBeenCalled();
  });

  it('POST /:rk/start while the subtitles are read answers with the library\'s own copy', async () => {
    const { app } = build({
      library: { startFilm: async () => { throw Object.assign(new Error('Its subtitles are being read. Wait for that, or stop it.'), { status: 409 }); } },
      jobs: { busyWriting: async () => true },
    });
    const res = await request(app).post('/cf/5/start').send({});
    expect(res.status).toBe(409);
    expect(res.body).toEqual({ error: 'Its subtitles are being read. Wait for that, or stop it.' });
  });

  it('GET /:rk/review for a pending film gives 200 with pending: subtitles', async () => {
    const job = { id: 'r1', kind: 'subtitles', status: 'running', step: 'subtitles', steps: [], error: null };
    const { app, jobs } = build({ review: { pendingSubtitles: async () => ({ job }) } });
    const res = await request(app).get('/cf/5/review');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ title: 'Film A', year: 1990, pending: 'subtitles', job, rows: [] });
    expect(jobs.audit).not.toHaveBeenCalled();
  });

  it('GET /:rk/review for a film with nothing pending is still a 404', async () => {
    const { app } = build();
    expect((await request(app).get('/cf/5/review')).status).toBe(404);
  });

  it('POST /:rk/jobs {kind:subtitles} gives 400', async () => {
    const { app, jobs } = build();
    const res = await request(app).post('/cf/5/jobs').send({ kind: 'subtitles' });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: 'Start a film from its subtitles with Start a filter.' });
    expect(jobs.enqueue).not.toHaveBeenCalled();
  });
});

describe('rehearsal flags: grown-ups only, by from the sign-in', () => {
  function gated() {
    const review = { setVerdict: vi.fn(async () => ({ verdict: 'redo' })), clearVerdict: vi.fn(async () => ({})), get: async () => ({}) };
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      if (req.headers['x-user']) req.user = JSON.parse(req.headers['x-user']);
      if (req.headers['x-roles']) req.roles = JSON.parse(req.headers['x-roles']);
      next();
    });
    app.use('/cf', createContentFilterRouter({ getContentFilter: { execute: async () => null }, contentFilterReview: review, jobs: jobsStub(), logger: { info() {}, warn() {}, error() {}, debug() {} } }));
    return { app, review };
  }
  const flag = { span: { in: 1, out: 2 }, verdict: 'redo', reason: 'timing', source: 'rehearsal', deviceId: 'tv-1', by: 'spoof' };
  const user = (sub, roles) => JSON.stringify({ sub, roles });

  it('no user: 401, nothing stored', async () => {
    const { app, review } = gated();
    const res = await request(app).put('/cf/5/review/cue:va1').send(flag);
    expect(res.status).toBe(401);
    expect(res.body.error).toBe('Sign in to flag');
    expect(review.setVerdict).not.toHaveBeenCalled();
  });
  it('a non-grown-up user: 403', async () => {
    const { app, review } = gated();
    const res = await request(app).put('/cf/5/review/cue:va1').set('x-user', user('kid', ['member'])).send(flag);
    expect(res.status).toBe(403);
    expect(review.setVerdict).not.toHaveBeenCalled();
  });
  it('a grown-up: by is the sign-in, not the body', async () => {
    const { app, review } = gated();
    const res = await request(app).put('/cf/5/review/cue:va1').set('x-user', user('grownup', ['parent'])).send(flag);
    expect(res.status).toBe(200);
    expect(review.setVerdict.mock.calls[0][2]).toMatchObject({ by: 'grownup', source: 'rehearsal', deviceId: 'tv-1' });
  });
  it('LAN-trust roles without a user do not count', async () => {
    const { app } = gated();
    const res = await request(app).put('/cf/5/review/cue:va1').set('x-roles', JSON.stringify(['admin'])).send(flag);
    expect(res.status).toBe(401);
  });
  it('DELETE ?source=rehearsal: 401 without a user, clears as the grown-up', async () => {
    const { app, review } = gated();
    expect((await request(app).delete('/cf/5/review/cue:va1?source=rehearsal')).status).toBe(401);
    const res = await request(app).delete('/cf/5/review/cue:va1?source=rehearsal').set('x-user', user('grownup', ['parent']));
    expect(res.status).toBe(200);
    expect(review.clearVerdict).toHaveBeenCalledWith(expect.objectContaining({ by: 'grownup', source: 'rehearsal' }));
  });
  it('DELETE ?source=rehearsal with a member token: 403', async () => {
    const { app, review } = gated();
    const res = await request(app).delete('/cf/5/review/cue:va1?source=rehearsal').set('x-user', user('kid', ['member']));
    expect(res.status).toBe(403);
    expect(review.clearVerdict).not.toHaveBeenCalled();
  });
  it('a token with roles: [] is 403', async () => {
    const { app, review } = gated();
    const res = await request(app).put('/cf/5/review/cue:va1').set('x-user', user('nobody', [])).send(flag);
    expect(res.status).toBe(403);
    expect(review.setVerdict).not.toHaveBeenCalled();
  });
  it('a plain workshop PUT with no user is unchanged', async () => {
    const { app, review } = gated();
    const res = await request(app).put('/cf/5/review/cue:va1').send({ span: { in: 1, out: 2 }, by: 'admin' });
    expect(res.status).toBe(200);
    expect(review.setVerdict).toHaveBeenCalled();
  });
});
