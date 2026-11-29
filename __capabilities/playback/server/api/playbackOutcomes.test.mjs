// @vitest-environment node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from '../../../../tests/_lib/memory-http/request.mjs';
import { errorHandlerMiddleware } from '#system/http/middleware/index.mjs';
import { normalizeQualityLadder } from '#shared/contracts/media/qualityLadder.mjs';
import { createPlaybackOutcomesRouter } from './playbackOutcomes.mjs';
import { RecordPlaybackOutcome } from '../application/usecases/RecordPlaybackOutcome.mjs';
import { PlaybackRiskRepository } from '../adapters/playback/PlaybackRiskRepository.mjs';
import { normalizeRiskMemory } from '../domain/playback/decideStartRung.mjs';

const NOW = Date.parse('2026-11-28T06:10:00Z');
const quiet = () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() });

function setup({ enabled = true, scope = 'display' } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'outcomes-route-'));
  const filePath = path.join(dir, 'risk-memory.yml');
  const riskRepository = new PlaybackRiskRepository({ filePath, logger: quiet(), now: () => NOW });
  const log = quiet();
  const recordPlaybackOutcome = new RecordPlaybackOutcome({
    riskRepository,
    environmentVersion: 'tp-1',
    policy: normalizeQualityLadder({ enabled }),
    riskMemory: normalizeRiskMemory({ scope }),
    now: () => NOW,
    logger: log,
  });
  const app = express();
  app.use(express.json());
  app.use('/api/v1/playback', createPlaybackOutcomesRouter({ recordPlaybackOutcome, logger: log }));
  app.use(errorHandlerMiddleware({ logger: quiet() }));
  return { app, dir, filePath, riskRepository, log };
}

const body = (over = {}) => ({
  incidentId: 'visit-1:step-1',
  contentId: 'plex:778763',
  display: 'garage',
  client: 'chrome-131',
  kind: 'stepped',
  rung: { maxResolution: '720', maxVideoBitrate: 4000 },
  evidence: { stallCount: 3, medianGrowthRate: 0.68, windowMs: 60000 },
  ...over,
});
const post = (app, payload) => request(app).post('/api/v1/playback/outcomes').send(payload);

describe('POST /api/v1/playback/outcomes', () => {
  let ctx;
  beforeEach(() => { ctx = setup(); });
  afterEach(() => fs.rmSync(ctx.dir, { recursive: true, force: true }));

  it('records the rung a step reached, keyed by display and policy version', async () => {
    const res = await post(ctx.app, body());
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      duplicate: false,
      change: 'recorded',
      entry: {
        contentId: 'plex:778763', scopeKey: 'display:garage', environmentVersion: 'tp-1',
        rung: { maxResolution: '720', maxVideoBitrate: 4000 }, recordedAt: new Date(NOW).toISOString(), healthyCount: 0,
      },
    });
    expect(ctx.riskRepository.findEntry({ contentId: 'plex:778763', scopeKey: 'display:garage', environmentVersion: 'tp-1' })).not.toBeNull();
    expect(ctx.log.info).toHaveBeenCalledWith('playback.outcome.recorded', expect.objectContaining({
      incidentId: 'visit-1:step-1', contentId: 'plex:778763', scopeKey: 'display:garage', kind: 'stepped', change: 'recorded',
    }));
  });

  it('is idempotent on incidentId', async () => {
    await post(ctx.app, body());
    const again = await post(ctx.app, body({ rung: { maxResolution: '480', maxVideoBitrate: 2000 } }));
    expect(again.status).toBe(200);
    expect(again.body.duplicate).toBe(true);
    expect(again.body.entry.rung).toEqual({ maxResolution: '720', maxVideoBitrate: 4000 });
  });

  it('accepts an explicit scopeKey as the value for the configured scope', async () => {
    const res = await post(ctx.app, body({ display: undefined, client: undefined, scopeKey: 'garage' }));
    expect(res.status).toBe(200);
    expect(res.body.entry.scopeKey).toBe('display:garage');
  });

  it('healthy plays count toward demotion', async () => {
    await post(ctx.app, body());
    const res = await post(ctx.app, body({ incidentId: 'visit-2:healthy', kind: 'healthy' }));
    expect(res.body).toMatchObject({ duplicate: false, change: 'healthy-counted', entry: { healthyCount: 1 } });
  });

  it.each([
    ['no incidentId', { incidentId: undefined }, 'incidentId'],
    ['an oversized incidentId', { incidentId: 'x'.repeat(201) }, 'incidentId'],
    ['no contentId', { contentId: '' }, 'contentId'],
    ['an unknown kind', { kind: 'stalled' }, 'kind'],
    ['no rung', { rung: undefined }, 'rung'],
    ['a bad resolution', { rung: { maxResolution: '719', maxVideoBitrate: 4000 } }, 'rung'],
    ['a fractional bitrate', { rung: { maxResolution: '720', maxVideoBitrate: 4000.5 } }, 'rung'],
    ['no key for the configured scope', { display: undefined, scopeKey: undefined }, 'scopeKey'],
    ['a non-string display', { display: 7 }, 'display'],
    ['evidence that is not an object', { evidence: 'lots' }, 'evidence'],
    ['oversized evidence', { evidence: { blob: 'x'.repeat(5000) } }, 'evidence'],
  ])('rejects %s with 400', async (_label, over, field) => {
    const res = await post(ctx.app, body(over));
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).toContain(field);
    expect(fs.existsSync(ctx.filePath)).toBe(false);
  });

  it('records nothing while the household policy is off', async () => {
    const off = setup({ enabled: false });
    try {
      const res = await post(off.app, body());
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ duplicate: false, change: 'disabled', entry: null });
      expect(fs.existsSync(off.filePath)).toBe(false);
    } finally { fs.rmSync(off.dir, { recursive: true, force: true }); }
  });

  it('client scope keys by the browser profile', async () => {
    const byClient = setup({ scope: 'client' });
    try {
      const res = await post(byClient.app, body());
      expect(res.body.entry.scopeKey).toBe('client:chrome-131');
    } finally { fs.rmSync(byClient.dir, { recursive: true, force: true }); }
  });
});
