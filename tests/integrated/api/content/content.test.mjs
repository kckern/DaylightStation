// tests/integration/api/content.test.mjs
import express from 'express';
import request from 'supertest';
import { createContentRouter } from "../../../../__capabilities/content-catalog/server/api/content.mjs";
import { UpdateContentProgress } from "../../../../__capabilities/playback/server/application/usecases/UpdateContentProgress.mjs";
import { ContentDiscoveryService } from "../../../../__capabilities/content-catalog/server/application/services/ContentDiscoveryService.mjs";
import { ContentSourceRegistry } from "../../../../__capabilities/content-catalog/server/adapters/ContentSourceRegistry.mjs";
import { RegistryContentCatalogGateway } from "../../../../__capabilities/content-catalog/server/adapters/RegistryContentCatalogGateway.mjs";
import { FileAdapter } from '#adapters/content/media/files/FileAdapter.mjs';
import { YamlMediaProgressMemory } from '../../../../__capabilities/playback/server/adapters/persistence/YamlMediaProgressMemory.mjs';
import path from 'path';
import fs from 'fs';
import os from 'os';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fixturesPath = path.resolve(__dirname, '../../../_fixtures/media');
// Progress writes go to a throwaway directory, never into the fixtures tree.
const watchStatePath = fs.mkdtempSync(path.join(os.tmpdir(), 'content-progress-'));

// Directory listing moved off this router (GET /api/v1/list/:source/*, the list
// router); its two tests here were removed with the route on 2026-11-28.
describe('Content API Router', () => {
  let app;
  let registry;
  let watchStore;

  beforeAll(() => {
    registry = new ContentSourceRegistry();
    registry.register(new FileAdapter({ mediaBasePath: fixturesPath }));
    watchStore = new YamlMediaProgressMemory({ basePath: watchStatePath });

    const contentCatalog = new RegistryContentCatalogGateway({ registry });

    app = express();
    app.use(express.json());
    app.use('/api/content', createContentRouter({
      contentDiscovery: new ContentDiscoveryService({ contentCatalog }),
      updateContentProgress: new UpdateContentProgress({
        contentCatalog,
        mediaProgressMemory: watchStore,
        nowTimestamp: () => '2026-08-28 12:00:00',
      }),
    }));
  });

  test('GET /api/content/item/files/:path returns item info', async () => {
    const res = await request(app).get('/api/content/item/files/audio/test.mp3');

    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.id).toBe('files:audio/test.mp3');
    expect(res.body.source).toBe('files');
  });

  test('GET /api/content/item returns 404 for missing', async () => {
    const res = await request(app).get('/api/content/item/files/nonexistent.mp3');

    expect(res.status).toBe(404);
  });

  test('GET /api/content/playables/files/:path redirects to queue', async () => {
    const res = await request(app).get('/api/content/playables/files/audio');

    expect(res.status).toBe(307);
    expect(res.headers.location).toBe('/api/v1/queue/files/audio');
    expect(res.headers.deprecation).toBe('true');
  });

  test('POST /api/content/progress/:source/* updates watch state', async () => {
    const res = await request(app)
      .post('/api/content/progress/files/audio/test.mp3')
      .send({ seconds: 90, duration: 180 });

    expect(res.status).toBe(200);
    expect(res.body.contentId).toBe('files:audio/test.mp3');
    expect(res.body.playhead).toBe(90);
    expect(res.body.duration).toBe(180);
    expect(res.body.percent).toBe(50);
    expect(res.body.watched).toBe(false);
  });

  test('POST /api/content/progress returns 400 for missing params', async () => {
    const res = await request(app)
      .post('/api/content/progress/files/audio/test.mp3')
      .send({ seconds: 90 }); // missing duration

    expect(res.status).toBe(400);
    expect(res.body.error).toContain('seconds and duration are required');
  });

  test('POST /api/content/progress returns 404 for unknown source', async () => {
    const res = await request(app)
      .post('/api/content/progress/unknown/somepath')
      .send({ seconds: 90, duration: 180 });

    expect(res.status).toBe(404);
    expect(res.body.error).toContain('Unknown source');
  });
});
