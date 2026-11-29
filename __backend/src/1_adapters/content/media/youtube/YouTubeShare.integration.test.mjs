/**
 * A share plays the video's own id, through the REAL path: the queue and play routers the Player calls, the
 * content access and play-read services, the registry gateway, the real `youtube:` content source, the real
 * share handler and jobs, the real YouTube shared-video source, the real on-disk file index (in a temp folder)
 * and the real yt-dlp flat parser on a trimmed real output. Only the fetch chain, Piped and the screens are
 * fakes. Nothing here starts a backend.
 */
import { describe, it, expect, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ContentSourceRegistry } from '../../../../../../__capabilities/content-catalog/server/adapters/ContentSourceRegistry.mjs';
import { RegistryContentCatalogGateway } from '../../../../../../__capabilities/content-catalog/server/adapters/RegistryContentCatalogGateway.mjs';
import { ContentAccessService } from '../../../../../../__capabilities/content-catalog/server/application/ContentAccessService.mjs';
import { QueueService } from '../../../../../../__capabilities/playback/server/application/services/QueueService.mjs';
import { QueuePresentationService } from '../../../../../../__capabilities/playback/server/application/QueuePresentationService.mjs';
import { PlaybackReadService } from '../../../../../../__capabilities/playback/server/application/services/PlaybackReadService.mjs';
import { createQueueRouter } from '../../../../../../__capabilities/playback/server/api/queue.mjs';
import { createPlayRouter } from '../../../../../../__capabilities/playback/server/api/play.mjs';
import { PlaySharedVideo } from '../../../../../../__app_modules/media/media/server/application/share/PlaySharedVideo.mjs';
import { ShareJobs } from '../../../../../../__app_modules/media/media/server/application/share/ShareJobs.mjs';
import { parsePlaylistInfo } from '../../../../../../__app_modules/media/media/server/adapters/YtDlpAdapter.mjs';
import { ShareFileIndex } from '../../../video/ShareFileIndex.mjs';
import { YouTubeSharedVideoSource } from './YouTubeSharedVideoSource.mjs';
import { YouTubeContentSource } from './YouTubeContentSource.mjs';

const real = JSON.parse(fs.readFileSync(new URL('../../../../../../__app_modules/media/media/server/adapters/__fixtures__/yt-dlp-flat-playlist.json', import.meta.url), 'utf8'));
const quiet = { info() {}, warn() {}, debug() {}, error() {} };
const PL = 'PLr7z7yWqxWRDOwwLppQfiQBjc9k7h9utW';
const VID = 'qr0f6t2UbOo';
const flush = () => new Promise((r) => setTimeout(r, 0));
/** The stream as the route answers it: the stream proxy over Piped's url (the public resource of the descriptor). */
const STREAM = /^\/api\/v1\/proxy\/stream\?src=https%3A%2F%2Fstream\.example%2F/;

/**
 * The fetch chain: fetches finish when told; what finished stays held across a "restart" (a deploy). By default
 * it is the fetch service (`durable`: its storage outlives the app's container); `durable: false` is the app's own
 * fetcher, whose temp folder a deploy wipes.
 */
function fakeFetcher(held, { durable = true } = {}) {
  const fetches = [];
  return {
    fetches,
    fetch: vi.fn((url, { name }) => new Promise((resolve) => {
      fetches.push({ url, name, finish: () => { const media = { size: 3, mimeType: 'video/mp4', open: () => null }; held.set(name, media); resolve({ kind: 'downloaded', title: 'Fetched', duration: 60, durable, media }); } });
    })),
    stored: vi.fn(async (name) => (held.has(name) ? { title: 'Fetched', duration: 60, media: held.get(name) } : null)),
    cancel: vi.fn(async (name) => { held.delete(name); }),
  };
}

