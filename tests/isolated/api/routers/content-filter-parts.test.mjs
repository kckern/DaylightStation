import { describe, test, expect, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { createContentFilterRouter } from '../../../../__app_modules/media/media/server/api/contentFilter.mjs';
import { ReviewError } from '../../../../__app_modules/media/media/server/application/content-filter/usecases/ContentFilterReview.mjs';

// Hand-added parts and films from scratch (ops:docs/superpowers/specs/2026-11-30-content-filter-hand-added-parts-design.md).
const mk = ({ review = {}, library = null, enqueue = vi.fn(async () => ({ id: 'r1' })) } = {}) => {
  const app = express();
  app.use(express.json());
  const audit = vi.fn(async () => true);
  const jobs = { busyWriting: async () => false, audit, state: async () => ({}), record: async () => null, enqueue };
  app.use('/cf', createContentFilterRouter({ getContentFilter: { execute: async () => ({}) }, contentFilterScenes: { ruleCue: async () => ({}), rule: async () => ({}) },
    contentFilterReview: { isHouseholdFilm: async () => false, ...review }, contentFilterLibrary: library, jobs, logger: { info() {}, warn() {} } }));
  return { app, audit, enqueue };
};
const settle = () => new Promise((r) => setTimeout(r, 5));

describe('hand part routes', () => {
  test('POST /:rk/parts adds a part and re-audits the film', async () => {
    const addPart = vi.fn(async () => ({ part: { id: 'hand-a' }, row: { id: 'cue:hand-a' } }));
    const { app, audit } = mk({ review: { addPart } });
    const body = { kind: 'speech', category: 'language/profanity', label: 'damn', in: 1, out: 1.6, effect: 'mute' };
    const res = await request(app).post('/cf/9/parts').send({ ...body, by: 'parent' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ part: { id: 'hand-a' }, row: { id: 'cue:hand-a' } });
    expect(addPart).toHaveBeenCalledWith({ ratingKey: '9', part: body, by: 'parent' });
    await settle();
    expect(audit).toHaveBeenCalledWith('9');
  });
  test('while a run writes the film, adding a part says so in its own words', async () => {
    const app = express();
    app.use(express.json());
    app.use('/cf', createContentFilterRouter({ getContentFilter: { execute: async () => ({}) }, contentFilterReview: { addPart: async () => ({}) },
      jobs: { busyWriting: async () => true, audit: async () => true }, logger: { info() {}, warn() {} } }));
    const res = await request(app).post('/cf/9/parts').send({});
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('A refine is running on this film. Add the part when it finishes: your draft is kept.');
  });
  test('a refused part keeps its status and sentence', async () => {
    const { app } = mk({ review: { addPart: async () => { throw new ReviewError('Choose a category for this part.', 400); } } });
    const res = await request(app).post('/cf/9/parts').send({});
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Choose a category for this part.');
  });
  test('PUT and DELETE /:rk/parts/:id edit and remove', async () => {
    const editPart = vi.fn(async () => ({ id: 'hand-a', label: 'burp' }));
    const removePart = vi.fn(async () => ({ removed: 'hand-a' }));
    const { app } = mk({ review: { editPart, removePart } });
    expect((await request(app).put('/cf/9/parts/hand-a').send({ label: 'burp', kind: 'sound', extra: 1 })).body).toEqual({ part: { id: 'hand-a', label: 'burp' } });
    expect(editPart).toHaveBeenCalledWith({ ratingKey: '9', id: 'hand-a', kind: 'sound', category: undefined, label: 'burp' });
    expect((await request(app).delete('/cf/9/parts/hand-a')).body).toEqual({ removed: 'hand-a' });
    expect((await request(app).delete('/cf/9/parts/va1')).status).toBe(400);
  });
  test('refine runs never carry a hand part, and a film from scratch is never run', async () => {
    const { app, enqueue } = mk();
    const hand = await request(app).post('/cf/9/jobs').send({ kind: 'send-back', cues: ['va1', 'hand-a'] });
    expect(hand.status).toBe(400);
    expect(hand.body.error).toMatch(/added by hand/);
    const { app: app2 } = mk({ review: { isHouseholdFilm: async () => true } });
    const scratch = await request(app2).post('/cf/9/jobs').send({ kind: 'make' });
    expect(scratch.status).toBe(409);
    expect(enqueue).not.toHaveBeenCalled();
  });
});

describe('start a filter routes', () => {
  test('GET /library/plex-movies searches the Plex snapshot', async () => {
    const plexMovies = vi.fn(async () => ({ movies: [{ ratingKey: '5', title: 'Heidi', year: 1937, hasFilter: false }] }));
    const { app } = mk({ library: { list: async () => ({}), plexMovies, invalidate() {} } });
    const res = await request(app).get('/cf/library/plex-movies?q=hei');
    expect(res.body.movies[0].title).toBe('Heidi');
    expect(plexMovies).toHaveBeenCalledWith({ q: 'hei' });
  });
  test('POST /:rk/start starts the film (409 when it has a cue list)', async () => {
    const startFilm = vi.fn(async () => ({ ratingKey: '5', title: 'Heidi', year: 1937 }));
    const { app } = mk({ library: { list: async () => ({}), startFilm, invalidate() {} } });
    const res = await request(app).post('/cf/5/start').send({ by: 'parent' });
    expect(res.status).toBe(200);
    expect(startFilm).toHaveBeenCalledWith({ ratingKey: '5', by: 'parent' });
    const { app: app2 } = mk({ library: { list: async () => ({}), startFilm: async () => { throw Object.assign(new Error('This film already has a filter.'), { status: 409 }); }, invalidate() {} } });
    expect((await request(app2).post('/cf/5/start').send({})).status).toBe(409);
  });
});
