// @vitest-environment node
import express from 'express';
import { describe, expect, it, vi } from 'vitest';
import request from '../../../../tests/_lib/memory-http/request.mjs';
import { createPlayRouter } from './play.mjs';
import { createProxyRouter } from '../../../../__backend/src/4_api/v1/routers/proxy.mjs';
import { PlaybackReadService } from '../application/services/PlaybackReadService.mjs';
import { PlayResponseService } from '../application/services/PlayResponseService.mjs';
import { PlaybackRiskRepository } from '../adapters/playback/PlaybackRiskRepository.mjs';
import { normalizeRiskMemory } from '../domain/playback/decideStartRung.mjs';
import { normalizeQualityLadder } from '#shared/contracts/media/qualityLadder.mjs';
import { RegistryContentCatalogGateway } from '../../../content-catalog/server/adapters/RegistryContentCatalogGateway.mjs';
import { PlexAdapter } from '../../../content-catalog/server/adapters/providers/plex/PlexAdapter.mjs';
import { RegistryPlaybackStreamGateway } from '../../../../__backend/src/1_adapters/proxy/RegistryPlaybackStreamGateway.mjs';
import { MintPlaybackStream } from '../../../content-catalog/server/application/proxy/MintPlaybackStream.mjs';

/**
 * RISK MEMORY ON THE PLAY PATH. 2026-11-27: a film that starved for eight
 * minutes on one display would have started the same way next time. With a
 * remembered rung the play response carries the ceiling exactly as explicit
 * quality does (fields, stream url, Plex decision), and only then.
 */
const NOW = Date.parse('2026-11-28T08:00:00Z');
const quiet = { debug() {}, info() {}, warn() {}, error() {}, sampled() {} };
const metadata = {
  ratingKey: '778763', type: 'movie', title: 'Risk fixture', duration: 10_474_000,
  Media: [{ width: 1920, height: 1080, bitrate: 9000, videoCodec: 'hevc', audioCodec: 'aac', container: 'mkv',
    Part: [{ id: '7', key: '/library/parts/7/file.mkv', container: 'mkv', Stream: [
      { streamType: 1, codec: 'hevc', width: 1920, height: 1080, bitDepth: 10 },
      { streamType: 2, codec: 'aac', channels: 2 },
    ] }],
  }],
};
const remembered = {
  contentId: 'plex:778763', scopeKey: 'display:garage', environmentVersion: 'tp-1',
  rung: { maxResolution: '720', maxVideoBitrate: 4000 }, recordedAt: '2026-11-28T06:10:00.000Z', healthyCount: 0,
};

async function setup({ enabled = true, entries = [remembered], scope = 'display' } = {}) {
  const decisions = [];
  const adapter = new PlexAdapter({ host: 'plex.test', token: 'test-secret', protocol: 'hls', logger: quiet }, { httpClient: { request() {} } });
  adapter.client = {
    getMetadata: async () => ({ MediaContainer: { Metadata: [metadata] } }),
    request: async path => {
      decisions.push(new URL(path, 'http://plex.test').searchParams);
      return { MediaContainer: { generalDecisionCode: '2000', transcodeDecisionCode: '1000', Video: [{ Media: [{ Part: [{ key: '/library/parts/7/file.mkv' }] }] }] } };
    },
  };
  const registry = new Map([['plex', adapter]]);
  const riskRepository = new PlaybackRiskRepository({ state: { entries } });
  await riskRepository.load();
  const log = { ...quiet, info: vi.fn(), debug: vi.fn() };
  const playbackReadService = new PlaybackReadService({
    contentCatalog: new RegistryContentCatalogGateway({ registry }),
    playResponseService: new PlayResponseService({ mediaProgressMemory: { findProgress: () => null }, logger: quiet }),
    contentIdResolver: { resolve: id => ({ source: 'plex', localId: String(id).split(':').pop() }) },
    riskMemory: {
      repository: riskRepository,
      policy: normalizeQualityLadder({ enabled }),
      settings: normalizeRiskMemory({ scope }),
      environmentVersion: 'tp-1',
    },
    nowMs: () => NOW,
    logger: log,
  });
  const app = express();
  // Stands in for the global deviceResolver: a header-sourced device id.
  app.use((req, _res, next) => {
    const header = req.headers['x-daylight-device'];
    if (header) { req.deviceId = header; req.deviceIdSource = 'header'; }
    next();
  });
  app.use('/api/v1/play', createPlayRouter({ playbackReadService, logger: quiet }));
  app.use('/api/v1/proxy', createProxyRouter({ mintPlaybackStream: new MintPlaybackStream({ gateway: new RegistryPlaybackStreamGateway({ registry, logger: quiet }) }), logger: quiet }));
  app.use((error, _req, res, _next) => res.status(error.status ?? 500).json({ code: error.code, error: error.message }));
  return { app, decisions, log };
}

