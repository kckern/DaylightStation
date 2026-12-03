import express from 'express';
import request from 'supertest';
import { expect, it, vi } from 'vitest';
import createLogRouter from './log.mjs';

function setup(dayLocation, principal) {
  const app = express();
  app.use((req, _res, next) => {
    if (principal) req.user = { sub: principal };
    next();
  });
  app.use(createLogRouter({ lifeApi: { dayLocation } }));
  return request(app);
}

it('checks the signed-in owner before reading any location data', async () => {
  const dayLocation = vi.fn();
  await setup(dayLocation).get('/member/2026-06-01/location').expect(401);
  await setup(dayLocation, 'other').get('/member/2026-06-01/location').expect(403);
  expect(dayLocation).not.toHaveBeenCalled();
});

it('returns the injected use-case response with private cache headers', async () => {
  const value = { waypoints: [], routes: [] };
  const dayLocation = vi.fn().mockResolvedValue({ kind: 'found', value });
  await setup(dayLocation, 'member')
    .get('/member/2026-06-01/location').expect('Cache-Control', 'private, no-store').expect(200, value);
  expect(dayLocation).toHaveBeenCalledWith('member', '2026-06-01');
});
