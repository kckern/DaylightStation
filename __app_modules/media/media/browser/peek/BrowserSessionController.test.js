import { describe, expect, it, vi } from 'vitest';
import { createBrowserSessionController } from "./BrowserSessionController.js";

import { applyCommandEnvelope } from "../externalControl/commandHandler.js";
import { createLocalSessionController } from "../session/LocalSessionController.js";

function fleetStore(snapshot = { state: 'playing', currentItem: { contentId: 'plex:1', duration: 60 }, queue: { items: [] } }) {
  return {
    getEntry: vi.fn(() => ({ snapshot, isStale: false, offline: false })),
    subscribeDevice: vi.fn(() => vi.fn()),
  };
}

describe('BrowserSessionController', () => {
  it('round-trips browser transport through the stable client route with human origin', async () => {
    const correlator = { send: vi.fn(async ({ command }) => ({ ok: true, commandId: command.commandId })) };
    const controller = createBrowserSessionController({
      deviceId: 'browser:target-stable', callerDeviceId: 'browser:caller-stable',
      fleetStore: fleetStore(), correlator, randomUuid: () => 'command-1',
    });

    await expect(controller.transport.pause()).resolves.toMatchObject({ ok: true, commandId: 'command-1' });
    expect(correlator.send).toHaveBeenCalledWith({
      targetControlClientId: 'target-stable',
      command: expect.objectContaining({
        commandId: 'command-1', command: 'transport', params: { action: 'pause' },
        origin: { kind: 'device', id: 'browser:caller-stable' },
      }),
    });
  });

  it('round-trips queue and config commands without writing a hardware API', async () => {
    const correlator = { send: vi.fn(async () => ({ ok: true })) };
    const controller = createBrowserSessionController({
      deviceId: 'browser:target', callerDeviceId: 'browser:caller',
      fleetStore: fleetStore(), correlator, randomUuid: () => 'command-2',
    });

    await controller.queue.add({ contentId: 'plex:2' });
    await controller.config.setVolume(55);
    expect(correlator.send.mock.calls.map(([input]) => input.command)).toEqual([
      expect.objectContaining({ command: 'queue', params: { op: 'add', contentId: 'plex:2' } }),
      expect.objectContaining({ command: 'config', params: { setting: 'volume', value: 55 } }),
    ]);
  });
});


describe('browser quality round trip', () => {
  it('preserves the receiving owner pause, position and visit, and rejects stale delivery', async () => {
    const local = createLocalSessionController({ clientId: 'target' });
    await local.queue.playNow({ contentId: 'plex:42', format: 'video' });
    local.onPlayerPositionTick(4320.5);
    local.onPlayerStateChange('paused', 'plex:42');
    const correlator = { send: vi.fn(async ({ command }) => applyCommandEnvelope(local, command)) };
    const remote = createBrowserSessionController({ deviceId: 'browser:target', callerDeviceId: 'browser:caller',
      fleetStore: fleetStore(local.getSnapshot()), correlator });
    const queueItemId = local.getSnapshot().queue.items[0].queueItemId;
    const request = { contentId: 'plex:42', queueItemId, quality: { maxResolution: '720', adaptive: false } };
    await expect(remote.quality.setOverrides(request)).resolves.toMatchObject({ ok: true });
    expect(local.getSnapshot()).toMatchObject({ state: 'paused', position: 4320.5,
      currentItem: { maxResolution: '720', adaptive: false } });
    await local.queue.playNow({ contentId: 'plex:43', format: 'video' });
    await expect(remote.quality.setOverrides(request)).resolves.toMatchObject({ ok: false, code: 'PLAYBACK_CHANGED' });
    expect(local.getSnapshot().currentItem).not.toHaveProperty('maxResolution');
  });
});

it('remote held Retry preserves pause and visit and rejects an old duplicate-title visit', async () => {
  const local = createLocalSessionController({ clientId: 'target' });
  await local.queue.playNow({ contentId: 'plex:42', format: 'video' });
  local.onPlayerProgress(321);
  local.onPlayerStateChange('paused', 'plex:42');
  local.onPlayerError({ code: 'resilience-exhausted' });
  let reloads = 0;
  local.setPlayerHandle({ retryMediaResilience: () => { reloads++; return { ok: true }; } });
  const remote = createBrowserSessionController({ deviceId: 'browser:target', callerDeviceId: 'browser:caller',
    fleetStore: fleetStore(local.getSnapshot()), correlator: { send: async ({ command }) => applyCommandEnvelope(local, command) } });
  const target = local.recoveryIdentity.getTarget();
  await expect(remote.transport.retry(target)).resolves.toMatchObject({ ok: true });
  expect(reloads).toBe(1);
  expect(local.getSnapshot()).toMatchObject({ state: 'paused', position: 321, currentItem: { contentId: 'plex:42' } });
  expect(local.recoveryIdentity.getTarget().visitId).toBe(target.visitId);
  await local.queue.playNow({ contentId: 'plex:42', format: 'video' });
  await expect(remote.transport.retry(target)).resolves.toMatchObject({ ok: false, code: 'PLAYBACK_CHANGED' });
  expect(reloads).toBe(1);
});