const qualityOf = (body) => ({ maxResolution: body.maxResolution, maxVideoBitrate: body.maxVideoBitrate, qualitySource: body.qualitySource });

describe('risk memory sets the start rung of a play', () => {
  it('a remembered display starts at the recorded rung, in the response, the stream url and the Plex decision', async () => {
    const { app, decisions, log } = await setup();
    const res = await request(app).get('/api/v1/play/plex:778763?display=garage&client=chrome-131').expect(200);
    expect(qualityOf(res.body)).toEqual({ maxResolution: '720', maxVideoBitrate: 4000, qualitySource: 'risk-memory' });
    const media = new URL(res.body.mediaUrl, 'http://app.test');
    expect(media.pathname).toBe('/api/v1/proxy/plex/stream/778763');
    expect(media.searchParams.get('maxResolution')).toBe('720');
    expect(media.searchParams.get('maxVideoBitrate')).toBe('4000');
    await request(app).get(media.pathname + media.search).expect(302);
    expect(decisions.at(-1).get('maxVideoResolution')).toBe('720');
    expect(decisions.at(-1).get('maxVideoBitrate')).toBe('4000');
    expect(log.info).toHaveBeenCalledWith('playback.start-rung', {
      contentId: 'plex:778763', scopeKey: 'display:garage', ceiling: { maxResolution: '720', maxVideoBitrate: 4000 }, reason: 'risk-memory',
    });
  });

  it('the display header stands in for the query param', async () => {
    const { app } = await setup();
    const res = await request(app).get('/api/v1/play/plex:778763').set('X-Daylight-Device', 'garage').expect(200);
    expect(res.body.qualitySource).toBe('risk-memory');
  });

  it.each([
    ['the policy is off', { enabled: false }, '?display=garage'],
    ['the display sent nothing', {}, ''],
    ['another display', {}, '?display=office'],
    ['client scope and only a display reported', { scope: 'client' }, '?display=garage'],
  ])('no ceiling when %s', async (_label, opts, query) => {
    const { app } = await setup(opts);
    const res = await request(app).get(`/api/v1/play/plex:778763${query}`).expect(200);
    expect(qualityOf(res.body)).toEqual({ maxResolution: undefined, maxVideoBitrate: undefined, qualitySource: undefined });
    expect(new URL(res.body.mediaUrl, 'http://app.test').searchParams.get('maxResolution')).toBeNull();
  });

  it('explicit quality wins over the memory', async () => {
    const { app } = await setup();
    const res = await request(app).get('/api/v1/play/plex:778763?display=garage&maxResolution=1080').expect(200);
    expect(qualityOf(res.body)).toEqual({ maxResolution: '1080', maxVideoBitrate: undefined, qualitySource: undefined });
    const off = await request(app).get('/api/v1/play/plex:778763?display=garage&adaptive=false').expect(200);
    expect(off.body.maxResolution).toBeUndefined();
    expect(off.body.adaptive).toBe(false);
  });

  it('client scope keys by the browser profile', async () => {
    const { app } = await setup({ scope: 'client', entries: [{ ...remembered, scopeKey: 'client:chrome-131' }] });
    const res = await request(app).get('/api/v1/play/plex:778763?display=garage&client=chrome-131').expect(200);
    expect(res.body.qualitySource).toBe('risk-memory');
  });

  it('an oversized scope param is ignored, never a failed play', async () => {
    const { app } = await setup();
    const res = await request(app).get(`/api/v1/play/plex:778763?display=${'g'.repeat(500)}`).expect(200);
    expect(res.body.qualitySource).toBeUndefined();
  });
});
