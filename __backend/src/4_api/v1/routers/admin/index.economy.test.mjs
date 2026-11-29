// @vitest-environment node
import { describe, expect, it } from 'vitest';
import express from 'express';
import request from 'supertest';
import { createAdminRouter } from './index.mjs';

const logger = { info() {}, warn() {}, error() {}, debug() {}, child() { return this; } };
const baseServices = {
  logger,
  listManagementService: {},
  yamlConfigFileService: {},
  appsConfigService: {},
  schedulerAdminService: {},
  integrationsQueryService: {},
  householdAdminService: {},
  adminImageService: {},
  adminArtService: { listWorks() {}, patchWork() {} },
};

function appWith(services) {
  const app = express();
  app.use(express.json());
  app.use('/admin', createAdminRouter(services));
  return app;
}

describe('createAdminRouter /economy', () => {
  it('mounts the injected economy Admin router', async () => {
    const economyAdminRouter = express.Router();
    economyAdminRouter.get('/overview', (_req, res) => res.json({ ok: true }));
    const res = await request(appWith({ ...baseServices, economyAdminRouter })).get('/admin/economy/overview');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
  });

  it('leaves /economy unmounted without it', async () => {
    const res = await request(appWith(baseServices)).get('/admin/economy/overview');
    expect(res.status).toBe(404);
  });
});
