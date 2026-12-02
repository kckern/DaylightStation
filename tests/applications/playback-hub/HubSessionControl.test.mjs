import { describe, it, expect, vi } from 'vitest';
import { HubSessionControl } from "../../../__app_modules/media/media/server/application/playback-hub/HubSessionControl.mjs";

const NOW = Date.parse('2026-12-01T12:00:10.000Z');

function notFound(color) { const e = new Error(`HubDevice not found: ${color}`); e.name = 'EntityNotFoundError'; return e; }
const configRepository = {
  getConfig: async () => ({
    findDevice(color) {
      if (color === 'grey') return { position: { value: 5 }, color: { value: 'grey' }, extras: { label: 'Bedroom Bulb Speaker' } };
      throw notFound(color);
    },
  }),
};

function rig({ answer = { ok: true, body: { ok: true } }, snapshot } = {}) {
  const gateway = { playback: vi.fn(async () => (typeof answer === 'function' ? answer() : answer)) };
  const logs = [];
  const logger = { info: (e, d) => logs.push({ level: 'info', e, d }), warn: (e, d) => logs.push({ level: 'warn', e, d }) };
  const refresh = vi.fn(async () => true);
  const liveness = { getLastSnapshot: vi.fn(() => snapshot ?? {
    online: true,
    snapshot: { state: 'playing', position: 40, currentItem: { contentId: 'plex:1', format: 'audio', duration: 200 },
      meta: { updatedAt: '2026-12-01T12:00:08.000Z' } },
  }) };
  const control = new HubSessionControl({ gateway, configRepository, livenessService: liveness, refresh, logger, clock: { now: () => NOW } });
  return { control, gateway, logs, refresh, liveness };
}

describe('HubSessionControl transport', () => {
  it.each([
    ['play', undefined, 'play', undefined],
    ['pause', undefined, 'pause', undefined],
    ['skipNext', undefined, 'next', undefined],
    ['skipPrev', undefined, 'prev', undefined],
    ['stop', undefined, 'stop', undefined],
    ['seekAbs', 95, 'seek', { seconds: 95 }],
    ['seekAbs', -4, 'seek', { seconds: 0 }],
  ])('%s %s → hub %s', async (action, value, hubAction, body) => {
    const r = rig();
    const out = await r.control.transport('speaker-grey', { action, value, commandId: `c-${action}-${value}` });
    expect(out).toMatchObject({ ok: true, commandId: `c-${action}-${value}` });
    expect(typeof out.appliedAt).toBe('string');
    expect(r.gateway.playback).toHaveBeenCalledWith(5, hubAction, body);
    expect(r.refresh).toHaveBeenCalledTimes(1);
  });

  it('seekRel carries the position forward while playing, then adds', async () => {
    const r = rig();
    await r.control.transport('speaker-grey', { action: 'seekRel', value: 30, commandId: 'c1' });
    // 40 s at 12:00:08, two seconds later → 42, + 30
    expect(r.gateway.playback).toHaveBeenCalledWith(5, 'seek', { seconds: 72 });
  });

  it('seekRel clamps at 0 and before the end', async () => {
    const r = rig();
    await r.control.transport('speaker-grey', { action: 'seekRel', value: -500, commandId: 'c1' });
    expect(r.gateway.playback).toHaveBeenLastCalledWith(5, 'seek', { seconds: 0 });
    await r.control.transport('speaker-grey', { action: 'seekRel', value: 500, commandId: 'c2' });
    expect(r.gateway.playback).toHaveBeenLastCalledWith(5, 'seek', { seconds: 199 });
  });

  it('seekRel while paused does not carry the position forward', async () => {
    const r = rig({ snapshot: { online: true, snapshot: { state: 'paused', position: 40, meta: { updatedAt: '2026-12-01T12:00:00.000Z' } } } });
    await r.control.transport('speaker-grey', { action: 'seekRel', value: -10, commandId: 'c1' });
    expect(r.gateway.playback).toHaveBeenCalledWith(5, 'seek', { seconds: 30 });
  });

  it.each(['rate', 'goLive', 'retry'])('%s is unsupported in plain words', async (action) => {
    const r = rig();
    const out = await r.control.transport('speaker-grey', { action, value: 1.5, commandId: 'c1' });
    expect(out).toMatchObject({ ok: false, code: 'UNSUPPORTED' });
    expect(out.error).toMatch(/speaker/);
    expect(r.gateway.playback).not.toHaveBeenCalled();
  });
});

