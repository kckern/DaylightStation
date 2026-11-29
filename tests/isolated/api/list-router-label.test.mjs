import { test, expect, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { createListRouter } from "../../../__capabilities/content-catalog/server/api/list.mjs";
import { ListBrowseService } from "../../../__capabilities/content-catalog/server/application/services/ListBrowseService.mjs";
import { RegistryContentCatalogGateway } from "../../../__capabilities/content-catalog/server/adapters/RegistryContentCatalogGateway.mjs";
import { Item } from "../../../__capabilities/content-catalog/server/domain/entities/Item.mjs";

// A screen tile shows `label`. Item keeps it behind a getter, and the watch-state
// enrichment rebuilt items with a spread, so an agenda item renamed in the admin
// editor ("Dedicate") reached the screen under the title it was copied from.
test('a custom label survives watch-state enrichment to the screen', async () => {
  const items = [new Item({ id: 'plex:776869', source: 'plex', localId: '776869', title: 'Spotlight', label: 'Dedicate' })];
  const adapter = { getList: vi.fn().mockResolvedValue(items), getItem: vi.fn().mockResolvedValue(null) };
  const contentIdResolver = { resolve: vi.fn().mockReturnValue({ adapter, localId: 'fhe', source: 'agenda' }) };
  const contentQueryService = { enrichWithWatchState: vi.fn(async (list) => list.map(i => Object.assign(Object.create(Object.getPrototypeOf(i)), i))) };
  const router = createListRouter({
    listBrowse: new ListBrowseService({ contentCatalog: new RegistryContentCatalogGateway({ registry: { get: () => adapter } }), contentIdResolver, contentQueryService }),
    logger: { info: vi.fn(), warn: vi.fn() },
  });
  const app = express(); app.use('/api/v1/list', router);
  const res = await request(app).get('/api/v1/list/agenda/fhe');
  expect(res.status).toBe(200);
  expect(contentQueryService.enrichWithWatchState).toHaveBeenCalled();
  expect(res.body.items[0].label).toBe('Dedicate');
});
