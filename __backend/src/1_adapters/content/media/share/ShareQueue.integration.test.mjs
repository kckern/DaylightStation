/**
 * The screen's queue load for a shared playlist, through the REAL path: the queue router the Player calls
 * (`GET /api/v1/queue/<ref>`), the content access service, the registry gateway, the real `share:` content
 * source, the real share handler and jobs, and the real yt-dlp flat parser run on a trimmed real output.
 * Only the fetch chain and the screens are fakes. Nothing here starts a backend.
 */
import { describe, it, expect, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { readFileSync } from 'node:fs';
import { ContentSourceRegistry } from '../../../../../../__capabilities/content-catalog/server/adapters/ContentSourceRegistry.mjs';
import { RegistryContentCatalogGateway } from '../../../../../../__capabilities/content-catalog/server/adapters/RegistryContentCatalogGateway.mjs';
import { ContentAccessService } from '../../../../../../__capabilities/content-catalog/server/application/ContentAccessService.mjs';
import { QueuePresentationService } from '../../../../../../__capabilities/playback/server/application/QueuePresentationService.mjs';
import { createQueueRouter } from '../../../../../../__capabilities/playback/server/api/queue.mjs';
import { PlaySharedVideo } from '../../../../../../__app_modules/media/media/server/application/share/PlaySharedVideo.mjs';
import { ShareJobs } from '../../../../../../__app_modules/media/media/server/application/share/ShareJobs.mjs';
import { parsePlaylistInfo } from '../../../../../../__app_modules/media/media/server/adapters/YtDlpAdapter.mjs';
import { YouTubeSharedVideoSource } from '../youtube/YouTubeSharedVideoSource.mjs';
import { ShareContentSource } from './ShareContentSource.mjs';

const real = JSON.parse(readFileSync(new URL('../../../../../../__app_modules/media/media/server/adapters/__fixtures__/yt-dlp-flat-playlist.json', import.meta.url), 'utf8'));
const quiet = { info() {}, warn() {}, debug() {}, error() {} };
const PL = 'PLr7z7yWqxWRDOwwLppQfiQBjc9k7h9utW';

function rig() {
  const fetches = [];
  const cancelled = [];
  const fetcher = {
    fetch: vi.fn((url, { name }) => new Promise((resolve) => { fetches.push({ url, name, resolve }); })),
    stored: vi.fn(async () => null),
    cancel: vi.fn(async (name) => { cancelled.push(name); fetches.find((f) => f.name === name)?.resolve({ kind: 'failed', reason: 'cancelled', error: 'cancelled' }); }),
  };
  const source = new YouTubeSharedVideoSource({ fetcher, metadata: { ytdlp: { describePlaylist: async () => parsePlaylistInfo(real) } }, logger: quiet });
  const handler = new PlaySharedVideo({
    jobs: new ShareJobs(), sources: [source], screens: { load: vi.fn(async () => ({ ok: true })), stop: vi.fn(async () => {}), current: () => null },
    schedule: () => {}, logger: quiet,
  });
  const registry = new ContentSourceRegistry();
  registry.register(new ShareContentSource({ jobs: handler, logger: quiet }), { category: 'media', provider: 'share' });
  const gateway = new RegistryContentCatalogGateway({ registry });
  const access = new ContentAccessService({
    contentIdResolver: { resolve: (id) => gateway.resolve(id) }, contentCatalog: gateway, queueService: { resolveQueue: async (items) => items },
  });
  const app = express();
  app.use('/api/v1/queue', createQueueRouter({
    contentExpression: { fromQuery: () => ({ options: {} }) }, contentAccessService: access, queuePresentationService: new QueuePresentationService(), logger: quiet,
  }));
  return { handler, gateway, fetches, cancelled, fetcher, http: request(app) };
}

describe('a shared playlist through the real queue path', () => {
  it('queue=share:pl-<id> expands to every item (id, title, length, still) without creating a job for any of them', async () => {
    const { handler, fetches, http } = rig();
    const out = await handler.accept({ url: `https://www.youtube.com/playlist?list=${PL}`, target: 'phone', username: 'u', features: ['playlist'] });
    // 68 in the playlist, 6 in the trimmed fixture: more than the items held, so it is reported as capped
    expect(out).toMatchObject({ kind: 'playlist', count: 6, total: 68, capped: true });
    const before = fetches.length;
    const res = await http.get(`/api/v1/queue/share/${out.playlistId}`).expect(200);
    expect(res.body.count).toBe(6);
    expect(res.body.items.map((i) => i.id)).toEqual([0, 1, 2, 3, 4, 5].map((i) => `share:${out.playlistId}:${i}`));
    expect(res.body.items[0]).toMatchObject({ title: 'Classical Piano - The Essential Masterpieces' });
    expect(res.body.items[0].duration).toBe(7934);
    expect(res.body.items[0].thumbnail).toBe(`/api/v1/share/playlists/${out.playlistId}/items/0/thumbnail`);   // through the relay, never raw ytimg
    expect(res.body.items[0].mediaUrl).toBe(`/api/v1/share/playlists/${out.playlistId}/items/0/media`);
    expect(fetches.length).toBe(before);    // listing the queue starts no fetch
  });

  it('the item the queue reaches (what /play resolves) creates its job and the next N lazily, and gives up the ones passed', async () => {
    const { handler, gateway, fetches, cancelled } = rig();
    const out = await handler.accept({ url: `https://www.youtube.com/playlist?list=${PL}`, target: 'phone', features: ['playlist'] });
    expect(fetches).toHaveLength(2);        // items 0..3 have jobs from the accept; the cap (2) runs 0 and 1
    const id = `share:${out.playlistId}:3`;
    const resolution = gateway.resolve(id);
    expect(resolution).toMatchObject({ source: 'share' });
    const item = await gateway.getItem(resolution, id);
    expect(item.id).toBe(id);
    expect(item.metadata).toMatchObject({ ephemeral: true, playlist: { id: out.playlistId, index: 3, count: 6 } });
    // Items 3, 4, 5 (the window: 3 and the next N = 3, cut at the end) have jobs; 0, 1, 2 fell behind and were
    // given up, which frees the slots: the playing item 3 fetches first, then 4.
    await new Promise((r) => setTimeout(r, 0));
    expect(fetches.map((f) => f.url.match(/v=([\w-]{11})/)[1])).toEqual(['e955aUTel8U', 'sPifhye2gQo', 'bM7B8vyS1tg', 'TG0VsM7eqbc']);
    const status = handler.playlistStatus(out.playlistId);
    // Given up behind; the window's items are loading (an item of unknown length may already stream first).
    expect(status.items.slice(0, 3).map((i) => i.state)).toEqual(['failed', 'failed', 'failed']);
    for (const i of status.items.slice(3)) expect(['downloading', 'streaming']).toContain(i.state);
    expect(cancelled.length).toBe(3);       // items 0, 1 and 2 were given up
  });

  it('a replaced playlist\'s queue lists nothing and its items resolve to nothing', async () => {
    const { handler, gateway, http } = rig();
    const first = await handler.accept({ url: `https://www.youtube.com/playlist?list=${PL}`, target: 'tv' });
    await handler.accept({ url: `https://www.youtube.com/playlist?list=${PL}`, target: 'tv' });
    const res = await http.get(`/api/v1/queue/share/${first.playlistId}`);
    expect(res.status === 200 ? res.body.count : 0).toBe(0);
    expect(await gateway.getItem(gateway.resolve(`share:${first.playlistId}:1`), `share:${first.playlistId}:1`)).toBeNull();
  });
});