describe('HubSessionControl queue and config', () => {
  it('jump plays the queue entry named by hub:<slot>:<index>', async () => {
    const r = rig();
    const out = await r.control.queue('speaker-grey', 'c1', { op: 'jump', queueItemId: 'hub:5:3' });
    expect(out.ok).toBe(true);
    expect(r.gateway.playback).toHaveBeenCalledWith(5, 'jump', { index: 3 });
  });

  it("refuses another slot's item and a foreign id", async () => {
    const r = rig();
    expect(await r.control.queue('speaker-grey', 'c1', { op: 'jump', queueItemId: 'hub:2:3' })).toMatchObject({ ok: false, code: 'INVALID_ENVELOPE' });
    expect(await r.control.queue('speaker-grey', 'c2', { op: 'jump', queueItemId: 'q-abc' })).toMatchObject({ ok: false, code: 'INVALID_ENVELOPE' });
    expect(r.gateway.playback).not.toHaveBeenCalled();
  });

  it.each(['play-now', 'add', 'remove', 'reorder', 'clear'])('queue %s is unsupported', async (op) => {
    expect(await rig().control.queue('speaker-grey', 'c1', { op })).toMatchObject({ ok: false, code: 'UNSUPPORTED' });
  });

  it('volume sets the hub volume and answers the volume applied', async () => {
    const r = rig({ answer: { ok: true, body: { ok: true, volume: 70 } } });
    const out = await r.control.config('speaker-grey', { setting: 'volume', value: 90, commandId: 'c1' });
    expect(out).toMatchObject({ ok: true, volume: 70 });
    expect(r.gateway.playback).toHaveBeenCalledWith(5, 'volume', { volume: 90 });
  });

  it.each(['shuffle', 'repeat', 'shader', 'playbackRate'])('config %s is unsupported', async (setting) => {
    expect(await rig().control.config('speaker-grey', { setting, value: true, commandId: 'c1' })).toMatchObject({ ok: false, code: 'UNSUPPORTED' });
  });

  it('input, session, claim and handoff are unsupported', async () => {
    const { control, gateway } = rig();
    for (const out of [
      await control.input('speaker-grey', { action: 'select', commandId: 'a' }),
      await control.session('speaker-grey', { action: 'sleep', commandId: 'b' }),
      await control.claim('speaker-grey', { commandId: 'c' }),
      await control.handoff('speaker-grey', { commandId: 'd', params: {} }),
    ]) expect(out).toMatchObject({ ok: false, code: 'UNSUPPORTED' });
    expect(gateway.playback).not.toHaveBeenCalled();
  });

  it('sendCommand routes an envelope by kind', async () => {
    const r = rig();
    await r.control.sendCommand({ targetDevice: 'speaker-grey', command: 'transport', commandId: 'c1', params: { action: 'pause' } });
    expect(r.gateway.playback).toHaveBeenCalledWith(5, 'pause', undefined);
  });
});

