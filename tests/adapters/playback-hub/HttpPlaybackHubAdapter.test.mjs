// @vitest-environment node
/**
 * HttpPlaybackHubAdapter — retained HTTP contract cases over its injected client port.
 *
 * Creates a fresh serialized in-memory dispatcher per test so each handler can be
 * tailored independently. Each test asserts a single behavior (happy path,
 * timeout, 409 contention, 500 error, body shape).
 *
 * The `@vitest-environment node` pragma at the top is REQUIRED — the project's
 * default env is happy-dom, which intercepts global `fetch` and performs CORS
 * preflight (OPTIONS) requests, breaking our raw node:http server tests.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { listenWith } from '../../_lib/memory-http/playback-hub-memory-transport.mjs';

import { HttpPlaybackHubAdapter } from "../../../__app_modules/media/media/server/adapters/playback-hub/HttpPlaybackHubAdapter.mjs";
import { SlotStatus } from "../../../__app_modules/media/media/server/domain/playback-hub/value-objects/SlotStatus.mjs";
import { CommandResult } from "../../../__app_modules/media/media/server/domain/playback-hub/value-objects/CommandResult.mjs";
import { PlayCommand } from "../../../__app_modules/media/media/server/domain/playback-hub/value-objects/PlayCommand.mjs";
import { QueueRef } from "../../../__app_modules/media/media/server/domain/playback-hub/value-objects/QueueRef.mjs";
import { HubDevice } from "../../../__app_modules/media/media/server/domain/playback-hub/entities/HubDevice.mjs";
import { SlotPosition } from "../../../__app_modules/media/media/server/domain/playback-hub/value-objects/SlotPosition.mjs";
import { SlotColor } from "../../../__app_modules/media/media/server/domain/playback-hub/value-objects/SlotColor.mjs";
import { SlotClass } from "../../../__app_modules/media/media/server/domain/playback-hub/value-objects/SlotClass.mjs";
import { InfrastructureError } from '../../../__backend/src/0_system/utils/errors/InfrastructureError.mjs';

/**
 * Build a HubDevice for a given color/class combo. Uses defaults for fields
 * that don't matter to the gateway tests.
 */
function makeDevice(color, { cls = 'private', haEntityId = null, position = 1 } = {}) {
  return new HubDevice({
    position: new SlotPosition(position),
    color: new SlotColor(color),
    mac: `00:00:00:00:00:0${position}`,
    class: new SlotClass(cls),
    haEntityId,
    haTurnOffOnStop: false
  });
}

/**
 * The fixture helper preserves handler/body/deadline behavior without listeners.
 */