describe('BrowserSessionController Stop cancels a queued play/pause (Ser)', () => {
  it('pause in flight, play queued, stop pressed, pause acked: pause, stop and never a trailing play', async () => {
    const { createIntentStore } = await import('./intent.js');
    const finishers = [];
    const correlator = { send: vi.fn(({ command }) => new Promise((r) => finishers.push(() => r({ ok: true, commandId: command.commandId })))) };
    const fleet = fleetStore();
    const intentStore = createIntentStore({ fleetStore: fleet, setIntervalFn: () => 1, clearIntervalFn: () => {} });
    let n = 0;
    const controller = createBrowserSessionController({
      deviceId: 'browser:target', callerDeviceId: 'browser:caller', fleetStore: fleet, correlator,
      randomUuid: () => `c-${++n}`, intentStore,
    });
    const pause = controller.transport.pause();
    const play = controller.transport.play();
    const stop = controller.transport.stop();
    finishers.splice(0).forEach((f) => f());
    await pause; await stop; await play;
    await Promise.resolve(); await Promise.resolve();
    finishers.splice(0).forEach((f) => f());
    expect(correlator.send.mock.calls.map(([{ command }]) => command.params.action)).toEqual(['pause', 'stop']);
    intentStore.destroy();
  });
});

describe('BrowserSessionController volume (intent store)', () => {
  it('opens a volume intent, sent through Ser; a refusal shows the words', async () => {
    const { createIntentStore } = await import('./intent.js');
    const finishers = [];
    const correlator = { send: vi.fn(({ command }) => new Promise((r) => finishers.push((ack) => r({ commandId: command.commandId, ...ack })))) };
    const fleet = fleetStore({ state: 'playing', currentItem: { contentId: 'plex:1' }, config: { volume: 40 } });
    const intentStore = createIntentStore({ fleetStore: fleet, nameOf: () => 'Phone', setIntervalFn: () => 1, clearIntervalFn: () => {} });
    let n = 0;
    const controller = createBrowserSessionController({
      deviceId: 'browser:target', callerDeviceId: 'browser:caller', fleetStore: fleet, correlator,
      randomUuid: () => `c-${++n}`, intentStore,
    });
    const first = controller.config.setVolume(30);
    const second = controller.config.setVolume(20);
    const third = controller.config.setVolume(10);
    expect(intentStore.view('browser:target', 'volume')).toMatchObject({ showIntent: true, value: 10 });
    // One in flight; the newest queued press replaces the older.
    expect(correlator.send).toHaveBeenCalledTimes(1);
    finishers.shift()({ ok: true });
    await first; await second;
    await Promise.resolve(); await Promise.resolve();
    expect(correlator.send.mock.calls.map(([{ command }]) => command.params)).toEqual([
      { setting: 'volume', value: 30 }, { setting: 'volume', value: 10 },
    ]);
    finishers.shift()({ ok: false, error: 'DENIED' });
    await expect(third).rejects.toThrow('DENIED');
    await Promise.resolve();
    expect(intentStore.view('browser:target', 'volume')).toMatchObject({ showIntent: false, cue: "Phone's volume didn't change", actual: 40 });
    intentStore.destroy();
  });
});

describe('BrowserSessionController shuffle and repeat (intent store)', () => {
  it('opens shuffle and repeat intents sent through Ser, so fast presses send only the newest', async () => {
    const { createIntentStore } = await import('./intent.js');
    const finishers = [];
    const correlator = { send: vi.fn(({ command }) => new Promise((r) => finishers.push((ack) => r({ commandId: command.commandId, ...ack })))) };
    const fleet = fleetStore({ state: 'playing', currentItem: { contentId: 'plex:1' }, config: { shuffle: false, repeat: 'off' } });
    const intentStore = createIntentStore({ fleetStore: fleet, nameOf: () => 'Phone', setIntervalFn: () => 1, clearIntervalFn: () => {} });
    let n = 0;
    const controller = createBrowserSessionController({
      deviceId: 'browser:target', callerDeviceId: 'browser:caller', fleetStore: fleet, correlator,
      randomUuid: () => `c-${++n}`, intentStore,
    });
    const first = controller.config.setShuffle(true);
    controller.config.setShuffle(false);
    expect(intentStore.view('browser:target', 'shuffle')).toMatchObject({ showIntent: true, value: false });
    controller.config.setRepeat('all');
    expect(intentStore.view('browser:target', 'repeat')).toMatchObject({ showIntent: true, value: 'all' });
    // Shuffle has one in flight (the second press waits); repeat has its own lane.
    expect(correlator.send).toHaveBeenCalledTimes(2);
    finishers.shift()({ ok: true });
    await first;
    await Promise.resolve(); await Promise.resolve();
    expect(correlator.send.mock.calls.map(([{ command }]) => command.params)).toEqual([
      { setting: 'shuffle', value: true }, { setting: 'repeat', value: 'all' }, { setting: 'shuffle', value: false },
    ]);
    intentStore.destroy();
  });
});