describe('HubSessionControl outcomes', () => {
  const hubErr = (code) => Object.assign(new Error(code), { code });

  it('hub unreachable → DEVICE_OFFLINE', async () => {
    const r = rig({ answer: () => { throw hubErr('HUB_NETWORK_ERROR'); } });
    expect(await r.control.transport('speaker-grey', { action: 'pause', commandId: 'c1' })).toMatchObject({ ok: false, code: 'DEVICE_OFFLINE' });
    expect(r.refresh).not.toHaveBeenCalled();
  });

  it('fleet state offline → DEVICE_OFFLINE without calling the hub', async () => {
    const r = rig({ snapshot: { online: false, snapshot: { state: 'idle' } } });
    expect(await r.control.transport('speaker-grey', { action: 'pause', commandId: 'c1' })).toMatchObject({ ok: false, code: 'DEVICE_OFFLINE' });
    expect(r.gateway.playback).not.toHaveBeenCalled();
  });

  it("nothing playing → the speaker isn't playing anything", async () => {
    const r = rig({ answer: { ok: false, reason: 'not_playing', message: 'not playing' } });
    const out = await r.control.transport('speaker-grey', { action: 'pause', commandId: 'c1' });
    expect(out).toMatchObject({ ok: false, code: 'PLAYBACK_OWNER_UNAVAILABLE', error: "Bedroom Bulb Speaker isn't playing anything." });
    expect(out.cause).toBeUndefined();
  });

  it('a value the hub refuses → INVALID_ENVELOPE with its words; other errors → DEVICE_REFUSED', async () => {
    expect(await rig({ answer: { ok: false, reason: 'rejected', message: 'index out of range (0..3)' } })
      .control.queue('speaker-grey', 'c1', { op: 'jump', queueItemId: 'hub:5:9' }))
      .toMatchObject({ ok: false, code: 'INVALID_ENVELOPE', error: 'index out of range (0..3)' });
    expect(await rig({ answer: () => { throw hubErr('HUB_HTTP_ERROR'); } })
      .control.transport('speaker-grey', { action: 'pause', commandId: 'c1' }))
      .toMatchObject({ ok: false, code: 'DEVICE_REFUSED' });
  });

  it('an unknown speaker → DEVICE_NOT_FOUND', async () => {
    const r = rig();
    expect(await r.control.transport('speaker-mauve', { action: 'pause', commandId: 'c1' })).toMatchObject({ ok: false, code: 'DEVICE_NOT_FOUND' });
    expect(await r.control.transport('office-tv', { action: 'pause', commandId: 'c2' })).toMatchObject({ ok: false, code: 'DEVICE_NOT_FOUND' });
  });

  it('replays the same commandId, refuses it with a different request', async () => {
    const r = rig();
    const a = await r.control.transport('speaker-grey', { action: 'pause', commandId: 'c1' });
    const b = await r.control.transport('speaker-grey', { action: 'pause', commandId: 'c1' });
    expect(b).toEqual(a);
    expect(r.gateway.playback).toHaveBeenCalledTimes(1);
    expect(await r.control.transport('speaker-grey', { action: 'play', commandId: 'c1' })).toMatchObject({ ok: false, code: 'IDEMPOTENCY_CONFLICT' });
    expect(await r.control.transport('speaker-grey', { action: 'pause' })).toMatchObject({ ok: false, code: 'INVALID_ENVELOPE' });
  });

  it('logs every command; failures at warn with the cause', async () => {
    const ok = rig();
    await ok.control.transport('speaker-grey', { action: 'pause', commandId: 'c1' });
    expect(ok.logs).toContainEqual({ level: 'info', e: 'playback-hub.session.command',
      d: expect.objectContaining({ deviceId: 'speaker-grey', kind: 'transport', action: 'pause', ok: true, code: null, ms: 0 }) });
    const bad = rig({ answer: { ok: false, reason: 'not_playing', message: 'not playing' } });
    await bad.control.transport('speaker-grey', { action: 'pause', commandId: 'c1' });
    expect(bad.logs).toContainEqual({ level: 'warn', e: 'playback-hub.session.command',
      d: expect.objectContaining({ ok: false, code: 'PLAYBACK_OWNER_UNAVAILABLE', cause: 'not playing' }) });
  });

  it('a refresh that fails never fails the press', async () => {
    const r = rig();
    r.refresh.mockImplementation(() => { throw new Error('boom'); });
    expect(await r.control.transport('speaker-grey', { action: 'pause', commandId: 'c1' })).toMatchObject({ ok: true });
  });
});

describe('PlaybackHubContainer.createSessionControl', () => {
  it('builds a HubSessionControl whose landed press refreshes the broadcaster', async () => {
    const { PlaybackHubContainer } = await import("../../../__app_modules/media/media/server/application/playback-hub/PlaybackHubContainer.mjs");
    const gateway = { playback: vi.fn(async () => ({ ok: true, body: {} })), getStatus: vi.fn(async () => []) };
    const container = new PlaybackHubContainer({ gateway, configRepository, eventPublisher: { publish() {} },
      logger: { info() {}, warn() {}, debug() {} }, broadcasterOptions: { sleepFn: async () => {} } });
    const control = container.createSessionControl({ livenessService: { getLastSnapshot: () => null } });
    expect(control).toBeInstanceOf(HubSessionControl);
    expect(await control.transport('speaker-grey', { action: 'play', commandId: 'c1' })).toMatchObject({ ok: true });
    await new Promise((r) => setTimeout(r, 0));
    expect(gateway.getStatus).toHaveBeenCalledTimes(1);
  });
});