/** One app boot: everything in memory is new; the held files and the index file are what a restart keeps. */
function boot({ held = new Map(), indexPath, durable = true, queueService = { resolveQueue: async (items) => items } }) {
  const fetcher = fakeFetcher(held, { durable });
  const shared = new YouTubeSharedVideoSource({ fetcher, metadata: { ytdlp: { describePlaylist: async () => parsePlaylistInfo(real) } }, logger: quiet });
  const load = vi.fn(async () => ({ ok: true }));
  const handler = new PlaySharedVideo({
    jobs: new ShareJobs(), sources: [shared], fileIndex: new ShareFileIndex({ path: indexPath, logger: quiet }),
    screens: { load, stop: vi.fn(async () => {}), current: () => null }, schedule: () => {}, logger: quiet,
  });
  // The stream: Piped's combined url (what a share plays while the file is not there).
  const piped = { getStreamInfo: vi.fn(async (id) => ({ url: `https://stream.example/${id}`, title: `Stream ${id}` })) };
  const youtube = new YouTubeContentSource({ pipedAdapter: piped, logger: quiet });
  youtube.attachShare({   // as the composition wires it
    localFiles: { find: async (id) => { const f = await handler.localFile('youtube', id); return f ? { mediaUrl: `/api/v1/share/jobs/${f.jobId}/media`, height: f.height, title: f.title, duration: f.duration } : null; } },
    lists: { read: (listId, options) => shared.playlist(listId, options) },
  });
  const registry = new ContentSourceRegistry();
  registry.register(youtube, { category: 'media', provider: 'youtube' });
  const gateway = new RegistryContentCatalogGateway({ registry });
  const resolver = { resolve: (id) => gateway.resolve(id) };
  const access = new ContentAccessService({ contentIdResolver: resolver, contentCatalog: gateway, queueService });
  const playbackReadService = new PlaybackReadService({
    contentIdResolver: resolver, contentCatalog: gateway,
    playResponseService: { getWatchState: async () => null, toPlayResponse: (item) => ({ id: item.id, mediaUrl: item.mediaUrl, mediaType: item.mediaType, title: item.title }) },
    logger: quiet,
  });
  const app = express();
  app.use('/api/v1/queue', createQueueRouter({ contentExpression: { fromQuery: () => ({ options: {} }) }, contentAccessService: access, queuePresentationService: new QueuePresentationService(), logger: quiet }));
  app.use('/api/v1/play', createPlayRouter({ playbackReadService, logger: quiet }));
  return { handler, fetcher, piped, load, gateway, http: request(app) };
}

const tempIndex = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'share-canonical-')), 'household', 'share', 'file-index.yml');

