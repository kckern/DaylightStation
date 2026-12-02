import { describe, it, expect, vi } from 'vitest';
import { createFleetStore } from "../fleet/fleetStore.js";
import { createAckRouter } from "./ackRouter.js";
import { createRemoteSessionController } from "./RemoteSessionController.js";
import { assertController } from "../controller/controllerShape.js";

vi.mock("../logging/mediaLog.js", () => {
  const stub = new Proxy({}, { get: (t, k) => (t[k] ??= vi.fn()) });
  return { default: stub, mediaLog: stub };
});

function setup({ httpImpl, onSteeringActivity } = {}) {
  const fleetStore = createFleetStore();
  const ackRouter = createAckRouter();
  const http = vi.fn(httpImpl ?? (async () => ({ ok: true })));
  let n = 0;
  const ctl = createRemoteSessionController({
    deviceId: 'tv',
    fleetStore,
    ackRouter,
    http,
    randomUuid: () => `cmd-${++n}`,
    onSteeringActivity,
  });
  return { fleetStore, ackRouter, http, ctl };
}

describe('RemoteSessionController', () => {
  it('sends canonical item actions without substituting a legacy queue verb', async () => {
    const { ackRouter, http, ctl } = setup();
    const command = { kind: 'playNext', item: { contentId: 'new' }, operationId: 'operation', tappedAt: 1000, clearRest: false };
    const pending = ctl.execute(command);
    expect(http).toHaveBeenCalledWith('api/v1/device/tv/session/queue/item-action', expect.objectContaining({ ...command, commandId: 'cmd-1' }), 'POST');
    ackRouter.resolve({ commandId: 'cmd-1', ok: true });
    expect(await pending).toMatchObject({ ok: true, operationId: 'operation', expiresAt: 11000 });
  });
  it('Undo cancels a pending cold wake without requiring an offline receiver ACK', async () => {
    const { http, ctl } = setup({ httpImpl: async () => ({ ok: true, pending: true }) });
    expect(await ctl.undo('operation')).toMatchObject({ ok: true, pending: true });
    expect(http).toHaveBeenCalledTimes(1);
    expect(http).toHaveBeenCalledWith('api/v1/device/tv/session/item-action/operation/cancel', {}, 'POST');
  });
  it('conforms to the controller shape', () => {
    const { ctl } = setup();
    expect(() => assertController(ctl)).not.toThrow();
  });

  it('snapshot delegates to the fleet store', () => {
    const { fleetStore, ctl } = setup();
    expect(ctl.getSnapshot()).toBeNull();
    fleetStore.receive({ deviceId: 'tv', snapshot: { state: 'playing', position: 10, currentItem: { contentId: 'x' } } });
    expect(ctl.getSnapshot().state).toBe('playing');
  });

  it('subscribe fires when this device broadcasts', () => {
    const { fleetStore, ctl } = setup();
    const sub = vi.fn();
    ctl.subscribe(sub);
    fleetStore.receive({ deviceId: 'tv', snapshot: { state: 'paused', position: 5 } });
    expect(sub).toHaveBeenCalledWith(expect.objectContaining({ state: 'paused' }));
    fleetStore.receive({ deviceId: 'other', snapshot: { state: 'playing' } });
    expect(sub).toHaveBeenCalledTimes(1);
  });

  it('transport commands POST with a commandId and resolve on ack', async () => {
    const { ackRouter, http, ctl } = setup();
    const p = ctl.transport.pause();
    expect(http).toHaveBeenCalledWith(
      'api/v1/device/tv/session/transport',
      expect.objectContaining({ action: 'pause', commandId: 'cmd-1' }),
      'POST'
    );
    ackRouter.resolve({ commandId: 'cmd-1', ok: true });
    await expect(p).resolves.toMatchObject({ ok: true, commandId: 'cmd-1' });
  });

  it('goLive POSTs a value-less transport action and resolves on ack', async () => {
    const { ackRouter, http, ctl } = setup();
    const p = ctl.transport.goLive();
    expect(http).toHaveBeenCalledWith(
      'api/v1/device/tv/session/transport',
      expect.objectContaining({ action: 'goLive', commandId: 'cmd-1' }),
      'POST'
    );
    expect(http.mock.calls[0][1]).not.toHaveProperty('value');
    ackRouter.resolve({ commandId: 'cmd-1', ok: true });
    await expect(p).resolves.toMatchObject({ ok: true });
  });

  it('a stop carries the explicit keepMusic answer, and nothing when none is given', async () => {
    const { ackRouter, http, ctl } = setup();
    const a = ctl.transport.stop({ keepMusic: true });
    expect(http).toHaveBeenLastCalledWith('api/v1/device/tv/session/transport',
      expect.objectContaining({ action: 'stop', keepMusic: true, commandId: 'cmd-1' }), 'POST');
    ackRouter.resolve({ commandId: 'cmd-1', ok: true });
    await a;
    const b = ctl.transport.stop();
    expect(http.mock.calls.at(-1)[1]).not.toHaveProperty('keepMusic');
    ackRouter.resolve({ commandId: 'cmd-2', ok: true });
    await b;
  });

  it('STEER.3a Previous selects the prior queue item rather than restarting current', async () => {
    const { ackRouter, http, ctl } = setup();
    const pending = ctl.transport.skipPrev();

    expect(http).toHaveBeenCalledWith(
      'api/v1/device/tv/session/transport',
      expect.objectContaining({ action: 'skipPrev', commandId: 'cmd-1' }),
      'POST'
    );
    expect(http).not.toHaveBeenCalledWith(
      'api/v1/device/tv/session/transport',
      expect.objectContaining({ action: 'seekAbs', value: 0 }),
      'POST'
    );
    ackRouter.resolve({ commandId: 'cmd-1', ok: true });
    await pending;
  });

  it('exposes restart-current as a separately named seek-to-zero command', async () => {
    const { ackRouter, http, ctl } = setup();
    const pending = ctl.transport.restartCurrent();

    expect(http).toHaveBeenCalledWith(
      'api/v1/device/tv/session/transport',
      expect.objectContaining({ action: 'seekAbs', value: 0, commandId: 'cmd-1' }),
      'POST'
    );
    ackRouter.resolve({ commandId: 'cmd-1', ok: true });
    await pending;
  });

  it('reports a successfully acknowledged command only for fresh observed playback identity', async () => {
    const onSteeringActivity = vi.fn();
    const { fleetStore, ackRouter, ctl } = setup({ onSteeringActivity });
    fleetStore.receive({
      deviceId: 'tv',
      snapshot: {
        sessionId: 'session-1', state: 'playing',
        currentItem: { contentId: 'plex:1', queueItemId: 'queue-1' },
      },
      reason: 'change', ts: '2026-09-14T19:00:00.000Z',
    });

    const pending = ctl.transport.pause();
    ackRouter.resolve({ commandId: 'cmd-1', ok: true });
    await pending;

    expect(onSteeringActivity).toHaveBeenCalledWith({
      deviceId: 'tv',
      playback: { sessionId: 'session-1', contentId: 'plex:1', queueItemId: 'queue-1' },
    });
  });

  it('does not report steering for a rejected command or a missing playback observation', async () => {
    const onSteeringActivity = vi.fn();
    const { ackRouter, ctl } = setup({ onSteeringActivity });
    const pending = ctl.transport.pause();
    ackRouter.resolve({ commandId: 'cmd-1', ok: false, error: 'DENIED' });

    await expect(pending).rejects.toThrow('DENIED');
    expect(onSteeringActivity).not.toHaveBeenCalled();
  });

  it('reconciles an acknowledged Play when the matching fresh playing broadcast arrives later', async () => {
    const onSteeringActivity = vi.fn();
    const { fleetStore, ackRouter, ctl } = setup({ onSteeringActivity });
    fleetStore.receive({
      deviceId: 'tv',
      snapshot: { sessionId: 'session-1', state: 'paused', currentItem: { contentId: 'plex:1', queueItemId: 'queue-1' } },
    });

    const pending = ctl.transport.play();
    ackRouter.resolve({ commandId: 'cmd-1', ok: true });
    await pending;
    expect(onSteeringActivity).not.toHaveBeenCalled();

    fleetStore.receive({
      deviceId: 'tv',
      snapshot: { sessionId: 'session-1', state: 'playing', currentItem: { contentId: 'plex:1', queueItemId: 'queue-1' } },
    });
    expect(onSteeringActivity).toHaveBeenCalledWith({
      deviceId: 'tv',
      playback: { sessionId: 'session-1', contentId: 'plex:1', queueItemId: 'queue-1' },
    });
  });

  it('does not let an acknowledged Play inherit unrelated later playback', async () => {
    const onSteeringActivity = vi.fn();
    const { fleetStore, ackRouter, ctl } = setup({ onSteeringActivity });
    fleetStore.receive({
      deviceId: 'tv',
      snapshot: { sessionId: 'session-1', state: 'paused', currentItem: { contentId: 'plex:1', queueItemId: 'queue-1' } },
    });
    const pending = ctl.transport.play();
    ackRouter.resolve({ commandId: 'cmd-1', ok: true });
    await pending;

    fleetStore.receive({
      deviceId: 'tv',
      snapshot: { sessionId: 'session-2', state: 'playing', currentItem: { contentId: 'plex:2', queueItemId: 'queue-2' } },
    });
    fleetStore.receive({
      deviceId: 'tv',
      snapshot: { sessionId: 'session-1', state: 'playing', currentItem: { contentId: 'plex:1', queueItemId: 'queue-1' } },
    });

    expect(onSteeringActivity).not.toHaveBeenCalled();
  });

  it('does not install an older Play after a fresh different playback supersedes it before HTTP settles', async () => {
    let releaseHttp;
    const onSteeringActivity = vi.fn();
    const { fleetStore, ackRouter, ctl } = setup({
      onSteeringActivity,
      httpImpl: () => new Promise((resolve) => { releaseHttp = resolve; }),
    });
    fleetStore.receive({
      deviceId: 'tv',
      snapshot: { sessionId: 'session-a', state: 'paused', currentItem: { contentId: 'plex:a', queueItemId: 'queue-a' } },
    });

    const pending = ctl.transport.play();
    ackRouter.resolve({ commandId: 'cmd-1', ok: true });
    fleetStore.receive({
      deviceId: 'tv',
      snapshot: { sessionId: 'session-b', state: 'playing', currentItem: { contentId: 'plex:b', queueItemId: 'queue-b' } },
    });
    releaseHttp({ ok: true });
    await pending;

    fleetStore.receive({
      deviceId: 'tv',
      snapshot: { sessionId: 'session-a', state: 'playing', currentItem: { contentId: 'plex:a', queueItemId: 'queue-a' } },
    });

    expect(onSteeringActivity).not.toHaveBeenCalled();
  });

  // Ser (peek/intentControls.js): a Play pressed while another is in flight
  // waits for it, so the older completion always lands first and cannot
  // overwrite the newer Play's steering.
  it('does not let an older in-flight Play completion overwrite a newer pending Play', async () => {
    const pendingHttp = [];
    const onSteeringActivity = vi.fn();
    const { fleetStore, ackRouter, ctl } = setup({
      onSteeringActivity,
      httpImpl: () => new Promise((resolve) => pendingHttp.push(resolve)),
    });
    fleetStore.receive({
      deviceId: 'tv',
      snapshot: { sessionId: 'session-a', state: 'paused', currentItem: { contentId: 'plex:a', queueItemId: 'queue-a' } },
    });
    const first = ctl.transport.play();
    ackRouter.resolve({ commandId: 'cmd-1', ok: true });

    fleetStore.receive({
      deviceId: 'tv',
      snapshot: { sessionId: 'session-b', state: 'paused', currentItem: { contentId: 'plex:b', queueItemId: 'queue-b' } },
    });
    const second = ctl.transport.play();
    expect(pendingHttp).toHaveLength(1); // queued behind the first
    pendingHttp[0]({ ok: true });
    await first;
    await Promise.resolve();
    expect(pendingHttp).toHaveLength(2);
    ackRouter.resolve({ commandId: 'cmd-2', ok: true });
    pendingHttp[1]({ ok: true });
    await second;

    fleetStore.receive({
      deviceId: 'tv',
      snapshot: { sessionId: 'session-b', state: 'playing', currentItem: { contentId: 'plex:b', queueItemId: 'queue-b' } },
    });

    expect(onSteeringActivity).toHaveBeenCalledTimes(1);
    expect(onSteeringActivity).toHaveBeenCalledWith({
      deviceId: 'tv',
      playback: { sessionId: 'session-b', contentId: 'plex:b', queueItemId: 'queue-b' },
    });
  });

  it('accepts a matching playing state after transport delivery beyond the receiver change debounce', async () => {
    vi.useFakeTimers();
    try {
      const onSteeringActivity = vi.fn();
      const { fleetStore, ackRouter, ctl } = setup({ onSteeringActivity });
      const paused = {
        sessionId: 'session-1', state: 'paused', currentItem: { contentId: 'plex:1', queueItemId: 'queue-1' },
      };
      fleetStore.receive({ deviceId: 'tv', snapshot: paused });
      const pending = ctl.transport.play();
      ackRouter.resolve({ commandId: 'cmd-1', ok: true });
      await pending;

      vi.advanceTimersByTime(750);
      fleetStore.receive({
        deviceId: 'tv',
        snapshot: { ...paused, state: 'playing' },
      });

      expect(onSteeringActivity).toHaveBeenCalledWith({
        deviceId: 'tv',
        playback: { sessionId: 'session-1', contentId: 'plex:1', queueItemId: 'queue-1' },
      });
      ctl.destroy();
    } finally {
      vi.useRealTimers();
    }
  });

  it('expires a pending acknowledged Play after one receiver publication cycle despite fresh paused heartbeats', async () => {
    vi.useFakeTimers();
    try {
      const onSteeringActivity = vi.fn();
      const { fleetStore, ackRouter, ctl } = setup({ onSteeringActivity });
      const paused = {
        sessionId: 'session-1', state: 'paused', currentItem: { contentId: 'plex:1', queueItemId: 'queue-1' },
      };
      fleetStore.receive({ deviceId: 'tv', snapshot: paused });
      const pending = ctl.transport.play();
      ackRouter.resolve({ commandId: 'cmd-1', ok: true });
      await pending;

      vi.advanceTimersByTime(5_400);
      fleetStore.receive({ deviceId: 'tv', snapshot: paused, reason: 'heartbeat' });
      vi.advanceTimersByTime(101);
      fleetStore.receive({
        deviceId: 'tv',
        snapshot: { ...paused, state: 'playing' },
      });

      expect(onSteeringActivity).not.toHaveBeenCalled();
      ctl.destroy();
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ['Pause', (ctl) => ctl.transport.pause()],
    ['Stop', (ctl) => ctl.transport.stop()],
    ['queue add', (ctl) => ctl.queue.add({ contentId: 'plex:next' })],
  ])('a newer %s command supersedes a pending Play before matching playback arrives', async (_label, issueCommand) => {
    const onSteeringActivity = vi.fn();
    const { fleetStore, ackRouter, ctl } = setup({ onSteeringActivity });
    const paused = {
      sessionId: 'session-1', state: 'paused',
      currentItem: { contentId: 'plex:1', queueItemId: 'queue-1' },
      queue: {
        items: [{ queueItemId: 'queue-1', contentId: 'plex:1' }], currentIndex: 0,
      },
      meta: { playbackOwner: { queueRevision: 1 } },
    };
    fleetStore.receive({ deviceId: 'tv', snapshot: paused });
    const play = ctl.transport.play();
    ackRouter.resolve({ commandId: 'cmd-1', ok: true });
    await play;

    const newerCommand = issueCommand(ctl);
    ackRouter.resolve({ commandId: 'cmd-2', ok: true });
    if (_label === 'queue add') {
      fleetStore.receive({ deviceId: 'tv', snapshot: {
        ...paused,
        queue: {
          items: [
            ...paused.queue.items,
            { queueItemId: 'queue-2', contentId: 'plex:next' },
          ],
          currentIndex: 0,
        },
        meta: { playbackOwner: { queueRevision: 2 } },
      } });
    }
    await newerCommand;
    fleetStore.receive({ deviceId: 'tv', snapshot: { ...paused, state: 'playing' } });

    expect(onSteeringActivity).not.toHaveBeenCalled();
    ctl.destroy();
  });

  it('a failed newer Pause conservatively supersedes a pending Play', async () => {
    const onSteeringActivity = vi.fn();
    const { fleetStore, ackRouter, ctl } = setup({ onSteeringActivity });
    const paused = {
      sessionId: 'session-1', state: 'paused', currentItem: { contentId: 'plex:1', queueItemId: 'queue-1' },
    };
    fleetStore.receive({ deviceId: 'tv', snapshot: paused });
    const play = ctl.transport.play();
    ackRouter.resolve({ commandId: 'cmd-1', ok: true });
    await play;

    const pause = ctl.transport.pause();
    ackRouter.resolve({ commandId: 'cmd-2', ok: false, error: 'DENIED' });
    await expect(pause).rejects.toThrow('DENIED');
    fleetStore.receive({ deviceId: 'tv', snapshot: { ...paused, state: 'playing' } });

    expect(onSteeringActivity).not.toHaveBeenCalled();
    ctl.destroy();
  });

  it('a newer Stop that fails over HTTP still supersedes a pending Play', async () => {
    const onSteeringActivity = vi.fn();
    const { fleetStore, ackRouter, ctl } = setup({
      onSteeringActivity,
      httpImpl: (_path, body) => (body.action === 'stop'
        ? Promise.reject(new Error('DEVICE_OFFLINE'))
        : Promise.resolve({ ok: true })),
    });
    const paused = {
      sessionId: 'session-1', state: 'paused', currentItem: { contentId: 'plex:1', queueItemId: 'queue-1' },
    };
    fleetStore.receive({ deviceId: 'tv', snapshot: paused });
    const play = ctl.transport.play();
    ackRouter.resolve({ commandId: 'cmd-1', ok: true });
    await play;

    const stop = ctl.transport.stop();
    ackRouter.resolve({ commandId: 'cmd-2', ok: true });
    await expect(stop).rejects.toThrow('DEVICE_OFFLINE');
    fleetStore.receive({ deviceId: 'tv', snapshot: { ...paused, state: 'playing' } });

    expect(onSteeringActivity).not.toHaveBeenCalled();
    ctl.destroy();
  });

  it('clears a pending acknowledged Play when its remote controller is destroyed', async () => {
    const onSteeringActivity = vi.fn();
    const { fleetStore, ackRouter, ctl } = setup({ onSteeringActivity });
    fleetStore.receive({
      deviceId: 'tv',
      snapshot: { sessionId: 'session-1', state: 'paused', currentItem: { contentId: 'plex:1', queueItemId: 'queue-1' } },
    });
    const pending = ctl.transport.play();
    ackRouter.resolve({ commandId: 'cmd-1', ok: true });
    await pending;

    ctl.destroy();
    fleetStore.receive({
      deviceId: 'tv',
      snapshot: { sessionId: 'session-1', state: 'playing', currentItem: { contentId: 'plex:1', queueItemId: 'queue-1' } },
    });

    expect(onSteeringActivity).not.toHaveBeenCalled();
  });

  it('clears a pending acknowledged Play when the target goes offline before playing', async () => {
    const onSteeringActivity = vi.fn();
    const { fleetStore, ackRouter, ctl } = setup({ onSteeringActivity });
    fleetStore.receive({
      deviceId: 'tv',
      snapshot: { sessionId: 'session-1', state: 'paused', currentItem: { contentId: 'plex:1', queueItemId: 'queue-1' } },
    });
    const pending = ctl.transport.play();
    ackRouter.resolve({ commandId: 'cmd-1', ok: true });
    await pending;

    fleetStore.receive({ deviceId: 'tv', snapshot: null, reason: 'offline' });
    fleetStore.receive({
      deviceId: 'tv',
      snapshot: { sessionId: 'session-1', state: 'playing', currentItem: { contentId: 'plex:1', queueItemId: 'queue-1' } },
    });

    expect(onSteeringActivity).not.toHaveBeenCalled();
  });

  it('ack arriving before HTTP settles still resolves', async () => {
    let releaseHttp;
    const { ackRouter, ctl } = setup({
      httpImpl: () => new Promise((res) => { releaseHttp = res; }),
    });
    const p = ctl.transport.play();
    ackRouter.resolve({ commandId: 'cmd-1', ok: true }); // ack first
    releaseHttp({ ok: true }); // HTTP second
    await expect(p).resolves.toMatchObject({ ok: true });
  });

  it('HTTP failure rejects without waiting for an ack', async () => {
    const { ctl } = setup({ httpImpl: async () => { throw new Error('DEVICE_OFFLINE'); } });
    await expect(ctl.transport.play()).rejects.toThrow('DEVICE_OFFLINE');
  });

  it('queue ops hit the per-op endpoints', async () => {
    const { ackRouter, http, ctl } = setup();
    const p = ctl.queue.playNow({ contentId: 'plex:1' }, { clearRest: true });
    expect(http).toHaveBeenCalledWith(
      'api/v1/device/tv/session/queue/play-now',
      expect.objectContaining({ contentId: 'plex:1', clearRest: true, commandId: 'cmd-1' }),
      'POST'
    );
    ackRouter.resolve({ commandId: 'cmd-1', ok: true });
    await p;
  });

  it('resolves Add only after authoritative queue state reports its ordinal and revision', async () => {
    const { fleetStore, ackRouter, ctl } = setup();
    fleetStore.receive({
      deviceId: 'tv',
      snapshot: {
        sessionId: 'session-1', state: 'playing',
        currentItem: { contentId: 'plex:arrival', queueItemId: 'arrival-visit' },
        queue: {
          items: [{ queueItemId: 'arrival-visit', contentId: 'plex:arrival' }],
          currentIndex: 0,
        },
        meta: { playbackOwner: { queueRevision: 4 } },
      },
    });

    let settled = false;
    const pending = ctl.queue.add({ contentId: 'plex:disclosure' }).then((result) => {
      settled = true;
      return result;
    });
    ackRouter.resolve({ commandId: 'cmd-1', ok: true });
    await Promise.resolve();
    expect(settled).toBe(false);

    fleetStore.receive({
      deviceId: 'tv',
      snapshot: {
        sessionId: 'session-1', state: 'playing',
        currentItem: { contentId: 'plex:disclosure', queueItemId: 'disclosure-visit' },
        queue: {
          items: [
            { queueItemId: 'arrival-visit', contentId: 'plex:arrival' },
            { queueItemId: 'disclosure-visit', contentId: 'plex:disclosure' },
          ],
          currentIndex: 1,
        },
        meta: { playbackOwner: { ownerInstanceId: 'owner-tv', playbackRevision: 2, queueRevision: 5 } },
      },
    });
    await Promise.resolve();
    expect(settled, 'an Add outcome must not accept interrupted playback').toBe(false);

    fleetStore.receive({
      deviceId: 'tv',
      snapshot: {
        sessionId: 'session-1', state: 'playing',
        currentItem: { contentId: 'plex:arrival', queueItemId: 'arrival-visit' },
        queue: {
          items: [
            { queueItemId: 'arrival-visit', contentId: 'plex:arrival' },
            { queueItemId: 'disclosure-visit', contentId: 'plex:disclosure' },
          ],
          currentIndex: 0,
        },
        meta: { playbackOwner: { queueRevision: 6 } },
      },
    });

    await expect(pending).resolves.toEqual({ queueRevision: 6, ordinal: 2 });
  });

  it('gives Add a full publication window after a delayed positive ack', async () => {
    vi.useFakeTimers();
    try {
      const { fleetStore, ackRouter, ctl } = setup();
      fleetStore.receive({
        deviceId: 'tv',
        snapshot: {
          sessionId: 'session-1', state: 'playing',
          currentItem: { contentId: 'plex:arrival', queueItemId: 'arrival-visit' },
          queue: {
            items: [{ queueItemId: 'arrival-visit', contentId: 'plex:arrival' }],
            currentIndex: 0,
          },
          meta: { playbackOwner: { ownerInstanceId: 'owner-tv', playbackRevision: 2, queueRevision: 4 } },
        },
      });

      let outcome = null;
      const observed = ctl.queue.add({ contentId: 'plex:disclosure' }).then(
        (value) => { outcome = { status: 'resolved', value }; },
        (error) => { outcome = { status: 'rejected', error }; },
      );
      await vi.advanceTimersByTimeAsync(4_900);
      ackRouter.resolve({ commandId: 'cmd-1', ok: true });
      await vi.advanceTimersByTimeAsync(700);

      expect(outcome, 'the queue deadline must start at positive ack, not request dispatch').toBeNull();
      fleetStore.receive({
        deviceId: 'tv',
        snapshot: {
          sessionId: 'session-1', state: 'playing',
          currentItem: { contentId: 'plex:arrival', queueItemId: 'arrival-visit' },
          queue: {
            items: [
              { queueItemId: 'arrival-visit', contentId: 'plex:arrival' },
              { queueItemId: 'disclosure-visit', contentId: 'plex:disclosure' },
            ],
            currentIndex: 0,
          },
          meta: { playbackOwner: { ownerInstanceId: 'owner-tv', playbackRevision: 2, queueRevision: 5 } },
        },
      });
      await observed;
      expect(outcome).toEqual({ status: 'resolved', value: { queueRevision: 5, ordinal: 2 } });
      ctl.destroy();
    } finally {
      vi.useRealTimers();
    }
  });

  it('rejects Add immediately when HTTP fails instead of leaving a queue observation pending', async () => {
    const { ctl } = setup({ httpImpl: async () => { throw new Error('DEVICE_OFFLINE'); } });

    await expect(ctl.queue.add({ contentId: 'plex:disclosure' })).rejects.toThrow('DEVICE_OFFLINE');
  });

  it('config setters PUT with clamped values', async () => {
    const { ackRouter, http, ctl } = setup();
    const p = ctl.config.setVolume(150);
    expect(http).toHaveBeenCalledWith(
      'api/v1/device/tv/session/volume',
      expect.objectContaining({ level: 100, commandId: 'cmd-1' }),
      'PUT'
    );
    ackRouter.resolve({ commandId: 'cmd-1', ok: true });
    await p;
  });

  it('setVolume is an intent: the asked level shows at once, sends go through Ser (newest only)', async () => {
    const { ackRouter, http, ctl, fleetStore } = setup();
    fleetStore.receive({ deviceId: 'tv', snapshot: { state: 'playing', currentItem: { contentId: 'x' }, config: { volume: 40 } } });
    const levels = () => http.mock.calls.filter(([path]) => path.endsWith('/volume')).map(([, body]) => body.level);
    const a = ctl.config.setVolume(30);
    const b = ctl.config.setVolume(20);
    const c = ctl.config.setVolume(10);
    expect(ctl.intents.view('tv', 'volume')).toMatchObject({ showIntent: true, value: 10 });
    expect(levels()).toEqual([30]);
    ackRouter.resolve({ commandId: 'cmd-1', ok: true });
    await a;
    await expect(b).resolves.toMatchObject({ superseded: true });
    await Promise.resolve(); await Promise.resolve();
    expect(levels()).toEqual([30, 10]);
    ackRouter.resolve({ commandId: 'cmd-2', ok: true });
    await c;
    ctl.destroy();
  });

  it('setPlaybackRate clamps to the Player\'s range and steps (0.25..4, 0.05)', async () => {
    const { ackRouter, http, ctl } = setup();
    const p = ctl.config.setPlaybackRate(9);
    expect(http).toHaveBeenCalledWith('api/v1/device/tv/session/transport',
      expect.objectContaining({ action: 'rate', value: 4, commandId: 'cmd-1' }), 'POST');
    ackRouter.resolve({ commandId: 'cmd-1', ok: true });
    await p;
  });

  it('position tier seeds from broadcasts and counts on at the rate while playing', () => {
    vi.useFakeTimers();
    try {
      const { fleetStore, ctl } = setup();
      const seen = [];
      const unsub = ctl.position.subscribe((p) => seen.push(p.seconds));
      fleetStore.receive({ deviceId: 'tv', snapshot: { state: 'playing', position: 100, config: { playbackRate: 1.5 } } });
      vi.advanceTimersByTime(2000);
      expect(ctl.position.get().seconds).toBeCloseTo(103, 5);
      expect(seen[0]).toBe(100);
      for (let i = 1; i < seen.length; i += 1) expect(seen[i]).toBeGreaterThanOrEqual(seen[i - 1]);
      unsub();

      const frozen = ctl.position.get().seconds;
      vi.advanceTimersByTime(2000);
      expect(ctl.position.get().seconds).toBe(frozen); // nobody watching: no ticking
      fleetStore.receive({ deviceId: 'tv', snapshot: { state: 'paused', position: 77 } });
      expect(ctl.position.get().seconds).toBe(77); // far off: snaps
    } finally {
      vi.useRealTimers();
    }
  });

  // Owner report 2026-12-02: after a drag on a screen's Remote the thumb
  // snapped back to the screen's old place, then jumped forward when the seek
  // landed. A seek is an intent (peek/intent.js): the bar holds at the target
  // until a report stamped after the screen applied it confirms it.
  describe('seek intent (screen remote)', () => {
    const item = { contentId: 'plex:1', duration: 3000 };
    // The screen's clock runs 1 h ahead of ours; only screen stamps are compared.
    const screenAt = (ms) => new Date(Date.now() + 3_600_000 + ms).toISOString();
    const playing = (position, stampOffsetMs = 0) => ({
      deviceId: 'tv', ts: screenAt(stampOffsetMs),
      snapshot: { state: 'playing', position, currentItem: item, config: { playbackRate: 1 } },
    });

    it('a drag to 600 from 100 with reports 100, 101, 602 never draws below 600 and ends following 602', async () => {
      vi.useFakeTimers();
      try {
        const { fleetStore, ackRouter, ctl } = setup();
        const seen = [];
        const unsub = ctl.position.subscribe((p) => seen.push(p));
        fleetStore.receive(playing(100));
        const p = ctl.transport.seekAbs(600);
        const afterRelease = seen.length - 1;
        expect(ctl.position.get()).toMatchObject({ seconds: 600, intent: { state: 'sent', showIntent: true, value: 600 } });
        ackRouter.resolve({ commandId: 'cmd-1', ok: true, appliedAt: screenAt(0) });
        await p;
        vi.advanceTimersByTime(500);
        fleetStore.receive(playing(100, -200)); // the heartbeat in flight when it landed: stamped before
        expect(ctl.position.get().intent).toMatchObject({ state: 'pending', cue: 'Seeking to 10:00…' });
        vi.advanceTimersByTime(500);
        fleetStore.receive(playing(101)); // fresh, still the old place, too soon to judge
        expect(ctl.position.get().intent.showIntent).toBe(true);
        vi.advanceTimersByTime(1000);
        fleetStore.receive(playing(602));
        expect(ctl.position.get().intent ?? null).toBeNull();
        vi.advanceTimersByTime(1000);
        for (const s of seen.slice(afterRelease)) expect(s.seconds).toBeGreaterThanOrEqual(600);
        expect(ctl.position.get().seconds).toBeCloseTo(603, 5);
        unsub();
      } finally {
        vi.useRealTimers();
      }
    });

    it('a refused seek snaps back to the screen with words, and still rejects for the failure copy', async () => {
      vi.useFakeTimers();
      try {
        const { fleetStore, ackRouter, ctl } = setup();
        const unsub = ctl.position.subscribe(() => {});
        fleetStore.receive(playing(100));
        const p = ctl.transport.seekAbs(600);
        ackRouter.resolve({ commandId: 'cmd-1', ok: false, error: 'SEEK_REFUSED' });
        await expect(p).rejects.toThrow();
        expect(ctl.position.get().intent).toMatchObject({ state: 'contradicted', showIntent: false, cue: "tv didn't move to 10:00" });
        expect(ctl.position.get().seconds).toBeLessThan(102);
        vi.advanceTimersByTime(4000);
        expect(ctl.position.get().intent ?? null).toBeNull();
        unsub();
      } finally {
        vi.useRealTimers();
      }
    });

    it('seekRel +10 settles the same way, and a second step counts from the held target', async () => {
      vi.useFakeTimers();
      try {
        const { fleetStore, ackRouter, http, ctl } = setup();
        const unsub = ctl.position.subscribe(() => {});
        fleetStore.receive({ ...playing(100), snapshot: { ...playing(100).snapshot, state: 'paused' } });
        const p = ctl.transport.seekRel(10);
        expect(http).toHaveBeenCalledWith('api/v1/device/tv/session/transport',
          expect.objectContaining({ action: 'seekRel', value: 10 }), 'POST');
        expect(ctl.position.get()).toMatchObject({ seconds: 110, intent: { showIntent: true } });
        const p2 = ctl.transport.seekRel(10); // a second press before the screen reports: from 110, not 100
        expect(ctl.position.get().seconds).toBe(120);
        ackRouter.resolve({ commandId: 'cmd-1', ok: true, appliedAt: screenAt(0) });
        ackRouter.resolve({ commandId: 'cmd-2', ok: true, appliedAt: screenAt(10) });
        await Promise.all([p, p2]);
        vi.advanceTimersByTime(1000);
        fleetStore.receive({ ...playing(100, -50), snapshot: { ...playing(100).snapshot, state: 'paused' } }); // stale
        expect(ctl.position.get().seconds).toBe(120);
        fleetStore.receive({ ...playing(120, 900), snapshot: { ...playing(120).snapshot, state: 'paused' } });
        expect(ctl.position.get().intent ?? null).toBeNull();
        expect(ctl.position.get().seconds).toBe(120);
        unsub();
      } finally {
        vi.useRealTimers();
      }
    });

    // Review 2026-12-02: send() dropped the ack, so appliedAt never reached the
    // intent and only arrival order was checked.
    it('a report stamped before appliedAt that arrives after the ack and matches does not close the intent', async () => {
      vi.useFakeTimers();
      try {
        const { fleetStore, ackRouter, ctl } = setup();
        fleetStore.receive(playing(100, -5000));
        const appliedAt = screenAt(0);
        const stamp = (offsetMs) => new Date(Date.parse(appliedAt) + offsetMs).toISOString();
        const p = ctl.config.setPlaybackRate(1.5);
        ackRouter.resolve({ commandId: 'cmd-1', ok: true, appliedAt });
        await p;
        vi.advanceTimersByTime(300);
        const at15 = (position, offsetMs) => ({
          deviceId: 'tv', ts: stamp(offsetMs),
          snapshot: { ...playing(position).snapshot, config: { playbackRate: 1.5 } },
        });
        // Published 100 ms before the screen applied the change, delivered late.
        fleetStore.receive(at15(101, -100));
        expect(ctl.intents.view('tv', 'rate')).toMatchObject({ showIntent: true, value: 1.5 });
        fleetStore.receive(at15(102, 400));
        expect(ctl.intents.view('tv', 'rate')).toMatchObject({ state: 'idle', showIntent: false });
      } finally {
        vi.useRealTimers();
      }
    });

    it('the screen\'s actual position is its own 1 s channel, never the held target', () => {
      vi.useFakeTimers();
      try {
        const { fleetStore, ctl } = setup();
        const seen = [];
        const unsub = ctl.actualPosition.subscribe((p) => seen.push(p.seconds));
        fleetStore.receive(playing(100));
        ctl.transport.seekAbs(600).catch(() => {});
        expect(ctl.position.get().seconds).toBe(600);
        expect(ctl.actualPosition.get().seconds).toBe(100);
        const before = seen.length;
        vi.advanceTimersByTime(3000);
        expect(seen.length - before).toBe(3); // 1 Hz, not 10 Hz
        expect(ctl.actualPosition.get().seconds).toBeCloseTo(103, 5);
        unsub();
      } finally {
        vi.useRealTimers();
      }
    });

    it('speed is an intent: the asked rate shows until a fresh report has it', async () => {
      vi.useFakeTimers();
      try {
        const { fleetStore, ackRouter, ctl } = setup();
        fleetStore.receive(playing(100));
        const p = ctl.config.setPlaybackRate(1.25);
        expect(ctl.intents.view('tv', 'rate')).toMatchObject({ value: 1.25, showIntent: true });
        ackRouter.resolve({ commandId: 'cmd-1', ok: true, appliedAt: screenAt(0) });
        await p;
        vi.advanceTimersByTime(400);
        ctl.intents.refresh('tv');
        expect(ctl.intents.view('tv', 'rate')).toMatchObject({ state: 'pending', cue: 'Setting speed to 1.25×…' });
        fleetStore.receive({ ...playing(101, 300), snapshot: { ...playing(101).snapshot, config: { playbackRate: 1.25 } } });
        expect(ctl.intents.view('tv', 'rate')).toMatchObject({ state: 'idle', value: 1.25, showIntent: false });
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it('capabilities distinguish on-demand, live, and unavailable seeking with a reason', () => {
    const { fleetStore, ctl } = setup();
    const on = { available: true, reason: null };
    expect(ctl.capabilities).toEqual({
      seekable: false, live: false, reason: 'Nothing is playing', acked: true, speed: on,
    });
    fleetStore.receive({ deviceId: 'tv', snapshot: {
      state: 'playing', currentItem: { contentId: 'plex:1', duration: 120, isLive: false }, config: { playbackRate: 1 },
    } });
    expect(ctl.capabilities).toEqual({
      seekable: true, live: false, reason: null, acked: true, speed: on,
    });
    fleetStore.receive({ deviceId: 'tv', snapshot: { state: 'playing', currentItem: { contentId: 'cam:1', isLive: true } } });
    expect(ctl.capabilities).toEqual({
      seekable: false, live: true, reason: 'Live playback has no seekable position', acked: true,
      speed: { available: false, reason: 'Playback speed cannot change on a live stream' },
    });
    fleetStore.receive({ deviceId: 'tv', snapshot: { state: 'playing', currentItem: { contentId: 'plex:2', duration: null }, config: { playbackRate: 1 } } });
    expect(ctl.capabilities).toEqual({
      seekable: false, live: false, reason: 'Playback duration is unavailable', acked: true, speed: on,
    });
  });

  // A screen that never reports its rate can never confirm a speed change:
  // offer none rather than "didn't change speed" after every press.
  it('offers no speed while something plays on a screen that does not report its rate', () => {
    const { fleetStore, ctl } = setup();
    fleetStore.receive({ deviceId: 'tv', snapshot: {
      state: 'playing', currentItem: { contentId: 'plex:1', duration: 120 }, config: { volume: 50 },
    } });
    expect(ctl.capabilities.speed).toEqual({ available: false, reason: "This screen doesn't report its speed" });
  });

  it('offers no speed where the snapshot locks the rate (a playback-hub speaker)', () => {
    const { fleetStore, ctl } = setup();
    const off = { available: false, reason: 'This speaker plays at normal speed' };
    fleetStore.receive({ deviceId: 'tv', snapshot: { state: 'idle', currentItem: null, config: { locked: ['rate'] } } });
    expect(ctl.capabilities.speed).toEqual(off);
    fleetStore.receive({ deviceId: 'tv', snapshot: {
      state: 'playing', currentItem: { contentId: 'plex:3', format: 'audio', duration: 200 }, config: { locked: ['rate'] },
    } });
    expect(ctl.capabilities).toMatchObject({ seekable: true, speed: off });
  });

  it('offers speed only for an item a native video or audio renderer plays', () => {
    const { fleetStore, ctl } = setup();
    for (const format of ['readalong', 'singalong', 'image', 'composite', 'app', 'game', 'readable_paged', 'readable_flow', 'webview']) {
      fleetStore.receive({ deviceId: 'tv', snapshot: { state: 'playing', currentItem: { contentId: `x:${format}`, format, duration: 100 }, config: { playbackRate: 1 } } });
      expect(ctl.capabilities.speed).toEqual({ available: false, reason: "Playback speed can't change for this item" });
    }
    for (const format of ['video', 'hls_video', 'dash_video', 'audio']) {
      fleetStore.receive({ deviceId: 'tv', snapshot: { state: 'playing', currentItem: { contentId: `x:${format}`, format, duration: 100 }, config: { playbackRate: 1 } } });
      expect(ctl.capabilities.speed).toEqual({ available: true, reason: null });
    }
  });

  it('sets a screen\'s playback speed through transport rate, resolving on the ack', async () => {
    const { ackRouter, http, ctl } = setup();
    const p = ctl.config.setPlaybackRate(1.5);
    expect(http).toHaveBeenCalledWith('api/v1/device/tv/session/transport',
      expect.objectContaining({ action: 'rate', value: 1.5, commandId: 'cmd-1' }), 'POST');
    ackRouter.resolve({ commandId: 'cmd-1', ok: true });
    await expect(p).resolves.toMatchObject({ ok: true });
  });
});

describe('Stop cancels a queued play/pause (Ser)', () => {
  it('pause in flight, play queued, stop pressed, pause acked: pause, stop and never a trailing play', async () => {
    const { fleetStore, ackRouter, http, ctl } = setup();
    fleetStore.receive({ deviceId: 'tv', snapshot: { sessionId: 's', state: 'playing', currentItem: { contentId: 'plex:1' } } });
    const pause = ctl.transport.pause();
    const play = ctl.transport.play();
    const stop = ctl.transport.stop();
    ackRouter.resolve({ commandId: 'cmd-1', ok: true });
    ackRouter.resolve({ commandId: 'cmd-2', ok: true });
    await pause; await stop; await play;
    await Promise.resolve(); await Promise.resolve();
    expect(http.mock.calls.map(([, body]) => body.action)).toEqual(['pause', 'stop']);
    ctl.destroy();
  });
});