describe('BrowserSessionController Next and jump (intent store)', () => {
  it('opens item intents; a second Next steps from the first and both are sent', async () => {
    const { createIntentStore } = await import('./intent.js');
    const correlator = { send: vi.fn(() => new Promise(() => {})) };
    const items = ['One', 'Two', 'Three'].map((title, i) => ({ queueItemId: `q${i + 1}`, contentId: `plex:${i + 1}`, title }));
    const fleet = fleetStore({ state: 'playing', currentItem: { ...items[0] }, queue: { items, currentIndex: 0 }, config: {} });
    const intentStore = createIntentStore({ fleetStore: fleet, nameOf: () => 'Phone', setIntervalFn: () => 1, clearIntervalFn: () => {} });
    const controller = createBrowserSessionController({
      deviceId: 'browser:target', callerDeviceId: 'browser:caller', fleetStore: fleet, correlator, intentStore,
    });
    controller.transport.skipNext();
    controller.transport.skipNext();
    expect(intentStore.view('browser:target', 'item').value).toMatchObject({ queueItemId: 'q3', fromQueueItemId: 'q2' });
    controller.queue.jump('q2');
    expect(intentStore.view('browser:target', 'item').value).toMatchObject({ queueItemId: 'q2', title: 'Two', fromQueueItemId: 'q1' });
    expect(correlator.send.mock.calls.map(([{ command }]) => command.params)).toEqual([
      { action: 'skipNext' }, { action: 'skipNext' }, { op: 'jump', queueItemId: 'q2' },
    ]);
    intentStore.destroy();
  });
});

describe('BrowserSessionController queue edits (intent store)', () => {
  it('opens a queue intent per edit; a second move steps from the first and both are sent', async () => {
    const { createIntentStore } = await import('./intent.js');
    const correlator = { send: vi.fn(() => new Promise(() => {})) };
    const items = ['One', 'Two', 'Three', 'Four'].map((title, i) => ({ queueItemId: `q${i + 1}`, contentId: `plex:${i + 1}`, title }));
    const fleet = fleetStore({ state: 'playing', currentItem: { contentId: 'plex:1' }, queue: { items, currentIndex: 0 }, config: {} });
    const intentStore = createIntentStore({ fleetStore: fleet, nameOf: () => 'Phone', setIntervalFn: () => 1, clearIntervalFn: () => {} });
    const controller = createBrowserSessionController({
      deviceId: 'browser:target', callerDeviceId: 'browser:caller', fleetStore: fleet, correlator, intentStore,
    });
    controller.queue.reorder({ from: 'q2', to: 'q3' });
    controller.queue.reorder({ from: 'q2', to: 'q4' });
    expect(intentStore.view('browser:target', 'queue').value.items.map((it) => it.queueItemId)).toEqual(['q1', 'q3', 'q4', 'q2']);
    controller.queue.remove('q3');
    expect(intentStore.view('browser:target', 'queue').value.items.map((it) => it.queueItemId)).toEqual(['q1', 'q4', 'q2']);
    expect(correlator.send.mock.calls.map(([{ command }]) => command.params)).toEqual([
      { op: 'reorder', from: 'q2', to: 'q3' }, { op: 'reorder', from: 'q2', to: 'q4' }, { op: 'remove', queueItemId: 'q3' },
    ]);
    intentStore.destroy();
  });

  it('an insertion sent from here ends an open edit quietly', async () => {
    const { createIntentStore } = await import('./intent.js');
    const correlator = { send: vi.fn(() => new Promise(() => {})) };
    const items = ['One', 'Two', 'Three'].map((title, i) => ({ queueItemId: `q${i + 1}`, contentId: `plex:${i + 1}`, title }));
    const fleet = fleetStore({ state: 'playing', currentItem: { contentId: 'plex:1' }, queue: { items, currentIndex: 0 }, config: {} });
    const intentStore = createIntentStore({ fleetStore: fleet, nameOf: () => 'Phone', setIntervalFn: () => 1, clearIntervalFn: () => {} });
    const controller = createBrowserSessionController({
      deviceId: 'browser:target', callerDeviceId: 'browser:caller', fleetStore: fleet, correlator, intentStore,
    });
    for (const insert of [
      () => controller.queue.playNext({ contentId: 'plex:9' }),
      () => controller.queue.addUpNext({ contentId: 'plex:9' }),
      () => controller.queue.add({ contentId: 'plex:9' }),
      () => controller.queue.playNow({ contentId: 'plex:9' }),
    ]) {
      controller.queue.reorder({ from: 'q2', to: 'q3' });
      expect(intentStore.view('browser:target', 'queue').showIntent).toBe(true);
      insert();
      expect(intentStore.view('browser:target', 'queue')).toMatchObject({ showIntent: false, state: 'idle', cue: null });
    }
    intentStore.destroy();
  });
});