describe('a shared video plays as youtube:<id>', () => {
  it('the screen is loaded with youtube:<id>; /play answers the stream until the file is there, then the file', async () => {
    const app = boot({ indexPath: tempIndex() });
    const { jobId } = app.handler.accept({ url: `https://youtu.be/${VID}`, target: 'office' });
    await flush();
    expect(app.load).toHaveBeenCalledWith('office', { play: `youtube:${VID}` }, expect.objectContaining({ share: { jobId } }));
    expect((await app.http.get(`/api/v1/play/youtube:${VID}`).expect(200)).body.mediaUrl).toMatch(STREAM);
    app.fetcher.fetches[0].finish();
    await flush();
    expect((await app.http.get(`/api/v1/play/youtube:${VID}`).expect(200)).body.mediaUrl).toBe(`/api/v1/share/jobs/${jobId}/media`);
  });

  it('after a restart (a fresh use case and content source over the same index) the id still resolves to the file', async () => {
    const held = new Map();
    const indexPath = tempIndex();
    const first = boot({ held, indexPath });
    const { jobId } = first.handler.accept({ url: `https://youtu.be/${VID}`, target: 'office' });
    await flush();
    first.fetcher.fetches[0].finish();
    await flush();

    const second = boot({ held, indexPath });
    const res = await second.http.get(`/api/v1/play/youtube:${VID}`).expect(200);
    expect(res.body.mediaUrl).toBe(`/api/v1/share/jobs/${jobId}/media`);
    expect(await second.handler.media(jobId)).toBe(held.get(jobId));   // the route the item names serves it
    expect(second.piped.getStreamInfo).not.toHaveBeenCalled();
    expect(second.fetcher.fetch).not.toHaveBeenCalled();
  });

  it('a file only the app\'s own temp folder held is not looked for after a deploy: the id streams', async () => {
    const indexPath = tempIndex();
    const first = boot({ indexPath, durable: false });
    first.handler.accept({ url: `https://youtu.be/${VID}`, target: 'office' });
    await flush();
    first.fetcher.fetches[0].finish();
    await flush();
    expect((await first.http.get(`/api/v1/play/youtube:${VID}`).expect(200)).body.mediaUrl).toMatch(/^\/api\/v1\/share\/jobs\//);   // this process: the file
    const second = boot({ indexPath });   // a deploy: a new container, the temp folder is gone
    expect((await second.http.get(`/api/v1/play/youtube:${VID}`).expect(200)).body.mediaUrl).toMatch(STREAM);
  });

  it('sharing the same video again fetches nothing', async () => {
    const app = boot({ indexPath: tempIndex() });
    app.handler.accept({ url: `https://youtu.be/${VID}`, target: 'office' });
    await flush();
    app.fetcher.fetches[0].finish();
    await flush();
    const again = app.handler.accept({ url: `https://www.youtube.com/watch?v=${VID}`, target: 'phone' });
    await flush();
    expect(app.fetcher.fetch).toHaveBeenCalledTimes(1);
    expect(await app.handler.status(again.jobId)).toMatchObject({ state: 'ready', canonicalContentId: `youtube:${VID}` });
  });

  it('a plain youtube:<id> play (from a menu) never starts a download', async () => {
    const app = boot({ indexPath: tempIndex() });
    const res = await app.http.get('/api/v1/play/youtube:bM7B8vyS1tg').expect(200);
    expect(res.body.mediaUrl).toMatch(STREAM);
    expect(app.fetcher.fetch).not.toHaveBeenCalled();
  });
});

describe('a shared playlist plays as youtube:list/<id>', () => {
  it('the screen gets queue=youtube:list/<id>; /queue lists youtube:<videoId> items and /play plays the first', async () => {
    const app = boot({ indexPath: tempIndex() });
    const out = await app.handler.accept({ url: `https://www.youtube.com/playlist?list=${PL}`, target: 'office' });
    await flush();
    expect(app.load).toHaveBeenCalledWith('office', { queue: `youtube:list/${PL}`, clearRest: true }, expect.objectContaining({ share: { playlist: out.playlistId } }));
    const fetchesBefore = app.fetcher.fetch.mock.calls.length;   // items 0 and 1, just in time

    const queue = await app.http.get(`/api/v1/queue/youtube:list/${PL}`).expect(200);
    expect(queue.body.items.map((i) => i.id)).toEqual(['e955aUTel8U', 'sPifhye2gQo', 'fwUz1eF9cJ8', 'bM7B8vyS1tg', 'TG0VsM7eqbc', 'GgxCQyMN668'].map((id) => `youtube:${id}`));
    expect(queue.body.items[0]).toMatchObject({ duration: 7934 });                  // the first is resolved (it is what /play plays)
    expect(queue.body.items[1]).toMatchObject({ title: real.entries[1].title });     // the rest come from the flat read

    const play = await app.http.get(`/api/v1/play/youtube:list/${PL}`).expect(200);
    expect(play.body).toMatchObject({ id: 'youtube:e955aUTel8U', mediaUrl: expect.stringMatching(STREAM) });
    expect(app.fetcher.fetch.mock.calls.length).toBe(fetchesBefore);   // listing and playing the list fetch nothing
  });

  it('the household\'s watch history never reorders a shared playlist, and no item resumes from its playhead', async () => {
    // The real QueueService: a show-like list puts watched items last and attaches resume positions.
    const progress = [
      { contentId: 'youtube:sPifhye2gQo', percent: 100, playhead: 7000, duration: 7000, lastPlayed: '2026-11-27 10:00:00' },   // item 1, watched
      { contentId: 'youtube:fwUz1eF9cJ8', percent: 40, playhead: 300, duration: 900, lastPlayed: '2026-11-27 11:00:00' },      // item 2, part watched
    ];
    const queueService = new QueueService({ mediaProgressMemory: { listSourceProgress: async () => progress, findProgress: async () => null } });
    const app = boot({ indexPath: tempIndex(), queueService });
    const out = await app.handler.accept({ url: `https://www.youtube.com/playlist?list=${PL}`, target: 'office' });
    const queue = await app.http.get(`/api/v1/queue/youtube:list/${PL}`).expect(200);
    expect(queue.body.items.map((i) => i.id)).toEqual(app.handler.playlistStatus(out.playlistId).items.map((i) => i.canonicalContentId));
    expect(queue.body.items.every((i) => !i.resumePosition)).toBe(true);
  });

  it('a link to a video inside the list plays it from that video on (the record\'s items exactly)', async () => {
    const app = boot({ indexPath: tempIndex() });
    const out = await app.handler.accept({ url: `https://www.youtube.com/watch?v=fwUz1eF9cJ8&list=${PL}`, target: 'office' });
    expect(out.canonicalContentId).toBe(`youtube:list/${PL}/fwUz1eF9cJ8`);
    const queue = await app.http.get(`/api/v1/queue/youtube:list/${PL}/fwUz1eF9cJ8`).expect(200);
    const status = app.handler.playlistStatus(out.playlistId);
    expect(queue.body.items.map((i) => i.id)).toEqual(status.items.map((i) => i.canonicalContentId));
  });

  it('after a restart the queue still plays: each item resolves as itself (stream, or the file when on disk)', async () => {
    const held = new Map();
    const indexPath = tempIndex();
    const first = boot({ held, indexPath });
    await first.handler.accept({ url: `https://www.youtube.com/playlist?list=${PL}`, target: 'office' });
    await flush();
    first.fetcher.fetches.find((f) => f.url.includes('sPifhye2gQo')).finish();   // item 1's file is on disk
    await flush();

    const second = boot({ held, indexPath });
    const item1 = await second.http.get('/api/v1/play/youtube:sPifhye2gQo').expect(200);
    expect(item1.body.mediaUrl).toMatch(/^\/api\/v1\/share\/jobs\/s[0-9a-f]{12}\/media$/);
    const item2 = await second.http.get('/api/v1/play/youtube:fwUz1eF9cJ8').expect(200);
    expect(item2.body.mediaUrl).toMatch(STREAM);
    expect(second.fetcher.fetch).not.toHaveBeenCalled();   // only the prefetch stops until the next share
  });
});
