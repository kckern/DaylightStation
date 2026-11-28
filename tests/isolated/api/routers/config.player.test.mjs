import { describe, it, expect, vi, beforeEach } from 'vitest';
import express from 'express';
import request from 'supertest';
import { createConfigRouter } from '../../../../__backend/src/4_api/v1/routers/config.mjs';
import { ConfigQueryService } from '../../../../__backend/src/3_applications/config/ConfigQueryService.mjs';
import { loadYaml } from '../../../../__backend/src/0_system/utils/FileIO.mjs';
import path from 'node:path';
import { DEFAULT_QUALITY_LADDER } from '../../../../shared/contracts/media/qualityLadder.mjs';

const LADDER_OFF = JSON.parse(JSON.stringify(DEFAULT_QUALITY_LADDER));

function makeLogger() {
  return {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  };
}

function routerFor(householdDir, logger = makeLogger()) {
  return createConfigRouter({
    configQueryService: new ConfigQueryService({
      loadContentPrefixes: () => loadYaml(path.join(householdDir, 'media', 'content-prefixes')),
      loadPlayerConfig: () => loadYaml(path.join(householdDir, 'player', 'config')),
      logger,
    }),
    logger,
  });
}

describe('GET /api/v1/config/player', () => {
  it('returns on_deck config from player.yml', async () => {
    const app = express();
    app.use('/api/v1/config', routerFor('/opt/Code/DaylightStation-on-deck/data/household'));
    const res = await request(app).get('/api/v1/config/player');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ on_deck: { preempt_seconds: 15, displace_to_queue: false }, adaptive_quality: LADDER_OFF });
  });

  it('returns defaults when config file is missing', async () => {
    const app = express();
    app.use('/api/v1/config', routerFor(`/tmp/nonexistent-data-${Date.now()}/household`));
    const res = await request(app).get('/api/v1/config/player');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ on_deck: { preempt_seconds: 15, displace_to_queue: false }, adaptive_quality: LADDER_OFF });
  });

  it('clamps preempt_seconds to [0, 600]', async () => {
    const fs = await import('node:fs/promises');
    const tmpDir = `/tmp/on-deck-test-${Date.now()}`;
    await fs.mkdir(`${tmpDir}/household/player`, { recursive: true });
    await fs.writeFile(
      `${tmpDir}/household/player/config.yml`,
      'on_deck:\n  preempt_seconds: 99999\n  displace_to_queue: true\n',
    );

    const app = express();
    app.use('/api/v1/config', routerFor(`${tmpDir}/household`));
    const res = await request(app).get('/api/v1/config/player');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ on_deck: { preempt_seconds: 600, displace_to_queue: true }, adaptive_quality: LADDER_OFF });

    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('clamps preempt_seconds to 0 when negative', async () => {
    const fs = await import('node:fs/promises');
    const tmpDir = `/tmp/on-deck-test-${Date.now()}`;
    await fs.mkdir(`${tmpDir}/household/player`, { recursive: true });
    await fs.writeFile(
      `${tmpDir}/household/player/config.yml`,
      'on_deck:\n  preempt_seconds: -5\n  displace_to_queue: false\n',
    );

    const app = express();
    app.use('/api/v1/config', routerFor(`${tmpDir}/household`));
    const res = await request(app).get('/api/v1/config/player');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ on_deck: { preempt_seconds: 0, displace_to_queue: false }, adaptive_quality: LADDER_OFF });

    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('uses default preempt_seconds when value is non-numeric', async () => {
    const fs = await import('node:fs/promises');
    const tmpDir = `/tmp/on-deck-test-${Date.now()}`;
    await fs.mkdir(`${tmpDir}/household/player`, { recursive: true });
    await fs.writeFile(
      `${tmpDir}/household/player/config.yml`,
      'on_deck:\n  preempt_seconds: "not-a-number"\n  displace_to_queue: false\n',
    );

    const app = express();
    app.use('/api/v1/config', routerFor(`${tmpDir}/household`));
    const res = await request(app).get('/api/v1/config/player');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ on_deck: { preempt_seconds: 15, displace_to_queue: false }, adaptive_quality: LADDER_OFF });

    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('uses default displace_to_queue when value is non-boolean', async () => {
    const fs = await import('node:fs/promises');
    const tmpDir = `/tmp/on-deck-test-${Date.now()}`;
    await fs.mkdir(`${tmpDir}/household/player`, { recursive: true });
    await fs.writeFile(
      `${tmpDir}/household/player/config.yml`,
      'on_deck:\n  preempt_seconds: 10\n  displace_to_queue: "yes"\n',
    );

    const app = express();
    app.use('/api/v1/config', routerFor(`${tmpDir}/household`));
    const res = await request(app).get('/api/v1/config/player');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ on_deck: { preempt_seconds: 10, displace_to_queue: false }, adaptive_quality: LADDER_OFF });

    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('returns full defaults when on_deck block is missing', async () => {
    const fs = await import('node:fs/promises');
    const tmpDir = `/tmp/on-deck-test-${Date.now()}`;
    await fs.mkdir(`${tmpDir}/household/player`, { recursive: true });
    await fs.writeFile(
      `${tmpDir}/household/player/config.yml`,
      '# empty player config\nsome_other_key: 42\n',
    );

    const app = express();
    app.use('/api/v1/config', routerFor(`${tmpDir}/household`));
    const res = await request(app).get('/api/v1/config/player');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ on_deck: { preempt_seconds: 15, displace_to_queue: false }, adaptive_quality: LADDER_OFF });

    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('warns on load failure and returns defaults', async () => {
    const logger = makeLogger();
    const fs = await import('node:fs/promises');
    const tmpDir = `/tmp/on-deck-test-${Date.now()}`;
    await fs.mkdir(`${tmpDir}/household/player`, { recursive: true });
    // Write a directory where the file should be so loadYaml throws
    await fs.mkdir(`${tmpDir}/household/player/config.yml`, { recursive: true });

    const app = express();
    app.use('/api/v1/config', routerFor(`${tmpDir}/household`, logger));
    const res = await request(app).get('/api/v1/config/player');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ on_deck: { preempt_seconds: 15, displace_to_queue: false }, adaptive_quality: LADDER_OFF });
    expect(logger.warn).toHaveBeenCalledWith('config.player.load-failed', expect.objectContaining({ error: expect.anything() }));

    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('serves the automatic quality ladder policy (adaptive_quality), off unless enabled', async () => {
    const fs = await import('node:fs/promises');
    const tmpDir = `/tmp/ladder-test-${Date.now()}`;
    await fs.mkdir(`${tmpDir}/household/player`, { recursive: true });
    await fs.writeFile(`${tmpDir}/household/player/config.yml`,
      'adaptive_quality:\n  enabled: true\n  displays: [office-tv]\n  floor: "720"\n');
    const app = express();
    app.use('/api/v1/config', routerFor(`${tmpDir}/household`));
    const res = await request(app).get('/api/v1/config/player');
    expect(res.body.adaptive_quality).toMatchObject({ enabled: true, displays: ['office-tv'], floor: '720' });
    expect(res.body.adaptive_quality.rungs.map((r) => `${r.maxResolution}/${r.maxVideoBitrate}`)).toEqual(['1080/8000', '1080/4000', '720/4000']);
    await fs.rm(tmpDir, { recursive: true, force: true });
  });
});