describe('BrowserSessionController Stop ends an open Next or queue edit quietly', () => {
  it('Next and a queue edit, then Stop before the report: no "stayed on" words, no queue words', async () => {
    const { createIntentStore } = await import('./intent.js');
    const correlator = { send: vi.fn(() => new Promise(() => {})) };
    const items = ['One', 'Two', 'Three'].map((title, i) => ({ queueItemId: `q${i + 1}`, contentId: `plex:${i + 1}`, title }));
    const fleet = fleetStore({ state: 'playing', currentItem: { contentId: 'plex:1', title: 'One' }, queue: { items, currentIndex: 0 }, config: {} });
    const intentStore = createIntentStore({ fleetStore: fleet, nameOf: () => 'Phone', setIntervalFn: () => 1, clearIntervalFn: () => {} });
    const controller = createBrowserSessionController({
      deviceId: 'browser:target', callerDeviceId: 'browser:caller', fleetStore: fleet, correlator, intentStore,
    });
    controller.transport.skipNext();
    controller.queue.remove('q3');
    expect(intentStore.view('browser:target', 'item').showIntent).toBe(true);
    expect(intentStore.view('browser:target', 'queue').showIntent).toBe(true);
    controller.transport.stop();
    expect(intentStore.view('browser:target', 'item')).toMatchObject({ state: 'idle', cue: null });
    expect(intentStore.view('browser:target', 'queue')).toMatchObject({ state: 'idle', cue: null });
    expect(intentStore.view('browser:target', 'stop').showIntent).toBe(true);
    intentStore.destroy();
  });
});

describe('browser target position (M15)', () => {
  it("a browser target's bar counts on between reports", () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(Date.parse('2026-12-02T12:00:00.000Z'));
      let entry = { snapshot: { state: 'playing', position: 30, currentItem: { contentId: 'plex:1', duration: 600 }, queue: { items: [] }, config: { playbackRate: 1 } }, isStale: false, offline: false };
      const listeners = new Set();
      const store = {
        getEntry: () => entry,
        subscribeDevice: (_id, fn) => { listeners.add(fn); return () => listeners.delete(fn); },
      };
      const push = (next) => { entry = next; for (const fn of [...listeners]) fn(entry); };
      const controller = createBrowserSessionController({
        deviceId: 'browser:target', callerDeviceId: 'browser:caller', fleetStore: store, correlator: { send: vi.fn() },
      });
      const unsub = controller.position.subscribe(() => {});
      expect(controller.position.get().seconds).toBe(30);
      vi.advanceTimersByTime(1000);
      expect(controller.position.get().seconds).toBeCloseTo(31, 1);
      vi.advanceTimersByTime(2000);
      expect(controller.position.get().seconds).toBeCloseTo(33, 1);
      expect(controller.clock.read(Date.now())).toBeCloseTo(33, 1);
      // A report half a second off glides rather than jumping.
      push({ ...entry, snapshot: { ...entry.snapshot, position: 33.5 } });
      expect(controller.position.get().seconds).toBeCloseTo(33, 1);
      vi.advanceTimersByTime(1000);
      expect(controller.position.get().seconds).toBeCloseTo(34.5, 1);
      // A paused target stands still.
      push({ ...entry, snapshot: { ...entry.snapshot, state: 'paused', position: 40 } });
      vi.advanceTimersByTime(2000);
      expect(controller.position.get().seconds).toBe(40);
      // No ticker once nothing watches the bar.
      const watching = vi.getTimerCount();
      unsub();
      expect(vi.getTimerCount()).toBe(watching - 1);
      controller.destroy();
    } finally {
      vi.useRealTimers();
    }
  });
});
