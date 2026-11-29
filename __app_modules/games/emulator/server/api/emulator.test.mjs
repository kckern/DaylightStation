// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import express from 'express';
import request from "../../../../../tests/_lib/memory-http/request.mjs";
import { Readable } from 'node:stream';
import { createEmulatorRouter } from "./emulator.mjs";
import { buildCatalog, resolveGameRules } from "../application/EmulatorCatalog.mjs";
import { EmulatorLibraryService } from "../application/EmulatorLibraryService.mjs";
import { EmulatorAccessPolicy, createPlayerVerification } from "../application/EmulatorAccessPolicy.mjs";
import { createHmac } from 'node:crypto';
import { createRomTickets as makeTickets } from "../application/romTickets.mjs";

const createRomTickets = ({ secret }) => makeTickets({ sign: (t) => createHmac('sha256', secret).update(t).digest('base64url') });

const NOOP_LOGGER = { warn() {}, info() {}, debug() {}, error() {} };

// Normalized cfg (as produced by loadEmulatorConfig).
function makeCfg() {
  return {
    systems: { gb: { core: 'gb', label: 'Game Boy' } },
    games: [
      {
        id: 'example-quest',
        system: 'gb',
        title: 'Example Quest',
        rom: 'roms/Example Quest (UE) [S][!].gb',
        save: 'saves/Example Quest (UE) [S][!].srm',
        boxart: 'cover.png',
        bezel: 'bezel.png',
        governance: { mode: 'credit', required_zone: 'warm', grace_seconds: 20, earn_rate: 1.5 },
        shader: 'dotmatrix',
        chrome: 'gb-bezel',
        presentation: {
          screen: { x: 29, y: 10, width: 41, height: 66 },
          hotspots: [{ id: 'speaker', action: 'volume', region: { x: 79, y: 64, width: 12, height: 22 } }],
          overlays: [{ id: 'hr', source: 'fitness.heart_rate', format: 'bpm', region: { x: 15, y: 43, width: 12, height: 16 } }],
        },
        watches: [{ id: 'in_battle', addr: 0xd057, size: 1 }],
        hooks: [{ on: 'in_battle', do: {} }],
      },
    ],
    defaults: { governance: {}, shader: null, chrome: null },
    users: {
      user_5: { governance: { required_zone: 'hot' } },
    },
    input: {
      keyboard: { up: 'ArrowUp', a: 'x' },
      controllers: [{ id: 'xbox', label: 'Xbox Wireless', match: 'Xbox|045e' }],
    },
  };
}

function enoent() {
  const e = new Error('not found');
  e.code = 'ENOENT';
  return e;
}

function resource(content, mimeType = 'application/octet-stream') {
  const bytes = Buffer.from(content);
  return {
    size: bytes.length,
    mimeType,
    open(range) {
      const start = range?.start ?? 0;
      const end = range?.end ?? bytes.length - 1;
      return Readable.from(bytes.subarray(start, end + 1));
    },
  };
}

function makeApp(overrides = {}) {
  // In-memory binary store for save/state round-trips.
  const store = new Map();
  const { emulatorResources: resourceOverrides = {}, ...routerOverrides } = overrides;
  const loadConfig = routerOverrides.loadConfig || (() => makeCfg());
  const keyFor = (type, key) => `${type}:${key.system}:${key.gameId}:${key.user}:${key.slot ?? ''}`;

  const emulatorResources = {
    getEngineResource: vi.fn((relPath) => {
      const engine = {
        'loader.js': resource('LOADER', 'text/javascript'),
        'cores/gambatte-wasm.data': resource('COREDATA'),
      };
      if (!engine[relPath]) throw enoent();
      return engine[relPath];
    }),
    getRomResource: vi.fn(() => resource('ROMBYTES')),
    getArtResource: vi.fn(() => resource('PNGDATA', 'image/png')),
    getSaveResource: vi.fn((key) => {
      const bytes = store.get(keyFor('save', key));
      if (!bytes) throw enoent();
      return resource(bytes);
    }),
    storeSaveArtifact: vi.fn(async (key, artifact) => {
      const chunks = [];
      for await (const chunk of artifact.chunks()) chunks.push(Buffer.from(chunk));
      store.set(keyFor('save', key), Buffer.concat(chunks));
    }),
    deleteSave: vi.fn(async (key) => store.delete(keyFor('save', key))),
    getStateResource: vi.fn((key) => {
      const bytes = store.get(keyFor('state', key));
      if (!bytes) throw enoent();
      return resource(bytes);
    }),
    storeStateArtifact: vi.fn(async (key, artifact) => {
      const chunks = [];
      for await (const chunk of artifact.chunks()) chunks.push(Buffer.from(chunk));
      store.set(keyFor('state', key), Buffer.concat(chunks));
    }),
    deleteState: vi.fn(async (key) => store.delete(keyFor('state', key))),
    listSaveUsers: vi.fn(({ gameId }) => {
      const rules = resolveGameRules(loadConfig(), gameId, null) ?? {};
      return (rules.saveMode ?? 'none') === 'none'
        ? []
        : (gameId === 'example-quest' ? ['user_5', 'user_4'] : []);
    }),
    ...resourceOverrides,
  };

  // Who is calling. Default: the garage screen, with every player's
  // fingerprint freshly verified there — the Fitness arcade as it plays today.
  const { caller = { screen: 'garage-tv' }, verified = () => true, ...depOverrides } = routerOverrides;
  const verification = { isVerified: (u) => verified(u), recordPlay: vi.fn(), recordScan: vi.fn() };
  const access = new EmulatorAccessPolicy({
    verification,
    effectScreens: () => ['garage-tv'],
    identityScreens: () => ['garage-tv'],
  });
  const deps = {
    logger: NOOP_LOGGER,
    emulatorResources,
    emulatorLibrary: new EmulatorLibraryService({ loadConfig, buildCatalog, resolveGameRules, logger: NOOP_LOGGER }),
    access,
    ...depOverrides,
  };

  const app = express();
  app.use((req, _res, next) => {
    if (caller?.user) req.user = { sub: caller.user };
    if (caller?.screen) req.screen = { id: caller.screen };
    next();
  });
  app.use('/api/v1/emulator', createEmulatorRouter(deps));
  return { app, deps, store, verification };
}