describe('HttpPlaybackHubAdapter', () => {
  let server;
  let adapter;

  afterEach(async () => {
    if (server) {
      await new Promise(resolve => server.close(resolve));
      server = null;
    }
  });

  // -----------------------------------------------------------------------
  // getStatus
  // -----------------------------------------------------------------------

  describe('getStatus', () => {
    it('maps hub JSON array to SlotStatus[]', async () => {
      const payload = [
        {
          slot: 1, position: 1, color: 'red',
          bt_connected: true, paused: false,
          now_playing: { queue: { source: 'plex', id: '670208' } },
          volume: 45, playlist_pos: 12, playlist_count: 30,
          armed_source: null
        },
        {
          slot: 2, position: 2, color: 'yellow',
          bt_connected: false, paused: true,
          now_playing: null,
          volume: 60, playlist_pos: 0, playlist_count: 0,
          armed_source: 'api'
        }
      ];
      const listening = await listenWith((req, res) => {
        expect(req.method).toBe('GET');
        expect(req.url).toBe('/api/status');
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify(payload));
      });
      server = listening.server;
      adapter = new HttpPlaybackHubAdapter({ httpClient: server?.httpClient, baseUrl: `http://127.0.0.1:${listening.port}` });
      const result = await adapter.getStatus();
      expect(result).toHaveLength(2);
      expect(result[0]).toBeInstanceOf(SlotStatus);
      expect(result[0].color).toBe('red');
      expect(result[0].bt_connected).toBe(true);
      expect(result[1].color).toBe('yellow');
      expect(result[1].armed_source).toBe('api');
    });

    it('throws InfrastructureError on 500', async () => {
      const listening = await listenWith((req, res) => {
        res.statusCode = 500;
        res.end('boom');
      });
      server = listening.server;
      adapter = new HttpPlaybackHubAdapter({ httpClient: server?.httpClient, baseUrl: `http://127.0.0.1:${listening.port}` });
      await expect(adapter.getStatus()).rejects.toThrow(InfrastructureError);
    });

    it('throws InfrastructureError on timeout', async () => {
      const listening = await listenWith(() => {
        // never respond — let the AbortController fire
      });
      server = listening.server;
      adapter = new HttpPlaybackHubAdapter({ httpClient: server?.httpClient,
        baseUrl: `http://127.0.0.1:${listening.port}`,
        requestTimeoutSec: 0.1
      });
      const err = await adapter.getStatus().then(() => null, e => e);
      expect(err).toBeInstanceOf(InfrastructureError);
      expect(String(err.message).toLowerCase()).toContain('timeout');
    });

    it('throws InfrastructureError on network error (unreachable port)', async () => {
      // Close the fixture transport; the injected client reports a connection error.
      // This preserves adapter error mapping without asserting a kernel refusal.
      const tmp = await listenWith(() => {});
      const port = tmp.port;
      await new Promise(r => tmp.server.close(r));
      adapter = new HttpPlaybackHubAdapter({
        baseUrl: `http://127.0.0.1:${port}`,
        httpClient: tmp.httpClient,
        requestTimeoutSec: 2
      });
      await expect(adapter.getStatus()).rejects.toThrow(InfrastructureError);
    });
  });

  // -----------------------------------------------------------------------
  // sendCommand — body shape
  // -----------------------------------------------------------------------

  describe('sendCommand body shape', () => {
    it('POSTs to /api/play with the expected JSON shape', async () => {
      let captured = null;
      const listening = await listenWith((req, res) => {
        expect(req.method).toBe('POST');
        expect(req.url).toBe('/api/play');
        let body = '';
        req.on('data', chunk => { body += chunk; });
        req.on('end', () => {
          captured = JSON.parse(body);
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ ok: true, applied: ['red'], skipped: [] }));
        });
      });
      server = listening.server;
      adapter = new HttpPlaybackHubAdapter({ httpClient: server?.httpClient, baseUrl: `http://127.0.0.1:${listening.port}` });
      const cmd = new PlayCommand({
        action: 'play',
        queue: QueueRef.parse('plex:670208'),
        volume: 45,
        durationMin: 30
      });
      await adapter.sendCommand(cmd, [makeDevice('red')]);
      expect(captured).toEqual({
        action: 'play',
        target: 'red',
        content_id: '670208',
        volume: 45,
        duration_min: 30
      });
    });

    it('comma-joins multiple targets and omits optional fields when null', async () => {
      let captured = null;
      const listening = await listenWith((req, res) => {
        let body = '';
        req.on('data', c => { body += c; });
        req.on('end', () => {
          captured = JSON.parse(body);
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ ok: true, applied: ['red', 'yellow'], skipped: [] }));
        });
      });
      server = listening.server;
      adapter = new HttpPlaybackHubAdapter({ httpClient: server?.httpClient, baseUrl: `http://127.0.0.1:${listening.port}` });
      const cmd = new PlayCommand({ action: 'pause' });
      await adapter.sendCommand(cmd, [makeDevice('red'), makeDevice('yellow', { position: 2 })]);
      expect(captured.action).toBe('pause');
      expect(captured.target).toBe('red,yellow');
      expect(captured.content_id).toBeUndefined();
      expect(captured.volume).toBeUndefined();
      expect(captured.duration_min).toBeUndefined();
    });

    it('keeps non-plex queue ids prefixed but strips plex: prefix', async () => {
      let captured = null;
      const listening = await listenWith((req, res) => {
        let body = '';
        req.on('data', c => { body += c; });
        req.on('end', () => {
          captured = JSON.parse(body);
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ ok: true, applied: ['red'], skipped: [] }));
        });
      });
      server = listening.server;
      adapter = new HttpPlaybackHubAdapter({ httpClient: server?.httpClient, baseUrl: `http://127.0.0.1:${listening.port}` });
      const cmd = new PlayCommand({
        action: 'play',
        queue: new QueueRef({ source: 'spotify', id: 'track123' })
      });
      await adapter.sendCommand(cmd, [makeDevice('red')]);
      expect(captured.content_id).toBe('spotify:track123');
    });
  });

  // -----------------------------------------------------------------------
  // sendCommand — response handling
  // -----------------------------------------------------------------------

  describe('sendCommand response handling', () => {
    it('returns CommandResult.applied for 200 OK with applied colors', async () => {
      const listening = await listenWith((req, res) => {
        let body = '';
        req.on('data', c => { body += c; });
        req.on('end', () => {
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ ok: true, applied: ['red'], skipped: [] }));
        });
      });
      server = listening.server;
      adapter = new HttpPlaybackHubAdapter({ httpClient: server?.httpClient, baseUrl: `http://127.0.0.1:${listening.port}` });
      const cmd = new PlayCommand({ action: 'pause' });
      const result = await adapter.sendCommand(cmd, [makeDevice('red')]);
      expect(result).toBeInstanceOf(CommandResult);
      expect(result.applied).toEqual(['red']);
      expect(result.skipped).toEqual([]);
    });

    it('handles legacy numeric-count response shape (applied:N, skipped:N)', async () => {
      // Today's hub returns applied/skipped as counts; the adapter falls back
      // to treating the request's targets as applied when count > 0.
      const listening = await listenWith((req, res) => {
        let body = '';
        req.on('data', c => { body += c; });
        req.on('end', () => {
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ ok: true, action: 'pause', applied: 1, skipped: 0 }));
        });
      });
      server = listening.server;
      adapter = new HttpPlaybackHubAdapter({ httpClient: server?.httpClient, baseUrl: `http://127.0.0.1:${listening.port}` });
      const cmd = new PlayCommand({ action: 'pause' });
      const result = await adapter.sendCommand(cmd, [makeDevice('red')]);
      expect(result.applied).toEqual(['red']);
      expect(result.skipped).toEqual([]);
    });

    it('legacy numeric skipped > 0 → maps targets to skipped[failed]', async () => {
      const listening = await listenWith((req, res) => {
        let body = '';
        req.on('data', c => { body += c; });
        req.on('end', () => {
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ ok: true, action: 'pause', applied: 0, skipped: 1 }));
        });
      });
      server = listening.server;
      adapter = new HttpPlaybackHubAdapter({ httpClient: server?.httpClient, baseUrl: `http://127.0.0.1:${listening.port}` });
      const cmd = new PlayCommand({ action: 'pause' });
      const result = await adapter.sendCommand(cmd, [makeDevice('red')]);
      expect(result.applied).toEqual([]);
      expect(result.skipped).toEqual([{ color: 'red', reason: 'failed' }]);
    });

    it('409 maps to skipped[reason:contention] without throwing', async () => {
      const listening = await listenWith((req, res) => {
        let body = '';
        req.on('data', c => { body += c; });
        req.on('end', () => {
          res.statusCode = 409;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ ok: false, error: 'another command in flight' }));
        });
      });
      server = listening.server;
      adapter = new HttpPlaybackHubAdapter({ httpClient: server?.httpClient, baseUrl: `http://127.0.0.1:${listening.port}` });
      const cmd = new PlayCommand({ action: 'pause' });
      const result = await adapter.sendCommand(cmd, [makeDevice('red'), makeDevice('yellow', { position: 2 })]);
      expect(result).toBeInstanceOf(CommandResult);
      expect(result.applied).toEqual([]);
      expect(result.skipped).toEqual([
        { color: 'red', reason: 'contention' },
        { color: 'yellow', reason: 'contention' }
      ]);
    });

    it('500 throws InfrastructureError (NOT swallowed as skipped)', async () => {
      const listening = await listenWith((req, res) => {
        let body = '';
        req.on('data', c => { body += c; });
        req.on('end', () => {
          res.statusCode = 500;
          res.end('explosion');
        });
      });
      server = listening.server;
      adapter = new HttpPlaybackHubAdapter({ httpClient: server?.httpClient, baseUrl: `http://127.0.0.1:${listening.port}` });
      const cmd = new PlayCommand({ action: 'pause' });
      await expect(adapter.sendCommand(cmd, [makeDevice('red')])).rejects.toThrow(InfrastructureError);
    });

    it('400 from hub throws InfrastructureError', async () => {
      const listening = await listenWith((req, res) => {
        let body = '';
        req.on('data', c => { body += c; });
        req.on('end', () => {
          res.statusCode = 400;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ ok: false, error: 'malformed' }));
        });
      });
      server = listening.server;
      adapter = new HttpPlaybackHubAdapter({ httpClient: server?.httpClient, baseUrl: `http://127.0.0.1:${listening.port}` });
      const cmd = new PlayCommand({ action: 'pause' });
      await expect(adapter.sendCommand(cmd, [makeDevice('red')])).rejects.toThrow(InfrastructureError);
    });

    it('timeout on /api/play throws InfrastructureError with timeout message', async () => {
      const listening = await listenWith(() => { /* hang */ });
      server = listening.server;
      adapter = new HttpPlaybackHubAdapter({ httpClient: server?.httpClient,
        baseUrl: `http://127.0.0.1:${listening.port}`,
        requestTimeoutSec: 0.1,
        commandTimeoutSec: 0.1
      });
      const cmd = new PlayCommand({ action: 'pause' });
      const err = await adapter.sendCommand(cmd, [makeDevice('red')]).then(() => null, e => e);
      expect(err).toBeInstanceOf(InfrastructureError);
      expect(String(err.message).toLowerCase()).toContain('timeout');
    });

    it('maps unknown reason strings to failed', async () => {
      const listening = await listenWith((req, res) => {
        let body = '';
        req.on('data', c => { body += c; });
        req.on('end', () => {
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({
            ok: true,
            applied: [],
            skipped: [{ color: 'red', reason: 'no-such-reason' }]
          }));
        });
      });
      server = listening.server;
      adapter = new HttpPlaybackHubAdapter({ httpClient: server?.httpClient, baseUrl: `http://127.0.0.1:${listening.port}` });
      const cmd = new PlayCommand({ action: 'pause' });
      const result = await adapter.sendCommand(cmd, [makeDevice('red')]);
      expect(result.skipped).toEqual([{ color: 'red', reason: 'failed' }]);
    });
  });

  // -----------------------------------------------------------------------
  // verifyAudio
  // -----------------------------------------------------------------------

  describe('play answers from a current hub (skip reasons, shuffle/start)', () => {
    const hub = (status, payload, seen = {}) => listenWith((req, res) => {
      let body = '';
      req.on('data', c => { body += c; });
      req.on('end', () => {
        seen.body = body ? JSON.parse(body) : null;
        res.statusCode = status;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify(payload));
      });
    });
    const answer = (applied, skipped) => ({
      ok: true, action: 'pause', applied, skipped,
      applied_count: applied.length, skipped_count: skipped.length
    });
    const notPlaying = { color: 'red', reason: 'not_playing', message: "Red isn't playing anything to pause." };

    it('200 carries applied colors and skipped {color, reason, message}', async () => {
      const listening = await hub(200, answer(['blue'], [notPlaying]));
      server = listening.server;
      adapter = new HttpPlaybackHubAdapter({ httpClient: server.httpClient, baseUrl: 'http://hub' });
      const result = await adapter.sendCommand(new PlayCommand({ action: 'pause' }), [makeDevice('red'), makeDevice('blue', { position: 2 })]);
      expect(result.applied).toEqual(['blue']);
      expect(result.skipped).toEqual([notPlaying]);
    });

    it('409 with the lists is read, not mapped to contention', async () => {
      const listening = await hub(409, answer([], [notPlaying]));
      server = listening.server;
      adapter = new HttpPlaybackHubAdapter({ httpClient: server.httpClient, baseUrl: 'http://hub' });
      const result = await adapter.sendCommand(new PlayCommand({ action: 'pause' }), [makeDevice('red')]);
      expect(result.applied).toEqual([]);
      expect(result.skipped).toEqual([notPlaying]);
    });

    it('404 with the lists → unknown_target skips, not a throw', async () => {
      const unknown = { color: 'red', reason: 'unknown_target', message: 'No speaker is called red.' };
      const listening = await hub(404, answer([], [unknown]));
      server = listening.server;
      adapter = new HttpPlaybackHubAdapter({ httpClient: server.httpClient, baseUrl: 'http://hub' });
      const result = await adapter.sendCommand(new PlayCommand({ action: 'pause' }), [makeDevice('red')]);
      expect(result.skipped).toEqual([unknown]);
    });

    it('404 without the lists still throws HUB_HTTP_ERROR', async () => {
      const listening = await hub(404, { error: 'nope' });
      server = listening.server;
      adapter = new HttpPlaybackHubAdapter({ httpClient: server.httpClient, baseUrl: 'http://hub' });
      await expect(adapter.sendCommand(new PlayCommand({ action: 'pause' }), [makeDevice('red')]))
        .rejects.toMatchObject({ code: 'HUB_HTTP_ERROR' });
    });

    it('old hub: 500 on a skip with a counts body throws HUB_HTTP_ERROR (no crash)', async () => {
      const listening = await hub(500, { ok: true, action: 'pause', applied: 0, skipped: 1, error: 'command failed' });
      server = listening.server;
      adapter = new HttpPlaybackHubAdapter({ httpClient: server.httpClient, baseUrl: 'http://hub' });
      await expect(adapter.sendCommand(new PlayCommand({ action: 'pause' }), [makeDevice('red')]))
        .rejects.toMatchObject({ name: 'InfrastructureError', code: 'HUB_HTTP_ERROR' });
    });

    it('sends shuffle and start when present', async () => {
      const seen = {};
      const listening = await hub(200, answer(['red'], []), seen);
      server = listening.server;
      adapter = new HttpPlaybackHubAdapter({ httpClient: server.httpClient, baseUrl: 'http://hub' });
      await adapter.sendCommand(new PlayCommand({
        action: 'play', queue: QueueRef.parse('plex:582033'), shuffle: false, start: 'plex:582034'
      }), [makeDevice('red')]);
      expect(seen.body).toEqual({ action: 'play', target: 'red', content_id: '582033', shuffle: false, start: 'plex:582034' });
    });

    it('omits shuffle and start when absent', async () => {
      const seen = {};
      const listening = await hub(200, answer(['red'], []), seen);
      server = listening.server;
      adapter = new HttpPlaybackHubAdapter({ httpClient: server.httpClient, baseUrl: 'http://hub' });
      await adapter.sendCommand(new PlayCommand({ action: 'play', queue: QueueRef.parse('plex:1') }), [makeDevice('red')]);
      expect(seen.body).not.toHaveProperty('shuffle');
      expect(seen.body).not.toHaveProperty('start');
    });
  });

  describe('timeouts', () => {
    const slowHub = (ms) => listenWith((req, res) => {
      req.on('data', () => {});
      req.on('end', () => setTimeout(() => {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify(req.url === '/api/play'
          ? { ok: true, action: 'stop', applied: ['red'], skipped: [], applied_count: 1, skipped_count: 0 }
          : []));
      }, ms));
    });

    it('commands get commandTimeoutSec, longer than a status read', async () => {
      const listening = await slowHub(300);
      server = listening.server;
      adapter = new HttpPlaybackHubAdapter({
        httpClient: server.httpClient, baseUrl: 'http://hub', requestTimeoutSec: 0.1, commandTimeoutSec: 2
      });
      const result = await adapter.sendCommand(new PlayCommand({ action: 'stop' }), [makeDevice('red')]);
      expect(result.applied).toEqual(['red']);
      await expect(adapter.getStatus()).rejects.toMatchObject({ code: 'HUB_TIMEOUT' });
    });

    it('rejects a non-positive commandTimeoutSec', () => {
      expect(() => new HttpPlaybackHubAdapter({ baseUrl: 'http://hub', commandTimeoutSec: 0 })).toThrow(InfrastructureError);
    });
  });

  describe('features', () => {
    const STATUS = [{ slot: 1, color: 'red', bt_connected: true, paused: false }];
    const routed = (routes, hits) => listenWith((req, res) => {
      hits.push(req.url);
      const [status, payload] = routes[req.url] ?? [404, { error: 'not found' }];
      res.statusCode = status;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(payload));
    });

    it('empty until seen', () => {
      adapter = new HttpPlaybackHubAdapter({ baseUrl: 'http://hub', httpClient: { requestRaw: async () => { throw new Error('unused'); } } });
      expect(adapter.features).toEqual([]);
    });

    it('bare-array status → fetches /api/features once, cached for 5 minutes', async () => {
      const hits = [];
      let now = 1_000_000;
      const listening = await routed({
        '/api/status': [200, STATUS],
        '/api/features': [200, { features: ['shuffle', 'start', 'skip_reasons', 'fast_play'] }]
      }, hits);
      server = listening.server;
      adapter = new HttpPlaybackHubAdapter({ httpClient: server.httpClient, baseUrl: 'http://hub', now: () => now });
      await adapter.getStatus();
      expect(adapter.features).toEqual(['shuffle', 'start', 'skip_reasons', 'fast_play']);
      await adapter.getStatus();
      expect(hits.filter(h => h === '/api/features')).toHaveLength(1);
      now += 5 * 60 * 1000;
      await adapter.getStatus();
      expect(hits.filter(h => h === '/api/features')).toHaveLength(2);
    });

    it('a hub without /api/features (404) → no features, status still read', async () => {
      const hits = [];
      const listening = await routed({ '/api/status': [200, STATUS] }, hits);
      server = listening.server;
      adapter = new HttpPlaybackHubAdapter({ httpClient: server.httpClient, baseUrl: 'http://hub' });
      const slots = await adapter.getStatus();
      expect(slots).toHaveLength(1);
      expect(adapter.features).toEqual([]);
    });

    it('status body carrying features inline is read without /api/features', async () => {
      const hits = [];
      const listening = await routed({ '/api/status': [200, { slots: STATUS, features: ['shuffle'] }] }, hits);
      server = listening.server;
      adapter = new HttpPlaybackHubAdapter({ httpClient: server.httpClient, baseUrl: 'http://hub' });
      const slots = await adapter.getStatus();
      expect(slots).toHaveLength(1);
      expect(adapter.features).toEqual(['shuffle']);
      expect(hits).toEqual(['/api/status']);
    });
  });

  describe('verifyAudio', () => {
    it('GETs /api/verify/<color> and returns the parsed body', async () => {
      let receivedPath = null;
      const listening = await listenWith((req, res) => {
        receivedPath = req.url;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({
          color: 'white',
          sink: 'bluez_output.AA_BB_CC_00_32_01.1',
          peak_dbfs: -3.2,
          audio_flowing: true,
          sampled_ms: 500,
          bt_connected: true,
        }));
      });
      server = listening.server;
      adapter = new HttpPlaybackHubAdapter({ httpClient: server?.httpClient, baseUrl: `http://127.0.0.1:${listening.port}` });
      const result = await adapter.verifyAudio('white');
      expect(receivedPath).toBe('/api/verify/white');
      expect(result.audio_flowing).toBe(true);
      expect(result.peak_dbfs).toBe(-3.2);
      expect(result.bt_connected).toBe(true);
    });

    it('URL-encodes the color path segment', async () => {
      let receivedPath = null;
      const listening = await listenWith((req, res) => {
        receivedPath = req.url;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({
          color: 'weird color', sink: '', peak_dbfs: null,
          audio_flowing: false, sampled_ms: 0, bt_connected: false,
        }));
      });
      server = listening.server;
      adapter = new HttpPlaybackHubAdapter({ httpClient: server?.httpClient, baseUrl: `http://127.0.0.1:${listening.port}` });
      await adapter.verifyAudio('weird color');
      expect(receivedPath).toBe('/api/verify/weird%20color');
    });

    it('404 from hub → throws InfrastructureError(HUB_HTTP_ERROR)', async () => {
      const listening = await listenWith((_req, res) => {
        res.statusCode = 404;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ ok: false, error: 'unknown color' }));
      });
      server = listening.server;
      adapter = new HttpPlaybackHubAdapter({ httpClient: server?.httpClient, baseUrl: `http://127.0.0.1:${listening.port}` });
      await expect(adapter.verifyAudio('orange')).rejects.toThrow(InfrastructureError);
    });

    it('non-JSON response body → throws InfrastructureError(HUB_BAD_RESPONSE)', async () => {
      const listening = await listenWith((_req, res) => {
        res.setHeader('Content-Type', 'text/plain');
        res.end('not-json');
      });
      server = listening.server;
      adapter = new HttpPlaybackHubAdapter({ httpClient: server?.httpClient, baseUrl: `http://127.0.0.1:${listening.port}` });
      await expect(adapter.verifyAudio('red')).rejects.toThrow(/HUB_BAD_RESPONSE|expected JSON/);
    });
  });

  // -----------------------------------------------------------------------
  // fixSlot + status words
  // -----------------------------------------------------------------------

  describe('fixSlot', () => {
    it('POSTs /api/fix/<color> and returns the hub\'s one-line result', async () => {
      let received = null;
      const listening = await listenWith((req, res) => {
        received = `${req.method} ${req.url}`;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ ok: false, code: 'absent', slot: 3, color: 'green',
          result: "Couldn't reach the speaker (speaker didn't answer) — switch it on" }));
      });
      server = listening.server;
      adapter = new HttpPlaybackHubAdapter({ httpClient: server?.httpClient, baseUrl: `http://127.0.0.1:${listening.port}` });
      const out = await adapter.fixSlot('green');
      expect(received).toBe('POST /api/fix/green');
      expect(out.code).toBe('absent');
      expect(out.result).toMatch(/^Couldn't reach the speaker/);
    });

    it('a 404 carrying a result line is returned, not thrown', async () => {
      const listening = await listenWith((_req, res) => {
        res.statusCode = 404;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ ok: false, result: 'No slot called orange.' }));
      });
      server = listening.server;
      adapter = new HttpPlaybackHubAdapter({ httpClient: server?.httpClient, baseUrl: `http://127.0.0.1:${listening.port}` });
      expect((await adapter.fixSlot('orange')).result).toBe('No slot called orange.');
    });

    it('a 500 without a result line throws InfrastructureError', async () => {
      const listening = await listenWith((_req, res) => { res.statusCode = 500; res.end(''); });
      server = listening.server;
      adapter = new HttpPlaybackHubAdapter({ httpClient: server?.httpClient, baseUrl: `http://127.0.0.1:${listening.port}` });
      await expect(adapter.fixSlot('red')).rejects.toThrow(InfrastructureError);
    });
  });

  // -----------------------------------------------------------------------
  // Constructor validation
  // -----------------------------------------------------------------------

  describe('constructor', () => {
    it('requires a baseUrl', () => {
      expect(() => new HttpPlaybackHubAdapter({})).toThrow(InfrastructureError);
    });

    it('strips trailing slash from baseUrl', async () => {
      const listening = await listenWith((req, res) => {
        expect(req.url).toBe('/api/status');
        res.setHeader('Content-Type', 'application/json');
        res.end('[]');
      });
      server = listening.server;
      adapter = new HttpPlaybackHubAdapter({ httpClient: server?.httpClient, baseUrl: `http://127.0.0.1:${listening.port}/` });
      await adapter.getStatus();
    });
  });
});
