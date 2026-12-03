import express from 'express';
import request from 'supertest';
import { expect, it, vi } from 'vitest';
import { createNotesRouter } from './notes.mjs';

it('503 names the missing settings but no values', async () => {
  const app = express();
  app.use((req, _res, next) => { req.user = { sub: 'u' }; next(); });
  app.use('/notes', createNotesRouter({ adapter: null, owner: 'o', missing: ['data_api_token'] }));
  const res = await request(app).get('/notes').expect(503);
  expect(res.body.error).toContain('data_api_token');
  expect(res.body.missing).toEqual(['data_api_token']);
});

it('allows only the signed-in Joplin owner to write and forwards only note fields', async () => {
  const id = 'a'.repeat(32);
  const draft = { title: '  Note  ', body: '# Markdown', parent_id: 'b'.repeat(32), permanent: 1 };
  const adapter = {
    updateNote: vi.fn(async (_id, body) => ({ id, ...body })),
    trashNote: vi.fn(),
  };
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    if (req.get('x-test-user')) req.user = { sub: req.get('x-test-user') };
    next();
  });
  app.use('/notes', createNotesRouter({ adapter, owner: 'owner' }));

  await request(app).put('/notes/' + id).send(draft).expect(401);
  await request(app).put('/notes/' + id + '?username=owner').set('x-test-user', 'other').send(draft).expect(403);
  expect(adapter.updateNote).not.toHaveBeenCalled();

  const saved = { title: 'Note', body: draft.body, parent_id: draft.parent_id };
  await request(app).put('/notes/' + id).set('x-test-user', 'owner').send(draft).expect(200, { id, ...saved });
  expect(adapter.updateNote).toHaveBeenCalledWith(id, saved);
  await request(app).delete('/notes/' + id + '?permanent=1').set('x-test-user', 'owner').expect(200, { trashed: true });
  expect(adapter.trashNote).toHaveBeenCalledWith(id);
});