describe('createEmulatorRouter', () => {
  describe('GET /input/report-decoders', () => {
    it('serves only controllers with an address and a report_decoder, address upper-cased', async () => {
      const decoder = { att_handle: 31, buttons: { ButtonA: { byte: 0, mask: 16 } } };
      const cfg = makeCfg();
      cfg.input.controllers.push(
        { id: 'stick_pad', kind: 'remote', address: 'aa:bb:cc:00:00:03', report_decoder: decoder },
        { id: 'no_address', kind: 'remote', report_decoder: decoder },
        { id: 'plain_remote', kind: 'remote', address: 'AA:BB:CC:00:00:01' },
      );
      const { app } = makeApp({ loadConfig: () => cfg });
      const res = await request(app).get('/api/v1/emulator/input/report-decoders');
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ decoders: [{ id: 'stick_pad', address: 'AA:BB:CC:00:00:03', report_decoder: decoder }] });
    });

    it('is empty when input.yml has no controllers', async () => {
      const { app } = makeApp({ loadConfig: () => ({ ...makeCfg(), input: null }) });
      const res = await request(app).get('/api/v1/emulator/input/report-decoders');
      expect(res.body).toEqual({ decoders: [] });
    });
  });

  describe('GET /library', () => {
    it('returns systems and games with URLs', async () => {
      const { app } = makeApp();
      const res = await request(app).get('/api/v1/emulator/library');
      expect(res.status).toBe(200);
      expect(res.body.systems.gb.label).toBe('Game Boy');
      expect(res.body.games).toHaveLength(1);
      const g = res.body.games[0];
      expect(g.id).toBe('example-quest');
      expect(g.system).toBe('gb');
      expect(g.title).toBe('Example Quest');
      expect(g.shader).toBe('dotmatrix');
      expect(g.chrome).toBe('gb-bezel');
      expect(g.romUrl).toBe('/api/v1/emulator/rom/gb/example-quest');
      expect(g.coverUrl).toBe('/api/v1/emulator/art/gb/example-quest/cover');
      expect(g.bezelUrl).toBe('/api/v1/emulator/art/gb/example-quest/bezel');
      // No-user governance: game value
      expect(g.governance.required_zone).toBe('warm');
    });

    it('includes the bezel presentation (screen/hotspots/overlays)', async () => {
      const { app } = makeApp();
      const res = await request(app).get('/api/v1/emulator/library');
      const g = res.body.games[0];
      expect(g.presentation.screen).toEqual({ x: 29, y: 10, width: 41, height: 66 });
      expect(g.presentation.hotspots[0].id).toBe('speaker');
      expect(g.presentation.overlays[0].source).toBe('fitness.heart_rate');
    });

    it('includes the input config (keyboard + controllers)', async () => {
      const { app } = makeApp();
      const res = await request(app).get('/api/v1/emulator/library');
      expect(res.status).toBe(200);
      expect(res.body.input).toBeTruthy();
      expect(res.body.input.keyboard.up).toBe('ArrowUp');
      expect(res.body.input.controllers[0].id).toBe('xbox');
    });

    it('returns input:null when cfg has no input', async () => {
      const { app } = makeApp({
        loadConfig: () => ({ systems: { gb: { core: 'gb', label: 'Game Boy' } }, games: [], defaults: { governance: {}, shader: null, chrome: null }, users: {} }),
      });
      const res = await request(app).get('/api/v1/emulator/library');
      expect(res.status).toBe(200);
      expect(res.body.input).toBeNull();
    });

    it('applies per-user governance overlay with ?user=', async () => {
      const { app } = makeApp();
      const res = await request(app).get('/api/v1/emulator/library?user=user_5');
      expect(res.status).toBe(200);
      expect(res.body.games[0].governance.required_zone).toBe('hot');
    });

    it('carries native through to the game and keeps system native', async () => {
      const { app } = makeApp({
        loadConfig: () => {
          const cfg = makeCfg();
          cfg.systems.gb.native = { width: 160, height: 144 };
          cfg.games[0].native = { width: 240, height: 160 };
          return cfg;
        },
      });
      const res = await request(app).get('/api/v1/emulator/library');
      expect(res.status).toBe(200);
      expect(res.body.games[0].native).toEqual({ width: 240, height: 160 });
      expect(res.body.systems.gb.native).toEqual({ width: 160, height: 144 });
    });

    it('surfaces saveMode per game (default none)', async () => {
      const { app } = makeApp();
      const res = await request(app).get('/api/v1/emulator/library');
      expect(res.body.games[0].saveMode).toBe('none');
    });

    it('surfaces a per-game core override (null when unset)', async () => {
      const base = makeApp();
      const r1 = await request(base.app).get('/api/v1/emulator/library');
      expect(r1.body.games[0].core).toBeNull();
      const withCore = makeApp({
        loadConfig: () => {
          const cfg = makeCfg();
          cfg.games.push({ ...cfg.games[0], id: 'mk', title: 'Mario Kart', system: 'gb', core: 'gba', saveMode: 'none' });
          return cfg;
        },
      });
      const r2 = await request(withCore.app).get('/api/v1/emulator/library');
      expect(r2.body.games.find((g) => g.id === 'mk').core).toBe('gba');
    });

    it('includes resolved consoles (fallback: one tab per system)', async () => {
      const { app } = makeApp();
      const res = await request(app).get('/api/v1/emulator/library');
      expect(res.body.consoles).toEqual([{ system: 'gb', label: 'Game Boy', placeholder: false, logo: null }]);
    });

    it('passes configured consoles (real + blank placeholder) through', async () => {
      const { app } = makeApp({
        loadConfig: () => ({ ...makeCfg(), consoles: [{ system: 'gb' }, {}] }),
      });
      const res = await request(app).get('/api/v1/emulator/library');
      expect(res.body.consoles).toEqual([
        { system: 'gb', label: 'Game Boy', placeholder: false, logo: null },
        { system: null, label: null, placeholder: true, logo: null, comingSoon: false },
      ]);
    });

    it('includes settings in the library payload', async () => {
      const { app } = makeApp({
        loadConfig: () => ({ ...makeCfg(), settings: { autosaveSeconds: 15, idleRelockMinutes: 10, adminGate: true } }),
      });
      const res = await request(app).get('/api/v1/emulator/library');
      expect(res.body.settings).toEqual({ autosaveSeconds: 15, idleRelockMinutes: 10, adminGate: true });
    });
  });

  describe('GET /rom', () => {
    it('streams bytes 200', async () => {
      const { app } = makeApp();
      const res = await request(app).get('/api/v1/emulator/rom/gb/example-quest');
      expect(res.status).toBe(200);
      expect(res.body.toString()).toBe('ROMBYTES');
      expect(res.headers['cache-control']).toMatch(/immutable/);
    });

    it('404 on ENOENT', async () => {
      const { app } = makeApp({
        emulatorResources: { getRomResource: () => { throw enoent(); } },
      });
      const res = await request(app).get('/api/v1/emulator/rom/gb/example-quest');
      expect(res.status).toBe(404);
    });

    it('400 on unsafe system', async () => {
      const { app } = makeApp();
      const res = await request(app).get('/api/v1/emulator/rom/..%2Fetc/example-quest');
      expect(res.status).toBe(400);
    });

    it('honors Range → 206', async () => {
      const { app } = makeApp();
      const res = await request(app).get('/api/v1/emulator/rom/gb/example-quest').set('Range', 'bytes=0-2');
      expect(res.status).toBe(206);
      expect(res.headers['content-range']).toBe('bytes 0-2/8');
      expect(res.body.toString()).toBe('ROM');
    });
  });

  describe('GET /art/:kind', () => {
    it('serves cover with a moderate (non-immutable) cache so art can be swapped', async () => {
      const { app } = makeApp();
      const res = await request(app).get('/api/v1/emulator/art/gb/example-quest/cover');
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toMatch(/image\/png/);
      expect(res.headers['cache-control']).toMatch(/max-age/);
      expect(res.headers['cache-control']).not.toMatch(/immutable/);
    });

    it('400 on invalid kind', async () => {
      const { app } = makeApp();
      const res = await request(app).get('/api/v1/emulator/art/gb/example-quest/screenshot');
      expect(res.status).toBe(400);
    });
  });

  describe('saves', () => {
    it('PUT then GET round-trips identical bytes', async () => {
      const { app } = makeApp();
      const payload = Buffer.from([1, 2, 3, 4, 5]);
      const put = await request(app)
        .put('/api/v1/emulator/save/gb/example-quest?user=user_5')
        .set('Content-Type', 'application/octet-stream')
        .send(payload);
      expect(put.status).toBe(200);
      expect(put.body).toEqual({ ok: true, bytes: 5 });

      const get = await request(app).get('/api/v1/emulator/save/gb/example-quest?user=user_5');
      expect(get.status).toBe(200);
      expect(Buffer.from(get.body)).toEqual(payload);
    });

    it('GET ENOENT → 204', async () => {
      const { app } = makeApp();
      const res = await request(app).get('/api/v1/emulator/save/gb/example-quest?user=user_5');
      expect(res.status).toBe(204);
    });

    it('GET missing user → 400', async () => {
      const { app } = makeApp();
      const res = await request(app).get('/api/v1/emulator/save/gb/example-quest');
      expect(res.status).toBe(400);
    });

    it('PUT missing user → 400', async () => {
      const { app } = makeApp();
      const res = await request(app)
        .put('/api/v1/emulator/save/gb/example-quest')
        .set('Content-Type', 'application/octet-stream')
        .send(Buffer.from([1]));
      expect(res.status).toBe(400);
    });

    it('PUT empty body → 400', async () => {
      const { app } = makeApp();
      const res = await request(app)
        .put('/api/v1/emulator/save/gb/example-quest?user=user_5')
        .set('Content-Type', 'application/octet-stream')
        .send(Buffer.alloc(0));
      expect(res.status).toBe(400);
    });

    it('PUT unsafe user → 400', async () => {
      const { app } = makeApp();
      const res = await request(app)
        .put('/api/v1/emulator/save/gb/example-quest?user=..%2Fetc')
        .set('Content-Type', 'application/octet-stream')
        .send(Buffer.from([1]));
      expect(res.status).toBe(400);
    });

    it('DELETE erases the save (reset) and is idempotent', async () => {
      const { app } = makeApp();
      await request(app)
        .put('/api/v1/emulator/save/gb/example-quest?user=user_5')
        .set('Content-Type', 'application/octet-stream')
        .send(Buffer.from([1, 2, 3]));
      const del = await request(app).delete('/api/v1/emulator/save/gb/example-quest?user=user_5');
      expect(del.status).toBe(200);
      expect(del.body).toEqual({ ok: true });
      // gone now → GET 204
      const get = await request(app).get('/api/v1/emulator/save/gb/example-quest?user=user_5');
      expect(get.status).toBe(204);
      // second delete still ok (idempotent)
      const del2 = await request(app).delete('/api/v1/emulator/save/gb/example-quest?user=user_5');
      expect(del2.status).toBe(200);
    });

    it('DELETE missing user → 400', async () => {
      const { app } = makeApp();
      const res = await request(app).delete('/api/v1/emulator/save/gb/example-quest');
      expect(res.status).toBe(400);
    });

    it("PUT/DELETE of another player's owned save → 403", async () => {
      const refuse = () => { const e = new Error('belongs to user_5'); e.code = 'ESAVEOWNER'; throw e; };
      const { app } = makeApp({ emulatorResources: { storeSaveArtifact: vi.fn(refuse), deleteSave: vi.fn(refuse) } });
      const put = await request(app)
        .put('/api/v1/emulator/save/gb/example-quest?user=user_4')
        .set('Content-Type', 'application/octet-stream')
        .send(Buffer.from([1]));
      expect(put.status).toBe(403);
      const del = await request(app).delete('/api/v1/emulator/save/gb/example-quest?user=user_4');
      expect(del.status).toBe(403);
    });
  });

  describe('states', () => {
    it('PUT then GET round-trips with slot', async () => {
      const { app } = makeApp();
      const payload = Buffer.from([9, 8, 7]);
      const put = await request(app)
        .put('/api/v1/emulator/state/gb/example-quest/1?user=user_5')
        .set('Content-Type', 'application/octet-stream')
        .send(payload);
      expect(put.status).toBe(200);
      expect(put.body).toEqual({ ok: true, bytes: 3 });

      const get = await request(app).get('/api/v1/emulator/state/gb/example-quest/1?user=user_5');
      expect(get.status).toBe(200);
      expect(Buffer.from(get.body)).toEqual(payload);
    });

    it('GET ENOENT → 204', async () => {
      const { app } = makeApp();
      const res = await request(app).get('/api/v1/emulator/state/gb/example-quest/1?user=user_5');
      expect(res.status).toBe(204);
    });

    it('DELETE erases a state slot', async () => {
      const { app } = makeApp();
      await request(app)
        .put('/api/v1/emulator/state/gb/example-quest/auto?user=user_5')
        .set('Content-Type', 'application/octet-stream')
        .send(Buffer.from([5, 5]));
      const del = await request(app).delete('/api/v1/emulator/state/gb/example-quest/auto?user=user_5');
      expect(del.status).toBe(200);
      const get = await request(app).get('/api/v1/emulator/state/gb/example-quest/auto?user=user_5');
      expect(get.status).toBe(204);
    });
  });

  describe('GET /engine/*', () => {
    it('serves loader.js with text/javascript', async () => {
      const { app } = makeApp();
      const res = await request(app).get('/api/v1/emulator/engine/loader.js');
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toMatch(/text\/javascript/);
      expect(res.text).toBe('LOADER');
      expect(res.headers['cache-control']).toBeTruthy();
    });

    it('serves a nested core data file', async () => {
      const { app, deps } = makeApp();
      const res = await request(app).get('/api/v1/emulator/engine/cores/gambatte-wasm.data');
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toMatch(/application\/octet-stream/);
      expect(Buffer.from(res.body).toString()).toBe('COREDATA');
      expect(deps.emulatorResources.getEngineResource).toHaveBeenCalledWith('cores/gambatte-wasm.data');
    });

    it('400 on traversal segment', async () => {
      const { app } = makeApp();
      const res = await request(app).get('/api/v1/emulator/engine/..%2Fsecret');
      expect(res.status).toBe(400);
    });

    it('404 on missing file', async () => {
      const { app } = makeApp();
      const res = await request(app).get('/api/v1/emulator/engine/nope.js');
      expect(res.status).toBe(404);
    });
  });

  describe('GET /handheld', () => {
    const manifest = {
      runners: [{
        id: 'retroarch',
        apps: [{
          package: 'com.retroarch.aarch64', abi: 'arm64-v8a', version: '1.22.2',
          file: 'RetroArch_aarch64.apk', bytes: 12, sha256: 'ab'.repeat(32),
        }],
        settings: { video_driver: 'gl', config_save_on_exit: 'false' },
      }],
    };

    it('serves runners with download URLs and no file names or paths', async () => {
      const { app } = makeApp({ caller: null, emulatorResources: { getHandheldManifest: vi.fn(async () => manifest) } });
      const res = await request(app).get('/api/v1/emulator/handheld');
      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        runners: [{
          id: 'retroarch',
          apps: [{
            package: 'com.retroarch.aarch64', abi: 'arm64-v8a', version: '1.22.2',
            url: '/api/v1/emulator/handheld/files/retroarch/RetroArch_aarch64.apk',
            bytes: 12, sha256: 'ab'.repeat(32),
          }],
          settings: { video_driver: 'gl', config_save_on_exit: 'false' },
        }],
      });
    });

    it('is empty when nothing is configured', async () => {
      const { app } = makeApp({ emulatorResources: { getHandheldManifest: vi.fn(async () => ({ runners: [] })) } });
      const res = await request(app).get('/api/v1/emulator/handheld');
      expect(res.body).toEqual({ runners: [] });
    });

    it('500 when the manifest cannot be built', async () => {
      const { app } = makeApp({ emulatorResources: { getHandheldManifest: vi.fn(async () => { throw new Error('EIO'); }) } });
      const res = await request(app).get('/api/v1/emulator/handheld');
      expect(res.status).toBe(500);
    });
  });

  describe('GET /handheld/presentation/:runner', () => {
    const presentation = () => ({
      getHandheldPresentation: vi.fn(async ({ runner }) => (runner === 'retroarch'
        ? { files: [{ path: 'config/Genesis Plus GX/Genesis Plus GX.cfg', bytes: 3, sha256: 'ab'.repeat(32) }], viewports: { Snes9x: { custom_viewport_x: 0 } } }
        : null)),
      getHandheldPresentationFile: vi.fn(({ path: rel }) => {
        if (rel === 'config/Genesis Plus GX/Genesis Plus GX.cfg') return resource('CFG', 'text/plain');
        throw enoent();
      }),
    });

    it('lists the files with URLs and the viewports for the screen', async () => {
      const { app, deps } = makeApp({ caller: null, emulatorResources: presentation() });
      const res = await request(app).get('/api/v1/emulator/handheld/presentation/retroarch?w=2340&h=1080');
      expect(res.status).toBe(200);
      expect(res.body.files[0].url).toBe('/api/v1/emulator/handheld/presentation/retroarch/file?path=config%2FGenesis%20Plus%20GX%2FGenesis%20Plus%20GX.cfg');
      expect(res.body.viewports).toEqual({ Snes9x: { custom_viewport_x: 0 } });
      expect(deps.emulatorResources.getHandheldPresentation).toHaveBeenCalledWith({ runner: 'retroarch', width: 2340, height: 1080 });
    });

    it('400 without a sane screen size, 404 for a runner without one', async () => {
      const { app } = makeApp({ emulatorResources: presentation() });
      expect((await request(app).get('/api/v1/emulator/handheld/presentation/retroarch')).status).toBe(400);
      expect((await request(app).get('/api/v1/emulator/handheld/presentation/retroarch?w=10&h=1080')).status).toBe(400);
      expect((await request(app).get('/api/v1/emulator/handheld/presentation/other?w=2340&h=1080')).status).toBe(404);
    });

    it('serves one file by its listed path, 404 for anything else', async () => {
      const { app } = makeApp({ emulatorResources: presentation() });
      const ok = await request(app).get('/api/v1/emulator/handheld/presentation/retroarch/file?path=config%2FGenesis%20Plus%20GX%2FGenesis%20Plus%20GX.cfg');
      expect(ok.status).toBe(200);
      expect(ok.text).toBe('CFG');
      expect((await request(app).get('/api/v1/emulator/handheld/presentation/retroarch/file?path=..%2Fx')).status).toBe(404);
    });
  });

  describe('GET /handheld/files/:runner/:file', () => {
    const files = () => ({
      getHandheldFileResource: vi.fn(({ runner, file }) => {
        if (runner === 'retroarch' && file === 'RetroArch_aarch64.apk') {
          return resource('APKBYTES', 'application/vnd.android.package-archive');
        }
        throw enoent();
      }),
    });

    it('streams the file openly with length, APK type and a moderate cache', async () => {
      const { app, deps } = makeApp({ caller: null, emulatorResources: files() });
      const res = await request(app).get('/api/v1/emulator/handheld/files/retroarch/RetroArch_aarch64.apk');
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toBe('application/vnd.android.package-archive');
      expect(res.headers['content-length']).toBe('8');
      expect(res.headers['accept-ranges']).toBe('bytes');
      expect(res.headers['cache-control']).toBe('public, max-age=3600');
      expect(res.text).toBe('APKBYTES');
      expect(deps.emulatorResources.getHandheldFileResource).toHaveBeenCalledWith({ runner: 'retroarch', file: 'RetroArch_aarch64.apk' });
    });

    it('honors a Range request', async () => {
      const { app } = makeApp({ emulatorResources: files() });
      const res = await request(app).get('/api/v1/emulator/handheld/files/retroarch/RetroArch_aarch64.apk').set('Range', 'bytes=3-');
      expect(res.status).toBe(206);
      expect(res.headers['content-range']).toBe('bytes 3-7/8');
      expect(res.headers['content-length']).toBe('5');
      expect(res.text).toBe('BYTES');
    });

    it('404 when the file is missing', async () => {
      const { app } = makeApp({ emulatorResources: files() });
      const res = await request(app).get('/api/v1/emulator/handheld/files/retroarch/nope.apk');
      expect(res.status).toBe(404);
    });

    it('400 on unsafe segments', async () => {
      const { app, deps } = makeApp({ emulatorResources: files() });
      expect((await request(app).get('/api/v1/emulator/handheld/files/retroarch/..%2Fsecret.apk')).status).toBe(400);
      expect((await request(app).get('/api/v1/emulator/handheld/files/retro.arch/a.apk')).status).toBe(400);
      expect((await request(app).get('/api/v1/emulator/handheld/files/retroarch/a%20b.apk')).status).toBe(400);
      expect(deps.emulatorResources.getHandheldFileResource).not.toHaveBeenCalled();
    });
  });

  describe('GET /saves/:system/:gameId', () => {
    const batteryCfg = () => ({ ...makeCfg(), games: [{ ...makeCfg().games[0], saveMode: 'battery' }] });

    it('returns the saver list for a save-enabled game', async () => {
      const { app } = makeApp({ loadConfig: batteryCfg });
      const res = await request(app).get('/api/v1/emulator/saves/gb/example-quest');
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ users: ['user_5', 'user_4'] });
    });

    it('returns [] for a none-save game without scanning', async () => {
      const { app, deps } = makeApp({
        loadConfig: () => ({ ...makeCfg(), games: [{ id: 'tetris', system: 'gb', title: 'Tetris', saveMode: 'none' }] }),
      });
      const res = await request(app).get('/api/v1/emulator/saves/gb/tetris');
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ users: [] });
      expect(deps.emulatorResources.listSaveUsers).toHaveBeenCalledWith({ system: 'gb', gameId: 'tetris' });
    });

    it('400s on an unsafe segment', async () => {
      const { app } = makeApp();
      const res = await request(app).get('/api/v1/emulator/saves/gb/..%2Fetc');
      expect(res.status).toBe(400);
    });
  });

  describe('GET /library memory map', () => {
    it('serves a game\'s sidecar states, bindings and calibration to the browser', async () => {
      const cfg = makeCfg();
      cfg.games[0].states = { underground: { addr: 0xdfe9, type: 'flag', when: { equals: 4 } } };
      cfg.games[0].bindings = [{ on: 'underground', effect: 'underground_lights' }];
      cfg.games[0].calibration = { scratch: [0xc080, 0xdc80] };
      const { app } = makeApp({ loadConfig: () => cfg });
      const res = await request(app).get('/api/v1/emulator/library');
      const game = res.body.games.find((g) => g.id === 'example-quest');
      expect(game.states).toEqual(cfg.games[0].states);
      expect(game.bindings).toEqual(cfg.games[0].bindings);
      expect(game.calibration).toEqual({ scratch: [0xc080, 0xdc80] });
    });
  });

  describe('POST /effects/:effectId', () => {
    it('passes id, phase and game to the effect service', async () => {
      const effectService = { request: vi.fn(() => ({ ok: true, status: 'applying' })), getStatus: () => ({}) };
      const { app } = makeApp({ effectService });
      const res = await request(app).post('/api/v1/emulator/effects/underground_lights')
        .send({ phase: 'enter', game: 'super-mario-land', reason: 'state' });
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ ok: true, status: 'applying' });
      expect(effectService.request).toHaveBeenCalledWith('underground_lights', 'enter', { game: 'super-mario-land', reason: 'state' });
    });

    it('maps service refusals to HTTP statuses', async () => {
      const codes = { unknown_effect: 404, invalid_request: 400, unavailable: 503 };
      for (const [code, status] of Object.entries(codes)) {
        const effectService = { request: () => ({ ok: false, code, error: code }) };
        const { app } = makeApp({ effectService });
        const res = await request(app).post('/api/v1/emulator/effects/x').send({ phase: 'enter' });
        expect(res.status).toBe(status);
      }
    });

    it('503 when no effect service is wired', async () => {
      const { app } = makeApp({});
      const res = await request(app).post('/api/v1/emulator/effects/x').send({ phase: 'enter' });
      expect(res.status).toBe(503);
    });
  });

  describe('POST /bt/pair', () => {
    it('202 + requestId, calls publishBtPair once with default 30000ms', async () => {
      const publishBtPair = vi.fn();
      const makeRequestId = () => 'req-fixed';
      const { app } = makeApp({ publishBtPair, makeRequestId });

      const res = await request(app).post('/api/v1/emulator/bt/pair').send({});

      expect(res.status).toBe(202);
      expect(res.body).toEqual({ requestId: 'req-fixed' });
      expect(publishBtPair).toHaveBeenCalledTimes(1);
      expect(publishBtPair).toHaveBeenCalledWith({ requestId: 'req-fixed', durationMs: 30000 });
    });

    it('honors a provided durationMs', async () => {
      const publishBtPair = vi.fn();
      const makeRequestId = () => 'req-fixed';
      const { app } = makeApp({ publishBtPair, makeRequestId });

      const res = await request(app).post('/api/v1/emulator/bt/pair').send({ durationMs: 15000 });

      expect(res.status).toBe(202);
      expect(publishBtPair).toHaveBeenCalledWith({ requestId: 'req-fixed', durationMs: 15000 });
    });

    it('500 when the publisher throws', async () => {
      const publishBtPair = vi.fn(() => { throw new Error('bus down'); });
      const { app } = makeApp({ publishBtPair, makeRequestId: () => 'req-x' });

      const res = await request(app).post('/api/v1/emulator/bt/pair').send({});
      expect(res.status).toBe(500);
    });
  });
  // Who may fetch a ROM, run an effect and touch a save: the server decides
  // from the request's identity, never from what the page names.
  describe('access', () => {
    const tickets = () => createRomTickets({ secret: 'test-secret' });

    it('library: an anonymous caller gets plain ROM paths and is told it is not admitted', async () => {
      const { app } = makeApp({ caller: null, romTickets: tickets() });
      const res = await request(app).get('/api/v1/emulator/library');
      expect(res.status).toBe(200);
      expect(res.body.viewer).toEqual({ userId: null, screen: null, admitted: false });
      expect(res.body.games[0].romUrl).toBe('/api/v1/emulator/rom/gb/example-quest');
    });

    it('library: an admitted screen gets ticketed ROM URLs that work with no identity at all', async () => {
      const romTickets = tickets();
      const { app } = makeApp({ romTickets });
      const lib = await request(app).get('/api/v1/emulator/library');
      expect(lib.body.viewer).toEqual({ userId: null, screen: 'garage-tv', admitted: true });
      const romUrl = lib.body.games[0].romUrl;
      expect(romUrl).toMatch(/^\/api\/v1\/emulator\/rom\/gb\/example-quest\?t=\d+\.[A-Za-z0-9_-]{43}$/);
      // EmulatorJS's own fetch: no header, no cookie.
      const { app: bare } = makeApp({ caller: null, romTickets });
      const rom = await request(bare).get(romUrl);
      expect(rom.status).toBe(200);
      expect(rom.body.toString()).toBe('ROMBYTES');
    });

    it('rom: refused with no identity and no ticket, a forged ticket, or another game\'s ticket', async () => {
      const romTickets = tickets();
      const { app } = makeApp({ caller: null, romTickets });
      expect((await request(app).get('/api/v1/emulator/rom/gb/example-quest')).status).toBe(401);
      expect((await request(app).get('/api/v1/emulator/rom/gb/example-quest?t=9999999999.' + 'a'.repeat(43))).status).toBe(401);
      const other = romTickets.issue('gb', 'other-game');
      expect((await request(app).get(`/api/v1/emulator/rom/gb/example-quest?t=${other}`)).status).toBe(401);
      expect((await request(app).get(`/api/v1/emulator/rom/gb/example-quest?t=${romTickets.issue('gb', 'example-quest')}`)).status).toBe(200);
    });

    it('rom: a declared screen (the game tablet\'s app) and a signed-in person fetch without a ticket', async () => {
      expect((await request(makeApp({ caller: { screen: 'gametab' } }).app).get('/api/v1/emulator/rom/gb/example-quest')).status).toBe(200);
      expect((await request(makeApp({ caller: { user: 'user_5' } }).app).get('/api/v1/emulator/rom/gb/example-quest')).status).toBe(200);
    });

    it('effects: only a screen named in effects.yml `screens:` drives the lights', async () => {
      const cases = [
        [null, 401],
        [{ user: 'user_5' }, 403],
        [{ screen: 'livingroom-tv' }, 403],
        [{ screen: 'garage-tv' }, 200],
      ];
      for (const [caller, status] of cases) {
        const effectService = { request: vi.fn(() => ({ ok: true, status: 'applying' })) };
        const { app } = makeApp({ caller, effectService });
        const res = await request(app).post('/api/v1/emulator/effects/underground_lights').send({ phase: 'enter' });
        expect(res.status, JSON.stringify(caller)).toBe(status);
        expect(effectService.request).toHaveBeenCalledTimes(status === 200 ? 1 : 0);
        if (status !== 200) expect(res.body.code).toBe('effects_not_granted');
      }
    });

    it('effects status and bt pairing need an admitted caller', async () => {
      const { app } = makeApp({ caller: null, effectService: { request: vi.fn(), getStatus: () => ({}) }, publishBtPair: vi.fn() });
      expect((await request(app).get('/api/v1/emulator/effects')).status).toBe(401);
      expect((await request(app).post('/api/v1/emulator/bt/pair').send({})).status).toBe(401);
    });

    it('saves: anonymous play writes and reads nothing', async () => {
      const { app } = makeApp({ caller: null });
      const put = await request(app).put('/api/v1/emulator/save/gb/example-quest?user=user_5')
        .set('Content-Type', 'application/octet-stream').send(Buffer.from([1]));
      expect(put.status).toBe(401);
      expect(put.body.code).toBe('identity_required');
      expect((await request(app).get('/api/v1/emulator/save/gb/example-quest?user=user_5')).status).toBe(401);
      expect((await request(app).get('/api/v1/emulator/saves/gb/example-quest')).status).toBe(401);
    });

    it('saves: a signed-in person writes their own saves and no one else\'s; ?user= may be left out', async () => {
      const { app, store } = makeApp({ caller: { user: 'User_5' } });
      const own = await request(app).put('/api/v1/emulator/save/gb/example-quest')
        .set('Content-Type', 'application/octet-stream').send(Buffer.from([7]));
      expect(own.status).toBe(200);
      expect([...store.keys()]).toEqual(['save:gb:example-quest:user_5:']);
      const theirs = await request(app).put('/api/v1/emulator/save/gb/example-quest?user=user_4')
        .set('Content-Type', 'application/octet-stream').send(Buffer.from([7]));
      expect(theirs.status).toBe(403);
      expect(theirs.body.code).toBe('save_identity_mismatch');
    });

    it('saves: a fingerprint screen writes only for a player the reader verified, and each save keeps the window open', async () => {
      const { app, verification } = makeApp({ verified: (u) => u === 'user_5' });
      const ok = await request(app).put('/api/v1/emulator/save/gb/example-quest?user=user_5')
        .set('Content-Type', 'application/octet-stream').send(Buffer.from([1]));
      expect(ok.status).toBe(200);
      expect(verification.recordPlay).toHaveBeenCalledWith('user_5');
      const not = await request(app).put('/api/v1/emulator/save/gb/example-quest?user=user_4')
        .set('Content-Type', 'application/octet-stream').send(Buffer.from([1]));
      expect(not.status).toBe(403);
      expect(not.body.code).toBe('identity_not_verified');
    });

    it('saves: a declared screen without a fingerprint reader writes for no one', async () => {
      const { app } = makeApp({ caller: { screen: 'livingroom-tv' } });
      const res = await request(app).put('/api/v1/emulator/save/gb/example-quest?user=user_5')
        .set('Content-Type', 'application/octet-stream').send(Buffer.from([1]));
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('identity_not_verified');
    });

    it('checkpoints follow the same rule as saves', async () => {
      const checkpointService = { read: vi.fn(async () => ({ head: null })) };
      const anon = makeApp({ caller: null, checkpointService });
      expect((await request(anon.app).get('/api/v1/emulator/checkpoint/gb/example-quest?user=user_5')).status).toBe(401);
      const mine = makeApp({ caller: { user: 'user_5' }, checkpointService });
      expect((await request(mine.app).get('/api/v1/emulator/checkpoint/gb/example-quest?user=user_4')).status).toBe(403);
      const ok = await request(mine.app).get('/api/v1/emulator/checkpoint/gb/example-quest');
      expect(ok.status).toBe(200);
      expect(checkpointService.read).toHaveBeenCalledWith({ system: 'gb', gameId: 'example-quest', user: 'user_5' }, { variant: undefined });
    });
  });
});
